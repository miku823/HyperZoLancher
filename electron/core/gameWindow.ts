import { spawn } from 'node:child_process'

export interface WatchGameWindowOptions {
  /** 最长等待时间，默认 240 秒 */
  timeoutMs?: number
  /** 每秒检查一次游戏进程是否仍存活 */
  isAlive?: () => boolean
  /** 检测到 Minecraft 窗口 */
  onFound: (title: string) => void
  /** 超时仍未检测到窗口 */
  onTimeout: () => void
  /** 在检测到窗口之前游戏进程已退出 */
  onExit?: () => void
}

/**
 * 通过 PowerShell 轮询 Windows 窗口标题，检测 Minecraft 游戏窗口是否出现。
 * 返回停止函数，可在启动器退出或重新启动游戏时调用。
 */
export function watchGameWindow(opts: WatchGameWindowOptions): () => void {
  if (process.platform !== 'win32') {
    opts.onTimeout()
    return () => {}
  }

  const timeoutSec = Math.max(10, Math.ceil((opts.timeoutMs ?? 240000) / 1000))
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$deadline = (Get-Date).AddSeconds(${timeoutSec})
while ((Get-Date) -lt $deadline) {
  $p = Get-Process -Name javaw,java -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match 'Minecraft' } |
    Select-Object -First 1
  if ($p) { Write-Output $p.MainWindowTitle; exit 0 }
  Start-Sleep -Milliseconds 600
}
exit 1
`.trim()

  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
  )

  let finished = false
  let output = ''

  const cleanup = () => {
    clearInterval(processPoll)
    if (!child.killed) {
      try {
        child.kill()
      } catch {
        /* 进程可能已退出 */
      }
    }
  }

  const processPoll = setInterval(() => {
    if (finished || !opts.isAlive) return
    if (!opts.isAlive()) {
      finished = true
      cleanup()
      opts.onExit?.()
    }
  }, 1000)

  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf-8')
  })

  child.on('error', () => {
    if (finished) return
    finished = true
    cleanup()
    opts.onTimeout()
  })

  child.on('exit', (code) => {
    if (finished) return
    finished = true
    cleanup()
    if (code === 0) opts.onFound(output.trim() || 'Minecraft')
    else opts.onTimeout()
  })

  return () => {
    if (finished) return
    finished = true
    cleanup()
  }
}
