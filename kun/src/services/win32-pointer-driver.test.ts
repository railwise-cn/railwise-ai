import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  WIN32_POINTER_CSHARP_SOURCE,
  Win32PointerDriver,
  buildWin32PointerBootstrapScript,
  encodePowerShellUtf16Base64,
  flattenWin32StrokesPayload
} from './win32-pointer-driver.js'

function createFakePowerShellWorker(responder: (req: Record<string, unknown>) => Record<string, unknown>) {
  const proc = new EventEmitter() as unknown as ChildProcessWithoutNullStreams & {
    killed: boolean
    exitCode: number | null
    kill: () => boolean
  }
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  proc.stdin = stdin
  proc.stdout = stdout
  proc.stderr = stderr
  proc.killed = false
  proc.exitCode = null
  proc.kill = () => {
    proc.killed = true
    proc.exitCode = 0
    proc.emit('exit', 0)
    return true
  }

  let buf = ''
  stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8')
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      const req = JSON.parse(line) as Record<string, unknown>
      const resp = responder(req)
      stdout.write(`${JSON.stringify(resp)}\n`)
    }
  })

  // Emit bootstrap ready handshake asynchronously
  queueMicrotask(() => {
    stdout.write(`${JSON.stringify({ ready: true, inputStructSize: 40, virtualScreen: { x: 0, y: 0, w: 1920, h: 1080 } })}\n`)
  })

  return { proc, stdin, stdout, stderr }
}

describe('Win32PointerDriver', () => {
  it('enforces Win32 SendInput ABI invariants and avoids NoActivateGuard / ABSOLUTE-on-button bugs', () => {
    // Must define full INPUT union (MOUSEINPUT + KEYBDINPUT + HARDWAREINPUT) so sizeof(INPUT) == 40 on x64
    expect(WIN32_POINTER_CSHARP_SOURCE).toContain('public MOUSEINPUT mi;')
    expect(WIN32_POINTER_CSHARP_SOURCE).toContain('public KEYBDINPUT ki;')
    expect(WIN32_POINTER_CSHARP_SOURCE).toContain('public HARDWAREINPUT hi;')
    // Must keep button-down/up records free of MOUSEEVENTF_ABSOLUTE (WinUI3 Paint requirement!)
    expect(WIN32_POINTER_CSHARP_SOURCE).toContain('MakeButtonInput(uint buttonFlag)')
    expect(WIN32_POINTER_CSHARP_SOURCE).not.toContain('NoActivateGuard')
    expect(WIN32_POINTER_CSHARP_SOURCE).not.toContain('WS_EX_NOACTIVATE')
    // Must remain C# 5.0 (.NET Framework 4.x / PowerShell 5.1) compatible
    expect(WIN32_POINTER_CSHARP_SOURCE).not.toContain('Math.Clamp')
    expect(WIN32_POINTER_CSHARP_SOURCE).not.toContain('Math.Hypot')

    const flattened = flattenWin32StrokesPayload({
      strokes: [
        { points: [{ x: 100.4, y: 200.6 }, { x: 300, y: 400 }, { x: 100, y: 200 }] },
        { points: [{ x: 500, y: 500 }] }, // single-point stroke ignored
        { points: [{ x: 600, y: 600 }, { x: 700, y: 700 }] }
      ],
      button: 'left',
      segmentDurationMs: 45,
      stepsPerSegment: 8
    })
    expect(flattened).toEqual({
      op: 'draw',
      strokeLengths: [3, 2],
      xs: [100, 300, 100, 600, 700],
      ys: [201, 400, 200, 600, 700],
      buttonCode: 0,
      segmentDurationMs: 45,
      stepsPerSegment: 8
    })

    const bootstrap = buildWin32PointerBootstrapScript()
    // Must use raw standard streams (never Console.InputEncoding/OutputEncoding, which throw
    // ERROR_INVALID_HANDLE in console-less Electron GUI processes with CREATE_NO_WINDOW).
    expect(bootstrap).toContain('OpenStandardInput')
    expect(bootstrap).toContain('OpenStandardOutput')
    expect(bootstrap).not.toContain('[Console]::InputEncoding')
    expect(bootstrap).not.toContain('[Console]::OutputEncoding')
    const encoded = encodePowerShellUtf16Base64(bootstrap)
    expect(Buffer.from(encoded, 'base64').toString('utf16le')).toContain('RailWiseWin32Pointer')
  })

  it('reuses one persistent worker across probe and drawStrokes calls, uses -File to avoid ENAMETOOLONG, surfaces Win32 errors, and cleans up on close', async () => {
    let spawnCount = 0
    const spawnedArgs: string[][] = []
    const received: Array<Record<string, unknown>> = []
    const driver = new Win32PointerDriver({
      platform: 'win32',
      spawner: (_cmd, args) => {
        spawnCount += 1
        spawnedArgs.push(args)
        return createFakePowerShellWorker((req) => {
          received.push(req)
          if (req.op === 'probe') {
            return { ready: true, inputStructSize: 40, virtualScreen: { x: 0, y: 0, w: 1920, h: 1080 } }
          }
          const xs = req.xs as number[]
          if (xs[0] === 9999) {
            return {
              ok: false,
              strokesCompleted: 0,
              segmentsCompleted: 0,
              eventsSent: 1,
              lastWin32Error: 5,
              foregroundPid: 4321,
              windowUnderStartPid: 4321,
              inputStructSize: 40,
              failStage: 2
            }
          }
          return {
            ok: true,
            strokesCompleted: (req.strokeLengths as number[]).length,
            segmentsCompleted: 3,
            eventsSent: 30,
            lastWin32Error: 0,
            foregroundPid: 4321,
            windowUnderStartPid: 4321,
            inputStructSize: 40,
            virtualScreen: { x: 0, y: 0, w: 1920, h: 1080 }
          }
        }).proc
      }
    })

    const probe = await driver.probe()
    expect(probe).toEqual({ ready: true, inputStructSize: 40, virtualScreen: { x: 0, y: 0, w: 1920, h: 1080 } })
    expect(spawnedArgs[0]).toContain('-File')
    expect(spawnedArgs[0]).not.toContain('-EncodedCommand')
    expect(spawnedArgs[0]!.join(' ').length).toBeLessThan(512)

    const okRes = await driver.drawStrokes({
      strokes: [
        { points: [{ x: 400, y: 400 }, { x: 600, y: 400 }, { x: 500, y: 600 }] }
      ]
    })
    expect(okRes.ok).toBe(true)
    expect(okRes.strokesCompleted).toBe(1)
    expect(okRes.segmentsCompleted).toBe(3)
    expect(okRes.eventsSent).toBe(30)
    expect(spawnCount).toBe(1) // Persistent worker reused!

    const blockedRes = await driver.drawStrokes({
      strokes: [{ points: [{ x: 9999, y: 400 }, { x: 9999, y: 500 }] }]
    })
    expect(blockedRes.ok).toBe(false)
    expect(blockedRes.code).toBe('win32_sendinput_blocked')
    expect(blockedRes.error).toContain('按下鼠标按键')
    expect(blockedRes.error).toContain('lastWin32Error=5')

    driver.close()
    await expect(driver.probe()).rejects.toMatchObject({ code: 'win32_pointer_closed' })
  })

  it.skipIf(process.platform !== 'win32')(
    'compiles RailWiseWin32Pointer via real Windows PowerShell Add-Type with exact 64-bit INPUT struct size',
    async () => {
      const driver = new Win32PointerDriver()
      try {
        const probe = await driver.probe()
        expect(probe.ready).toBe(true)
        expect(probe.inputStructSize).toBe(process.arch === 'ia32' ? 28 : 40)
        expect(probe.virtualScreen.w).toBeGreaterThan(0)
        expect(probe.virtualScreen.h).toBeGreaterThan(0)
      } finally {
        driver.close()
      }
    },
    20_000
  )
})
