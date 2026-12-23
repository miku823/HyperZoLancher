import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { app } from 'electron'
import { ensureDir, launcherRootDir } from './paths'
import { downloadFile } from './download'
import { netFetch } from './http'
import { log } from './log'
import { LAUNCHER_UPDATE_REPO } from '../../src/shared/defaults'
import type { DownloadProgress, LauncherUpdate } from '../../src/shared/types'

/** 启动器更新：通过 GitHub Releases 检查并安装便携版更新 */

const UA = 'HyperZoLauncher-Updater (Minecraft Launcher)'
/** 国内网络直连 GitHub 失败时使用的镜像，仍保留 HTTPS 证书校验 */
const GITHUB_MIRROR = 'https://gh-proxy.com/'
/** 上次检查更新时成功的通道，下载更新包时优先复用 */
let preferredGithubMirror = ''

/**
 * 更新包与更新脚本的默认存放目录：启动器所在目录下的 update。
 * 该目录不可写时退回系统临时目录，保证受保护安装位置也能更新。
 */
function updateDir(): string {
  try {
    return ensureDir(path.join(launcherRootDir(), 'update'))
  } catch {
    return ensureDir(path.join(app.getPath('temp'), 'hyperzo-update'))
  }
}

/** 直连优先；直连失败后自动尝试镜像。已成功过镜像时优先使用镜像 */function githubRequestUrls(url: string): string[] {
  if (!/^https:\/\/(?:api\.)?github\.com\//i.test(url)) return [url]
  const mirrorUrl = `${GITHUB_MIRROR}${url}`
  return preferredGithubMirror ? [mirrorUrl, url] : [url, mirrorUrl]
}

/** 请求 GitHub JSON，并限制连接与读取总耗时，避免直连失败时长期卡住 */
async function fetchGithubJson<T>(url: string, timeoutMs: number): Promise<{ status: number; data: T }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await netFetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
      signal: controller.signal,
    })
    if (!res.ok) return { status: res.status, data: null as T }
    return { status: res.status, data: (await res.json()) as T }
  } finally {
    clearTimeout(timer)
  }
}

function errorText(err: unknown): string {
  const error = err as Error & { cause?: { code?: string } }
  if (error.name === 'AbortError') return '连接超时'
  return error.cause?.code || error.message || '未知网络错误'
}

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

/** 检查内置 GitHub 仓库的 Releases 是否有新版本 */
export async function checkLauncherUpdate(): Promise<UpdateCheckResult> {
  const repo = LAUNCHER_UPDATE_REPO
  const current = app.getVersion()

  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`
  const requestUrls = githubRequestUrls(apiUrl)
  let data: GithubRelease | null = null
  let lastError = ''
  for (let i = 0; i < requestUrls.length; i++) {
    const requestUrl = requestUrls[i]
    try {
      const result = await fetchGithubJson<GithubRelease>(requestUrl, i === 0 ? 12000 : 30000)
      if (result.status === 404) {
        return { ok: false, message: `仓库 ${repo} 还没有已发布的 Release` }
      }
      if (result.status !== 200) {
        lastError = `HTTP ${result.status}`
        continue
      }
      data = result.data
      preferredGithubMirror = requestUrl === apiUrl ? '' : GITHUB_MIRROR
      break
    } catch (err) {
      lastError = errorText(err)
      log('warn', `GitHub 更新检查通道失败（${requestUrl}）：${lastError}`)
    }
  }
  if (!data) {
    return {
      ok: false,
      message: `无法连接 GitHub（已尝试直连和镜像加速）：${lastError || '未知错误'}`,
    }
  }
  const rawVersion = String(data.tag_name || data.name || '').trim()
  // 兼容 1.0.9、v1.0.9、HyperZoLancher-v1.0.9 等 Release 标签
  const version = rawVersion.match(/\d+(?:\.\d+)+/)?.[0] || rawVersion.replace(/^v/i, '')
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

/** 校验下载结果确实是完整的 Windows 可执行文件，避免用损坏或半截文件替换启动器 */
function isValidPortableExe(file: string): boolean {
  try {
    if (fs.statSync(file).size < 1024 * 1024) return false
    const fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(2)
    fs.readSync(fd, head, 0, 2, 0)
    fs.closeSync(fd)
    return head.toString('latin1') === 'MZ'
  } catch {
    return false
  }
}

/** 下载更新包到启动器目录下的 update 文件夹，返回本地路径 */
export async function downloadUpdate(
  assetUrl: string,
  assetName: string | undefined,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<string> {
  if (!/^https?:\/\//i.test(assetUrl)) throw new Error('更新包下载地址无效')
  const dir = updateDir()
  const safeName = (assetName || 'HyperZoLauncher-update.exe').replace(/[\\/:*?"<>|]/g, '_')
  const dest = path.join(dir, safeName)
  const requestUrls = githubRequestUrls(assetUrl)
  let lastError = ''
  for (const requestUrl of requestUrls) {
    const usingMirror = requestUrl !== assetUrl
    try {
      if (fs.existsSync(dest)) fs.rmSync(dest, { force: true })
      await downloadFile(
        requestUrl,
        dest,
        2,
        600000,
        undefined,
        (done, total, speed) =>
          onProgress({
            stage: 'update',
            message: usingMirror ? '正在通过镜像下载启动器更新…' : '正在下载启动器更新…',
            current: 0,
            total: 1,
            file: safeName,
            bytesDone: done,
            bytesTotal: total,
            speed,
          }),
        signal,
      )
      preferredGithubMirror = usingMirror ? GITHUB_MIRROR : ''
      if (!isValidPortableExe(dest)) throw new Error('更新包不是完整的 Windows 程序')
      onProgress({ stage: 'update', message: '更新包下载完成', current: 1, total: 1, file: safeName })
      return dest
    } catch (err) {
      if (signal?.aborted) throw err
      lastError = errorText(err)
      log('warn', `更新包下载通道失败（${requestUrl}）：${lastError}`)
    }
  }
  try {
    fs.rmSync(dest, { force: true })
  } catch {
    /* 清理失败不影响错误提示 */
  }
  throw new Error(`更新包下载失败（已尝试直连和镜像加速）：${lastError || '未知错误'}`)
}

/** PowerShell 单引号字符串转义 */
function psQuote(p: string): string {
  return `'${p.replace(/'/g, "''")}'`
}

/**
 * 便携版更新：当前 exe 无法自我覆盖，因此启动一个等待进程退出的脚本，
 * 由脚本替换文件并重新启动启动器，随后启动器退出。
 * 便携版外壳要等启动器退出并清理临时目录后才释放 exe，因此替换会等待外壳退出并反复重试。
 */
export function applyPortableUpdate(newExe: string): void {
  if (process.platform !== 'win32') throw new Error('自动更新目前仅支持 Windows 便携版')
  if (!app.isPackaged) throw new Error('开发模式下不支持自动更新，请直接使用新版本源码')
  if (!fs.existsSync(newExe)) throw new Error('更新包不存在，请重新下载')
  // 便携版运行时 execPath 位于临时解压目录，真实文件由 PORTABLE_EXECUTABLE_FILE 提供
  const target = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
  if (!fs.existsSync(target)) throw new Error('找不到当前启动器文件，无法自动替换')

  const scriptPath = path.join(updateDir(), 'hyperzo-update.ps1')
  const logPath = path.join(updateDir(), 'update.log')
  const newSize = fs.statSync(newExe).size
  const pid = process.pid
  // 便携版外壳进程在启动器退出后仍占用 exe
  const shellPid = process.ppid
  const script = [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `$target = ${psQuote(target)}`,
    `$newExe = ${psQuote(newExe)}`,
    `$logPath = ${psQuote(logPath)}`,
    `function Write-UpdateLog([string]$text) {`,
    `  try { Add-Content -LiteralPath $logPath -Value ("{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $text) -Encoding UTF8 } catch {}`,
    `}`,
    `$targetPid = ${pid}`,
    `$shellPid = ${shellPid}`,
    `$waitShell = $false`,
    `Write-UpdateLog ("准备用新版本替换：" + $target)`,
    `for ($i = 0; $i -lt 240; $i++) {`,
    `  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }`,
    `  Start-Sleep -Milliseconds 500`,
    `}`,
    `if ($shellPid -gt 0 -and $shellPid -ne $targetPid) {`,
    `  $shellPath = (Get-Process -Id $shellPid -ErrorAction SilentlyContinue).Path`,
    `  if ($shellPath -and ($shellPath -eq $target)) { $waitShell = $true }`,
    `}`,
    `if ($waitShell) {`,
    `  for ($i = 0; $i -lt 120; $i++) {`,
    `    if (-not (Get-Process -Id $shellPid -ErrorAction SilentlyContinue)) { break }`,
    `    Start-Sleep -Milliseconds 500`,
    `  }`,
    `}`,
    `$replaced = $false`,
    `$backup = "${target}.old"`,
    `for ($i = 0; $i -lt 120; $i++) {`,
    `  if (-not (Test-Path -LiteralPath $newExe)) { break }`,
    `  try {`,
    `    Copy-Item -LiteralPath $newExe -Destination $target -Force -ErrorAction Stop`,
    `    if ((Get-Item -LiteralPath $target).Length -eq ${newSize}) { $replaced = $true; break }`,
    `  } catch {}`,
    `  try {`,
    `    Move-Item -LiteralPath $target -Destination $backup -Force -ErrorAction Stop`,
    `    Copy-Item -LiteralPath $newExe -Destination $target -Force -ErrorAction Stop`,
    `    if ((Get-Item -LiteralPath $target).Length -eq ${newSize}) { $replaced = $true; break }`,
    `  } catch {}`,
    `  if ((Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $target)) {`,
    `    Move-Item -LiteralPath $backup -Destination $target -Force`,
    `  }`,
    `  Start-Sleep -Milliseconds 500`,
    `}`,
    `if ((Test-Path -LiteralPath $backup) -and -not (Test-Path -LiteralPath $target)) {`,
    `  Move-Item -LiteralPath $backup -Destination $target -Force`,
    `}`,
    `if ($replaced) {`,
    `  Remove-Item -LiteralPath $newExe -Force`,
    `  Remove-Item -LiteralPath $backup -Force`,
    `  Write-UpdateLog '已用新版本替换旧版启动器'`,
    `} else {`,
    `  Write-UpdateLog '自动替换失败：文件被占用或目录无写入权限，新版本保留在 update 目录'`,
    `}`,
    `Start-Process -FilePath $target`,
    `Remove-Item -LiteralPath $PSCommandPath -Force`,
  ].join('\r\n')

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
