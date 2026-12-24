import { execFile } from 'node:child_process'
import os from 'node:os'
import { log } from './log'
import type { MemoryOptimizeResult } from '../../src/shared/types'

/**
 * 通过 Windows EmptyWorkingSet 压缩后台进程的工作集，释放物理内存。
 * 不处理关键系统进程与正在运行的 Java 游戏进程，避免影响稳定性。
 */
const SCRIPT = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class HzlMem {
  [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr hProcess);
}
'@
$skip = @('System','Idle','Registry','Memory Compression','csrss','wininit','winlogon','services','lsass','smss','dwm','fontdrvhost','MsMpEng','java','javaw','powershell','pwsh','HyperZoLauncher','electron')
$count = 0
foreach ($p in Get-Process) {
  try {
    if ($skip -contains $p.ProcessName) { continue }
    if ($p.Id -eq $PID) { continue }
    if ([HzlMem]::EmptyWorkingSet($p.Handle)) { $count++ }
  } catch {
  } finally {
    try { $p.Dispose() } catch {}
  }
}
Write-Output $count
`.trim()

export function optimizeMemory(): Promise<MemoryOptimizeResult> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, message: '内存优化仅支持 Windows 系统', freedMB: 0 })
      return
    }
    const before = os.freemem()
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { timeout: 30000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        const count = parseInt(String(stdout || '').trim(), 10) || 0
        const after = os.freemem()
        const freed = Math.max(0, Math.round((after - before) / (1024 * 1024)))
        if (err && count === 0) {
          log('warn', `内存优化失败：${err.message}`)
          resolve({
            ok: false,
            message: '内存优化未生效，可能被系统或安全软件拦截',
            freedMB: 0,
          })
          return
        }
        const detail = `已整理 ${count} 个进程${
          freed > 0 ? `，释放约 ${freed} MB` : ''
        }，当前可用 ${Math.round(after / (1024 * 1024))} MB`
        log('info', `内存优化：${detail}`)
        resolve({ ok: true, message: detail, freedMB: freed })
      },
    )
  })
}
