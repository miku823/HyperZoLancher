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
 *
 * 参考 PCL 的更新设计：
 * - 版本比较使用「数字段 + 预发布后缀」，正式版始终高于同号预发布；
 * - 检查与下载都按「直连 → 上次成功的镜像 → 内置镜像列表」依次兜底；
 * - 所有入口共用一个检查函数，并发请求合并、自动检查结果短期缓存。
 */

const UA = 'HyperZoLauncher-Updater (Minecraft Launcher)'
/** 内置 GitHub 加速镜像：直连失败或限流时依次尝试，仍保留 HTTPS 证书校验 */
const DEFAULT_GITHUB_MIRRORS = [
  'https://gh-proxy.com/',
  'https://ghfast.top/',
  'https://ghproxy.net/',
]
/** 自动检查的缓存有效期：避免启动检查、定时检查与手动检查连续请求 GitHub */
const CHECK_CACHE_MS = 10 * 60 * 1000
/** 上次检查或下载成功的镜像前缀，重启后从 update 目录恢复 */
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

function mirrorStateFile(): string {
  return path.join(updateDir(), 'mirror.json')
}

/** 记住本次成功的镜像；直连成功时清空偏好，下次仍从直连开始 */
function rememberMirror(prefix: string): void {
  if (prefix === preferredGithubMirror) return
  preferredGithubMirror = prefix
  try {
    if (!prefix) fs.rmSync(mirrorStateFile(), { force: true })
    else {
      fs.writeFileSync(
        mirrorStateFile(),
        JSON.stringify({ prefix, time: Date.now() }, null, 2),
        'utf8',
      )
    }
  } catch {
    /* 记忆失败不影响更新流程 */
  }
}

function readMirrorState(): string {
  try {
    const raw = JSON.parse(fs.readFileSync(mirrorStateFile(), 'utf8')) as { prefix?: string }
    return typeof raw?.prefix === 'string' ? raw.prefix : ''
  } catch {
    return ''
  }
}

/** 自定义加速前缀优先，其次是内置镜像列表，去重并补齐结尾斜杠 */
function mirrorPrefixes(): string[] {
  const custom = String(loadConfig().updateMirror || '').trim()
  const list: string[] = []
  if (/^https?:\/\/\S+$/i.test(custom)) list.push(custom.endsWith('/') ? custom : `${custom}/`)
  for (const mirror of DEFAULT_GITHUB_MIRRORS) {
    if (!list.includes(mirror)) list.push(mirror)
  }
  return list
}

interface RequestTarget {
  url: string
  /** 使用的镜像前缀，空字符串表示直连 */
  mirror: string
}

/**
 * GitHub 地址的候选请求顺序：上次成功的镜像 → 直连 → 其余镜像。
 * 非 GitHub 地址（例如自定义资源站）不做改写。
 */
function githubRequestTargets(url: string): RequestTarget[] {
  if (!/^https:\/\/(?:api\.|objects\.)?github\.com\//i.test(url)) return [{ url, mirror: '' }]
  const mirrors = mirrorPrefixes()
  const preferred = mirrors.includes(preferredGithubMirror) ? preferredGithubMirror : ''
  const targets: RequestTarget[] = []
  if (preferred) targets.push({ url: `${preferred}${url}`, mirror: preferred })
  targets.push({ url, mirror: '' })
  for (const prefix of mirrors) {
    if (prefix !== preferred) targets.push({ url: `${prefix}${url}`, mirror: prefix })
  }
  return targets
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

/**
 * 解析版本号：数字段 + 预发布标识。
 * 支持 `1.7.1`、`v1.7.1`、`1.7.1-beta.2`、`1.7.1+build` 等写法，
 * 与 PCL 的「显示版本 + 构建类型」模型对应：正式版高于同号预发布。
 */
function parseVersion(value: string): { parts: number[]; pre: Array<number | string> } {
  const clean = String(value || '').replace(/^v/i, '').trim()
  const [main, ...rest] = clean.split('+')[0].split('-')
  const parts = main
    .split(/[._ ]/)
    .map((s) => parseInt(s, 10))
    .map((n) => (Number.isFinite(n) ? n : 0))
  const pre: Array<number | string> = []
  for (const chunk of rest.join('-').split(/[._-]/)) {
    if (!chunk) continue
    const n = parseInt(chunk, 10)
    // 纯数字标识按数字比较，含字母的按字典序，数字段低于字母段
    pre.push(Number.isFinite(n) && String(n) === chunk ? n : chunk.toLowerCase())
  }
  return { parts, pre }
}

/** a 大于 b 返回正数，相等返回 0；正式版高于同号预发布（1.7.1 > 1.7.1-beta） */
export function compareVersion(a: string, b: string): number {
  const va = parseVersion(a)
  const vb = parseVersion(b)
  // 主版本固定比较 4 段，与 PCL 的 4 段版本号保持一致
  const len = Math.max(va.parts.length, vb.parts.length, 4)
  for (let i = 0; i < len; i++) {
    const d = (va.parts[i] || 0) - (vb.parts[i] || 0)
    if (d !== 0) return d
  }
  if (!va.pre.length && !vb.pre.length) return 0
  if (!va.pre.length) return 1
  if (!vb.pre.length) return -1
  const preLen = Math.max(va.pre.length, vb.pre.length)
  for (let i = 0; i < preLen; i++) {
    const x = va.pre[i]
    const y = vb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y
    } else if (typeof x === 'string' && typeof y === 'string') {
      if (x !== y) return x < y ? -1 : 1
    } else {
      return typeof x === 'number' ? -1 : 1
    }
  }
  return 0
}

/** 从 Release 标签或标题里取出完整版本号，保留预发布后缀 */
function releaseVersion(rel: GithubRelease): string {
  const raw = String(rel.tag_name || rel.name || '').trim()
  const m = raw.match(/v?(\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.\-_]+)?)/)
  return m ? m[1] : raw.replace(/^v/i, '')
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

/** 把 HTTP 状态转成可读原因，403 通常是 GitHub 接口限流 */
function statusError(status: number): string {
  if (status === 403) return 'GitHub 接口限流或访问受限'
  if (status === 429) return '请求过于频繁'
  if (status >= 500) return `GitHub 服务异常（HTTP ${status}）`
  return `HTTP ${status}`
}

/** 请求发布列表；列表接口失败时用 latest 兜底，保证稳定通道仍能检查 */
async function fetchReleases(repo: string): Promise<{ list: GithubRelease[]; error: string }> {
  const listUrl = `https://api.github.com/repos/${repo}/releases?per_page=30`
  let lastError = ''
  const targets = githubRequestTargets(listUrl)
  for (let j = 0; j < targets.length; j++) {
    try {
      const result = await fetchGithubJson<GithubRelease[]>(targets[j].url, j === 0 ? 12000 : 20000)
      if (result.status === 404) return { list: [], error: `仓库 ${repo} 还没有已发布的 Release` }
      if (result.status !== 200) {
        lastError = statusError(result.status)
        continue
      }
      rememberMirror(targets[j].mirror)
      return { list: Array.isArray(result.data) ? result.data : [], error: '' }
    } catch (err) {
      lastError = errorText(err)
      log('warn', `GitHub 发布列表请求失败（${targets[j].url}）：${lastError}`)
    }
  }

  // 列表接口失败时退回 latest，至少能检查稳定通道的最新版本
  const latestUrl = `https://api.github.com/repos/${repo}/releases/latest`
  const latestTargets = githubRequestTargets(latestUrl)
  for (let j = 0; j < latestTargets.length; j++) {
    try {
      const result = await fetchGithubJson<GithubRelease>(latestTargets[j].url, j === 0 ? 12000 : 20000)
      if (result.status === 404) {
        return { list: [], error: `仓库 ${repo} 还没有正式发布的版本` }
      }
      if (result.status !== 200) {
        lastError = statusError(result.status)
        continue
      }
      rememberMirror(latestTargets[j].mirror)
      return { list: result.data ? [result.data] : [], error: '' }
    } catch (err) {
      lastError = errorText(err)
      log('warn', `GitHub 最新版本请求失败（${latestTargets[j].url}）：${lastError}`)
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

function checkCacheFile(): string {
  return path.join(updateDir(), 'check-cache.json')
}

interface CheckCacheRecord {
  time: number
  channel: 'stable' | 'beta'
  result: UpdateCheckResult
}

function readCheckCache(): CheckCacheRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(checkCacheFile(), 'utf8')) as CheckCacheRecord
    if (!raw || typeof raw.time !== 'number' || !raw.result) return null
    return raw
  } catch {
    return null
  }
}

function writeCheckCache(channel: 'stable' | 'beta', result: UpdateCheckResult): void {
  try {
    const record: CheckCacheRecord = { time: Date.now(), channel, result }
    fs.writeFileSync(checkCacheFile(), JSON.stringify(record), 'utf8')
  } catch {
    /* 缓存写入失败不影响检查 */
  }
}

/** 缓存里的 skipped 可能已过期，返回前按当前配置重新计算 */
function refreshSkipped(result: UpdateCheckResult): UpdateCheckResult {
  if (!result.update) return result
  const skipped = loadConfig().skippedLauncherVersion === result.update.version
  return { ...result, update: { ...result.update, skipped } }
}

let inFlightCheck: Promise<UpdateCheckResult> | null = null

/**
 * 统一的检查入口：并发请求合并，自动检查 10 分钟内复用缓存。
 * 手动检查传 force 绕过缓存，与 PCL 中所有入口共用一个「检查更新」实现一致。
 */
export async function checkLauncherUpdate(
  opts: { force?: boolean } = {},
): Promise<UpdateCheckResult> {
  const channel = updateChannel()
  if (!opts.force) {
    const cached = readCheckCache()
    if (cached && cached.channel === channel && Date.now() - cached.time < CHECK_CACHE_MS) {
      const update = cached.result.update
      // 替换完成后版本号已变化，缓存里的旧结论要作废，避免反复提示同一个版本
      if (!update || compareVersion(update.version, app.getVersion()) > 0) {
        return refreshSkipped(cached.result)
      }
      return { ok: false, message: '当前已是最新版本' }
    }
  }
  if (inFlightCheck) return inFlightCheck
  inFlightCheck = performUpdateCheck(channel)
    .then((result) => {
      if (result.ok) writeCheckCache(channel, result)
      return result
    })
    .finally(() => {
      inFlightCheck = null
    })
  return inFlightCheck
}

/** 实际请求 GitHub Releases 并比较版本 */
async function performUpdateCheck(channel: 'stable' | 'beta'): Promise<UpdateCheckResult> {
  const repo = LAUNCHER_UPDATE_REPO
  const current = app.getVersion()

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
  const targets = githubRequestTargets(assetUrl)
  let lastError = ''
  for (const target of targets) {
    const usingMirror = !!target.mirror
    try {
      if (fs.existsSync(dest)) fs.rmSync(dest, { force: true })
      await downloadFile(
        target.url,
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
      rememberMirror(target.mirror)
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
      log('warn', `更新包下载通道失败（${target.url}）：${lastError}`)
    }
  }
  writeUpdateLog(`更新包下载失败：${lastError || '未知错误'}`)
  const tried = targets.length > 1 ? `已尝试直连与 ${targets.length - 1} 个加速地址` : '已尝试直连'
  throw new Error(`更新包下载失败（${tried}）：${lastError || '未知错误'}`)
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
  /** 已安排退出后替换，尚未确认完成 */
  applying?: boolean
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

/** 便携版外壳会一直占用 exe，运行期间无法改名 */
function isPortableBuild(): boolean {
  return !!process.env.PORTABLE_EXECUTABLE_FILE
}

function isLockError(err: unknown): boolean {
  return /\b(EBUSY|EPERM|EACCES|UNKNOWN)\b/.test((err as Error).message || '')
}

/**
 * 退出后替换：便携版外壳会一直占用 exe，运行期间无法改名。
 * 生成一份 cmd 批处理并在后台启动，反复尝试改名；待启动器与便携版外壳
 * 完全退出、文件解锁后写入新版本，校验大小后删除旧版本与更新包，并自动
 * 启动新版本。使用批处理而不是 PowerShell：不依赖执行策略，也不容易被
 * 安全软件拦截脚本执行。
 */
function scheduleReplaceAfterExit(args: { target: string; backup: string; source: string }): void {
  const dir = updateDir()
  const scriptPath = path.join(dir, `apply-${Date.now()}.bat`)
  const logPath = path.join(dir, 'apply.log')
  const lines = [
    '@chcp 65001 >nul',
    '@echo off',
    'setlocal',
    `set "TARGET=${args.target}"`,
    `set "BACKUP=${args.backup}"`,
    `set "SOURCE=${args.source}"`,
    `set "LOG=${logPath}"`,
    'call :log "开始替换启动器文件"',
    // 清理上次遗留的旧版本文件，避免改名目标被占用
    'del /f /q "%BACKUP%" >nul 2>&1',
    // 目标已被上一次脚本移走时直接进入写入，避免空等
    'if not exist "%TARGET%" goto replace',
    // 启动器与便携版外壳退出前文件被占用，定时重试直到解锁
    'for /l %%i in (1,1,60) do (',
    '  move /y "%TARGET%" "%BACKUP%" >nul 2>&1 && goto replace',
    '  ping -n 2 127.0.0.1 >nul',
    ')',
    'call :log "等待超时：旧版本文件仍被占用"',
    'exit /b 1',
    ':replace',
    'call :log "旧版本已移走，开始写入新版本"',
    'copy /y "%SOURCE%" "%TARGET%" >nul 2>&1 || goto failed',
    'for %%A in ("%TARGET%") do set "SIZE_NEW=%%~zA"',
    'for %%A in ("%SOURCE%") do set "SIZE_SRC=%%~zA"',
    'if not "%SIZE_NEW%"=="%SIZE_SRC%" goto failed',
    // 更新成功后删除旧版本（.old）与更新包
    'del /f /q "%BACKUP%" >nul 2>&1',
    'del /f /q "%SOURCE%" >nul 2>&1',
    'call :log "更新完成，启动新版本"',
    'start "" "%TARGET%"',
    'exit /b 0',
    ':failed',
    'call :log "写入失败，恢复旧版本"',
    'move /y "%BACKUP%" "%TARGET%" >nul 2>&1',
    'exit /b 2',
    ':log',
    '>>"%LOG%" echo [%date% %time%] %~1',
    'exit /b 0',
  ]
  fs.writeFileSync(scriptPath, lines.join('\r\n'), 'utf8')
  const child = spawn('cmd.exe', ['/d', '/c', scriptPath], {
    cwd: dir,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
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
    applying: true,
  })
  writeUpdateLog(`已安排在退出后更新 ${from} → ${version}（便携版运行期间文件被占用）`)
  log('info', `启动器更新已安排：退出后替换为 ${version} 并自动启动新版本`)
  if (relaunch) setTimeout(() => app.quit(), 800)
  return {
    ok: true,
    message: '更新包已就绪，启动器退出后自动替换并启动新版本',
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
    })
  } catch (err) {
    const message = `无法启动退出后的回滚任务：${(err as Error).message}`
    writeUpdateLog(`回滚失败：${message}`)
    return { ok: false, message }
  }
  writeState({
    current: targetVersion,
    backupVersion: '',
    backup: '',
    installedAt: Date.now(),
    applying: true,
  })
  writeUpdateLog(`已安排在退出后回滚到 ${targetVersion}`)
  log('info', `启动器回滚已安排：退出后恢复 ${targetVersion} 并自动启动`)
  setTimeout(() => app.quit(), 800)
  return { ok: true, message: '回滚将在启动器退出后完成并自动启动' }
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
 * 安装已下载的更新。便携版会交给退出后的批处理脚本：替换文件、
 * 删除旧版本并自动启动新版本；非便携版直接替换，relaunch 为 true 时重启。
 */
export function applyPendingUpdate(opts: { relaunch?: boolean } = {}): {
  ok: boolean
  message: string
} {
  if (process.platform !== 'win32') return { ok: false, message: '自动更新目前仅支持 Windows 便携版' }
  if (!app.isPackaged) return { ok: false, message: '开发模式下不支持自动更新，请直接使用新版本源码' }
  const pending = readPendingUpdate()
  if (!pending) return { ok: false, message: '没有已下载的更新包，请先下载' }
  // 已在退出后替换流程中：重复点击或退出流程不再重复安排
  if (readState()?.applying) {
    return { ok: true, message: '更新已安排，启动器退出后自动替换并启动新版本' }
  }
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
    // 更新成功后删除旧版本文件，不再保留 .old 备份
    try {
      fs.rmSync(backup, { force: true })
    } catch {
      /* 旧文件被占用时保留，下次启动时清理 */
    }
    writeState({
      current: pending.version || from,
      backupVersion: from,
      backup: '',
      installedAt: Date.now(),
    })
    clearPendingUpdate()
    try {
      fs.rmSync(pending.file, { force: true })
    } catch {
      /* 更新包清理失败不影响更新 */
    }
    writeUpdateLog(`已更新 ${from} → ${pending.version || '新版本'}，旧版本文件已删除`)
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

/** 退出启动器时安装已下载的更新：便携版由替换脚本完成后自动启动新版本 */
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
  // 恢复上次成功使用的镜像，避免每次启动都重新探测直连
  preferredGithubMirror = readMirrorState()
  writeUpdateLog(`启动器 ${app.getVersion()} 启动，更新目录：${updateDir()}`)
  const pending = readPendingUpdate()
  if (pending && !fs.existsSync(pending.file)) clearPendingUpdate()
  // 退出后替换的结果确认：替换脚本会把新版本写成当前版本，版本号一致才算成功
  let state = readState()
  if (state && state.applying) {
    if (state.current === app.getVersion()) {
      writeUpdateLog(`退出后更新已完成：${state.current}`)
      writeState({ ...state, applying: false, backup: '' })
      state = { ...state, applying: false, backup: '' }
      // 更新完成后立即作废检查缓存与待安装记录，否则重启后仍会提示发现新版本
      try {
        fs.rmSync(checkCacheFile(), { force: true })
      } catch {
        /* 忽略 */
      }
      clearPendingUpdate()
    } else {
      const message = '更新未完成：启动器退出后未能替换文件，请重新下载更新包'
      writeUpdateLog(`退出后更新未完成：当前仍为 ${app.getVersion()}，目标 ${state.current}`)
      writeState({
        current: app.getVersion(),
        backupVersion: state.backupVersion,
        backup: '',
        installedAt: Date.now(),
        lastError: message,
      })
      state = null
    }
  }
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
  // 替换成功但删除失败的旧版本文件，在下次启动时补删；
  // 仍被回滚记录引用时保留，避免破坏「回滚到上一版本」
  try {
    const staleBackup = `${target}.old`
    const referenced =
      !!state?.backup && path.resolve(state.backup).toLowerCase() === path.resolve(staleBackup).toLowerCase()
    if (!referenced && fs.existsSync(staleBackup)) fs.rmSync(staleBackup, { force: true })
  } catch {
    /* 被占用时保留 */
  }
  // 清理未执行完的退出后替换脚本
  try {
    for (const name of fs.readdirSync(updateDir())) {
      if (/^apply-\d+\.(ps1|bat)$/i.test(name)) fs.rmSync(path.join(updateDir(), name), { force: true })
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
