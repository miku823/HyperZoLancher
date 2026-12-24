import fs from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import AdmZip from 'adm-zip'
import {
  assetsDir,
  ensureDir,
  librariesDir,
  resolveGameDir,
  versionsDir,
} from './paths'
import {
  mavenToPath,
  resolveVersionJson,
  selfCheckVersion,
  versionJsonPath,
  writeLoaderSidecar,
  type RawVersionJson,
} from './versions'
import { checkRules } from './rules'
import { log } from './log'
import { netFetch } from './http'
import { CancelledError, isJobPaused, throwIfCancelled, waitIfPaused } from './cancel'
import type {
  DownloadProgress,
  DownloadStage,
  RemoteVersion,
} from '../../src/shared/types'

const UA = 'HyperZoLauncher/1.0'

export type Source = 'official' | 'bmclapi'

const HOSTS = {
  official: {
    manifest: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
    assets: 'https://resources.download.minecraft.net',
    fabricMeta: 'https://meta.fabricmc.net/v2',
  },
  bmclapi: {
    manifest: 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
    assets: 'https://bmclapi2.bangbang93.com/assets',
    fabricMeta: 'https://meta.fabricmc.net/v2',
  },
} as const

export function hosts(source: Source) {
  return HOSTS[source] || HOSTS.bmclapi
}

/** Quilt 官方 meta 地址（无国内镜像，始终使用官方源） */
const QUILT_META = 'https://meta.quiltmc.org/v3'

export async function fetchJson<T>(url: string, retries = 3, signal?: AbortSignal): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i <= retries; i++) {
    throwIfCancelled(signal)
    try {
      const res = await netFetch(url, { headers: { 'User-Agent': UA }, signal })
      if (!res.ok) throw new Error(`HTTP ${res.status} - ${url}`)
      return (await res.json()) as T
    } catch (err) {
      throwIfCancelled(signal)
      lastErr = err
      if (i < retries) await new Promise((r) => setTimeout(r, 600 * (i + 1)))
    }
  }
  throw lastErr
}

export async function fetchText(url: string, retries = 3, signal?: AbortSignal): Promise<string> {
  let lastErr: unknown
  for (let i = 0; i <= retries; i++) {
    throwIfCancelled(signal)
    try {
      const res = await netFetch(url, { headers: { 'User-Agent': UA }, signal })
      if (!res.ok) throw new Error(`HTTP ${res.status} - ${url}`)
      return await res.text()
    } catch (err) {
      throwIfCancelled(signal)
      lastErr = err
      if (i < retries) await new Promise((r) => setTimeout(r, 600 * (i + 1)))
    }
  }
  throw lastErr
}

export async function downloadFile(
  url: string,
  dest: string,
  retries = 3,
  timeoutMs = 60000,
  extraHeaders?: Record<string, string>,
  onBytes?: (done: number, total: number, speed: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  ensureDir(path.dirname(dest))
  // 统一先写入 .part 分片，校验通过后再替换正式文件，避免中断留下损坏文件
  const part = `${dest}.part`
  const sizeOf = (file: string) => {
    try {
      return fs.statSync(file).size
    } catch {
      return 0
    }
  }
  let lastErr: unknown
  for (let i = 0; i <= retries; i++) {
    await waitIfPaused(signal)
    // 已有分片时从断点继续，服务器不支持则自动退回整包下载
    let start = signal?.aborted ? 0 : sizeOf(part)
    const controller = new AbortController()
    const timer = setTimeout(() => {
      // 暂停期间不计为网络超时，恢复后由后续重试继续保护连接
      if (!isJobPaused(signal)) controller.abort()
    }, timeoutMs)
    // 用户点击取消时立即中断本次请求
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort)
    try {
      const headers: Record<string, string> = { 'User-Agent': UA, ...(extraHeaders || {}) }
      if (start > 0) headers.Range = `bytes=${start}-`
      const res = await netFetch(url, { headers, signal: controller.signal })
      // 分片已超出服务器文件长度（文件被替换或压缩），清空分片后重新整包下载
      if (start > 0 && res.status === 416) {
        fs.rmSync(part, { force: true })
        throw new Error('续传分片已失效，正在重新下载')
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      let resumed = start > 0 && res.status === 206
      if (resumed) {
        // 校验服务器返回的区间起点，起点不一致时放弃续传
        const range = /bytes\s+(\d+)-/i.exec(res.headers.get('content-range') || '')
        if (range && Number(range[1]) !== start) resumed = false
      }
      if (!resumed) start = 0
      const body = res.body as unknown as ReadableStream<Uint8Array> | null
      if (!body) {
        const buf = Buffer.from(await res.arrayBuffer())
        if (resumed) fs.appendFileSync(part, buf)
        else fs.writeFileSync(part, buf)
        onBytes?.(buf.length, buf.length, 0)
      } else {
        const length = Number(res.headers.get('content-length')) || 0
        const total = length > 0 ? start + length : 0
        let done = start
        let lastEmit = 0
        const startedAt = Date.now()
        const counter = new Transform({
          async transform(chunk: Buffer, _enc, cb) {
            try {
              // Transform 背压会停止消费响应体，暂停期间不会有新字节写入文件
              await waitIfPaused(signal)
              done += chunk.length
              const now = Date.now()
              if (onBytes && (now - lastEmit > 150 || (total > 0 && done >= total))) {
                lastEmit = now
                // 速度只统计本次连接实际传输的字节，避免续传时速度虚高
                const speed = (done - start) / Math.max(0.2, (now - startedAt) / 1000)
                onBytes(done, total || done, speed)
              }
              cb(null, chunk)
            } catch (err) {
              cb(err as Error)
            }
          },
        })
        await pipeline(
          Readable.fromWeb(body as any),
          counter,
          fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }),
        )
        // 校验分片大小与服务器声明一致，不一致时保留分片并重试
        if (total > 0 && sizeOf(part) !== total) {
          throw new Error('下载文件不完整，正在续传剩余部分')
        }
        onBytes?.(total || done, total || done, 0)
      }
      // 校验通过后替换正式文件，失败时保留分片供下次续传
      fs.rmSync(dest, { force: true })
      fs.renameSync(part, dest)
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      throwIfCancelled(signal)
      return
    } catch (err) {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted) {
        // 取消时删除分片，避免留下损坏的半成品
        try {
          fs.rmSync(part, { force: true })
        } catch {
          /* 文件被占用时忽略 */
        }
        throw new CancelledError()
      }
      lastErr = err
      if (i < retries) await new Promise((r) => setTimeout(r, 500 * (i + 1)))
    }
  }
  throw lastErr
}

interface Task {
  url: string
  dest: string
  label: string
}

class ProgressReporter {
  private last = 0
  private done = 0
  private total = 0
  constructor(
    private stage: DownloadStage,
    private emit: (p: DownloadProgress) => void,
    private message: string,
  ) {}

  setTotal(n: number) {
    this.total = n
  }

  tick(label?: string, force = false) {
    this.done++
    const now = Date.now()
    if (!force && now - this.last < 120 && this.done < this.total) return
    this.last = now
    this.emit({
      stage: this.stage,
      message: this.message,
      current: this.done,
      total: this.total,
      file: label,
    })
  }
}

async function runPool(
  tasks: Task[],
  limit: number,
  onDone: (t: Task) => void,
  signal?: AbortSignal,
) {
  let index = 0
  let cancelled = false
  const workers = new Array(Math.min(limit, tasks.length || 1)).fill(0).map(async () => {
    while (true) {
      if (signal?.aborted) {
        cancelled = true
        break
      }
      const i = index++
      if (i >= tasks.length) break
      await waitIfPaused(signal)
      const task = tasks[i]
      try {
        if (!fs.existsSync(task.dest)) {
          await downloadFile(task.url, task.dest, 3, 60000, undefined, undefined, signal)
        }
      } catch (err) {
        if (signal?.aborted) {
          cancelled = true
          break
        }
        log('warn', `下载失败，已跳过：${task.label} (${(err as Error).message})`)
        continue
      }
      onDone(task)
    }
  })
  await Promise.all(workers)
  if (cancelled || signal?.aborted) throw new CancelledError()
}

export async function fetchRemoteManifest(source: Source, signal?: AbortSignal): Promise<RemoteVersion[]> {
  const data = await fetchJson<{ versions: RemoteVersion[] }>(hosts(source).manifest, 3, signal)
  return data.versions
}

/** 下载并合并版本 JSON */
export async function ensureVersionJson(
  gameDir: string,
  id: string,
  source: Source,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<RawVersionJson> {
  const existing = resolveVersionJson(gameDir, id)
  if (existing) return existing.json

  onProgress({ stage: 'manifest', message: '获取版本信息…', current: 0, total: 1 })

  let url: string
  if (source === 'bmclapi') {
    url = `https://bmclapi2.bangbang93.com/version/${id}/json`
  } else {
    const manifest = await fetchJson<{ versions: Array<{ id: string; url: string }> }>(
      hosts('official').manifest,
      3,
      signal,
    )
    const entry = manifest.versions.find((v) => v.id === id)
    if (!entry) throw new Error(`官方源中未找到版本 ${id}`)
    url = entry.url
  }

  const json = await fetchJson<RawVersionJson>(url, 3, signal)
  const dir = ensureDir(path.join(versionsDir(gameDir), id))
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(json, null, 2), 'utf-8')
  return resolveVersionJson(gameDir, id)!.json
}

export interface InstallOptions {
  versionId: string
  gameDir?: string
  source: Source
  onProgress: (p: DownloadProgress) => void
  /** 自定义版本名称（版本文件夹名），默认使用原版版本号 */
  targetId?: string
  /** 取消令牌：用户在界面点击「取消」时中断安装 */
  signal?: AbortSignal
}

/** 完整安装一个原版版本 */
export async function installVersion(opts: InstallOptions): Promise<void> {
  const gameDir = resolveGameDir(opts.gameDir)
  const versionId = opts.versionId
  const targetId = (opts.targetId || '').trim() || versionId
  const srcDir = path.join(versionsDir(gameDir), versionId)
  const targetDir = path.join(versionsDir(gameDir), targetId)
  const srcExisted = fs.existsSync(srcDir)
  const targetExisted = fs.existsSync(targetDir)
  try {
    await installVersionCore({ ...opts, gameDir, versionId, targetId })
  } catch (err) {
    if (err instanceof CancelledError) {
      // 取消后清理本次新建的版本目录，避免留下无法启动的半成品
      if (!srcExisted) fs.rmSync(srcDir, { recursive: true, force: true })
      if (targetId !== versionId && !targetExisted) {
        fs.rmSync(targetDir, { recursive: true, force: true })
      }
    }
    throw err
  }
}

async function installVersionCore(
  opts: InstallOptions & { gameDir: string; targetId: string },
): Promise<void> {
  const { gameDir, versionId, targetId, source, onProgress, signal } = opts
  const h = hosts(source)
  const srcExisted = fs.existsSync(path.join(versionsDir(gameDir), versionId))
  const merged = await ensureVersionJson(gameDir, versionId, source, onProgress, signal)
  throwIfCancelled(signal)

  let verDir: string
  if (targetId !== versionId) {
    // 自定义名称：把版本信息写到新名称的文件夹里，并记录真实游戏核心版本
    verDir = ensureDir(path.join(versionsDir(gameDir), targetId))
    fs.writeFileSync(
      path.join(verDir, `${targetId}.json`),
      JSON.stringify({ ...merged, id: targetId, hyperzoCore: versionId }, null, 2),
      'utf-8',
    )
    // 清理仅为获取版本信息而创建的临时原版目录，避免出现重复条目
    const srcDir = path.join(versionsDir(gameDir), versionId)
    if (!srcExisted && fs.existsSync(srcDir)) fs.rmSync(srcDir, { recursive: true, force: true })
  } else {
    verDir = ensureDir(path.join(versionsDir(gameDir), versionId))
  }
  const libRoot = ensureDir(librariesDir(gameDir))

  // ---- 1. 客户端 jar ----
  const client = merged.downloads?.client
  const jarPath = path.join(verDir, `${targetId}.jar`)
  if (client?.url && !fs.existsSync(jarPath)) {
    onProgress({ stage: 'client', message: '下载客户端主文件…', current: 0, total: 1 })
    await downloadFile(
      client.url,
      jarPath,
      3,
      300000,
      undefined,
      (done, total, speed) => {
        onProgress({
          stage: 'client',
          message: '下载客户端主文件…',
          current: 0,
          total: 1,
          bytesDone: done,
          bytesTotal: total,
          speed,
          file: `${targetId}.jar`,
        })
      },
      signal,
    )
    onProgress({ stage: 'client', message: '下载客户端主文件…', current: 1, total: 1 })
  }
  throwIfCancelled(signal)

  // ---- 2. 依赖库 ----
  const libTasks: Task[] = []
  const nativeList: Array<{ url?: string; dest: string; label: string; extract?: any }> = []
  const osKey = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux'

  for (const lib of merged.libraries || []) {
    if (!checkRules(lib.rules)) continue
    const artifact = lib.downloads?.artifact
    const name: string = lib.name
    const nativeClassifier: string | undefined = lib.natives?.[osKey]

    if (nativeClassifier) {
      const nativeArtifact =
        lib.downloads?.classifiers?.[nativeClassifier] || lib.downloads?.artifact
      const fallbackName = name.split(':').length === 3 ? `${name}:${nativeClassifier}` : name
      const rel = nativeArtifact?.path || mavenToPath(fallbackName)
      nativeList.push({
        url: nativeArtifact?.url,
        dest: path.join(libRoot, rel),
        label: `${name} (natives)`,
        extract: lib.extract as any,
      })
      continue
    }

    if (artifact?.url) {
      libTasks.push({
        url: artifact.url,
        dest: path.join(libRoot, artifact.path || mavenToPath(name)),
        label: name,
      })
    } else if (name && !lib.downloads) {
      // 部分 Forge 库没有 downloads 字段，用 Maven 中央仓库兜底
      const rel = mavenToPath(name)
      libTasks.push({
        url: `https://maven.minecraftforge.net/${rel}`,
        dest: path.join(libRoot, rel),
        label: name,
      })
    }
  }

  const libReporter = new ProgressReporter('libraries', onProgress, '下载依赖库…')
  libReporter.setTotal(libTasks.length + nativeList.length)
  if (libTasks.length + nativeList.length > 0) libReporter.tick(undefined, true)
  await runPool(libTasks, 16, (t) => libReporter.tick(t.label), signal)
  await runPool(nativeList as Task[], 8, (t) => libReporter.tick(t.label), signal)
  throwIfCancelled(signal)

  // ---- 3. natives 解压 ----
  const nativesOut = ensureDir(path.join(verDir, 'natives'))
  for (const nt of nativeList) {
    if (!fs.existsSync(nt.dest)) continue
    try {
      const zip = new AdmZip(nt.dest)
      const exclude = nt.extract?.exclude as string[] | undefined
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue
        const entryName = entry.entryName
        if (exclude?.some((ex) => entryName.startsWith(ex))) continue
        if (entryName.startsWith('META-INF')) continue
        if (/\.(dll|so|dylib|jnilib)$/i.test(entryName)) {
          const target = path.join(nativesOut, path.basename(entryName))
          if (!fs.existsSync(target)) fs.writeFileSync(target, entry.getData())
        }
      }
    } catch (err) {
      log('warn', `解压 natives 失败：${nt.label}`)
    }
  }

  // ---- 4. 资源文件 ----
  const idx = merged.assetIndex
  if (idx?.id) {
    const aDir = ensureDir(assetsDir(gameDir))
    const idxDir = ensureDir(path.join(aDir, 'indexes'))
    const idxPath = path.join(idxDir, `${idx.id}.json`)
    onProgress({ stage: 'assets', message: '下载资源索引…', current: 0, total: 1 })
    if (!fs.existsSync(idxPath) && idx.url) {
      await downloadFile(idx.url, idxPath, 3, 60000, undefined, undefined, signal)
    }
    if (fs.existsSync(idxPath)) {
      const index = JSON.parse(fs.readFileSync(idxPath, 'utf-8')) as {
        objects: Record<string, { hash: string; size: number }>
      }
      const objects = Object.values(index.objects || {})
      const objDir = path.join(aDir, 'objects')
      const tasks: Task[] = objects.map((o) => {
        const sub = o.hash.slice(0, 2)
        return {
          url: `${h.assets}/${sub}/${o.hash}`,
          dest: path.join(objDir, sub, o.hash),
          label: o.hash.slice(0, 8),
        }
      })
      const reporter = new ProgressReporter('assets', onProgress, '下载游戏资源…')
      reporter.setTotal(tasks.length)
      reporter.tick(undefined, true)
      await runPool(tasks, 32, (t) => reporter.tick(t.label), signal)
    }
  }

  onProgress({ stage: 'finish', message: '安装完成', current: 1, total: 1 })
  log('info', `版本 ${versionId} 安装完成`)
}

/** 安装 Fabric / Quilt：直接拿官方 meta 给出的 profile json（两者结构一致） */
async function installLoomLoader(opts: {
  gameDir: string
  mcVersion: string
  loaderVersion?: string
  metaBase: string
  label: string
  loaderName: 'fabric' | 'quilt'
  source: Source
  onProgress: (p: DownloadProgress) => void
  targetId?: string
  signal?: AbortSignal
}): Promise<string> {
  const { gameDir, mcVersion, source, onProgress, label, metaBase, signal } = opts
  let loader = opts.loaderVersion
  if (!loader) {
    const loaders = await fetchJson<Array<{ loader: { version: string; stable?: boolean } }>>(
      `${metaBase}/versions/loader/${mcVersion}`,
      3,
      signal,
    )
    const stable =
      loaders.find((l) => l.loader.stable || !/-(beta|rc|pre|alpha)/i.test(l.loader.version)) ||
      loaders[0]
    loader = stable.loader.version
  }
  onProgress({ stage: 'manifest', message: `获取 ${label} 安装信息…`, current: 0, total: 1 })
  const profile = await fetchJson<RawVersionJson>(
    `${metaBase}/versions/loader/${mcVersion}/${loader}/profile/json`,
    3,
    signal,
  )
  const id = profile.id || `${opts.loaderName}-loader-${loader}-${mcVersion}`

  // 先确保原版父版本已安装
  await ensureVanillaForParent(gameDir, mcVersion, source, onProgress, signal)
  const target = (opts.targetId || '').trim() || mcVersion
  const targetExisted = fs.existsSync(path.join(versionsDir(gameDir), target))
  const dir = ensureDir(path.join(versionsDir(gameDir), id))
  try {
    if (target !== mcVersion) {
      // 自定义名称：在该名称下准备完整的原版核心（json + 客户端 jar）
      await installVersion({ versionId: mcVersion, gameDir, source, onProgress, targetId: target, signal })
    }

    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(profile, null, 2), 'utf-8')

    // 下载加载器自己的库
    const libRoot = ensureDir(librariesDir(gameDir))
    const tasks: Task[] = []
    for (const lib of profile.libraries || []) {
      if (!checkRules(lib.rules)) continue
      const artifact = lib.downloads?.artifact
      const name: string = lib.name
      if (artifact?.url) {
        tasks.push({ url: artifact.url, dest: path.join(libRoot, artifact.path || mavenToPath(name)), label: name })
      } else if (lib.url) {
        const rel = mavenToPath(name)
        tasks.push({ url: `${lib.url}${rel}`, dest: path.join(libRoot, rel), label: name })
      }
    }
    const reporter = new ProgressReporter('libraries', onProgress, `下载 ${label} 依赖…`)
    reporter.setTotal(tasks.length)
    reporter.tick(undefined, true)
    await runPool(tasks, 16, (t) => reporter.tick(t.label), signal)

    // 加载器与游戏核心同目录：把合并后的版本信息写回 versions/<target>/<target>.json
    const resolved = resolveVersionJson(gameDir, id)
    if (!resolved) throw new Error(`未能读取 ${label} 版本信息`)
    const merged: Record<string, any> = { ...resolved.json, id: target }
    delete merged.inheritsFrom
    // 自定义名称时记录真实游戏核心版本，便于启动器识别与模组匹配
    if (target !== mcVersion) merged.hyperzoCore = mcVersion
    fs.writeFileSync(versionJsonPath(gameDir, target), JSON.stringify(merged, null, 2), 'utf-8')
    writeLoaderSidecar(gameDir, target, { loader: opts.loaderName, version: loader, json: merged })
  } catch (err) {
    if (err instanceof CancelledError) {
      // 取消时清理本次新建的加载器目录与目标版本目录
      if (id !== target) fs.rmSync(dir, { recursive: true, force: true })
      if (target !== mcVersion && !targetExisted) {
        fs.rmSync(path.join(versionsDir(gameDir), target), { recursive: true, force: true })
      }
    } else if (id !== target) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
    throw err
  }
  if (id !== target) fs.rmSync(dir, { recursive: true, force: true })
  const check = selfCheckVersion(gameDir, target)
  log(check.ok ? 'info' : 'warn', `加载器自检：${check.message}`)
  log('info', `${label} ${loader} 已合并到版本 ${target}（加载器与游戏核心同目录）`)

  onProgress({ stage: 'finish', message: '安装完成', current: 1, total: 1 })
  return target
}

/** 安装 Fabric：直接拿官方 meta 给出的 profile json */
export async function installFabric(
  gameDirInput: string | undefined,
  mcVersion: string,
  loaderVersion: string | undefined,
  source: Source,
  onProgress: (p: DownloadProgress) => void,
  targetId?: string,
  signal?: AbortSignal,
): Promise<string> {
  return installLoomLoader({
    gameDir: resolveGameDir(gameDirInput),
    mcVersion,
    loaderVersion,
    metaBase: hosts(source).fabricMeta,
    label: 'Fabric',
    loaderName: 'fabric',
    source,
    onProgress,
    targetId,
    signal,
  })
}

/** 安装 Quilt：meta 结构与 Fabric 一致，同样使用 profile json + 合并进核心目录 */
export async function installQuilt(
  gameDirInput: string | undefined,
  mcVersion: string,
  loaderVersion: string | undefined,
  source: Source,
  onProgress: (p: DownloadProgress) => void,
  targetId?: string,
  signal?: AbortSignal,
): Promise<string> {
  return installLoomLoader({
    gameDir: resolveGameDir(gameDirInput),
    mcVersion,
    loaderVersion,
    metaBase: QUILT_META,
    label: 'Quilt',
    loaderName: 'quilt',
    source,
    onProgress,
    targetId,
    signal,
  })
}

/** 查询 Quilt Loader 版本列表（稳定版排前面，测试版同样可选） */
export async function fetchQuiltLoaders(mc: string): Promise<Array<{ version: string; stable: boolean }>> {
  const data = await fetchJson<Array<{ loader: { version: string } }>>(
    `${QUILT_META}/versions/loader/${mc}`,
  )
  return data
    .map((d) => ({
      version: d.loader.version,
      stable: !/-(beta|rc|pre|alpha)/i.test(d.loader.version),
    }))
    .sort((a, b) => Number(b.stable) - Number(a.stable) || b.version.localeCompare(a.version))
}

export async function ensureVanillaForParent(
  gameDir: string,
  mcVersion: string,
  source: Source,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
) {
  const existing = resolveVersionJson(gameDir, mcVersion)
  if (existing) return
  await installVersion({ versionId: mcVersion, gameDir, source, onProgress, signal })
}
