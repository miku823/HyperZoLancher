import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { APP_DIR, ensureDir, resolveGameDir, versionsDir } from './paths'
import {
  downloadFile,
  ensureVanillaForParent,
  fetchJson,
  fetchText,
  installVersion,
  type Source,
} from './download'
import {
  resolveVersionJson,
  scanVersions,
  selfCheckVersion,
  versionJsonPath,
  writeLoaderSidecar,
} from './versions'
import { log } from './log'
import { CancelledError } from './cancel'
import type { DownloadProgress } from '../../src/shared/types'

const FORGE_MAVEN_OFFICIAL = 'https://maven.minecraftforge.net'
const FORGE_MAVEN_BMCL = 'https://bmclapi2.bangbang93.com/maven'
/** NeoForge 官方 Maven 在部分网络下无法直连，优先使用 BMCLAPI 镜像 */
const NEOFORGE_MAVENS = [
  'https://bmclapi2.bangbang93.com/maven',
  'https://maven.neoforged.net/releases',
]

function installerCacheDir() {
  return ensureDir(path.join(APP_DIR, 'cache', 'installers'))
}

/** Forge 安装器/库的下载根地址 */

function compareVersionDesc(a: string, b: string) {
  const pa = a.split(/[.\-]/).map((s) => parseInt(s, 10) || 0)
  const pb = b.split(/[.\-]/).map((s) => parseInt(s, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const d = (pb[i] || 0) - (pa[i] || 0)
    if (d !== 0) return d
  }
  return b.localeCompare(a)
}

/** 查询某个原版版本可用的 Forge 版本（BMCLAPI 维护完整列表） */
export async function fetchForgeVersions(mc: string): Promise<string[]> {
  try {
    const list = await fetchJson<Array<{ version?: string; build?: number }>>(
      `https://bmclapi2.bangbang93.com/forge/minecraft/${encodeURIComponent(mc)}`,
    )
    const versions = list.map((v) => (v.version || '').trim()).filter(Boolean)
    if (versions.length) return [...new Set(versions)].sort(compareVersionDesc)
  } catch (err) {
    log('warn', `BMCLAPI Forge 列表获取失败：${(err as Error).message}`)
  }
  // 兜底：官方 Maven 的全量版本列表
  const xml = await fetchText(
    'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml',
  )
  const all = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1].trim())
  const versions = all
    .filter((v) => v.startsWith(`${mc}-`))
    .map((v) => v.slice(mc.length + 1))
    .filter(Boolean)
  return [...new Set(versions)].sort(compareVersionDesc)
}

async function fetchMavenVersions(url: string): Promise<string[]> {
  const xml = await fetchText(url)
  return [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1].trim()).filter(Boolean)
}

async function fetchNeoForgeMetadata(artifact: 'neoforge' | 'forge'): Promise<string[]> {
  for (const base of NEOFORGE_MAVENS) {
    try {
      return await fetchMavenVersions(`${base}/net/neoforged/${artifact}/maven-metadata.xml`)
    } catch {
      // 换下一个镜像
    }
  }
  return []
}

/** NeoForge 的 Maven 版本号 -> 对应的原版版本 */
function neoforgeMcVersion(v: string): string {
  // 1.20.1-47.1.106 -> 1.20.1（旧版 net.neoforged:forge）
  const legacy = v.match(/^(1\.\d+(?:\.\d+)?)-/)
  if (legacy) return legacy[1]
  // 20.4.237 -> 1.20.4 ; 21.1.77 -> 1.21.1
  const m = v.match(/^(\d+)\.(\d+)/)
  if (!m) return ''
  return `1.${m[1]}.${m[2]}`
}

/** 查询 NeoForge 版本列表；传入 mc 时只返回适配该原版版本的版本 */
export async function fetchNeoForgeVersions(mc?: string): Promise<string[]> {
  const releases = await fetchNeoForgeMetadata('neoforge')
  const legacy = await fetchNeoForgeMetadata('forge')
  const all = [...releases, ...legacy].filter((v) => !/alpha|beta|snapshot/i.test(v))
  const filtered = mc ? all.filter((v) => neoforgeMcVersion(v) === mc) : all
  return [...new Set(filtered)].sort(compareVersionDesc)
}

function ensureLauncherProfiles(gameDir: string) {
  const p = path.join(gameDir, 'launcher_profiles.json')
  if (fs.existsSync(p)) return
  fs.writeFileSync(
    p,
    JSON.stringify({ profiles: {}, settings: {}, version: 3 }, null, 2),
    'utf-8',
  )
}

/** 执行 Forge / NeoForge 安装器（--installClient），实时回传安装器输出 */
function runInstaller(
  javaPath: string,
  installer: string,
  gameDir: string,
  label: string,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    onProgress({ stage: 'installer', message: `正在运行 ${label} 安装器…`, current: 0, total: 0 })
    const child = spawn(javaPath, ['-jar', installer, '--installClient', gameDir], {
      cwd: gameDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let tail = ''
    // 取消时立即结束安装器进程
    const onAbort = () => child.kill()
    signal?.addEventListener('abort', onAbort)
    const handle = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      tail = (tail + text).slice(-6000)
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      const last = lines[lines.length - 1]
      if (last) {
        onProgress({ stage: 'installer', message: `${label}：${last.slice(0, 120)}`, current: 0, total: 0 })
      }
    }
    child.stdout?.on('data', handle)
    child.stderr?.on('data', handle)
    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort)
      reject(new Error(`无法启动安装器：${err.message}`))
    })
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) {
        reject(new CancelledError())
        return
      }
      if (code === 0) {
        // 安装器偶尔退出码为 0 但实际失败，按 PCL 的经验检查输出关键字
        if (/A problem occurred|installation failed|Install failed|Could not download/i.test(tail)) {
          reject(new Error(`${label} 安装器报告失败${tail ? `\n${tail.slice(-600)}` : ''}`))
          return
        }
        resolve()
      } else reject(new Error(`${label} 安装器退出码 ${code}${tail ? `\n${tail.slice(-600)}` : ''}`))
    })
  })
}

function findNewVersion(before: Set<string>, gameDir: string, mc: string): string {
  const after = scanVersions(gameDir)
  const created = after.filter((v) => !before.has(v.id))
  const matched =
    created.find((v) => /forge|neoforge/i.test(v.id)) ||
    created.find((v) => v.inheritsFrom === mc) ||
    created[0]
  if (matched) return matched.id
  const fallback = after.find((v) => /forge|neoforge/i.test(v.id) && v.id.includes(mc))
  if (fallback) return fallback.id
  throw new Error('安装器已执行，但未能找到生成的版本文件夹，请查看安装日志。')
}

function versionSnapshot(gameDir: string): Set<string> {
  return new Set(scanVersions(gameDir).map((v) => v.id))
}

/**
 * 把安装器生成的加载器版本合并进游戏核心版本目录：
 * 合并后的完整版本信息直接写回 versions/<mc>/<mc>.json，
 * 使模组加载器与游戏核心处于同一目录，启动时由启动器自动识别加载器。
 */
export function mergeLoaderIntoCore(
  gameDir: string,
  mc: string,
  loaderId: string,
  loader: 'forge' | 'neoforge',
  targetId?: string,
): string {
  const target = (targetId || '').trim() || mc
  if (!loaderId) throw new Error('未能确定安装器生成的加载器版本')
  const resolved = resolveVersionJson(gameDir, loaderId)
  if (!resolved) throw new Error('未能读取新安装的加载器版本信息')
  const merged: Record<string, any> = { ...resolved.json, id: target }
  // 合并后的文件不再继承，避免指向自身导致递归
  delete merged.inheritsFrom
  // 自定义版本名称：记录真实游戏核心版本，供启动器识别与模组匹配
  if (target !== mc) merged.hyperzoCore = mc
  fs.writeFileSync(versionJsonPath(gameDir, target), JSON.stringify(merged, null, 2), 'utf-8')
  // 记录加载器信息：核心被重新安装覆盖时可自动恢复，不会出现加载器丢失
  writeLoaderSidecar(gameDir, target, { loader, version: loaderId, json: merged })
  // 核心与加载器同目录：目标目录缺少客户端 jar 或 natives 时从原版目录补齐
  const targetJar = path.join(versionsDir(gameDir), target, `${target}.jar`)
  const coreJar = path.join(versionsDir(gameDir), mc, `${mc}.jar`)
  if (!fs.existsSync(targetJar) && fs.existsSync(coreJar)) {
    fs.copyFileSync(coreJar, targetJar)
  }
  const targetNatives = path.join(versionsDir(gameDir), target, 'natives')
  const coreNatives = path.join(versionsDir(gameDir), mc, 'natives')
  if (!fs.existsSync(targetNatives) && fs.existsSync(coreNatives)) {
    fs.cpSync(coreNatives, targetNatives, { recursive: true })
  }
  // 删除独立的加载器版本目录；目标目录即安装器目录时保留
  if (loaderId !== target) {
    fs.rmSync(path.join(versionsDir(gameDir), loaderId), { recursive: true, force: true })
  }
  // 后台静默自检：不启动游戏，只校验合并结果
  const check = selfCheckVersion(gameDir, target)
  log(check.ok ? 'info' : 'warn', `加载器自检：${check.message}`)
  return target
}

/** 依次尝试多个镜像下载同一个文件 */
async function downloadFromMirrors(
  urls: string[],
  dest: string,
  label: string,
  onBytes?: (done: number, total: number, speed: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  let lastErr: unknown
  for (const url of urls) {
    try {
      await downloadFile(url, dest, 1, 180000, undefined, onBytes, signal)
      return
    } catch (err) {
      if (err instanceof CancelledError) throw err
      lastErr = err
      log('warn', `${label} 下载失败（${url}）：${(err as Error).message}`)
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${label} 下载失败`)
}

export interface LoaderInstallOptions {
  mc: string
  version?: string
  gameDir?: string
  javaPath: string
  source: Source
  onProgress: (p: DownloadProgress) => void
  /** 自定义版本名称（版本文件夹名），默认使用游戏核心版本号 */
  targetId?: string
  /** 取消令牌 */
  signal?: AbortSignal
}

/** 取消安装时清理本次产生的版本目录，避免留下无法启动的半成品 */
function cleanupCancelledInstall(
  gameDir: string,
  targetId: string,
  mc: string,
  targetExisted: boolean,
  before?: Set<string>,
) {
  if (!targetExisted) {
    fs.rmSync(path.join(versionsDir(gameDir), targetId), { recursive: true, force: true })
  }
  if (before) {
    for (const v of scanVersions(gameDir)) {
      if (!before.has(v.id) && v.id !== targetId) {
        fs.rmSync(path.join(versionsDir(gameDir), v.id), { recursive: true, force: true })
      }
    }
  }
  log('info', `已取消安装，已清理 ${mc} 的未完成文件`)
}

/** 安装 Forge：下载官方安装器并以 --installClient 方式安装到游戏目录 */
export async function installForge(opts: LoaderInstallOptions): Promise<string> {
  const gameDir = resolveGameDir(opts.gameDir)
  ensureDir(gameDir)
  const signal = opts.signal

  let version = opts.version?.trim()
  if (version && version.startsWith(`${opts.mc}-`)) {
    // 整合包依赖里可能写成 1.20.1-47.2.0，安装器文件名只需要 47.2.0
    version = version.slice(opts.mc.length + 1)
  }
  if (!version) {
    const list = await fetchForgeVersions(opts.mc)
    if (!list.length) throw new Error(`未找到 Minecraft ${opts.mc} 的 Forge 版本`)
    version = list[0]
  }

  opts.onProgress({ stage: 'installer', message: `准备安装 Forge ${version}…`, current: 0, total: 0 })
  const targetId = (opts.targetId || '').trim() || opts.mc
  const targetExisted = fs.existsSync(path.join(versionsDir(gameDir), targetId))
  let before: Set<string> | undefined
  try {
    await ensureVanillaForParent(gameDir, opts.mc, opts.source, opts.onProgress, signal)
    if (targetId !== opts.mc) {
      // 自定义名称：在该名称下准备完整的原版核心（json + 客户端 jar）
      await installVersion({
        versionId: opts.mc,
        gameDir,
        source: opts.source,
        onProgress: opts.onProgress,
        targetId,
        signal,
      })
    }
    ensureLauncherProfiles(gameDir)

    const fileName = `forge-${opts.mc}-${version}-installer.jar`
    const dest = path.join(installerCacheDir(), fileName)
    const rel = `net/minecraftforge/forge/${opts.mc}-${version}/${fileName}`
    const urls =
      opts.source === 'bmclapi'
        ? [`${FORGE_MAVEN_BMCL}/${rel}`, `${FORGE_MAVEN_OFFICIAL}/${rel}`]
        : [`${FORGE_MAVEN_OFFICIAL}/${rel}`, `${FORGE_MAVEN_BMCL}/${rel}`]
    if (!fs.existsSync(dest)) {
      opts.onProgress({ stage: 'installer', message: `下载 Forge ${version} 安装器…`, current: 0, total: 0 })
      await downloadFromMirrors(
        urls,
        dest,
        `Forge ${version} 安装器`,
        (done, total, speed) =>
          opts.onProgress({
            stage: 'installer',
            message: `下载 Forge ${version} 安装器…`,
            current: 0,
            total: 0,
            bytesDone: done,
            bytesTotal: total,
            speed,
            file: `forge-${version}-installer.jar`,
          }),
        signal,
      )
    }

    before = versionSnapshot(gameDir)
    await runInstaller(opts.javaPath, dest, gameDir, `Forge ${version}`, opts.onProgress, signal)
    // 安装器退出码正常也可能漏生成关键库，参照 PCL 的安装后校验
    const forgeLibDir = path.join(
      gameDir,
      'libraries',
      'net',
      'minecraftforge',
      'forge',
      `${opts.mc}-${version}`,
    )
    const missingForge = ['universal', 'client'].filter(
      (suffix) => !fs.existsSync(path.join(forgeLibDir, `forge-${opts.mc}-${version}-${suffix}.jar`)),
    )
    if (missingForge.length) {
      throw new Error(
        `Forge 安装器未生成 ${missingForge.map((suffix) => `${suffix}.jar`).join('、')}，请在版本页重试或切换下载源`,
      )
    }
    const loaderId = findNewVersion(before, gameDir, opts.mc)
    const id = mergeLoaderIntoCore(gameDir, opts.mc, loaderId, 'forge', targetId)
    // 安装器可能额外生成中间版本目录，只保留合并后的目标，避免版本列表出现多个核心
    for (const v of scanVersions(gameDir)) {
      if (v.id === id || before.has(v.id)) continue
      fs.rmSync(path.join(versionsDir(gameDir), v.id), { recursive: true, force: true })
    }
    log('info', `Forge ${opts.mc}-${version} 安装完成，已合并到版本 ${id}（加载器与游戏核心同目录）`)
    opts.onProgress({ stage: 'finish', message: '安装完成', current: 1, total: 1 })
    return id
  } catch (err) {
    if (err instanceof CancelledError) {
      cleanupCancelledInstall(gameDir, targetId, opts.mc, targetExisted, before)
    }
    throw err
  }
}

/** 安装 NeoForge：同样使用官方安装器，兼容 1.20.1 的旧坐标 (net.neoforged:forge) */
export async function installNeoForge(opts: LoaderInstallOptions): Promise<string> {
  const gameDir = resolveGameDir(opts.gameDir)
  ensureDir(gameDir)

  let version = opts.version?.trim()
  if (!version) {
    const list = await fetchNeoForgeVersions(opts.mc)
    if (!list.length) throw new Error(`未找到 Minecraft ${opts.mc} 的 NeoForge 版本`)
    version = list[0]
  }

  const legacy = /^1\.\d+(?:\.\d+)?-/.test(version)
  const artifact = legacy ? 'forge' : 'neoforge'
  const fileName = `${artifact}-${version}-installer.jar`
  const dest = path.join(installerCacheDir(), fileName)
  const rel = `net/neoforged/${artifact}/${version}/${fileName}`
  const urls = NEOFORGE_MAVENS.map((base) => `${base}/${rel}`)

  opts.onProgress({ stage: 'installer', message: `准备安装 NeoForge ${version}…`, current: 0, total: 0 })
  const targetId = (opts.targetId || '').trim() || opts.mc
  const signal = opts.signal
  const targetExisted = fs.existsSync(path.join(versionsDir(gameDir), targetId))
  let before: Set<string> | undefined
  try {
    await ensureVanillaForParent(gameDir, opts.mc, opts.source, opts.onProgress, signal)
    if (targetId !== opts.mc) {
      // 自定义名称：在该名称下准备完整的原版核心（json + 客户端 jar）
      await installVersion({
        versionId: opts.mc,
        gameDir,
        source: opts.source,
        onProgress: opts.onProgress,
        targetId,
        signal,
      })
    }
    ensureLauncherProfiles(gameDir)

    if (!fs.existsSync(dest)) {
      opts.onProgress({ stage: 'installer', message: `下载 NeoForge ${version} 安装器…`, current: 0, total: 0 })
      await downloadFromMirrors(
        urls,
        dest,
        `NeoForge ${version} 安装器`,
        (done, total, speed) =>
          opts.onProgress({
            stage: 'installer',
            message: `下载 NeoForge ${version} 安装器…`,
            current: 0,
            total: 0,
            bytesDone: done,
            bytesTotal: total,
            speed,
            file: `neoforge-${version}-installer.jar`,
          }),
        signal,
      )
    }

    before = versionSnapshot(gameDir)
    await runInstaller(opts.javaPath, dest, gameDir, `NeoForge ${version}`, opts.onProgress, signal)
    const loaderId = findNewVersion(before, gameDir, opts.mc)
    const id = mergeLoaderIntoCore(gameDir, opts.mc, loaderId, 'neoforge', targetId)
    // 安装器可能额外生成中间版本目录，只保留合并后的目标，避免版本列表出现多个核心
    for (const v of scanVersions(gameDir)) {
      if (v.id === id || before.has(v.id)) continue
      fs.rmSync(path.join(versionsDir(gameDir), v.id), { recursive: true, force: true })
    }
    log('info', `NeoForge ${version} 安装完成，已合并到版本 ${id}（加载器与游戏核心同目录）`)
    opts.onProgress({ stage: 'finish', message: '安装完成', current: 1, total: 1 })
    return id
  } catch (err) {
    if (err instanceof CancelledError) {
      cleanupCancelledInstall(gameDir, targetId, opts.mc, targetExisted, before)
    }
    throw err
  }
}
