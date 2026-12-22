import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { app } from 'electron'
import { ensureDir } from './paths'
import { downloadFile } from './download'
import { log } from './log'
import type { DownloadProgress, LauncherUpdate } from '../../src/shared/types'

/** 启动器更新：通过 GitHub Releases 检查并安装便携版更新 */

const UA = 'HyperZoLauncher-Updater (Minecraft Launcher)'

interface GithubAsset {
  name?: string
  browser_download_url?: string
  size?: number
}

interface GithubRelease {
  tag_name?: string
  name?: string
  body?: string
  html_url?: string
  published_at?: string
  assets?: GithubAsset[]
}

/** 版本号分段，缺失段按 0 处理：1.0.10 > 1.0.9 */
function versionParts(v: string): number[] {
  return v
    .replace(/^v/i, '')
    .trim()
    .split(/[.\-+_ ]/)
    .map((s) => parseInt(s, 10))
    .map((n) => (Number.isFinite(n) ? n : 0))
}

/** a 大于 b 返回正数，相等返回 0 */
export function compareVersion(a: string, b: string): number {
  const pa = versionParts(a)
  const pb = versionParts(b)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d
  }
  return 0
}

/** owner/repo：兼容直接粘贴 GitHub 仓库地址 */
function normalizeRepo(repo?: string): string {
  return (repo || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
}

/** 从发布附件里挑选便携版安装包 */
function pickAsset(assets: GithubAsset[]): GithubAsset | undefined {
  const exe = assets.filter((a) => /\.exe$/i.test(a.name || '') && a.browser_download_url)
  return (
    exe.find((a) => /portable/i.test(a.name || '')) ||
    exe.find((a) => /hyperzo/i.test(a.name || '')) ||
    exe[0]
  )
}

export interface UpdateCheckResult {
  ok: boolean
  message: string
  /** 有可用新版本时返回 */
  update?: LauncherUpdate
}

/** 检查 GitHub Releases 是否有新版本 */
export async function checkLauncherUpdate(repoInput?: string): Promise<UpdateCheckResult> {
  const repo = normalizeRepo(repoInput)
  const current = app.getVersion()
  if (!repo) return { ok: false, message: '请先在设置中填写更新仓库（格式 owner/repo）' }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    return { ok: false, message: '更新仓库格式不正确，应形如 owner/repo' }
  }

  let res: Response
  try {
    res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
    })
  } catch (err) {
    log('warn', `检查启动器更新失败：${(err as Error).message}`)
    return { ok: false, message: `无法连接 GitHub：${(err as Error).message}` }
  }
  if (res.status === 404) {
    return { ok: false, message: `仓库 ${repo} 还没有已发布的 Release` }
  }
  if (!res.ok) {
    return { ok: false, message: `检查更新失败：HTTP ${res.status}` }
  }

  const data = (await res.json()) as GithubRelease
  const version = String(data.tag_name || data.name || '')
    .replace(/^v/i, '')
    .trim()
  if (!version) return { ok: false, message: '发布信息中没有可识别的版本号' }
  if (compareVersion(version, current) <= 0) {
    return { ok: true, message: `当前已是最新版本 ${current}` }
  }

  const asset = pickAsset(data.assets || [])
  const update: LauncherUpdate = {
    version,
    current,
    name: data.name || version,
    notes: data.body || '',
    htmlUrl: data.html_url || `https://github.com/${repo}/releases`,
    assetUrl: asset?.browser_download_url,
    assetName: asset?.name,
    publishedAt: data.published_at || '',
  }
  log('info', `发现启动器新版本 ${version}（当前 ${current}）`)
  return { ok: true, message: `发现新版本 ${version}`, update }
}

/** 下载更新包到临时目录，返回本地路径 */
export async function downloadUpdate(
  assetUrl: string,
  assetName: string | undefined,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<string> {
  if (!/^https?:\/\//i.test(assetUrl)) throw new Error('更新包下载地址无效')
  const dir = ensureDir(path.join(app.getPath('temp'), 'hyperzo-update'))
  const safeName = (assetName || 'HyperZoLauncher-update.exe').replace(/[\\/:*?"<>|]/g, '_')
  const dest = path.join(dir, safeName)
  if (fs.existsSync(dest)) fs.rmSync(dest, { force: true })
  await downloadFile(
    assetUrl,
    dest,
    3,
    600000,
    undefined,
    (done, total, speed) =>
      onProgress({
        stage: 'update',
        message: '正在下载启动器更新…',
        current: 0,
        total: 1,
        file: safeName,
        bytesDone: done,
        bytesTotal: total,
        speed,
      }),
    signal,
  )
  onProgress({ stage: 'update', message: '更新包下载完成', current: 1, total: 1, file: safeName })
  return dest
}

/** PowerShell 单引号字符串转义 */
function psQuote(p: string): string {
  return `'${p.replace(/'/g, "''")}'`
}

/**
 * 便携版更新：当前 exe 无法自我覆盖，因此启动一个等待进程退出的脚本，
 * 由脚本替换文件并重新启动启动器，随后启动器退出。
 */
export function applyPortableUpdate(newExe: string): void {
  if (process.platform !== 'win32') throw new Error('自动更新目前仅支持 Windows 便携版')
  if (!app.isPackaged) throw new Error('开发模式下不支持自动更新，请直接使用新版本源码')
  if (!fs.existsSync(newExe)) throw new Error('更新包不存在，请重新下载')
  // 便携版运行时 execPath 位于临时解压目录，真实文件由 PORTABLE_EXECUTABLE_FILE 提供
  const target = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
  if (!fs.existsSync(target)) throw new Error('找不到当前启动器文件，无法自动替换')

  const pid = process.pid
  const script = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `$targetPid = ${pid}`,
    `for ($i = 0; $i -lt 240; $i++) {`,
    `  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }`,
    `  Start-Sleep -Milliseconds 500`,
    `}`,
    `Start-Sleep -Milliseconds 400`,
    `Copy-Item -LiteralPath ${psQuote(newExe)} -Destination ${psQuote(target)} -Force`,
    `Start-Process -FilePath ${psQuote(target)}`,
    `Remove-Item -LiteralPath $PSCommandPath -Force`,
  ].join('\r\n')

  const scriptPath = path.join(app.getPath('temp'), 'hyperzo-update.ps1')
  // PowerShell 5 需要 BOM 才能正确识别 UTF-8 中文路径
  fs.writeFileSync(scriptPath, '\ufeff' + script, 'utf8')
  log('info', `启动更新脚本替换启动器：${target}`)
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
    { detached: true, stdio: 'ignore', windowsHide: true },
  )
  child.unref()
}
