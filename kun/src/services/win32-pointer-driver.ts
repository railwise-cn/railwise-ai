import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export type Win32StrokePoint = {
  x: number
  y: number
}

export type Win32PointerStroke = {
  points: Win32StrokePoint[]
}

export type Win32DrawStrokesInput = {
  strokes: Win32PointerStroke[]
  button?: 'left' | 'right' | 'middle'
  segmentDurationMs?: number
  stepsPerSegment?: number
}

export type Win32DrawStrokesResult = {
  ok: boolean
  code?: string
  error?: string
  strokesCompleted: number
  segmentsCompleted: number
  eventsSent: number
  lastWin32Error?: number
  inputStructSize?: number
  virtualScreen?: { x: number; y: number; w: number; h: number }
  foregroundPid?: number
  windowUnderStartPid?: number
}

export type Win32ProbeResult = {
  ready: boolean
  inputStructSize: number
  virtualScreen: { x: number; y: number; w: number; h: number }
}

/**
 * Pure C# 5.0 (.NET Framework 4.x / Windows PowerShell 5.1 compatible) Win32 SendInput
 * continuous pointer stroke helper.
 *
 * Why this exists:
 * `cua-driver.exe` (v0.76.1..v0.76.7) has two upstream bugs in `platform-windows/src/input/mouse.rs`
 * (`send_drag_synthesized_impl`):
 *   1. Desktop-scope drags arm `NoActivateGuard` (`WS_EX_NOACTIVATE`) on the target window,
 *      causing Win11 WinUI3 apps such as Paint (`mspaint.exe`) to ignore pointer drags.
 *   2. Button-down and button-up records erroneously set `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK`
 *      (whereas `send_click_synthesized` explicitly omits `ABSOLUTE` on button events so retained-mode
 *      controls see the press).
 *
 * This driver executes Per-Monitor-V2 DPI-aware `SendInput` strokes with:
 *   - Clean button-only `MOUSEEVENTF_*DOWN` / `MOUSEEVENTF_*UP` flags (zero `ABSOLUTE` on button events)
 *   - Zero `WS_EX_NOACTIVATE` tampering or cursor warp-back
 *   - Continuous held-button multi-segment polylines per stroke with guaranteed `finally` button release.
 */
export const WIN32_POINTER_CSHARP_SOURCE = `
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class RailWiseWin32Pointer {
    private const uint INPUT_MOUSE = 0;
    private const uint MOUSEEVENTF_MOVE = 0x0001;
    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    private const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
    private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;

    private const int SM_XVIRTUALSCREEN = 76;
    private const int SM_YVIRTUALSCREEN = 77;
    private const int SM_CXVIRTUALSCREEN = 78;
    private const int SM_CYVIRTUALSCREEN = 79;

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT pt);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    public static void EnablePerMonitorDpi() {
        try {
            SetProcessDpiAwarenessContext(new IntPtr(-4));
        } catch {
            try { SetProcessDPIAware(); } catch { }
        }
    }

    public static int InputStructSize() {
        return Marshal.SizeOf(typeof(INPUT));
    }

    public static int[] GetVirtualScreenRect() {
        int x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        int y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        int w = Math.Max(1, GetSystemMetrics(SM_CXVIRTUALSCREEN));
        int h = Math.Max(1, GetSystemMetrics(SM_CYVIRTUALSCREEN));
        return new int[] { x, y, w, h };
    }

    private static void ToVirtualDeskAbsolute(int sx, int sy, int vx, int vy, int vw, int vh, out int nx, out int ny) {
        // Target the center of physical pixel (sx, sy) so Windows's (nx * vw) >> 16
        // inverse maps back to the exact pixel with zero off-by-one errors across
        // 1366x768, 1920x1080, 2560x1440, 3840x2160, and multi-monitor virtual screens.
        long rx = ((long)(sx - vx) * 65536L + 32768L) / Math.Max(1L, (long)vw);
        long ry = ((long)(sy - vy) * 65536L + 32768L) / Math.Max(1L, (long)vh);
        if (rx < 0) rx = 0; else if (rx > 65535) rx = 65535;
        if (ry < 0) ry = 0; else if (ry > 65535) ry = 65535;
        nx = (int)rx;
        ny = (int)ry;
    }

    private static INPUT MakeMoveInput(int nx, int ny) {
        INPUT inp = new INPUT();
        inp.type = INPUT_MOUSE;
        inp.U.mi.dx = nx;
        inp.U.mi.dy = ny;
        inp.U.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        return inp;
    }

    private static INPUT MakeButtonInput(uint buttonFlag) {
        INPUT inp = new INPUT();
        inp.type = INPUT_MOUSE;
        inp.U.mi.dx = 0;
        inp.U.mi.dy = 0;
        inp.U.mi.dwFlags = buttonFlag;
        return inp;
    }

    private static uint PidForWindow(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero) return 0;
        uint pid = 0;
        GetWindowThreadProcessId(hwnd, out pid);
        return pid;
    }

    public static void EmergencyRelease(int buttonCode) {
        uint upFlag = buttonCode == 1 ? MOUSEEVENTF_RIGHTUP : buttonCode == 2 ? MOUSEEVENTF_MIDDLEUP : MOUSEEVENTF_LEFTUP;
        INPUT[] up = new INPUT[] { MakeButtonInput(upFlag) };
        SendInput(1, up, Marshal.SizeOf(typeof(INPUT)));
    }

    // Returns int[9]:
    // [0]=ok(1/0), [1]=strokesCompleted, [2]=segmentsCompleted, [3]=eventsSent,
    // [4]=lastError, [5]=fgPid, [6]=pointPid, [7]=cbSize, [8]=failStage(0=none,1=move,2=down,3=drag,4=up)
    public static int[] DrawStrokes(int[] strokeLengths, int[] xs, int[] ys, int buttonCode, int segmentDurationMs, int stepsPerSegment) {
        int cbSize = Marshal.SizeOf(typeof(INPUT));
        int[] vs = GetVirtualScreenRect();
        int vx = vs[0], vy = vs[1], vw = vs[2], vh = vs[3];
        uint downFlag = buttonCode == 1 ? MOUSEEVENTF_RIGHTDOWN : buttonCode == 2 ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_LEFTDOWN;
        uint upFlag = buttonCode == 1 ? MOUSEEVENTF_RIGHTUP : buttonCode == 2 ? MOUSEEVENTF_MIDDLEUP : MOUSEEVENTF_LEFTUP;

        int strokesCompleted = 0;
        int segmentsCompleted = 0;
        int eventsSent = 0;
        int lastErr = 0;
        int failStage = 0;
        uint fgPid = PidForWindow(GetForegroundWindow());
        uint pointPid = 0;

        int offset = 0;
        for (int s = 0; s < strokeLengths.Length; s++) {
            int count = strokeLengths[s];
            if (count < 2 || offset + count > xs.Length || offset + count > ys.Length) {
                offset += Math.Max(0, count);
                continue;
            }
            int startX = xs[offset];
            int startY = ys[offset];
            if (s == 0) {
                POINT pt;
                pt.X = startX;
                pt.Y = startY;
                pointPid = PidForWindow(WindowFromPoint(pt));
                fgPid = PidForWindow(GetForegroundWindow());
            }

            int nx, ny;
            ToVirtualDeskAbsolute(startX, startY, vx, vy, vw, vh, out nx, out ny);
            // CRITICAL: NEVER call SetCursorPos before SendInput(MOVE) — SetCursorPos moves
            // the kernel cursor first, causing SendInput(MOVE) to see delta=(0,0) and drop
            // WM_POINTERUPDATE/PointerMoved events in Win11 WinUI3 apps (turning strokes into 1px dots!).
            INPUT[] moveStart = new INPUT[] { MakeMoveInput(nx, ny) };
            uint sentStart = SendInput(1, moveStart, cbSize);
            if (sentStart != 1) {
                lastErr = Marshal.GetLastWin32Error();
                failStage = 1;
                return new int[] { 0, strokesCompleted, segmentsCompleted, eventsSent, lastErr, (int)fgPid, (int)pointPid, cbSize, failStage };
            }
            eventsSent += 1;
            Thread.Sleep(30);

            INPUT[] downArr = new INPUT[] { MakeButtonInput(downFlag) };
            uint sentDown = SendInput(1, downArr, cbSize);
            if (sentDown != 1) {
                lastErr = Marshal.GetLastWin32Error();
                failStage = 2;
                return new int[] { 0, strokesCompleted, segmentsCompleted, eventsSent, lastErr, (int)fgPid, (int)pointPid, cbSize, failStage };
            }
            eventsSent += 1;
            Thread.Sleep(35);

            bool dragFailed = false;
            int lastX = startX;
            int lastY = startY;
            try {
                for (int i = 0; i < count - 1; i++) {
                    int ax = xs[offset + i];
                    int ay = ys[offset + i];
                    int bx = xs[offset + i + 1];
                    int by = ys[offset + i + 1];
                    int ddx = bx - ax;
                    int ddy = by - ay;
                    if (ddx == 0 && ddy == 0) continue;
                    double dist = Math.Sqrt((double)ddx * (double)ddx + (double)ddy * (double)ddy);
                    int adaptiveSteps = Math.Max(4, Math.Max(stepsPerSegment, Math.Min(40, (int)Math.Ceiling(dist / 8.0))));
                    // WinUI3 Paint runs a 60Hz-120Hz input pipeline; dwell >= 8ms per step so every
                    // interpolated point is sampled cleanly without coalescing/dropping.
                    int delayMs = Math.Max(8, Math.Min(25, segmentDurationMs / adaptiveSteps));
                    for (int k = 1; k <= adaptiveSteps; k++) {
                        double t = (double)k / (double)adaptiveSteps;
                        int cx = ax + (int)Math.Round(ddx * t);
                        int cy = ay + (int)Math.Round(ddy * t);
                        if (cx == lastX && cy == lastY && k < adaptiveSteps) continue;
                        int cnx, cny;
                        ToVirtualDeskAbsolute(cx, cy, vx, vy, vw, vh, out cnx, out cny);
                        INPUT[] mv = new INPUT[] { MakeMoveInput(cnx, cny) };
                        if (SendInput(1, mv, cbSize) != 1) {
                            lastErr = Marshal.GetLastWin32Error();
                            failStage = 3;
                            dragFailed = true;
                            break;
                        }
                        lastX = cx;
                        lastY = cy;
                        eventsSent += 1;
                        if (delayMs > 0) Thread.Sleep(delayMs);
                    }
                    if (dragFailed) break;
                    segmentsCompleted += 1;
                }
                Thread.Sleep(25);
            } finally {
                INPUT[] upArr = new INPUT[] { MakeButtonInput(upFlag) };
                uint sentUp = SendInput(1, upArr, cbSize);
                if (sentUp != 1) {
                    sentUp = SendInput(1, upArr, cbSize);
                }
                if (sentUp == 1) {
                    eventsSent += 1;
                } else if (!dragFailed) {
                    lastErr = Marshal.GetLastWin32Error();
                    failStage = 4;
                    dragFailed = true;
                }
            }

            if (dragFailed) {
                return new int[] { 0, strokesCompleted, segmentsCompleted, eventsSent, lastErr, (int)fgPid, (int)pointPid, cbSize, failStage };
            }
            strokesCompleted += 1;
            offset += count;
            if (s < strokeLengths.Length - 1) {
                Thread.Sleep(45);
            }
        }
        return new int[] { 1, strokesCompleted, segmentsCompleted, eventsSent, 0, (int)fgPid, (int)pointPid, cbSize, 0 };
    }
}
`

export function buildWin32PointerBootstrapScript(): string {
  const escapedCSharp = WIN32_POINTER_CSHARP_SOURCE.replace(/'/g, "''")
  return [
    '$ErrorActionPreference = "Stop"',
    '$utf8NoBom = New-Object System.Text.UTF8Encoding($false)',
    '$stdinReader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8NoBom)',
    '$stdoutWriter = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8NoBom)',
    '$stdoutWriter.AutoFlush = $true',
    `$src = '${escapedCSharp}'`,
    'Add-Type -TypeDefinition $src -Language CSharp',
    '[RailWiseWin32Pointer]::EnablePerMonitorDpi()',
    '$vs = [RailWiseWin32Pointer]::GetVirtualScreenRect()',
    '$readyObj = @{ ready = $true; inputStructSize = [RailWiseWin32Pointer]::InputStructSize(); virtualScreen = @{ x = $vs[0]; y = $vs[1]; w = $vs[2]; h = $vs[3] } }',
    '$stdoutWriter.WriteLine(($readyObj | ConvertTo-Json -Compress -Depth 4))',
    'while (($line = $stdinReader.ReadLine()) -ne $null) {',
    '  if ([string]::IsNullOrWhiteSpace($line)) { continue }',
    '  try {',
    '    $req = $line | ConvertFrom-Json',
    '    if ($req.op -eq "probe") {',
    '      $vsNow = [RailWiseWin32Pointer]::GetVirtualScreenRect()',
    '      $resp = @{ ok = $true; ready = $true; inputStructSize = [RailWiseWin32Pointer]::InputStructSize(); virtualScreen = @{ x = $vsNow[0]; y = $vsNow[1]; w = $vsNow[2]; h = $vsNow[3] } }',
    '      $stdoutWriter.WriteLine(($resp | ConvertTo-Json -Compress -Depth 4))',
    '      continue',
    '    }',
    '    if ($req.op -eq "release") {',
    '      [RailWiseWin32Pointer]::EmergencyRelease([int]$req.buttonCode)',
    '      $stdoutWriter.WriteLine((@{ ok = $true } | ConvertTo-Json -Compress -Depth 4))',
    '      continue',
    '    }',
    '    [int[]]$lens = @($req.strokeLengths | ForEach-Object { [int]$_ })',
    '    [int[]]$xs = @($req.xs | ForEach-Object { [int]$_ })',
    '    [int[]]$ys = @($req.ys | ForEach-Object { [int]$_ })',
    '    $res = [RailWiseWin32Pointer]::DrawStrokes($lens, $xs, $ys, [int]$req.buttonCode, [int]$req.segmentDurationMs, [int]$req.stepsPerSegment)',
    '    $vsNow = [RailWiseWin32Pointer]::GetVirtualScreenRect()',
    '    $out = @{',
    '      ok = ($res[0] -eq 1)',
    '      strokesCompleted = $res[1]',
    '      segmentsCompleted = $res[2]',
    '      eventsSent = $res[3]',
    '      lastWin32Error = $res[4]',
    '      foregroundPid = $res[5]',
    '      windowUnderStartPid = $res[6]',
    '      inputStructSize = $res[7]',
    '      failStage = $res[8]',
    '      virtualScreen = @{ x = $vsNow[0]; y = $vsNow[1]; w = $vsNow[2]; h = $vsNow[3] }',
    '    }',
    '    $stdoutWriter.WriteLine(($out | ConvertTo-Json -Compress -Depth 4))',
    '  } catch {',
    '    $errOut = @{ ok = $false; code = "win32_pointer_exception"; error = $_.Exception.Message; strokesCompleted = 0; segmentsCompleted = 0; eventsSent = 0 }',
    '    $stdoutWriter.WriteLine(($errOut | ConvertTo-Json -Compress -Depth 4))',
    '  }',
    '}'
  ].join('\n')
}

export function encodePowerShellUtf16Base64(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

export function flattenWin32StrokesPayload(input: Win32DrawStrokesInput): {
  op: 'draw'
  strokeLengths: number[]
  xs: number[]
  ys: number[]
  buttonCode: number
  segmentDurationMs: number
  stepsPerSegment: number
} {
  const strokeLengths: number[] = []
  const xs: number[] = []
  const ys: number[] = []
  for (const stroke of input.strokes) {
    if (stroke.points.length < 2) continue
    strokeLengths.push(stroke.points.length)
    for (const pt of stroke.points) {
      xs.push(Math.round(pt.x))
      ys.push(Math.round(pt.y))
    }
  }
  const buttonCode = input.button === 'right' ? 1 : input.button === 'middle' ? 2 : 0
  return {
    op: 'draw',
    strokeLengths,
    xs,
    ys,
    buttonCode,
    segmentDurationMs: Math.max(20, Math.min(600, Math.round(input.segmentDurationMs ?? 90))),
    stepsPerSegment: Math.max(2, Math.min(48, Math.round(input.stepsPerSegment ?? 8)))
  }
}

export function materializeWin32PointerScript(dir: string = tmpdir()): string {
  const script = buildWin32PointerBootstrapScript()
  const hash = createHash('sha256').update(script).digest('hex').slice(0, 12)
  const filePath = join(dir, `railwise-win32-pointer-${hash}.ps1`)
  if (!existsSync(filePath)) {
    const tmpPath = join(dir, `railwise-win32-pointer-${hash}.${process.pid}.${Date.now()}.tmp`)
    // Write UTF-8 with BOM atomically so Windows PowerShell 5.1 always parses UTF-8 reliably.
    writeFileSync(tmpPath, `\uFEFF${script}`, 'utf8')
    try {
      renameSync(tmpPath, filePath)
    } catch {
      try { unlinkSync(tmpPath) } catch { /* ignore */ }
      if (!existsSync(filePath)) {
        writeFileSync(filePath, `\uFEFF${script}`, 'utf8')
      }
    }
  }
  return filePath
}

export type Win32PointerWorkerSpawner = (
  command: string,
  args: string[]
) => ChildProcessWithoutNullStreams

/**
 * Persistent lazily-spawned Windows PowerShell + Win32 `SendInput` pointer worker.
 * Compiles the C# P/Invoke bridge once per runtime lifetime (~300ms cold start, ~0ms thereafter)
 * and executes smooth continuous multi-point strokes on Windows 10/11 (including Win11 WinUI3 Paint).
 */
export class Win32PointerDriver {
  private proc: ChildProcessWithoutNullStreams | null = null
  private readyPromise: Promise<Win32ProbeResult> | null = null
  private pendingResolvers: Array<{
    resolve: (line: string) => void
    reject: (err: Error) => void
  }> = []
  private stderrBuf = ''
  private closed = false

  constructor(
    private readonly options: {
      platform?: NodeJS.Platform
      spawner?: Win32PointerWorkerSpawner
      startupTimeoutMs?: number
    } = {}
  ) {}

  private get platform(): NodeJS.Platform {
    return this.options.platform ?? process.platform
  }

  private defaultSpawn(command: string, args: string[]): ChildProcessWithoutNullStreams {
    return spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
  }

  private ensureWorker(signal?: AbortSignal): Promise<Win32ProbeResult> {
    if (this.platform !== 'win32') {
      return Promise.reject(Object.assign(new Error('Win32PointerDriver is only available on Windows.'), { code: 'win32_pointer_unsupported' }))
    }
    if (this.closed) {
      return Promise.reject(Object.assign(new Error('Win32PointerDriver is closed.'), { code: 'win32_pointer_closed' }))
    }
    if (this.readyPromise && this.proc && !this.proc.killed && this.proc.exitCode === null) {
      return this.readyPromise
    }

    const scriptPath = materializeWin32PointerScript()
    const spawner = this.options.spawner ?? ((cmd, args) => this.defaultSpawn(cmd, args))
    const child = spawner('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath
    ])
    this.proc = child
    this.stderrBuf = ''

    const rl = createInterface({ input: child.stdout })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      const next = this.pendingResolvers.shift()
      if (next) next.resolve(trimmed)
    })
    child.stderr.on('data', (chunk) => {
      this.stderrBuf = `${this.stderrBuf}${chunk.toString('utf8')}`.slice(-2000)
    })

    const failPending = (reason: string) => {
      const err = Object.assign(new Error(reason), { code: 'win32_pointer_worker_exited' })
      while (this.pendingResolvers.length > 0) {
        this.pendingResolvers.shift()?.reject(err)
      }
      if (this.proc === child) {
        this.proc = null
        this.readyPromise = null
      }
    }

    child.on('error', (err) => {
      failPending(`Win32 pointer helper failed to start: ${err.message}`)
    })
    child.on('exit', (code) => {
      const detail = this.stderrBuf.trim()
      failPending(`Win32 pointer helper exited (code=${code ?? 'null'})${detail ? `: ${detail}` : ''}`)
    })

    const startupTimeout = this.options.startupTimeoutMs ?? 15_000
    const ready = this.waitForLine(startupTimeout, signal).then((line) => {
      const parsed = JSON.parse(line) as Win32ProbeResult
      if (!parsed.ready || typeof parsed.inputStructSize !== 'number' || parsed.inputStructSize < 28) {
        throw Object.assign(new Error(`Unexpected Win32 pointer handshake: ${line}`), { code: 'win32_pointer_handshake_failed' })
      }
      return parsed
    })
    ready.catch(() => {
      this.resetWorker()
    })
    this.readyPromise = ready
    return ready
  }

  private waitForLine(timeoutMs: number, signal?: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
        return
      }
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
      }
      const entry = {
        resolve: (line: string) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(line)
        },
        reject: (err: Error) => {
          if (settled) return
          settled = true
          cleanup()
          reject(err)
        }
      }
      const onAbort = () => {
        const idx = this.pendingResolvers.indexOf(entry)
        if (idx >= 0) this.pendingResolvers.splice(idx, 1)
        this.resetWorker()
        entry.reject(signal?.reason instanceof Error ? signal.reason : new Error('Win32 pointer operation aborted'))
      }
      const timer = setTimeout(() => {
        const idx = this.pendingResolvers.indexOf(entry)
        if (idx >= 0) this.pendingResolvers.splice(idx, 1)
        this.resetWorker()
        entry.reject(Object.assign(new Error(`Win32 pointer helper timed out after ${timeoutMs}ms`), { code: 'win32_pointer_timeout' }))
      }, timeoutMs)
      timer.unref?.()
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      this.pendingResolvers.push(entry)
    })
  }

  async probe(signal?: AbortSignal): Promise<Win32ProbeResult> {
    await this.ensureWorker(signal)
    if (!this.proc?.stdin.writable) {
      throw Object.assign(new Error('Win32 pointer helper stdin is not writable.'), { code: 'win32_pointer_unavailable' })
    }
    const linePromise = this.waitForLine(8_000, signal)
    this.proc.stdin.write(`${JSON.stringify({ op: 'probe' })}\n`)
    const line = await linePromise
    return JSON.parse(line) as Win32ProbeResult
  }

  async drawStrokes(
    input: Win32DrawStrokesInput,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<Win32DrawStrokesResult> {
    const payload = flattenWin32StrokesPayload(input)
    if (payload.strokeLengths.length === 0) {
      return {
        ok: false,
        code: 'cua_invalid_path',
        error: '至少需要 1 条包含 2 个以上有效点的笔画。',
        strokesCompleted: 0,
        segmentsCompleted: 0,
        eventsSent: 0
      }
    }
    await this.ensureWorker(options?.signal)
    if (!this.proc?.stdin.writable) {
      throw Object.assign(new Error('Win32 pointer helper stdin is not writable.'), { code: 'win32_pointer_unavailable' })
    }
    const totalSegments = payload.strokeLengths.reduce((acc, len) => acc + Math.max(0, len - 1), 0)
    const timeoutMs = options?.timeoutMs ?? Math.min(120_000, Math.max(30_000, totalSegments * 1_200 + 20_000))
    const linePromise = this.waitForLine(timeoutMs, options?.signal)
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`)
    const line = await linePromise
    const parsed = JSON.parse(line) as Win32DrawStrokesResult & { failStage?: number }
    if (!parsed.ok && !parsed.error) {
      const stageMap: Record<number, string> = {
        1: '移动鼠标到起笔位置',
        2: '按下鼠标按键',
        3: '按住拖动绘制轨迹',
        4: '抬起鼠标按键'
      }
      const stageLabel = parsed.failStage ? stageMap[parsed.failStage] ?? `阶段 ${parsed.failStage}` : '执行过程'
      parsed.code = parsed.code ?? 'win32_sendinput_blocked'
      parsed.error =
        `Win32 SendInput 在「${stageLabel}」返回 0（lastWin32Error=${parsed.lastWin32Error ?? 0}, fgPid=${parsed.foregroundPid ?? 0}, pointPid=${parsed.windowUnderStartPid ?? 0}, inputStructSize=${parsed.inputStructSize ?? 0}）。` +
        '若目标软件以管理员权限运行而 RailWise AI 为普通权限，Windows UIPI 会拦截鼠标注入。'
    }
    return parsed
  }

  resetWorker(): void {
    const child = this.proc
    this.proc = null
    this.readyPromise = null
    if (child && !child.killed) {
      try { child.stdin.end() } catch { /* ignore */ }
      try { child.kill() } catch { /* ignore */ }
    }
  }

  close(): void {
    this.closed = true
    this.resetWorker()
  }
}
