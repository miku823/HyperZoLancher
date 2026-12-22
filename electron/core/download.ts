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
import type {
  DownloadProgress,
  DownloadStage,
  RemoteVersion,
} from '../../src/shared/types'

const UA = 'PlainLauncher/1.0 (PCL-Style Launcher)'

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

export async function fetchJson<T>(url: string, retries = 3): Promise<T> {
  let lastErr: unknown
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } })
      if (!res.ok) throw new Error(`HTTP ${res.status} - ${url}`)
      return (await res.json()) as T
    } catch (err) {
      lastErr = err
      if (i < retries) await new Promise((r) => setTimeout(r, 600 * (i + 1)))
    }
  }
  throw lastErr
}

export async function fetchText(url: string, retries = 3): Promise<string> {
  let lastErr: unknown
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } })
      if (!res.ok) throw new Error(`HTTP ${res.status} - ${url}`)
      return await res.text()
    } catch (err) {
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
): Promise<void> {
  ensureDir(path.dirname(dest))
  let lastErr: unknown
  for (let i = 0; i <= retries; i++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, ...(extraHeaders || {}) },
        signal: controller.signal,
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = res.body as unknown as ReadableStream<Uint8Array> | null
      if (!body) {
        const buf = Buffer.from(await res.arrayBuffer())
        fs.writeFileSync(dest, buf)
        onBytes?.(buf.length, buf.length, 0)
      } else {
        const total = Number(res.headers.get('content-length')) || 0
        let done = 0
        let lastEmit = 0
        const startedAt = Date.now()
        const counter = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            done += chunk.length
            const now = Date.now()
            if (onBytes && (now - lastEmit > 150 || (total > 0 && done >= total))) {
              lastEmit = now
              const speed = done / Math.max(0.2, (now - startedAt) / 1000)
              onBytes(done, total, speed)
            }
            cb(null, chunk)
          },
        })
        await pipeline(Readable.fromWeb(body as any), counter, fs.createWriteStream(dest))
        onBytes?.(done, total || done, 0)
      }
      clearTimeout(timer)
      return
    } catch (err) {
      clearTimeout(timer)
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

async function runPool(tasks: Task[], limit: number, onDone: (t: Task) => void) {
  let index = 0
  const workers = new Array(Math.min(limit, tasks.length || 1)).fill(0).map(async () => {
    while (true) {
      const i = index++
      if (i >= tasks.length) break
      const task = tasks[i]
      try {
        if (!fs.existsSync(task.dest)) {
          await downloadFile(task.url, task.dest)
        }
      } catch (err) {
        log('warn', `下载失败，已跳过：${task.label} (${(err as Error).message})`)
        continue
      }
      onDone(task)
    }
  })
  await Promise.all(workers)
}

export async function fetchRemoteManifest(source: Source): Promise<RemoteVersion[]> {
  const data = await fetchJson<{ versions: RemoteVersion[] }>(hosts(source).manifest)
  return data.versions
}

/** 下载并合并版本 JSON */
export async function ensureVersionJson(
  gameDir: string,
  id: string,
  source: Source,
  onProgress: (p: DownloadProgress) => void,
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
    )
    const entry = manifest.versions.find((v) => v.id === id)
    if (!entry) throw new Error(`官方源中未找到版本 ${id}`)
    url = entry.url
  }

  const json = await fetchJson<RawVersionJson>(url)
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
}

/** 完整安装一个原版版本 */
export async function installVersion(opts: InstallOptions): Promise<void> {
  const gameDir = resolveGameDir(opts.gameDir)
  const { versionId, source, onProgress } = opts
  const h = hosts(source)
  const targetId = (opts.targetId || '').trim() || versionId

  const srcDir = path.join(versionsDir(gameDir), versionId)
  const srcExisted = fs.existsSync(srcDir)
  const merged = await ensureVersionJson(gameDir, versionId, source, onProgress)

  let verDir: string
  if (targetId !== versionId) {
    // 自定义名称：把版本信息写到新名称的文件夹里
    verDir = ensureDir(path.join(versionsDir(gameDir), targetId))
    fs.writeFileSync(
      path.join(verDir, `${targetId}.json`),
      JSON.stringify({ ...merged, id: targetId }, null, 2),
      'utf-8',
    )
    // 清理仅为获取版本信息而创建的临时原版目录，避免出现重复条目
    if (!srcExisted && fs.existsSync(srcDir)) fs.rmSync(srcDir, { recursive: true, force: true })
  } else {
    verDir = ensureDir(srcDir)
  }
  const libRoot = ensureDir(librariesDir(gameDir))

  // ---- 1. 客户端 jar ----
  const client = merged.downloads?.client
  const jarPath = path.join(verDir, `${targetId}.jar`)
  if (client?.url && !fs.existsSync(jarPath)) {
    onProgress({ stage: 'client', message: '下载客户端主文件…', current: 0, total: 1 })
    await downloadFile(client.url, jarPath, 3, 300000, undefined, (done, total, speed) => {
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
    })
    onProgress({ stage: 'client', message: '下载客户端主文件…', current: 1, total: 1 })
  }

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
  await runPool(libTasks, 16, (t) => libReporter.tick(t.label))
  await runPool(nativeList as Task[], 8, (t) => libReporter.tick(t.label))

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
      await downloadFile(idx.url, idxPath)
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
      await runPool(tasks, 32, (t) => reporter.tick(t.label))
    }
  }

  onProgress({ stage: 'finish', message: '安装完成', current: 1, total: 1 })
  log('info', `版本 ${versionId} 安装完成`)
}

/** 安装 Fabric：直接拿官方 meta 给出的 profile json */
export async function installFabric(
  gameDirInput: string | undefined,
  mcVersion: string,
  loaderVersion: string | undefined,
  source: Source,
  onProgress: (p: DownloadProgress) => void,
  targetId?: string,
): Promise<string> {
  const gameDir = resolveGameDir(gameDirInput)
  const meta = hosts(source).fabricMeta
  let loader = loaderVersion
  if (!loader) {
    const loaders = await fetchJson<Array<{ loader: { version: string; stable: boolean } }>>(
      `${meta}/versions/loader/${mcVersion}`,
    )
    const stable = loaders.find((l) => l.loader.stable) || loaders[0]
    loader = stable.loader.version
  }
  onProgress({ stage: 'manifest', message: '获取 Fabric 安装信息…', current: 0, total: 1 })
  const profile = await fetchJson<RawVersionJson>(`${meta}/versions/loader/${mcVersion}/${loader}/profile/json`)
  const id = profile.id || `fabric-loader-${loader}-${mcVersion}`

  // 先确保原版父版本已安装
  await ensureVanillaForParent(gameDir, mcVersion, source, onProgress)
  const target = (targetId || '').trim() || mcVersion
  if (target !== mcVersion) {
    // 自定义名称：在该名称下准备完整的原版核心（json + 客户端 jar）
    await installVersion({ versionId: mcVersion, gameDir, source, onProgress, targetId: target })
  }

  const dir = ensureDir(path.join(versionsDir(gameDir), id))
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(profile, null, 2), 'utf-8')

  // 下载 Fabric 自己的库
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
  const reporter = new ProgressReporter('libraries', onProgress, '下载 Fabric 依赖…')
  reporter.setTotal(tasks.length)
  reporter.tick(undefined, true)
  await runPool(tasks, 16, (t) => reporter.tick(t.label))

  // 加载器与游戏核心同目录：把合并后的版本信息写回 versions/<target>/<target>.json
  const resolved = resolveVersionJson(gameDir, id)
  if (!resolved) throw new Error('未能读取 Fabric 版本信息')
  const merged: Record<string, any> = { ...resolved.json, id: target }
  delete merged.inheritsFrom
  fs.writeFileSync(versionJsonPath(gameDir, target), JSON.stringify(merged, null, 2), 'utf-8')
  writeLoaderSidecar(gameDir, target, { loader: 'fabric', version: loader, json: merged })
  if (id !== target) fs.rmSync(dir, { recursive: true, force: true })
  const check = selfCheckVersion(gameDir, target)
  log(check.ok ? 'info' : 'warn', `加载器自检：${check.message}`)
  log('info', `Fabric ${loader} 已合并到版本 ${target}（加载器与游戏核心同目录）`)

  onProgress({ stage: 'finish', message: '安装完成', current: 1, total: 1 })
  return target
}

export async function ensureVanillaForParent(
  gameDir: string,
  mcVersion: string,
  source: Source,
  onProgress: (p: DownloadProgress) => void,
) {
  const existing = resolveVersionJson(gameDir, mcVersion)
  if (existing) return
  await installVersion({ versionId: mcVersion, gameDir, source, onProgress })
}
