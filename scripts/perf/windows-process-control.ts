import { spawnSync, type ChildProcess } from 'node:child_process'

export type MinimizeResult = {
  ok: boolean
  hwnd: number
  wasIconicBefore: boolean
  isIconicAfter: boolean
  error?: string
}

export type LeftoverProcess = {
  pid: number
  ppid: number
  name: string
  cmd: string
}

export type TerminateTreeResult = {
  gracefulExit: boolean
  forcedTaskkill: boolean
  leftoverPids: number[]
  leftoverProcesses: LeftoverProcess[]
}

/**
 * Minimize the top-level visible window belonging to `rootPid` via Win32
 * User32::ShowWindowAsync(hwnd, SW_MINIMIZE=6) and verify via IsIconic(hwnd).
 */
export function minimizeWindowForPid(rootPid: number, timeoutMs = 10_000): MinimizeResult {
  if (process.platform !== 'win32' || !Number.isSafeInteger(rootPid) || rootPid <= 0) {
    return { ok: false, hwnd: 0, wasIconicBefore: false, isIconicAfter: false, error: 'unsupported platform or invalid pid' }
  }
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class CloudspireWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  public static IntPtr FindMainWindow(uint targetPid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hWnd, lParam) => {
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if (pid == targetPid && IsWindowVisible(hWnd)) {
        found = hWnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$targetPid = [uint32]${rootPid}
$deadline = (Get-Date).AddMilliseconds(${Math.max(1000, timeoutMs)})
$hwnd = [IntPtr]::Zero
while ((Get-Date) -lt $deadline) {
  $hwnd = [CloudspireWin32]::FindMainWindow($targetPid)
  if ($hwnd -ne [IntPtr]::Zero) { break }
  Start-Sleep -Milliseconds 100
}
if ($hwnd -eq [IntPtr]::Zero) {
  @{ ok = $false; hwnd = 0; wasIconicBefore = $false; isIconicAfter = $false; error = 'no visible window found for pid' } | ConvertTo-Json -Compress
  exit 0
}
$before = [CloudspireWin32]::IsIconic($hwnd)
[void][CloudspireWin32]::ShowWindowAsync($hwnd, 6)
$after = $false
while ((Get-Date) -lt $deadline) {
  $after = [CloudspireWin32]::IsIconic($hwnd)
  if ($after) { break }
  Start-Sleep -Milliseconds 100
}
@{ ok = [bool]$after; hwnd = $hwnd.ToInt64(); wasIconicBefore = [bool]$before; isIconicAfter = [bool]$after } | ConvertTo-Json -Compress
`
  const res = spawnSync('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: Math.max(15_000, timeoutMs + 5_000),
  })
  const line = res.stdout?.split(/\r?\n/).find(l => l.trim().startsWith('{'))
  if (!line) {
    return {
      ok: false,
      hwnd: 0,
      wasIconicBefore: false,
      isIconicAfter: false,
      error: res.stderr?.trim() || `powershell exited ${res.status}`,
    }
  }
  try {
    return JSON.parse(line) as MinimizeResult
  } catch (error) {
    return { ok: false, hwnd: 0, wasIconicBefore: false, isIconicAfter: false, error: String(error) }
  }
}

/**
 * Verify whether a Win32 window handle is currently minimized (iconic).
 */
export function checkWindowIconic(hwnd: number): boolean {
  if (process.platform !== 'win32' || !Number.isSafeInteger(hwnd) || hwnd <= 0) return false
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class CloudspireWin32Check {
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
"@
[CloudspireWin32Check]::IsIconic([IntPtr]${hwnd})
`
  const res = spawnSync('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  return res.stdout?.trim().toLowerCase() === 'true'
}

/**
 * Find any running processes associated with an isolated benchmark run
 * (matching `userDataDir` in command line, or exact executable path + profile).
 */
export function findProcessesByProfile(exePath: string, userDataDir: string): LeftoverProcess[] {
  if (process.platform !== 'win32') return []
  const needle = userDataDir.toLowerCase()
  const exeNeedle = exePath.toLowerCase()
  const script = `
$needle = ${JSON.stringify(needle)}
$exe = ${JSON.stringify(exeNeedle)}
$rows = @(Get-CimInstance Win32_Process | Where-Object {
  $cmd = if ($_.CommandLine) { $_.CommandLine.ToLowerInvariant() } else { '' }
  $path = if ($_.ExecutablePath) { $_.ExecutablePath.ToLowerInvariant() } else { '' }
  ($needle -and $cmd.Contains($needle)) -or ($exe -and $path -eq $exe -and ($cmd.Contains($needle) -or $cmd.Contains('--type=')))
} | ForEach-Object {
  [pscustomobject]@{
    pid = [int]$_.ProcessId
    ppid = [int]$_.ParentProcessId
    name = [string]$_.Name
    cmd = [string]($_.CommandLine ?? '')
  }
})
ConvertTo-Json -InputObject $rows -Compress
`
  const res = spawnSync('powershell', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 15_000,
  })
  const raw = res.stdout?.trim()
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as LeftoverProcess | LeftoverProcess[]
    const list = Array.isArray(parsed) ? parsed : [parsed]
    return list.filter(p => Number.isSafeInteger(p.pid) && p.pid > 0 && p.pid !== process.pid)
  } catch {
    return []
  }
}

async function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true
  return new Promise<boolean>((resolveExit) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit)
      resolveExit(false)
    }, timeoutMs)
    const onExit = () => {
      clearTimeout(timer)
      resolveExit(true)
    }
    child.once('exit', onExit)
  })
}

/**
 * Cleanly terminate an Electron/Chromium app tree without leaving orphan GPU
 * processes:
 *   1. Try graceful close (CDP Browser.close) and wait up to `gracefulTimeoutMs`.
 *   2. If still running, run `taskkill /PID <pid> /T /F` BEFORE `child.kill()`
 *      so Windows traverses the full live parent->child tree (including GPU &
 *      renderer subprocesses).
 *   3. After exit, scan for any remaining processes tied to `userDataDir` /
 *      `exePath`, record them as leftovers, and force-kill them so they never
 *      contaminate subsequent runs.
 */
export async function terminateAppProcessTree(options: {
  child: ChildProcess
  gracefulClose?: () => Promise<void>
  exePath: string
  userDataDir: string
  gracefulTimeoutMs?: number
}): Promise<TerminateTreeResult> {
  const { child, gracefulClose, exePath, userDataDir, gracefulTimeoutMs = 5_000 } = options
  let gracefulExit = false
  let forcedTaskkill = false

  if (child.exitCode === null && child.signalCode === null && gracefulClose) {
    try {
      await Promise.race([
        gracefulClose(),
        new Promise<void>(resolve => setTimeout(resolve, 2000)),
      ])
    } catch {
      // Ignore CDP shutdown errors if window closed mid-call.
    }
    gracefulExit = await waitForChildExit(child, gracefulTimeoutMs)
  } else if (child.exitCode !== null || child.signalCode !== null) {
    gracefulExit = true
  }

  if (!gracefulExit) {
    forcedTaskkill = true
    if (child.pid && process.platform === 'win32') {
      // IMPORTANT: Run taskkill /T /F BEFORE child.kill() so Windows can walk
      // the parent's child-process tree (including GPU/renderer/sidecar).
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000 })
    }
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    } catch {
      // Already exited.
    }
    await waitForChildExit(child, 3_000)
  }

  await new Promise(resolve => setTimeout(resolve, 600))
  const leftoverProcesses = findProcessesByProfile(exePath, userDataDir)
  const leftoverPids = leftoverProcesses.map(p => p.pid)
  if (leftoverPids.length > 0 && process.platform === 'win32') {
    for (const pid of leftoverPids) {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000 })
    }
    await new Promise(resolve => setTimeout(resolve, 400))
  }

  return { gracefulExit, forcedTaskkill, leftoverPids, leftoverProcesses }
}
