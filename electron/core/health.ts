import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import AdmZip from 'adm-zip'
import type {
  DownloadProgress,
  DownloadStage,
  HealthCheck,
  HealthCheckId,
  HealthReport,
  LoaderType,
  LocalVersion,
} from '../../src/shared/types'
import { isCancelled, throwIfCancelled } from './cancel'
import { downloadFile, ensureVersionJson } from './download'
import { detectJava, pickJava, probeJava, requiredJavaMajor } from './java'
import { librariesDir, versionsDir, totalMemoryMB, freeMemoryMB } from './paths'
import { checkRules } from './rules'
import {
  findClientJar,
  mavenToPath,
  normalizeLibraryPath,
  readVersionJson,
  resolveVersionJson,
  scanVersions,
  selfCheckVersion,
  versionJsonPath,
  type RawVersionJson,
} from './versions'

interface HealthArgs {
  rootDir: string
  instanceDir: string
  versionId: string
  javaPath?: string
  /** 当前实例的内存上限（MB），用于内存检查 */
  memoryMB?: number
}

interface RepairArgs extends HealthArgs {
  id: HealthCheckId
  onProgress: (p: DownloadProgress) => void
  signal?: AbortSignal
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function javaError(required: number, message: string, detail: string): HealthCheck {
  return {
    id: 'java',
    title: 'Java 运行时',
    status: 'error',
    message,
    detail,
    repairable: true,
  }
}

async function inspectJava(
  versionId: string,
  version: LocalVersion | undefined,
  json: RawVersionJson | undefined,
  javaPath?: string,
): Promise<HealthCheck> {
  const required = requiredJavaMajor(
    version?.coreVersion || versionId,
    json?.javaVersion?.majorVersion ?? version?.javaVersion,
  )
  const effective = javaPath?.trim() || ''

  if (effective) {
    const info = await probeJava(effective)
    if (!info) {
      return javaError(
        required,
        '当前配置的 Java 无法执行',
        `路径：${effective}\n该版本需要 Java ${required} 或更高。请重新选择运行时，或由主进程下载安装。`,
      )
    }
    if (info.major < required) {
      let suggestion = ''
      try {
        const alternative = pickJava(await detectJava(), required)
        if (alternative && alternative.major >= required) {
          suggestion = `\n检测到可用替代运行时：${alternative.path}（Java ${alternative.major}）`
        }
      } catch {
        // 自动探测失败不改变当前 Java 不满足要求的结论。
      }
      return javaError(
        required,
        `Java 版本过低（当前 ${info.major}，需要 ${required}）`,
        `${effective}\n当前版本：${info.version}。请切换 Java，或由主进程下载安装匹配的运行时。${suggestion}`,
      )
    }
    return {
      id: 'java',
      title: 'Java 运行时',
      status: 'ok',
      message: `Java ${info.major} 满足版本要求`,
      detail: `${info.path}\n${info.version} · ${info.vendor} · ${info.arch}；要求 Java ${required} 或更高。`,
      repairable: false,
    }
  }

  let detected
  try {
    detected = await detectJava()
  } catch (err) {
    return javaError(
      required,
      'Java 自动检测失败',
      `${errorMessage(err)}\n该版本需要 Java ${required} 或更高，请手动指定运行时或由主进程安装。`,
    )
  }
  const picked = pickJava(detected, required)
  if (!picked) {
    return javaError(
      required,
      '未检测到可用的 Java',
      `该版本需要 Java ${required} 或更高。检查报告的 Java 项可由主进程调用运行时下载功能修复。`,
    )
  }
  if (picked.major < required) {
    return javaError(
      required,
      `未找到 Java ${required} 或更高版本`,
      `自动选择到的最高可用版本为 Java ${picked.major}：${picked.path}\n请由主进程下载安装匹配的运行时。`,
    )
  }
  return {
    id: 'java',
    title: 'Java 运行时',
    status: 'ok',
    message: `已检测到 Java ${picked.major}`,
    detail: `${picked.path}\n${picked.version} · ${picked.vendor}；要求 Java ${required} 或更高。`,
    repairable: false,
  }
}

function inheritanceProblem(rootDir: string, versionId: string): string {
  const seen = new Set<string>([versionId])
  let json = readVersionJson(rootDir, versionId)
  while (json?.inheritsFrom) {
    const parentId = json.inheritsFrom.trim()
    if (!parentId) return `版本 ${json.id || versionId} 的 inheritsFrom 为空`
    if (seen.has(parentId)) return `版本继承链存在循环：${[...seen, parentId].join(' -> ')}`
    seen.add(parentId)
    json = readVersionJson(rootDir, parentId)
    if (!json) return `父版本 ${parentId} 的 JSON 缺失或无法解析`
  }
  return ''
}

function inspectVersion(rootDir: string, versionId: string): HealthCheck {
  const resolved = resolveVersionJson(rootDir, versionId)
  if (!resolved) {
    return {
      id: 'version',
      title: '游戏版本',
      status: 'error',
      message: '版本 JSON 缺失或无法解析',
      detail: `无法读取 ${versionJsonPath(rootDir, versionId)}。为避免破坏加载器配置，不会直接覆盖现有 JSON 或 .loader.json。`,
      repairable: false,
    }
  }

  let self: ReturnType<typeof selfCheckVersion>
  try {
    self = selfCheckVersion(rootDir, versionId)
  } catch (err) {
    return {
      id: 'version',
      title: '游戏版本',
      status: 'error',
      message: '版本信息无法完成自检',
      detail: errorMessage(err),
      repairable: false,
    }
  }

  const parentProblem = inheritanceProblem(rootDir, versionId)
  const problems: string[] = []
  if (parentProblem) problems.push(parentProblem)
  if (!self.mainClass) problems.push('缺少启动主类 mainClass')
  if (!self.hasClientJar) problems.push('缺少客户端 jar')
  if (self.missingLibraries.length) problems.push(`缺少 ${self.missingLibraries.length} 个依赖库`)

  if (problems.length) {
    const missing = self.missingLibraries.slice(0, 5).join('\n')
    return {
      id: 'version',
      title: '游戏版本',
      status: 'error',
      message: problems.join('；'),
      detail: `${self.message}${missing ? `\n缺失依赖：\n${missing}` : ''}`,
      repairable: Boolean(parentProblem || !self.hasClientJar || self.missingLibraries.length),
    }
  }
  return {
    id: 'version',
    title: '游戏版本',
    status: 'ok',
    message: '版本文件完整',
    detail: self.message,
    repairable: false,
  }
}

interface ModJarInfo {
  fileName: string
  filePath: string
  enabled: boolean
  corrupt: boolean
  known: boolean
  displayName: string
  loaders: Set<string>
}

interface ModInspection {
  check: HealthCheck
  disablePaths: string[]
}

/** 让出事件循环，避免逐个解压 Mod Jar 时阻塞主进程导致界面卡死 */
const yieldTick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** 按大小与修改时间缓存 Jar 解析结果，未变化的文件不再重复解压 */
const modJarCache = new Map<
  string,
  { size: number; mtimeMs: number; info: Omit<ModJarInfo, 'fileName' | 'filePath' | 'enabled'> }
>()

function parseModJar(buffer: Buffer): Omit<ModJarInfo, 'fileName' | 'filePath' | 'enabled'> {
  const result = {
    corrupt: false,
    known: false,
    displayName: '',
    loaders: new Set<string>(),
  }
  const zip = new AdmZip(buffer)
  zip.getEntries()
  const read = (entryName: string): string | null => {
    const entry = zip.getEntry(entryName)
    return entry ? entry.getData().toString('utf8') : null
  }

  const fabricText = read('fabric.mod.json')
  if (fabricText !== null) {
    result.known = true
    result.loaders.add('fabric')
    try {
      const fabric = JSON.parse(fabricText.replace(/^\uFEFF/, ''))
      result.displayName = String(fabric.name || fabric.id || '').trim()
    } catch {
      return { ...result, corrupt: true }
    }
  }

  const quiltText = read('quilt.mod.json')
  if (quiltText !== null) {
    result.known = true
    result.loaders.add('quilt')
    try {
      const quilt = JSON.parse(quiltText.replace(/^\uFEFF/, ''))
      const loader = quilt.quilt_loader
      result.displayName =
        result.displayName || String(loader?.metadata?.name || loader?.id || '').trim()
    } catch {
      return { ...result, corrupt: true }
    }
  }

  const neoToml = read('META-INF/neoforge.mods.toml')
  const forgeToml = read('META-INF/mods.toml')
  for (const [text, neoDescriptor] of [
    [neoToml, true],
    [forgeToml, false],
  ] as const) {
    if (text === null) continue
    result.known = true
    const explicitlyNeo = neoDescriptor || /modId\s*=\s*["']neoforge["']/i.test(text)
    result.loaders.add(explicitlyNeo ? 'neoforge' : 'forge')
    const name = text.match(/displayName\s*=\s*(?:"([^"]+)"|'([^']+)')/i)
    result.displayName = result.displayName || String(name?.[1] || name?.[2] || '').trim()
  }

  const mcmodText = read('mcmod.info')
  if (mcmodText !== null) {
    result.known = true
    result.loaders.add('forge')
    try {
      const mcmod = JSON.parse(mcmodText.replace(/^\uFEFF/, ''))
      const first = Array.isArray(mcmod) ? mcmod[0] : mcmod.modList?.[0]
      result.displayName = result.displayName || String(first?.name || first?.modid || '').trim()
    } catch {
      // 旧 Forge 的 mcmod.info 存在非标准 JSON；只标记为名称未知，不误判为损坏。
    }
  }
  return result
}

async function readModJar(
  filePath: string,
  fileName: string,
): Promise<Omit<ModJarInfo, 'fileName' | 'filePath' | 'enabled'>> {
  const empty = { corrupt: false, known: false, displayName: '', loaders: new Set<string>() }
  let size = 0
  let mtimeMs = 0
  try {
    const stat = await fs.promises.stat(filePath)
    size = stat.size
    mtimeMs = stat.mtimeMs
  } catch {
    return { ...empty, corrupt: true }
  }
  const cached = modJarCache.get(filePath)
  if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached.info

  let info: Omit<ModJarInfo, 'fileName' | 'filePath' | 'enabled'>
  try {
    info = size === 0 ? { ...empty, corrupt: true } : parseModJar(await fs.promises.readFile(filePath))
  } catch {
    info = { ...empty, corrupt: true }
  }
  modJarCache.set(filePath, { size, mtimeMs, info })
  return info
}

function loaderMatches(current: LoaderType, modLoaders: Set<string>): boolean {
  if (current === 'unknown' || modLoaders.size === 0) return true
  if (modLoaders.has(current)) return true
  // Quilt 提供 Fabric 兼容层，不能仅凭 Fabric 元数据认定其必然无法启动。
  return current === 'quilt' && modLoaders.has('fabric')
}

function fileList(items: ModJarInfo[]): string {
  const names = items.slice(0, 8).map((item) => item.fileName)
  return `${names.join('、')}${items.length > names.length ? ` 等 ${items.length} 个文件` : ''}`
}

async function inspectMods(instanceDir: string, currentLoader: LoaderType): Promise<ModInspection> {
  const dir = path.join(instanceDir, 'mods')
  if (!fs.existsSync(dir)) {
    return {
      check: {
        id: 'mods',
        title: 'Mod 文件',
        status: 'ok',
        message: '未安装 Mod',
        detail: `${dir} 不存在，按无 Mod 启动。`,
        repairable: false,
      },
      disablePaths: [],
    }
  }

  let entries: fs.Dirent[]
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true })
  } catch (err) {
    return {
      check: {
        id: 'mods',
        title: 'Mod 文件',
        status: 'warn',
        message: '无法读取 mods 目录',
        detail: `${errorMessage(err)}\n这只是检查失败的警告，不会据此禁用任何文件。`,
        repairable: false,
      },
      disablePaths: [],
    }
  }

  const jars: ModJarInfo[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !/\.jar(?:\.disabled)?$/i.test(entry.name)) continue
    const filePath = path.join(dir, entry.name)
    jars.push({
      fileName: entry.name,
      filePath,
      enabled: !/\.disabled$/i.test(entry.name),
      ...(await readModJar(filePath, entry.name)),
    })
    // 每个 Jar 后让出事件循环，检查大量 Mod 时界面仍可操作
    await yieldTick()
  }

  const enabledCorrupt = jars.filter((jar) => jar.enabled && jar.corrupt)
  const disabledCorrupt = jars.filter((jar) => !jar.enabled && jar.corrupt)
  const mismatched = jars.filter(
    (jar) => jar.enabled && !jar.corrupt && jar.known && !loaderMatches(currentLoader, jar.loaders),
  )
  const unknown = jars.filter((jar) => !jar.corrupt && !jar.known)

  const byName = new Map<string, ModJarInfo[]>()
  for (const jar of jars) {
    if (jar.corrupt || !jar.displayName) continue
    const key = jar.displayName.trim().toLocaleLowerCase()
    const group = byName.get(key) || []
    group.push(jar)
    byName.set(key, group)
  }
  const duplicates = [...byName.values()].filter((group) => group.length > 1)

  const errors: string[] = []
  const warnings: string[] = []
  if (enabledCorrupt.length) errors.push(`损坏的启用 Mod：${fileList(enabledCorrupt)}`)
  if (mismatched.length) {
    errors.push(`与当前 ${currentLoader} 加载器明显不匹配的启用 Mod：${fileList(mismatched)}`)
  }
  if (disabledCorrupt.length) warnings.push(`已禁用的损坏 Jar：${fileList(disabledCorrupt)}`)
  if (unknown.length) warnings.push(`无法识别的 Jar：${fileList(unknown)}（仅警告，不自动禁用）`)
  for (const group of duplicates) {
    warnings.push(`重复 displayName「${group[0].displayName}」：${fileList(group)}（仅警告）`)
  }

  const disablePaths = [...enabledCorrupt, ...mismatched].map((jar) => jar.filePath)
  const status = errors.length ? 'error' : warnings.length ? 'warn' : 'ok'
  const message = errors.length
    ? `发现 ${enabledCorrupt.length + mismatched.length} 个可能阻止启动的 Mod 文件`
    : warnings.length
      ? `Mod 检查有 ${warnings.length} 项警告`
      : jars.length
        ? `${jars.length} 个 Mod 文件检查通过`
        : '未安装 Mod'
  return {
    check: {
      id: 'mods',
      title: 'Mod 文件',
      status,
      message,
      detail: [...errors, ...warnings].join('\n') || `${dir}\n未发现损坏、加载器不匹配或重复名称。`,
      repairable: disablePaths.length > 0,
    },
    disablePaths,
  }
}

/** 内存检查：内存上限是否超过物理内存、当前可用内存是否够用 */
function inspectMemory(requiredMB: number | undefined): HealthCheck {
  const total = totalMemoryMB()
  const free = freeMemoryMB()
  const need = requiredMB && requiredMB > 0 ? requiredMB : 2048
  if (need > total) {
    return {
      id: 'memory',
      title: '内存',
      status: 'error',
      message: `内存上限 ${need} MB 超过物理内存 ${total} MB`,
      detail: '请在设置中调小内存上限，否则游戏可能无法启动或立即崩溃。',
      repairable: false,
    }
  }
  if (need > free) {
    return {
      id: 'memory',
      title: '内存',
      status: 'warn',
      message: `可用内存 ${free} MB，低于分配上限 ${need} MB`,
      detail: `物理内存 ${total} MB，当前可用 ${free} MB。关闭其他占用内存的程序，或适当调小内存上限，可降低卡顿与崩溃风险。`,
      repairable: false,
    }
  }
  return {
    id: 'memory',
    title: '内存',
    status: 'ok',
    message: `分配 ${need} MB，可用 ${free} MB`,
    detail: `物理内存 ${total} MB。`,
    repairable: false,
  }
}

/** 磁盘检查：实例所在分区剩余空间是否足够安装与备份 */
async function inspectDisk(dir: string): Promise<HealthCheck> {
  try {
    const stat = await fs.promises.statfs(dir)
    const freeBytes = Number(stat.bavail) * Number(stat.bsize)
    const freeGB = freeBytes / 1024 / 1024 / 1024
    if (freeGB < 1) {
      return {
        id: 'disk',
        title: '磁盘空间',
        status: 'warn',
        message: `实例所在磁盘仅剩 ${freeGB.toFixed(1)} GB`,
        detail: `目录：${dir}\n安装游戏版本、备份实例或下载资源可能因空间不足而失败，建议先清理磁盘。`,
        repairable: false,
      }
    }
    return {
      id: 'disk',
      title: '磁盘空间',
      status: 'ok',
      message: `剩余 ${freeGB.toFixed(1)} GB`,
      detail: `目录：${dir}`,
      repairable: false,
    }
  } catch (err) {
    return {
      id: 'disk',
      title: '磁盘空间',
      status: 'warn',
      message: '无法读取磁盘剩余空间',
      detail: errorMessage(err),
      repairable: false,
    }
  }
}

export async function checkHealth(args: HealthArgs): Promise<HealthReport | null> {
  const versionId = args.versionId.trim()
  if (!versionId) return null

  const versions = scanVersions(args.rootDir)
  const version = versions.find((item) => item.id === versionId)
  const resolved = resolveVersionJson(args.rootDir, versionId)
  const currentLoader = version?.loader || 'unknown'

  const java = await inspectJava(versionId, version, resolved?.json, args.javaPath)
  const versionCheck = inspectVersion(args.rootDir, versionId)
  const mods = (await inspectMods(args.instanceDir, currentLoader)).check
  const memory = inspectMemory(args.memoryMB)
  const disk = await inspectDisk(args.instanceDir)
  const checks = [java, versionCheck, mods, memory, disk]
  return {
    versionId,
    time: Date.now(),
    ok: checks.every((check) => check.status !== 'error'),
    checks,
  }
}

async function ensureParentChain(
  rootDir: string,
  versionId: string,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const seen = new Set<string>([versionId])
  let json = readVersionJson(rootDir, versionId)
  if (!json) throw new Error(`版本 ${versionId} 的 JSON 缺失或无法解析，未覆盖原文件`)

  while (json.inheritsFrom) {
    throwIfCancelled(signal)
    const parentId = json.inheritsFrom.trim()
    if (!parentId) throw new Error(`版本 ${versionId} 的 inheritsFrom 为空`)
    if (seen.has(parentId)) throw new Error(`版本继承链存在循环：${[...seen, parentId].join(' -> ')}`)
    seen.add(parentId)

    const parentPath = versionJsonPath(rootDir, parentId)
    if (!fs.existsSync(parentPath)) {
      onProgress({
        stage: 'manifest',
        message: `获取缺失的父版本 ${parentId} 信息…`,
        current: 0,
        total: 1,
        file: `${parentId}.json`,
      })
      // 仅创建不存在的父版本 JSON；不改写子版本、加载器 JSON 或 sidecar。
      await ensureVersionJson(rootDir, parentId, 'official', onProgress, signal)
    }
    json = readVersionJson(rootDir, parentId)
    if (!json) {
      throw new Error(`父版本 ${parentId} 的 JSON 无法解析；为保留加载器信息，未覆盖现有文件`)
    }
  }
}

interface RepairFile {
  stage: DownloadStage
  label: string
  dest: string
  urls: string[]
  size?: number
  sha1?: string
}

function clientRepairFile(rootDir: string, versionId: string, resolved: RawVersionJson): RepairFile {
  const seen = new Set<string>()
  let current: string | undefined = versionId
  while (current && !seen.has(current)) {
    seen.add(current)
    const raw = readVersionJson(rootDir, current)
    const client = raw?.downloads?.client
    if (client?.url) {
      return {
        stage: 'client',
        label: `${current}.jar`,
        dest: path.join(versionsDir(rootDir), current, `${current}.jar`),
        urls: [client.url],
        size: client.size,
        sha1: client.sha1,
      }
    }
    current = raw?.inheritsFrom
  }

  // sidecar 中保存的是已合并信息；只有无法从原始继承链定位时才回退到当前版本。
  const client = resolved.downloads?.client
  if (!client?.url) throw new Error('版本元数据没有客户端 jar 下载地址，无法安全补齐')
  return {
    stage: 'client',
    label: `${versionId}.jar`,
    dest: path.join(versionsDir(rootDir), versionId, `${versionId}.jar`),
    urls: [client.url],
    size: client.size,
    sha1: client.sha1,
  }
}

function libraryUrls(lib: any, rel: string, artifactUrl?: string): string[] {
  const urls: string[] = []
  if (artifactUrl) urls.push(artifactUrl)
  if (typeof lib.url === 'string' && lib.url.trim()) {
    urls.push(`${lib.url.trim().replace(/\/+$/, '')}/${rel}`)
  }
  if (!lib.downloads && typeof lib.name === 'string') {
    const forge = `https://maven.minecraftforge.net/${rel}`
    const mojang = `https://libraries.minecraft.net/${rel}`
    if (/^net\.(?:minecraftforge|neoforged):/i.test(lib.name)) urls.push(forge, mojang)
    else urls.push(mojang, forge)
  }
  return [...new Set(urls)]
}

function collectLibraryRepairs(rootDir: string, json: RawVersionJson): RepairFile[] {
  const tasks: RepairFile[] = []
  const destinations = new Set<string>()
  for (const lib of json.libraries || []) {
    if (!checkRules(lib.rules) || lib.natives) continue
    const artifact = lib.downloads?.artifact
    let rel = ''
    try {
      rel = artifact?.path || (lib.name ? mavenToPath(lib.name) : '')
    } catch (err) {
      throw new Error(`依赖 ${String(lib.name || '未知')} 的坐标无效：${errorMessage(err)}`)
    }
    if (!rel) continue
    const dest = path.join(librariesDir(rootDir), normalizeLibraryPath(rel))
    if (fs.existsSync(dest) || destinations.has(dest)) continue
    const urls = libraryUrls(lib, rel, artifact?.url)
    if (!urls.length) throw new Error(`依赖 ${lib.name || rel} 没有可用下载地址，未跳过该缺失项`)
    destinations.add(dest)
    tasks.push({
      stage: 'libraries',
      label: String(lib.name || rel),
      dest,
      urls,
      size: typeof artifact?.size === 'number' ? artifact.size : undefined,
      sha1: typeof artifact?.sha1 === 'string' ? artifact.sha1 : undefined,
    })
  }
  return tasks
}

function validateDownload(file: string, task: RepairFile): void {
  const stat = fs.statSync(file)
  if (task.size && stat.size !== task.size) {
    throw new Error(`${task.label} 大小校验失败（期望 ${task.size}，实际 ${stat.size}）`)
  }
  if (task.sha1) {
    const actual = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')
    if (actual.toLowerCase() !== task.sha1.toLowerCase()) {
      throw new Error(`${task.label} SHA-1 校验失败`)
    }
  }
  if (/\.(?:jar|zip)$/i.test(task.dest)) {
    try {
      new AdmZip(file).getEntries()
    } catch {
      throw new Error(`${task.label} 不是可读取的 Jar/ZIP 文件`)
    }
  }
}

async function downloadRepairFile(
  task: RepairFile,
  index: number,
  total: number,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const temporary = `${task.dest}.health-${process.pid}-${Date.now()}.tmp`
  let lastError: unknown
  try {
    for (const url of task.urls) {
      throwIfCancelled(signal)
      try {
        await downloadFile(
          url,
          temporary,
          3,
          task.stage === 'client' ? 300000 : 120000,
          undefined,
          (done, bytesTotal, speed) => {
            onProgress({
              stage: task.stage,
              message: `修复下载 ${task.label}…`,
              current: index,
              total,
              file: path.basename(task.dest),
              bytesDone: done,
              bytesTotal,
              speed,
            })
          },
          signal,
        )
        validateDownload(temporary, task)
        throwIfCancelled(signal)
        if (!fs.existsSync(task.dest)) {
          fs.renameSync(temporary, task.dest)
        } else {
          validateDownload(task.dest, task)
          fs.rmSync(temporary, { force: true })
        }
        onProgress({
          stage: task.stage,
          message: `已补齐 ${task.label}`,
          current: index + 1,
          total,
          file: path.basename(task.dest),
        })
        return
      } catch (err) {
        fs.rmSync(temporary, { force: true })
        if (isCancelled(err)) throw err
        lastError = err
      }
    }
  } catch (err) {
    fs.rmSync(temporary, { force: true })
    throw err
  }
  throw new Error(`${task.label} 下载或校验失败：${errorMessage(lastError)}`)
}

async function repairVersion(args: RepairArgs): Promise<{ ok: boolean; message: string }> {
  const { rootDir, versionId, onProgress, signal } = args
  try {
    throwIfCancelled(signal)
    onProgress({ stage: 'prepare', message: '准备修复版本文件…', current: 0, total: 0 })
    await ensureParentChain(rootDir, versionId, onProgress, signal)
    const resolved = resolveVersionJson(rootDir, versionId)
    if (!resolved) throw new Error('版本 JSON 仍无法解析，修复停止')
    if (!resolved.json.mainClass) throw new Error('合并后的版本信息仍缺少 mainClass，无法自动补写启动主类')

    const tasks: RepairFile[] = []
    if (!findClientJar(rootDir, versionId)) tasks.push(clientRepairFile(rootDir, versionId, resolved.json))
    tasks.push(...collectLibraryRepairs(rootDir, resolved.json))

    for (let index = 0; index < tasks.length; index++) {
      throwIfCancelled(signal)
      await downloadRepairFile(tasks[index], index, tasks.length, onProgress, signal)
    }
    throwIfCancelled(signal)

    const parentProblem = inheritanceProblem(rootDir, versionId)
    const finalCheck = selfCheckVersion(rootDir, versionId)
    if (parentProblem || !finalCheck.ok || !findClientJar(rootDir, versionId)) {
      const remaining = [
        parentProblem,
        !finalCheck.mainClass ? '缺少 mainClass' : '',
        !finalCheck.hasClientJar ? '仍缺少客户端 jar' : '',
        finalCheck.missingLibraries.length ? `仍缺少 ${finalCheck.missingLibraries.length} 个依赖库` : '',
      ].filter(Boolean)
      throw new Error(`修复后自检未通过：${remaining.join('；') || finalCheck.message}`)
    }

    const message = tasks.length
      ? `已下载并校验 ${tasks.length} 个缺失文件，版本修复后自检通过`
      : '客户端 jar、主类和依赖库均完整，无需下载，版本自检通过'
    onProgress({ stage: 'finish', message, current: tasks.length, total: tasks.length })
    return { ok: true, message }
  } catch (err) {
    const cancelled = isCancelled(err)
    const message = cancelled ? '版本修复已取消，未报告为修复成功' : `版本修复失败：${errorMessage(err)}`
    onProgress({ stage: cancelled ? 'cancelled' : 'error', message, current: 0, total: 0 })
    return { ok: false, message }
  }
}

function availableDisabledPath(filePath: string): string {
  const direct = `${filePath}.disabled`
  if (!fs.existsSync(direct)) return direct
  const stem = filePath.replace(/\.jar$/i, '')
  for (let index = 1; ; index++) {
    const candidate = `${stem}.health-${index}.jar.disabled`
    if (!fs.existsSync(candidate)) return candidate
  }
}

async function repairMods(args: RepairArgs): Promise<{ ok: boolean; message: string }> {
  const { rootDir, instanceDir, versionId, onProgress, signal } = args
  try {
    throwIfCancelled(signal)
    const currentLoader = scanVersions(rootDir).find((item) => item.id === versionId)?.loader || 'unknown'
    const before = await inspectMods(instanceDir, currentLoader)
    if (!before.disablePaths.length) {
      const message = before.check.status === 'warn'
        ? '没有可安全自动禁用的 Mod；无法识别或重复名称项仍仅作为警告保留'
        : '没有需要禁用的损坏或加载器不匹配 Mod'
      onProgress({ stage: 'finish', message, current: 0, total: 0 })
      return { ok: true, message }
    }

    const failures: string[] = []
    const total = before.disablePaths.length
    let renamed = 0
    for (let index = 0; index < before.disablePaths.length; index++) {
      throwIfCancelled(signal)
      const source = before.disablePaths[index]
      const file = path.basename(source)
      onProgress({ stage: 'resource', message: `正在禁用 ${file}…`, current: index, total, file })
      if (!fs.existsSync(source)) continue
      try {
        const target = availableDisabledPath(source)
        fs.renameSync(source, target)
        renamed++
      } catch (err) {
        failures.push(`${file}：${errorMessage(err)}`)
      }
    }
    throwIfCancelled(signal)

    const after = await inspectMods(instanceDir, currentLoader)
    if (failures.length || after.check.status === 'error' || after.disablePaths.length) {
      throw new Error(
        `${failures.join('；')}${failures.length && after.disablePaths.length ? '；' : ''}` +
          `${after.disablePaths.length ? `仍有 ${after.disablePaths.length} 个问题文件处于启用状态` : ''}`,
      )
    }
    const message = `已将 ${renamed} 个损坏或加载器不匹配的 Mod 重命名为 .disabled，并通过复查`
    onProgress({ stage: 'finish', message, current: renamed, total })
    return { ok: true, message }
  } catch (err) {
    const cancelled = isCancelled(err)
    const message = cancelled ? 'Mod 修复已取消，未报告为修复成功' : `Mod 修复失败：${errorMessage(err)}`
    onProgress({ stage: cancelled ? 'cancelled' : 'error', message, current: 0, total: 0 })
    return { ok: false, message }
  }
}

export async function repairHealth(args: {
  rootDir: string
  instanceDir: string
  versionId: string
  javaPath?: string
  id: HealthCheckId
  onProgress: (p: DownloadProgress) => void
  signal?: AbortSignal
}): Promise<{ ok: boolean; message: string }> {
  if (args.id === 'java') {
    const message = 'Java 修复需要由主进程调用 Java 下载与安装功能；health 核心不会修改 Java 配置或假报成功'
    args.onProgress({ stage: 'error', message, current: 0, total: 0 })
    return { ok: false, message }
  }
  if (!args.versionId.trim()) return { ok: false, message: '未指定要修复的游戏版本' }
  if (args.id === 'version') return repairVersion(args)
  if (args.id === 'mods') return repairMods(args)
  return { ok: false, message: `不支持的体检修复项：${String(args.id)}` }
}
