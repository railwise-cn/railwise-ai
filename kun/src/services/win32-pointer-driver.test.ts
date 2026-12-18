import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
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
    // Must NEVER call SetCursorPos before SendInput(MOVE) — SetCursorPos moves cursor first,
    // causing SendInput(MOVE) to see delta=(0,0) on 100% of canvas pixels and drop WinUI3 drags!
    expect(WIN32_POINTER_CSHARP_SOURCE).not.toMatch(/\bSetCursorPos\s*\(/)
    // Must use exact pixel-center virtual desktop mapping (0 off-by-one errors across 1080p/1440p/4K)
    expect(WIN32_POINTER_CSHARP_SOURCE).toContain('* 65536L + 32768L')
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
    'compiles RailWiseWin32Pointer via real Windows PowerShell Add-Type and delivers continuous horizontal/vertical/diagonal MouseMove drags to a live Win32 window',
    async () => {
      const driver = new Win32PointerDriver()
      const formScriptPath = join(tmpdir(), `railwise-win32-drag-receiver-${process.pid}-${Date.now()}.ps1`)
      const formScript = [
        '$ErrorActionPreference = "Stop"',
        'Add-Type -AssemblyName System.Windows.Forms',
        'Add-Type -AssemblyName System.Drawing',
        '$utf8NoBom = New-Object System.Text.UTF8Encoding($false)',
        '$stdoutWriter = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8NoBom)',
        '$stdoutWriter.AutoFlush = $true',
        'Add-Type -TypeDefinition @"',
        'using System;',
        'using System.Runtime.InteropServices;',
        'public static class DpiHelper {',
        '  [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr ctx);',
        '}',
        '"@ -Language CSharp',
        'try { [DpiHelper]::SetProcessDpiAwarenessContext((New-Object System.IntPtr(-4))) | Out-Null } catch {}',
        '$stats = @{ downs = 0; ups = 0; dragMoves = 0; minX = 999999; maxX = -1; minY = 999999; maxY = -1 }',
        '$form = New-Object System.Windows.Forms.Form',
        '$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
        '$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual',
        '$form.Location = New-Object System.Drawing.Point(80, 80)',
        '$form.Size = New-Object System.Drawing.Size(420, 420)',
        '$form.TopMost = $true',
        '$form.ShowInTaskbar = $false',
        '$form.add_MouseDown({ param($s,$e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { $stats.downs++ } })',
        '$form.add_MouseUp({ param($s,$e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { $stats.ups++ } })',
        '$form.add_MouseMove({ param($s,$e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {',
        '  $stats.dragMoves++',
        '  if ($e.X -lt $stats.minX) { $stats.minX = $e.X }',
        '  if ($e.X -gt $stats.maxX) { $stats.maxX = $e.X }',
        '  if ($e.Y -lt $stats.minY) { $stats.minY = $e.Y }',
        '  if ($e.Y -gt $stats.maxY) { $stats.maxY = $e.Y }',
        '} })',
        '$timer = New-Object System.Windows.Forms.Timer',
        '$timer.Interval = 50',
        '$doneFile = $args[0]',
        '$timer.add_Tick({ if (Test-Path $doneFile) { $timer.Stop(); $form.Close() } })',
        '$form.add_Shown({ $form.Activate(); $timer.Start(); $stdoutWriter.WriteLine("FORM_READY") })',
        '[System.Windows.Forms.Application]::Run($form)',
        '$stdoutWriter.WriteLine(($stats | ConvertTo-Json -Compress))'
      ].join('\n')
      const doneSentinel = join(tmpdir(), `railwise-win32-drag-stop-${process.pid}-${Date.now()}.flag`)
      writeFileSync(formScriptPath, `\uFEFF${formScript}`, 'utf8')
      let formProc: ChildProcessWithoutNullStreams | null = null
      try {
        const probe = await driver.probe()
        expect(probe.ready).toBe(true)
        expect(probe.inputStructSize).toBe(process.arch === 'ia32' ? 28 : 40)
        expect(probe.virtualScreen.w).toBeGreaterThan(0)
        expect(probe.virtualScreen.h).toBeGreaterThan(0)

        formProc = spawn('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
          '-File', formScriptPath, doneSentinel
        ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: false })

        const rl = createInterface({ input: formProc.stdout })
        const lines: string[] = []
        let resolveReady!: () => void
        const readyPromise = new Promise<void>((r) => { resolveReady = r })
        let resolveSummary!: (line: string) => void
        const summaryPromise = new Promise<string>((r) => { resolveSummary = r })
        rl.on('line', (line) => {
          const trimmed = line.trim()
          if (!trimmed) return
          lines.push(trimmed)
          if (trimmed === 'FORM_READY') resolveReady()
          else if (trimmed.startsWith('{')) resolveSummary(trimmed)
        })

        await Promise.race([
          readyPromise,
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('WinForms test target timed out')), 10_000))
        ])

        const drawRes = await driver.drawStrokes({
          strokes: [
            { points: [{ x: 140, y: 160 }, { x: 420, y: 160 }] },
            { points: [{ x: 280, y: 140 }, { x: 280, y: 420 }] },
            { points: [{ x: 160, y: 200 }, { x: 400, y: 260 }, { x: 260, y: 400 }, { x: 160, y: 200 }] }
          ],
          segmentDurationMs: 100,
          stepsPerSegment: 10
        })
        expect(drawRes.ok).toBe(true)
        expect(drawRes.strokesCompleted).toBe(3)
        expect(drawRes.segmentsCompleted).toBe(5)

        await new Promise((r) => setTimeout(r, 120))
        writeFileSync(doneSentinel, 'done', 'utf8')
        const summaryRaw = await Promise.race([
          summaryPromise,
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`No form summary: ${lines.join('|')}`)), 8_000))
        ])
        const stats = JSON.parse(summaryRaw) as {
          downs: number
          ups: number
          dragMoves: number
          minX: number
          maxX: number
          minY: number
          maxY: number
        }
        expect(stats.downs).toBeGreaterThanOrEqual(3)
        expect(stats.ups).toBeGreaterThanOrEqual(3)
        expect(stats.dragMoves).toBeGreaterThanOrEqual(25)
        expect(stats.maxX - stats.minX).toBeGreaterThanOrEqual(200)
        expect(stats.maxY - stats.minY).toBeGreaterThanOrEqual(200)
      } finally {
        driver.close()
        if (formProc && !formProc.killed) {
          try { formProc.kill() } catch { /* ignore */ }
        }
        try { unlinkSync(formScriptPath) } catch { /* ignore */ }
        try { unlinkSync(doneSentinel) } catch { /* ignore */ }
      }
    },
    30_000
  )
})
