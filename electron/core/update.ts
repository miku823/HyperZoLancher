import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { app } from 'electron'
import { ensureDir, launcherRootDir } from './paths'
import { downloadFile } from './download'
import { netFetch } from './http'
import { loadConfig } from './config'
import { log } from './log'
import { LAUNCHER_UPDATE_REPO } from '../../src/shared/defaults'
import type {
  DownloadProgress,
  LauncherUpdate,
  LauncherUpdateStatus,
  PendingLauncherUpdate,
} from '../../src/shared/types'

/**
 * 启动器更新：通过 GitHub Releases 检查版本，校验 SHA256 后替换当前 exe。
 * 便携版运行时外层 exe 无法改名，改为退出后由脚本完成替换；
 * 其他情况下先重命名旧文件备份，复制失败立即还原。
 * 更新成功后保留备份，可在设置页回滚到上一版本。
 */

const UA = 'HyperZoLauncher-Updater (Minecraft Launcher)'
/** 国内网络直连 GitHub 失败时使用内置镜像，仍保留 HTTPS 证书校验 */
const DEFAULT_GITHUB_MIRROR = 'https://gh-proxy.com/'
/** 上次检查更新时成功的通道，下载更新包时优先复用 */
let preferredGithubMirror = ''

/**
 * 更新包、更新记录与更新日志的存放目录：启动器所在目录下的 update。
 * 该目录不可写时退回系统临时目录，保证受保护安装位置也能更新。
 */
export function updateDir(): string {
  try {
    return ensureDir(path.join(launcherRootDir(), 'update'))
  } catch {
    return ensureDir(path.join(app.getPath('temp'), 'hyperzo-update'))
  }
}

function pendingFile(): string {
  return path.join(updateDir(), 'pending.json')
}

function stateFile(): string {
  return path.join(updateDir(), 'state.json')
}

function updateLogFile(): string {
  return path.join(updateDir(), 'update.log')
}

/** 写入更新过程日志，替换在退出时进行，出问题时这里是唯一线索 */
function writeUpdateLog(text: string) {
  try {
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false })
    fs.appendFileSync(updateLogFile(), `[${stamp}] ${text}\n`, 'utf8')
  } catch {
    /* 日志写入失败不影响更新流程 */
  }
}

/** 用户配置的加速前缀，未填写时用内置镜像 */
function mirrorPrefix(): string {
  const raw = String(loadConfig().updateMirror || '').trim()
  if (/^https?:\/\/\S+$/i.test(raw)) return raw.endsWith('/') ? raw : `${raw}/`
  return DEFAULT_GITHUB_MIRROR
}

/** 直连优先；直连失败后自动尝试镜像。已成功过镜像时优先使用镜像 */
function githubRequestUrls(url: string): string[] {
  if (!/^https:\/\/(?:api\.)?github\.com\//i.test(url)) return [url]
  const mirrorUrl = `${mirrorPrefix()}${url}`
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
  /** GitHub 为上传的附件提供的校验值，格式为 sha256:xxxx */
  digest?: string
}

interface GithubRelease {
  tag_name?: string
  name?: string
  body?: string
  html_url?: string
  published_at?: string
  prerelease?: boolean
  draft?: boolean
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

/** 从 Release 标签或标题里取出可比较的版本号 */
function releaseVersion(rel: GithubRelease): string {
  const raw = String(rel.tag_name || rel.name || '').trim()
  return raw.match(/\d+(?:\.\d+)+/)?.[0] || raw.replace(/^v/i, '')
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

function updateChannel(): 'stable' | 'beta' {
  return loadConfig().updateChannel === 'beta' ? 'beta' : 'stable'
}

/** 解析附件 digest 字段里的 SHA256；未提供时返回空字符串 */
function assetSha256(asset: GithubAsset | undefined): string {
  const m = String(asset?.digest || '').match(/sha256:([0-9a-f]{64})/i)
  return m ? m[1].toLowerCase() : ''
}

/** 请求发布列表；列表接口失败时用 latest 兜底，保证稳定通道仍能检查 */
async function fetchReleases(repo: string): Promise<{ list: GithubRelease[]; error: string }> {
  const listUrl = `https://api.github.com/repos/${repo}/releases?per_page=30`
  let lastError = ''
  const urls = githubRequestUrls(listUrl)
  for (let j = 0; j < urls.length; j++) {
    try {
      const result = await fetchGithubJson<GithubRelease[]>(urls[j], j === 0 ? 12000 : 30000)
      if (result.status === 404) return { list: [], error: `仓库 ${repo} 还没有已发布的 Release` }
      if (result.status !== 200) {
        lastError = `HTTP ${result.status}`
        continue
      }
      preferredGithubMirror = urls[j] === listUrl ? '' : mirrorPrefix()
      return { list: Array.isArray(result.data) ? result.data : [], error: '' }
    } catch (err) {
      lastError = errorText(err)
      log('warn', `GitHub 发布列表请求失败（${urls[j]}）：${lastError}`)
    }
  }

  // 列表接口失败时退回 latest，至少能检查稳定通道的最新版本
  const latestUrl = `https://api.github.com/repos/${repo}/releases/latest`
  const latestUrls = githubRequestUrls(latestUrl)
  for (let j = 0; j < latestUrls.length; j++) {
    try {
      const result = await fetchGithubJson<GithubRelease>(latestUrls[j], j === 0 ? 12000 : 30000)
      if (result.status === 404) {
        return { list: [], error: `仓库 ${repo} 还没有正式发布的版本` }
      }
      if (result.status !== 200) {
        lastError = `HTTP ${result.status}`
        continue
      }
      preferredGithubMirror = latestUrls[j] === latestUrl ? '' : mirrorPrefix()
      return { list: result.data ? [result.data] : [], error: '' }
    } catch (err) {
      lastError = errorText(err)
      log('warn', `GitHub 最新版本请求失败（${latestUrls[j]}）：${lastError}`)
    }
  }
  return { list: [], error: lastError }
}

/** 汇总当前版本之后的所有发布说明，方便一次看清跨版本改动 */
function aggregatedNotes(
  releases: GithubRelease[],
  current: string,
  channel: 'stable' | 'beta',
): { notes: string; count: number } {
  const newer = releases
    .filter((r) => !r.draft)
    // 稳定通道不把预发布版本的说明混入更新日志
    .filter((r) => channel === 'beta' || !r.prerelease)
    .map((r) => ({ rel: r, version: releaseVersion(r) }))
    .filter((r) => r.version && compareVersion(r.version, current) > 0)
    .sort((a, b) => compareVersion(a.version, b.version))
  if (!newer.length) return { notes: '', count: 0 }
  const blocks = newer.map(({ rel, version }) => {
    const body = String(rel.body || '').trim()
    return `## v${version}\n${body || '（该版本没有填写更新说明）'}`
  })
  const notes = blocks.join('\n\n')
  return { notes: notes.length > 8000 ? `${notes.slice(0, 8000)}\n…` : notes, count: newer.length }
}

function releaseHtmlUrl(rel: GithubRelease | undefined): string {
  return rel?.html_url || `https://github.com/${LAUNCHER_UPDATE_REPO}/releases`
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
  const channel = updateChannel()

  const { list, error } = await fetchReleases(repo)
  if (!list.length) {
    return { ok: false, message: error || `仓库 ${repo} 还没有可用的发布` }
  }

  const candidates = list
    .filter((r) => !r.draft)
    .filter((r) => channel === 'beta' || !r.prerelease)
    .map((rel) => ({ rel, version: releaseVersion(rel) }))
    .filter((r) => r.version)
  if (!candidates.length) {
    return {
      ok: false,
      message:
        channel === 'beta'
          ? '仓库还没有已发布的版本'
          : '稳定通道还没有正式版本，可切换到测试通道查看预发布版本',
    }
  }
  const latest = candidates.reduce((a, b) => (compareVersion(b.version, a.version) > 0 ? b : a))
  if (compareVersion(latest.version, current) <= 0) {
    return {
      ok: true,
      message: `当前已是最新版本 ${current}${channel === 'beta' ? '（测试通道）' : ''}`,
    }
  }

  const asset = pickAsset(latest.rel.assets || [])
  const { notes, count } = aggregatedNotes(list, current, channel)
  const skippedVersion = loadConfig().skippedLauncherVersion
  const update: LauncherUpdate = {
    version: latest.version,
    current,
    name: latest.rel.name || latest.version,
    notes: notes || latest.rel.body || '',
    htmlUrl: releaseHtmlUrl(latest.rel),
    assetUrl: asset?.browser_download_url,
    assetName: asset?.name,
    publishedAt: latest.rel.published_at || '',
    prerelease: !!latest.rel.prerelease,
    sha256: assetSha256(asset),
    assetSize: asset?.size,
    skipped: skippedVersion === latest.version,
    releaseCount: count,
  }
  log(
    'info',
    `发现启动器新版本 ${latest.version}（当前 ${current}，${channel === 'beta' ? '测试' : '稳定'}通道，汇总 ${count} 条发布）`,
  )
  return { ok: true, message: `发现新版本 ${latest.version}`, update }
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

/** 分块计算文件 SHA256，避免把上百 MB 的更新包整体读进内存 */
export function sha256File(file: string): string {
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.alloc(1024 * 1024)
  try {
    for (;;) {
      const read = fs.readSync(fd, buf, 0, buf.length, null)
      if (!read) break
      hash.update(buf.subarray(0, read))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

export interface DownloadUpdateResult {
  path: string
  /** 实际计算出的 SHA256 */
  sha256: string
  size: number
}

/** 下载并校验更新包，返回本地路径与校验值 */
export async function downloadUpdate(
  assetUrl: string,
  assetName: string | undefined,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
  expectedSha256?: string,
): Promise<DownloadUpdateResult> {
  if (!/^https?:\/\//i.test(assetUrl)) throw new Error('更新包下载地址无效')
  const dir = updateDir()
  const safeName = (assetName || 'HyperZoLauncher-update.exe').replace(/[\\/:*?"<>|]/g, '_')
  const dest = path.join(dir, safeName)
  const incoming = `${dest}.incoming`
  const requestUrls = githubRequestUrls(assetUrl)
  let lastError = ''
  for (const requestUrl of requestUrls) {
    const usingMirror = requestUrl !== assetUrl
    try {
      if (fs.existsSync(dest)) fs.rmSync(dest, { force: true })
      await downloadFile(
        requestUrl,
        incoming,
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
      preferredGithubMirror = usingMirror ? mirrorPrefix() : ''
      if (!isValidPortableExe(incoming)) throw new Error('更新包不是完整的 Windows 程序')
      // 发布方提供校验值时校验完整性，防止镜像或代理返回被篡改、截断的文件
      const actual = sha256File(incoming)
      if (expectedSha256 && actual !== expectedSha256.toLowerCase()) {
        throw new Error('更新包 SHA256 校验不一致，可能下载不完整或文件被篡改')
      }
      fs.renameSync(incoming, dest)
      onProgress({ stage: 'update', message: '更新包下载完成', current: 1, total: 1, file: safeName })
      writeUpdateLog(
        `更新包下载完成：${dest}（${fs.statSync(dest).size} 字节，SHA256 ${actual.slice(0, 16)}…）`,
      )
      return { path: dest, sha256: actual, size: fs.statSync(dest).size }
    } catch (err) {
      try {
        if (fs.existsSync(incoming)) fs.rmSync(incoming, { force: true })
        if (fs.existsSync(`${incoming}.part`)) fs.rmSync(`${incoming}.part`, { force: true })
      } catch {
        /* 清理失败不影响后续提示 */
      }
      if (signal?.aborted) throw err
      lastError = errorText(err)
      log('warn', `更新包下载通道失败（${requestUrl}）：${lastError}`)
    }
  }
  writeUpdateLog(`更新包下载失败：${lastError || '未知错误'}`)
  throw new Error(`更新包下载失败（已尝试直连和镜像加速）：${lastError || '未知错误'}`)
}

interface PendingRecord extends PendingLauncherUpdate {
  sha256?: string
  notes?: string
}

/** 读取已下载待安装的更新 */
export function readPendingUpdate(): PendingRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(pendingFile(), 'utf8')) as PendingRecord
    if (!raw || !raw.version || !raw.file) return null
    return raw
  } catch {
    return null
  }
}

/** 记录已下载的更新包，退出启动器时安装 */
export function stagePendingUpdate(info: PendingRecord): void {
  const previous = readPendingUpdate()
  try {
    fs.writeFileSync(pendingFile(), JSON.stringify(info, null, 2), 'utf8')
    // 新更新包已就绪时清理上一份，避免 update 目录堆积多个版本
    if (previous?.file && previous.file !== info.file) {
      try {
        fs.rmSync(previous.file, { force: true })
      } catch {
        /* 旧更新包被占用时忽略 */
      }
    }
    writeUpdateLog(`已准备安装 ${info.version}：${info.file}`)
  } catch (err) {
    throw new Error(`无法写入更新记录：${(err as Error).message}`)
  }
}

export function clearPendingUpdate(): void {
  try {
    fs.rmSync(pendingFile(), { force: true })
  } catch {
    /* 忽略 */
  }
}

interface UpdateState {
  /** 更新完成后的版本 */
  current: string
  /** 更新前的版本，用于回滚提示 */
  backupVersion: string
  /** 旧版本 exe 备份路径 */
  backup: string
  installedAt: number
  lastError?: string
}

function readState(): UpdateState | null {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as UpdateState
    if (!raw || !raw.current) return null
    return raw
  } catch {
    return null
  }
}

function writeState(state: UpdateState | null): void {
  try {
    if (!state) fs.rmSync(stateFile(), { force: true })
    else fs.writeFileSync(stateFile(), JSON.stringify(state, null, 2), 'utf8')
  } catch {
    /* 状态写入失败不影响本次更新 */
  }
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/** 便携版外壳会一直占用 exe，运行期间无法改名 */
function isPortableBuild(): boolean {
  return !!process.env.PORTABLE_EXECUTABLE_FILE
}

function isLockError(err: unknown): boolean {
  return /\b(EBUSY|EPERM|EACCES|UNKNOWN)\b/.test((err as Error).message || '')
}

/**
 * 退出后替换：便携版运行时外层 exe 被占用，直接改名一定失败。
 * 这里写一份 PowerShell 脚本并在后台启动，脚本反复尝试改名，
 * 待启动器完全退出、文件解锁后完成替换，按需重新启动新版本。
 */
function scheduleReplaceAfterExit(args: {
  target: string
  backup: string
  source: string
  relaunch: boolean
}): void {
  const scriptPath = path.join(updateDir(), `apply-${Date.now()}.ps1`)
  const lines = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$target = ${psQuote(args.target)}`,
    `$backup = ${psQuote(args.backup)}`,
    `$source = ${psQuote(args.source)}`,
    'Remove-Item -LiteralPath $backup -Force',
    // 目标已被上一轮脚本移走时直接进入复制，避免空等
    '$moved = -not (Test-Path -LiteralPath $target)',
    'if (-not $moved) {',
    '  for ($i = 0; $i -lt 120; $i++) {',
    '    try {',
    '      Move-Item -LiteralPath $target -Destination $backup -Force -ErrorAction Stop',
    '      $moved = $true',
    '      break',
    '    } catch { Start-Sleep -Milliseconds 500 }',
    '  }',
    '}',
    'if (-not $moved) { exit 1 }',
    '$expect = (Get-Item -LiteralPath $source).Length',
    'try {',
    '  Copy-Item -LiteralPath $source -Destination $target -Force -ErrorAction Stop',
    '  if ((Get-Item -LiteralPath $target).Length -ne $expect) { throw "incomplete" }',
    '} catch {',
    '  Move-Item -LiteralPath $backup -Destination $target -Force',
    '  exit 2',
    '}',
    'Remove-Item -LiteralPath $source -Force',
    args.relaunch ? 'Start-Process -FilePath $target' : '',
    'Remove-Item -LiteralPath $PSCommandPath -Force',
    'exit 0',
  ].filter(Boolean)
  fs.writeFileSync(scriptPath, `\ufeff${lines.join('\r\n')}`, 'utf-8')
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
    ],
    { detached: true, stdio: 'ignore', windowsHide: true },
  )
  child.unref()
}

/** 安排退出后安装，返回给界面的提示 */
function deferredApply(
  target: string,
  pending: PendingRecord,
  from: string,
  relaunch: boolean,
): { ok: boolean; message: string } {
  const version = pending.version || from
  try {
    scheduleReplaceAfterExit({
      target,
      backup: `${target}.old`,
      source: pending.file,
      relaunch,
    })
  } catch (err) {
    const message = `无法启动退出后的更新任务：${(err as Error).message}`
    writeUpdateLog(`更新失败：${message}`)
    log('error', `启动器更新失败：${message}`)
    return { ok: false, message }
  }
  writeState({
    current: version,
    backupVersion: from,
    backup: `${target}.old`,
    installedAt: Date.now(),
  })
  clearPendingUpdate()
  writeUpdateLog(`已安排在退出后更新 ${from} → ${version}（便携版运行期间文件被占用）`)
  log('info', `启动器更新已安排：退出后替换为 ${version}${relaunch ? ' 并自动重启' : ''}`)
  if (relaunch) setTimeout(() => app.quit(), 600)
  return {
    ok: true,
    message: relaunch
      ? '更新将在启动器退出后完成并自动重启'
      : '更新将在启动器退出后生效，下次启动即为新版本',
  }
}

/** 安排退出后回滚，返回给界面的提示 */
function deferredRollback(
  target: string,
  backupFile: string,
  targetVersion: string,
): { ok: boolean; message: string } {
  try {
    scheduleReplaceAfterExit({
      target,
      backup: `${target}.rollback`,
      source: backupFile,
      relaunch: true,
    })
  } catch (err) {
    const message = `无法启动退出后的回滚任务：${(err as Error).message}`
    writeUpdateLog(`回滚失败：${message}`)
    return { ok: false, message }
  }
  writeState(null)
  writeUpdateLog(`已安排在退出后回滚到 ${targetVersion}`)
  log('info', `启动器回滚已安排：退出后恢复 ${targetVersion} 并自动重启`)
  setTimeout(() => app.quit(), 600)
  return { ok: true, message: '回滚将在启动器退出后完成并自动重启' }
}

/** 当前运行的真实 exe：便携版外壳会额外提供 PORTABLE_EXECUTABLE_FILE */
function currentExeFile(): string {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
}

function sleepSync(ms: number) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    /* 退出阶段没有事件循环，用忙等保证替换按顺序重试 */
  }
}

/**
 * 直接替换当前 exe，不使用后台脚本：
 * 1. 把正在运行的文件重命名为 `.old`（Windows 允许重命名已运行的程序）
 * 2. 新文件先复制到同目录的 `.incoming`，校验大小后原子改名覆盖
 * 3. 任一步失败都把 `.old` 改回原名，保证启动器始终可启动
 * 桌面快捷方式指向原路径，替换后无需重新创建。
 */
function directReplace(target: string, newExe: string): string {
  const backup = `${target}.old`
  const incoming = `${target}.incoming`
  const expectSize = fs.statSync(newExe).size

  for (const stale of [backup, incoming]) {
    try {
      fs.rmSync(stale, { force: true })
    } catch {
      /* 旧备份被占用时忽略，改名时会换用带时间戳的备份 */
    }
  }

  let backupPath = backup
  let renamed = false
  for (let i = 0; i < 5; i++) {
    const candidate = i === 4 ? `${target}.old-${Date.now()}` : backup
    try {
      fs.renameSync(target, candidate)
      backupPath = candidate
      renamed = true
      break
    } catch (err) {
      if (i === 4) {
        const message = (err as Error).message
        throw new Error(`无法重命名当前启动器文件（可能被占用）：${message}`)
      }
      sleepSync(300)
    }
  }
  if (!renamed) throw new Error('无法重命名当前启动器文件')

  try {
    fs.copyFileSync(newExe, incoming)
    if (fs.statSync(incoming).size !== expectSize) throw new Error('写入的新文件不完整')
    // 目标路径此时为空，改名为原子操作，不会留下半截文件
    fs.renameSync(incoming, target)
  } catch (err) {
    try {
      if (fs.existsSync(incoming)) fs.rmSync(incoming, { force: true })
    } catch {
      /* 忽略 */
    }
    try {
      fs.renameSync(backupPath, target)
    } catch {
      // 改名还原失败时退回复制，保证原程序一定还能启动
      try {
        fs.copyFileSync(backupPath, target)
      } catch {
        /* 还原失败时保留备份文件，用户可手动改回 */
      }
    }
    throw new Error(`替换启动器文件失败，已回滚到旧版本：${(err as Error).message}`)
  }
  return backupPath
}

/**
 * 安装已下载的更新。默认会重启启动器；
 * 退出时自动安装（relaunch=false）只替换文件，下次启动即为新版本。
 */
export function applyPendingUpdate(opts: { relaunch?: boolean } = {}): {
  ok: boolean
  message: string
} {
  if (process.platform !== 'win32') return { ok: false, message: '自动更新目前仅支持 Windows 便携版' }
  if (!app.isPackaged) return { ok: false, message: '开发模式下不支持自动更新，请直接使用新版本源码' }
  const pending = readPendingUpdate()
  if (!pending) return { ok: false, message: '没有已下载的更新包，请先下载' }
  if (!fs.existsSync(pending.file) || !isValidPortableExe(pending.file)) {
    clearPendingUpdate()
    return { ok: false, message: '更新包已失效，请重新下载' }
  }
  if (pending.sha256) {
    const actual = sha256File(pending.file)
    if (actual !== pending.sha256.toLowerCase()) {
      try {
        fs.rmSync(pending.file, { force: true })
      } catch {
        /* 忽略 */
      }
      clearPendingUpdate()
      writeUpdateLog(`更新包校验失败：期望 ${pending.sha256}，实际 ${actual}`)
      return { ok: false, message: '更新包校验失败，已删除损坏文件，请重新下载' }
    }
  }

  const target = currentExeFile()
  if (!fs.existsSync(target)) return { ok: false, message: '找不到当前启动器文件，无法自动替换' }
  const from = app.getVersion()
  const relaunch = opts.relaunch !== false
  // 便携版运行时外层 exe 被占用，直接改名必然失败，交给退出后的脚本处理
  if (isPortableBuild()) return deferredApply(target, pending, from, relaunch)

  try {
    const backup = directReplace(target, pending.file)
    writeState({
      current: pending.version || from,
      backupVersion: from,
      backup,
      installedAt: Date.now(),
    })
    clearPendingUpdate()
    try {
      fs.rmSync(pending.file, { force: true })
    } catch {
      /* 更新包清理失败不影响更新 */
    }
    writeUpdateLog(`已更新 ${from} → ${pending.version || '新版本'}，旧版本备份：${backup}`)
  } catch (err) {
    // 文件被占用时改走退出后替换，避免把「更新失败」抛给用户
    if (isLockError(err)) return deferredApply(target, pending, from, relaunch)
    const message = (err as Error).message
    // 保留上次成功更新的回滚记录，只追加失败原因
    const previous = readState()
    writeState({
      ...(previous || { current: from, backupVersion: '', backup: '', installedAt: Date.now() }),
      lastError: message,
    })
    writeUpdateLog(`更新失败：${message}`)
    log('error', `启动器更新失败：${message}`)
    return { ok: false, message }
  }

  if (relaunch) {
    log('info', `启动器已更新到 ${pending.version}，正在重启`)
    app.relaunch({ execPath: target, args: process.argv.slice(1) })
    setTimeout(() => app.exit(0), 800)
  }
  return { ok: true, message: `已更新到 ${pending.version}${relaunch ? '，正在重启' : '，下次启动生效'}` }
}

/** 退出启动器时安装已下载的更新：替换文件但不重新启动 */
export function installPendingUpdateOnQuit(): { ok: boolean; message: string } {
  const pending = readPendingUpdate()
  if (!pending) return { ok: false, message: '' }
  if (compareVersion(pending.version, app.getVersion()) <= 0) {
    clearPendingUpdate()
    return { ok: false, message: '' }
  }
  return applyPendingUpdate({ relaunch: false })
}

/** 回滚到上次更新前的版本，回滚后自动重启 */
export function rollbackToPrevious(): { ok: boolean; message: string } {
  if (process.platform !== 'win32') return { ok: false, message: '自动回滚目前仅支持 Windows 便携版' }
  if (!app.isPackaged) return { ok: false, message: '开发模式下不支持回滚' }
  const state = readState()
  if (!state?.backup || !state.backupVersion) return { ok: false, message: '没有可回滚的上一版本' }
  if (state.current !== app.getVersion()) {
    return { ok: false, message: '当前版本与更新记录不一致，无法自动回滚' }
  }
  if (!fs.existsSync(state.backup) || !isValidPortableExe(state.backup)) {
    writeState(null)
    return { ok: false, message: '上一版本文件已不存在，无法回滚' }
  }

  const target = currentExeFile()
  // 便携版运行期间无法改名，交给退出后的脚本完成回滚
  if (isPortableBuild()) return deferredRollback(target, state.backup, state.backupVersion)
  const discarded = `${target}.rollback`
  const incoming = `${target}.incoming`
  const expectSize = fs.statSync(state.backup).size
  try {
    try {
      fs.rmSync(discarded, { force: true })
      fs.rmSync(incoming, { force: true })
    } catch {
      /* 忽略 */
    }
    let moved = false
    for (let i = 0; i < 5; i++) {
      try {
        fs.renameSync(target, discarded)
        moved = true
        break
      } catch (err) {
        if (i === 4) throw new Error(`无法重命名当前版本：${(err as Error).message}`)
        sleepSync(300)
      }
    }
    if (!moved) throw new Error('无法重命名当前版本')
    try {
      fs.copyFileSync(state.backup, incoming)
      if (fs.statSync(incoming).size !== expectSize) throw new Error('备份文件不完整')
      fs.renameSync(incoming, target)
    } catch (err) {
      try {
        if (fs.existsSync(incoming)) fs.rmSync(incoming, { force: true })
      } catch {
        /* 忽略 */
      }
      try {
        fs.renameSync(discarded, target)
      } catch {
        /* 还原失败时保留原文件 */
      }
      throw new Error(`回滚失败：${(err as Error).message}`)
    }
    for (const stale of [state.backup, discarded]) {
      try {
        fs.rmSync(stale, { force: true })
      } catch {
        /* 备份文件被占用时忽略 */
      }
    }
    writeState(null)
    writeUpdateLog(`已回滚到 ${state.backupVersion}`)
    log('info', `启动器已回滚到 ${state.backupVersion}，正在重启`)
    app.relaunch({ execPath: target, args: process.argv.slice(1) })
    setTimeout(() => app.exit(0), 800)
    return { ok: true, message: `已回滚到 ${state.backupVersion}，正在重启` }
  } catch (err) {
    // 文件被占用时同样改为退出后回滚
    if (isLockError(err)) return deferredRollback(target, state.backup, state.backupVersion)
    const message = (err as Error).message
    writeUpdateLog(`回滚失败：${message}`)
    return { ok: false, message }
  }
}

/** 启动时清理上次更新遗留的临时文件与失效记录 */
export function initUpdateState(): void {
  try {
    ensureDir(updateDir())
  } catch {
    return
  }
  writeUpdateLog(`启动器 ${app.getVersion()} 启动，更新目录：${updateDir()}`)
  const pending = readPendingUpdate()
  if (pending && !fs.existsSync(pending.file)) clearPendingUpdate()
  const state = readState()
  if (state) {
    if (state.current !== app.getVersion() && state.backupVersion !== app.getVersion()) {
      // 记录与当前版本无关（例如手动替换过文件），清理失效记录
      writeState(null)
      try {
        if (state.backup && fs.existsSync(state.backup)) fs.rmSync(state.backup, { force: true })
      } catch {
        /* 忽略 */
      }
    } else if (state.backup && !fs.existsSync(state.backup)) {
      writeState({ ...state, backup: '' })
    }
  }
  const target = currentExeFile()
  for (const stale of [`${target}.incoming`, `${target}.rollback`]) {
    try {
      if (fs.existsSync(stale)) fs.rmSync(stale, { force: true })
    } catch {
      /* 忽略 */
    }
  }
  // 清理未执行完的退出后替换脚本
  try {
    for (const name of fs.readdirSync(updateDir())) {
      if (/^apply-\d+\.ps1$/i.test(name)) fs.rmSync(path.join(updateDir(), name), { force: true })
    }
  } catch {
    /* 忽略 */
  }
}

/** 更新状态：当前版本、待安装更新、可回滚版本与路径信息 */
export function getUpdateStatus(): LauncherUpdateStatus {
  const state = readState()
  const pending = readPendingUpdate()
  const backupValid = !!(
    state?.backup &&
    state.backupVersion &&
    state.current === app.getVersion() &&
    fs.existsSync(state.backup)
  )
  return {
    current: app.getVersion(),
    channel: updateChannel(),
    updateDir: updateDir(),
    logPath: updateLogFile(),
    pending: pending
      ? {
          version: pending.version,
          file: pending.file,
          size: pending.size,
          downloadedAt: pending.downloadedAt,
        }
      : undefined,
    backup: backupValid
      ? { version: state!.backupVersion, path: state!.backup, installedAt: state!.installedAt }
      : undefined,
    lastError: state?.lastError,
  }
}

/** 读取更新日志尾部，用于日志页的更新诊断 */
export function readUpdateLog(maxLines = 200): string {
  try {
    const text = fs.readFileSync(updateLogFile(), 'utf8')
    const lines = text.split(/\r?\n/).filter(Boolean)
    return lines.slice(-maxLines).join('\n')
  } catch {
    return ''
  }
}
