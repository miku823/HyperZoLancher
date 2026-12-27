import fs from 'node:fs'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { ensureDir, resolveGameDir, versionsDir } from './paths'
import { downloadFile, installFabric, installVersion, type Source } from './download'
import { installForge, installNeoForge } from './loaders'
import { resolveVersionJson, scanVersions, coreVersionFromLoaderId, isStandardVersionId } from './versions'
import { detectJava, pickJava, requiredJavaMajor } from './java'
import { cfFileInfo, cfDownloadHeaders } from './curseforge'
import { log } from './log'
import { CancelledError, isCancelled } from './cancel'
import type { DownloadProgress, ModpackImportResult } from '../../src/shared/types'

interface MrpackFile {
  path: string
  hashes?: Record<string, string>
  env?: { client?: string; server?: string }
  downloads?: string[]
  fileSize?: number
}

interface MrpackIndex {
  formatVersion: number
  game: string
  versionId?: string
  name?: string
  files: MrpackFile[]
  dependencies: Record<string, string>
}

interface CurseForgeManifest {
  manifestType?: string
  name?: string
  version?: string
  minecraft?: {
    version?: string
    modLoaders?: Array<{ id?: string; primary?: boolean }>
  }
  files?: Array<{ projectID: number; fileID: number; required?: boolean }>
  overrides?: string
}

function sanitizeName(name: string): string {
  const cleaned = (name || '整合包')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[\r\n\t]/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  return cleaned.slice(0, 48) || '整合包'
}

function uniqueVersionId(gameDir: string, base: string): string {
  let id = base
  let i = 2
  while (fs.existsSync(path.join(versionsDir(gameDir), id))) {
    id = `${base}-${i++}`
  }
  return id
}

/** 安全拼接：阻止整合包内的 ../ 路径穿越 */
function safeJoin(root: string, rel: string): string | null {
  const norm = path.normalize(rel).replace(/^([.][.][\\/])+/, '')
  const full = path.resolve(root, norm)
  const rootAbs = path.resolve(root)
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) return null
  return full
}

function createVersionEntry(
  gameDir: string,
  id: string,
  inheritsFrom: string,
  displayName: string,
  extra: Record<string, unknown>,
  coreVersion?: string,
): string {
  const dir = ensureDir(path.join(versionsDir(gameDir), id))
  const now = new Date().toISOString()
  // 实例目录自带核心与加载器信息：复制客户端 jar、natives，并写入合并后的完整版本信息
  const baseDir = path.join(versionsDir(gameDir), inheritsFrom)
  const resolved = resolveVersionJson(gameDir, inheritsFrom)
  let json: Record<string, unknown> = {
    id,
    inheritsFrom,
    type: 'custom',
    releaseTime: now,
    time: now,
    _modpack: displayName,
  }
  if (resolved) {
    const merged: Record<string, unknown> = { ...(resolved.json as unknown as Record<string, unknown>) }
    delete merged.inheritsFrom
    json = { ...merged, id, type: 'custom', _modpack: displayName }
  }
  // 记录真实核心版本：核心与加载器已合并进实例目录，不能把加载器目录名当成核心版本
  const core =
    (coreVersion || '').trim() ||
    String((resolved?.json as Record<string, unknown> | undefined)?.hyperzoCore || '').trim() ||
    (isStandardVersionId(inheritsFrom) ? inheritsFrom : '') ||
    coreVersionFromLoaderId(inheritsFrom) ||
    inheritsFrom
  if (core) json.hyperzoCore = core
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(json, null, 2), 'utf-8')
  const jarPath = path.join(dir, `${id}.jar`)
  const baseJar = path.join(baseDir, `${inheritsFrom}.jar`)
  if (!fs.existsSync(jarPath) && fs.existsSync(baseJar)) fs.copyFileSync(baseJar, jarPath)
  const nativesDir = path.join(dir, 'natives')
  const baseNatives = path.join(baseDir, 'natives')
  if (!fs.existsSync(nativesDir) && fs.existsSync(baseNatives)) {
    fs.cpSync(baseNatives, nativesDir, { recursive: true })
  }
  fs.writeFileSync(
    path.join(dir, 'modpack.json'),
    JSON.stringify({ name: displayName, importedAt: Date.now(), base: inheritsFrom, ...extra }, null, 2),
    'utf-8',
  )
  return dir
}

/** 整合包导入后只保留实例目录：安装过程新增的原版核心与加载器目录都已合并进实例 */
function cleanupImportedVersions(gameDir: string, keepId: string, before: Set<string>): void {
  const instanceDir = path.join(versionsDir(gameDir), keepId)
  // 仅当实例目录自带完整核心（合并后的 JSON + 客户端 jar）时才清理，避免留下无法启动的实例
  let selfContained = false
  try {
    const json = JSON.parse(fs.readFileSync(path.join(instanceDir, `${keepId}.json`), 'utf-8')) as {
      inheritsFrom?: string
      mainClass?: string
    }
    selfContained =
      !json?.inheritsFrom && !!json?.mainClass && fs.existsSync(path.join(instanceDir, `${keepId}.jar`))
  } catch {
    selfContained = false
  }
  if (!selfContained) {
    log('warn', `实例 ${keepId} 尚未自带完整核心，保留安装过程生成的版本目录`)
    return
  }
  for (const v of scanVersions(gameDir)) {
    if (v.id === keepId || before.has(v.id)) continue
    try {
      fs.rmSync(path.join(versionsDir(gameDir), v.id), { recursive: true, force: true })
      log('info', `整合包导入完成，已清理中间版本目录 ${v.id}`)
    } catch (err) {
      log('warn', `清理中间版本目录失败：${v.id} (${(err as Error).message})`)
    }
  }
}

/** 把整合包自带的 mods 文件清单写入 modpack.json，升级时用于区分用户自行安装的模组 */
function recordPackMods(versionDir: string): void {
  const file = path.join(versionDir, 'modpack.json')
  let base: Record<string, unknown> = {}
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      base = value as Record<string, unknown>
    }
  } catch {
    /* 清单缺失时重新写一份 */
  }
  let modFiles: string[] = []
  try {
    modFiles = fs
      .readdirSync(path.join(versionDir, 'mods'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.jar(\.disabled)?$/i.test(entry.name))
      .map((entry) => entry.name.toLowerCase())
  } catch {
    /* 没有 mods 目录 */
  }
  fs.writeFileSync(
    file,
    JSON.stringify({ ...base, modFiles }, null, 2),
    'utf-8',
  )
}

function writeZipEntry(root: string, entry: AdmZip.IZipEntry, rel: string): boolean {
  if (!rel || entry.isDirectory) return false
  if (/(^|\/)__MACOSX\//.test(rel) || /(^|\/)\.DS_Store$/.test(rel)) return false
  const target = safeJoin(root, rel)
  if (!target) return false
  try {
    ensureDir(path.dirname(target))
    fs.writeFileSync(target, entry.getData())
    return true
  } catch {
    return false
  }
}

/** 通用压缩包：如果所有内容都在同一个顶层文件夹内，剥掉这一层 */
function commonRootPrefix(entries: AdmZip.IZipEntry[]): string {
  const names = entries
    .filter((e) => !e.isDirectory)
    .map((e) => e.entryName.replace(/\\/g, '/'))
    .filter((n) => n && !n.startsWith('__MACOSX/') && !n.endsWith('.DS_Store'))
  if (names.length === 0) return ''
  const roots = new Set(names.map((n) => n.split('/')[0]))
  const nested = names.every((n) => n.includes('/'))
  if (roots.size === 1 && nested) return `${[...roots][0]}/`
  return ''
}

async function resolveJavaPath(javaPath: string | undefined, mcVersion: string): Promise<string> {
  if (javaPath && fs.existsSync(javaPath)) return javaPath
  const list = await detectJava()
  const picked = pickJava(list, requiredJavaMajor(mcVersion))
  if (!picked) throw new Error('未检测到可用的 Java，无法运行加载器安装器，请先在设置中指定 Java。')
  return picked.path
}

async function downloadPool(
  destRoot: string,
  files: MrpackFile[],
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<string[]> {
  const failures: string[] = []
  const queue = files.filter((f) => f.env?.client !== 'unsupported')
  const total = queue.length
  let done = 0
  onProgress({ stage: 'modpack', message: `下载整合包文件（共 ${total} 个）…`, current: 0, total })

  const worker = async () => {
    while (queue.length > 0) {
      const file = queue.shift()
      if (!file) continue
      const target = safeJoin(destRoot, file.path)
      const url = file.downloads?.[0]
      if (target && url) {
        if (!fs.existsSync(target)) {
          try {
            await downloadFile(url, target, 2, 180000, undefined, undefined, signal)
          } catch (err) {
            if (isCancelled(err)) throw new CancelledError()
            failures.push(file.path)
            log('warn', `整合包文件下载失败：${file.path} (${(err as Error).message})`)
          }
        }
      } else if (!target) {
        failures.push(file.path)
      }
      done++
      onProgress({
        stage: 'modpack',
        message: `下载整合包文件 ${done} / ${total}`,
        current: done,
        total,
        file: path.basename(file.path),
      })
    }
  }
  await Promise.all(new Array(Math.min(6, Math.max(1, total))).fill(0).map(worker))
  return failures
}

export interface ImportModpackOptions {
  filePath: string
  gameDir?: string
  /** 通用 zip 整合包继承的版本（用户当前选中的版本） */
  fallbackVersionId?: string
  javaPath?: string
  source: Source
  onProgress: (p: DownloadProgress) => void
  /** 取消令牌 */
  signal?: AbortSignal
}

/** 导入整合包：支持 Modrinth 的 .mrpack 与常见目录结构的 .zip */
export async function importModpack(opts: ImportModpackOptions): Promise<ModpackImportResult> {
  if (!fs.existsSync(opts.filePath)) {
    return { ok: false, message: '整合包文件不存在' }
  }
  const gameDir = resolveGameDir(opts.gameDir)
  ensureDir(gameDir)

  let zip: AdmZip
  try {
    zip = new AdmZip(opts.filePath)
  } catch (err) {
    return { ok: false, message: `无法读取压缩包：${(err as Error).message}` }
  }

  const entries = zip.getEntries()
  const indexEntry = entries.find((e) => /(^|\/)modrinth\.index\.json$/i.test(e.entryName))
  if (indexEntry) {
    return importMrpack(zip, indexEntry, gameDir, opts)
  }

  // CurseForge 整合包：压缩包根目录带 manifest.json（manifestType: minecraftModpack）
  const manifestEntry = entries.find((e) => /(^|\/)manifest\.json$/i.test(e.entryName))
  if (manifestEntry) {
    try {
      const manifest = JSON.parse(manifestEntry.getData().toString('utf-8')) as CurseForgeManifest
      if (manifest?.manifestType === 'minecraftModpack') {
        return importCurseForgeZip(zip, manifestEntry, manifest, gameDir, opts)
      }
    } catch {
      /* 不是合法的 CurseForge 描述文件，按普通压缩包处理 */
    }
  }
  return importGenericZip(zip, gameDir, opts)
}

function parseLoaderId(id?: string): { type: string; version: string } {
  const m = (id || '').match(/^(forge|neoforge|fabric|quilt)-(.+)$/i)
  if (!m) return { type: 'vanilla', version: '' }
  const type = m[1].toLowerCase()
  return { type, version: m[2] }
}

async function importCurseForgeZip(
  zip: AdmZip,
  manifestEntry: AdmZip.IZipEntry,
  manifest: CurseForgeManifest,
  gameDir: string,
  opts: ImportModpackOptions,
): Promise<ModpackImportResult> {
  const mcVersion = manifest.minecraft?.version
  if (!mcVersion) return { ok: false, message: 'CurseForge 整合包未声明 Minecraft 版本' }

  const displayName = sanitizeName(
    manifest.name || path.basename(opts.filePath, path.extname(opts.filePath)),
  )
  opts.onProgress({ stage: 'modpack', message: `准备导入 CurseForge 整合包「${displayName}」…`, current: 0, total: 0 })

  const loaderEntry =
    manifest.minecraft?.modLoaders?.find((l) => l.primary) || manifest.minecraft?.modLoaders?.[0]
  const loader = parseLoaderId(loaderEntry?.id)
  if (loader.type === 'quilt') {
    return { ok: false, message: '暂不支持 Quilt 整合包，请使用 Fabric / Forge / NeoForge 整合包' }
  }

  // 记录导入前的版本目录，稍后清理安装过程新增的中间版本
  const beforeVersions = new Set(scanVersions(gameDir).map((v) => v.id))

  // ---- 1. 安装原版与加载器 ----
  let baseVersion = mcVersion
  try {
    if (loader.type === 'fabric') {
      baseVersion = await installFabric(
        gameDir,
        mcVersion,
        loader.version,
        opts.source,
        opts.onProgress,
        undefined,
        opts.signal,
      )
    } else if (loader.type === 'neoforge') {
      const javaPath = await resolveJavaPath(opts.javaPath, mcVersion)
      baseVersion = await installNeoForge({
        mc: mcVersion,
        version: loader.version,
        gameDir,
        javaPath,
        source: opts.source,
        onProgress: opts.onProgress,
        targetId: `${mcVersion}-neoforge-${loader.version}`,
        signal: opts.signal,
      })
    } else if (loader.type === 'forge') {
      const javaPath = await resolveJavaPath(opts.javaPath, mcVersion)
      baseVersion = await installForge({
        mc: mcVersion,
        version: loader.version,
        gameDir,
        javaPath,
        source: opts.source,
        onProgress: opts.onProgress,
        targetId: `${mcVersion}-forge-${loader.version}`,
        signal: opts.signal,
      })
    } else {
      await installVersion({
        versionId: mcVersion,
        gameDir,
        source: opts.source,
        onProgress: opts.onProgress,
        signal: opts.signal,
      })
    }
  } catch (err) {
    if (err instanceof CancelledError) throw err
    log('error', `CurseForge 整合包加载器安装失败：${(err as Error).message}`)
    return { ok: false, message: `安装整合包加载器失败：${(err as Error).message}` }
  }

  // ---- 2. 创建独立版本目录 ----
  const id = uniqueVersionId(gameDir, displayName)
  const versionDir = createVersionEntry(
    gameDir,
    id,
    baseVersion,
    displayName,
    { source: 'curseforge', mcVersion, loader: loader.type },
    mcVersion,
  )
  // 核心与加载器已合并进实例目录：清理安装过程新增的版本，避免列表出现三个核心
  cleanupImportedVersions(gameDir, id, beforeVersions)

  // ---- 3. 通过 CurseForge API 下载 manifest 中列出的文件 ----
  const files = manifest.files || []
  const modsDir = ensureDir(path.join(versionDir, 'mods'))
  const failures: string[] = []
  let done = 0
  opts.onProgress({
    stage: 'modpack',
    message: `下载整合包文件（共 ${files.length} 个）…`,
    current: 0,
    total: files.length,
  })

  const queue = files.slice()
  const worker = async () => {
    while (queue.length > 0) {
      const item = queue.shift()
      if (!item) continue
      try {
        const { url, fileName } = await cfFileInfo(item.projectID, item.fileID)
        const dest = path.join(modsDir, fileName.replace(/[\\/:*?"<>|]/g, '_'))
        if (!fs.existsSync(dest)) {
          await downloadFile(url, dest, 2, 300000, cfDownloadHeaders(), undefined, opts.signal)
        }
      } catch (err) {
        if (isCancelled(err)) throw new CancelledError()
        failures.push(`${item.projectID}/${item.fileID}`)
        log('warn', `CurseForge 整合包文件下载失败：${item.projectID}/${item.fileID} (${(err as Error).message})`)
      }
      done++
      opts.onProgress({
        stage: 'modpack',
        message: `下载整合包文件 ${done} / ${files.length}`,
        current: done,
        total: files.length,
      })
    }
  }
  await Promise.all(new Array(Math.min(5, Math.max(1, files.length))).fill(0).map(worker))

  // ---- 4. 解压 overrides ----
  const overridePrefix = `${(manifest.overrides || 'overrides').replace(/^\.?\//, '').replace(/\/?$/, '/')}`
  let extracted = 0
  for (const entry of zip.getEntries()) {
    const name = entry.entryName.replace(/\\/g, '/')
    if (name === manifestEntry.entryName) continue
    if (!name.startsWith(overridePrefix)) continue
    if (writeZipEntry(versionDir, entry, name.slice(overridePrefix.length))) extracted++
  }

  recordPackMods(versionDir)

  opts.onProgress({ stage: 'finish', message: '整合包导入完成', current: 1, total: 1 })
  const failedNote = failures.length ? `，${failures.length} 个文件下载失败（可稍后重试）` : ''
  return {
    ok: true,
    versionId: id,
    name: displayName,
    loader: loader.type,
    mcVersion,
    message: `CurseForge 整合包「${displayName}」导入完成，共 ${files.length} 个文件${failedNote}，覆盖文件 ${extracted} 个`,
  }
}

async function importMrpack(
  zip: AdmZip,
  indexEntry: AdmZip.IZipEntry,
  gameDir: string,
  opts: ImportModpackOptions,
): Promise<ModpackImportResult> {
  let index: MrpackIndex
  try {
    index = JSON.parse(indexEntry.getData().toString('utf-8')) as MrpackIndex
  } catch {
    return { ok: false, message: '整合包描述文件（modrinth.index.json）解析失败' }
  }

  const deps = index.dependencies || {}
  const mcVersion = deps.minecraft
  if (!mcVersion) return { ok: false, message: '整合包未声明 Minecraft 版本' }

  const displayName = sanitizeName(index.name || path.basename(opts.filePath, path.extname(opts.filePath)))
  opts.onProgress({ stage: 'modpack', message: `准备导入整合包「${displayName}」…`, current: 0, total: 0 })

  // 记录导入前的版本目录，稍后清理安装过程新增的中间版本
  const beforeVersions = new Set(scanVersions(gameDir).map((v) => v.id))

  // ---- 1. 安装原版与加载器 ----
  let baseVersion = mcVersion
  try {
    if (deps['fabric-loader']) {
      baseVersion = await installFabric(
        gameDir,
        mcVersion,
        deps['fabric-loader'],
        opts.source,
        opts.onProgress,
        undefined,
        opts.signal,
      )
    } else if (deps.neoforge) {
      const javaPath = await resolveJavaPath(opts.javaPath, mcVersion)
      baseVersion = await installNeoForge({
        mc: mcVersion,
        version: deps.neoforge,
        gameDir,
        javaPath,
        source: opts.source,
        onProgress: opts.onProgress,
        targetId: `${mcVersion}-neoforge-${deps.neoforge}`,
        signal: opts.signal,
      })
    } else if (deps.forge) {
      const javaPath = await resolveJavaPath(opts.javaPath, mcVersion)
      baseVersion = await installForge({
        mc: mcVersion,
        version: deps.forge,
        gameDir,
        javaPath,
        source: opts.source,
        onProgress: opts.onProgress,
        targetId: `${mcVersion}-forge-${deps.forge}`,
        signal: opts.signal,
      })
    } else if (deps.quilt) {
      return { ok: false, message: '暂不支持 Quilt 整合包，请使用 Fabric / Forge / NeoForge 整合包' }
    } else {
      await installVersion({
        versionId: mcVersion,
        gameDir,
        source: opts.source,
        onProgress: opts.onProgress,
        signal: opts.signal,
      })
    }
  } catch (err) {
    if (err instanceof CancelledError) throw err
    log('error', `整合包加载器安装失败：${(err as Error).message}`)
    return { ok: false, message: `安装整合包加载器失败：${(err as Error).message}` }
  }

  // ---- 2. 创建整合包版本（继承加载器版本，自动隔离） ----
  const id = uniqueVersionId(gameDir, displayName)
  const versionDir = createVersionEntry(
    gameDir,
    id,
    baseVersion,
    displayName,
    {
      source: 'modrinth',
      mcVersion,
      loader: deps.neoforge ? 'neoforge' : deps.forge ? 'forge' : deps['fabric-loader'] ? 'fabric' : 'vanilla',
    },
    mcVersion,
  )
  // 核心与加载器已合并进实例目录：清理安装过程新增的版本，避免列表出现三个核心
  cleanupImportedVersions(gameDir, id, beforeVersions)

  // ---- 3. 下载整合包文件 ----
  const failures = await downloadPool(versionDir, index.files || [], opts.onProgress, opts.signal)

  // ---- 4. 解压 overrides ----
  const basePrefix = indexEntry.entryName.replace(/modrinth\.index\.json$/i, '')
  const overridesPrefixes = [
    `${basePrefix}overrides/`,
    `${basePrefix}client-overrides/`,
  ]
  let extracted = 0
  for (const entry of zip.getEntries()) {
    const name = entry.entryName.replace(/\\/g, '/')
    const prefix = overridesPrefixes.find((p) => name.startsWith(p))
    if (!prefix) continue
    if (writeZipEntry(versionDir, entry, name.slice(prefix.length))) extracted++
  }

  recordPackMods(versionDir)

  opts.onProgress({ stage: 'finish', message: '整合包导入完成', current: 1, total: 1 })
  const failedNote = failures.length ? `，${failures.length} 个文件下载失败（可稍后重试）` : ''
  return {
    ok: true,
    versionId: id,
    name: displayName,
    loader: deps.neoforge ? 'neoforge' : deps.forge ? 'forge' : deps['fabric-loader'] ? 'fabric' : 'vanilla',
    mcVersion,
    message: `整合包「${displayName}」导入完成，共 ${(index.files || []).length} 个文件${failedNote}，覆盖文件 ${extracted} 个`,
  }
}

async function importGenericZip(
  zip: AdmZip,
  gameDir: string,
  opts: ImportModpackOptions,
): Promise<ModpackImportResult> {
  if (!opts.fallbackVersionId) {
    return {
      ok: false,
      message: '该压缩包不是 Modrinth 整合包，请先在版本管理中安装并选择一个基础版本，再导入。',
    }
  }
  const base = opts.fallbackVersionId
  const displayName = sanitizeName(
    path.basename(opts.filePath, path.extname(opts.filePath)),
  )
  opts.onProgress({ stage: 'modpack', message: `正在解压「${displayName}」…`, current: 0, total: 0 })

  const entries = zip.getEntries()
  const prefix = commonRootPrefix(entries)
  const id = uniqueVersionId(gameDir, displayName)
  const versionDir = createVersionEntry(gameDir, id, base, displayName, {
    source: 'zip',
    fallback: base,
  })

  let count = 0
  for (const entry of entries) {
    let name = entry.entryName.replace(/\\/g, '/')
    if (!name || entry.isDirectory) continue
    if (prefix && name.startsWith(prefix)) name = name.slice(prefix.length)
    // 兼容 CurseForge 的 overrides/ 与 HMCL 导出的 minecraft/ 结构
    name = name.replace(/^(overrides|client-overrides|minecraft)\//i, '')
    if (writeZipEntry(versionDir, entry, name)) count++
  }

  if (count === 0) {
    return { ok: false, message: '压缩包内没有可导入的文件' }
  }

  recordPackMods(versionDir)

  opts.onProgress({ stage: 'finish', message: '整合包导入完成', current: 1, total: 1 })
  return {
    ok: true,
    versionId: id,
    name: displayName,
    mcVersion: undefined,
    message: `整合包「${displayName}」已导入，共解压 ${count} 个文件（基于 ${base}）`,
  }
}
