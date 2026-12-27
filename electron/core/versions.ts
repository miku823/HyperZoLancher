import fs from 'node:fs'
import path from 'node:path'
import { shell } from 'electron'
import AdmZip from 'adm-zip'
import { librariesDir, versionsDir, resolveGameDir } from './paths'
import { checkRules } from './rules'
import type { LocalVersion, LoaderType, VersionType } from '../../src/shared/types'

export interface RawVersionJson {
  id?: string
  type?: string
  inheritsFrom?: string
  mainClass?: string
  minecraftArguments?: string
  arguments?: {
    game?: any[]
    jvm?: any[]
  }
  libraries?: any[]
  assetIndex?: { id: string; url: string; sha1?: string; size?: number; totalSize?: number }
  assets?: string
  downloads?: Record<string, { url?: string; sha1?: string; size?: number; path?: string }>
  javaVersion?: { component: string; majorVersion: number }
  releaseTime?: string
  time?: string
  [key: string]: any
}

export function versionJsonPath(gameDir: string, id: string): string {
  return path.join(versionsDir(gameDir), id, `${id}.json`)
}

/** 加载器侧车文件路径：记录加载器信息，核心 JSON 被重装覆盖时仍能恢复 */
export function loaderSidecarPath(gameDir: string, id: string): string {
  return path.join(versionsDir(gameDir), id, '.loader.json')
}

interface LoaderSidecar {
  loader: string
  version?: string
  json: RawVersionJson
}

function readLoaderSidecar(gameDir: string, id: string): LoaderSidecar | null {
  const p = loaderSidecarPath(gameDir, id)
  if (!fs.existsSync(p)) return null
  try {
    const data = JSON.parse(fs.readFileSync(p, 'utf-8'))
    return data && data.json ? (data as LoaderSidecar) : null
  } catch {
    return null
  }
}

/** 保存加载器信息（加载器与核心合并后写入，便于自动恢复与识别） */
export function writeLoaderSidecar(
  gameDir: string,
  id: string,
  info: Omit<LoaderSidecar, 'json'> & { json: RawVersionJson },
): void {
  fs.writeFileSync(loaderSidecarPath(gameDir, id), JSON.stringify(info, null, 2), 'utf-8')
}

export function readVersionJson(gameDir: string, id: string): RawVersionJson | null {
  const p = versionJsonPath(gameDir, id)
  if (!fs.existsSync(p)) return null
  try {
    return JSON.parse(fs.readFileSync(p, 'utf-8'))
  } catch {
    return null
  }
}

function detectLoader(json: RawVersionJson, id: string): LoaderType {
  const main = (json.mainClass || '').toLowerCase()
  const lower = id.toLowerCase()
  // 加载器与游戏核心合并后版本名仍是原版 ID，需要看依赖库与启动参数来判断
  const libs = (json.libraries || [])
    .map((l: any) => String(l?.name || '').toLowerCase())
    .join(' ')
  const args = JSON.stringify(json.arguments?.game || json.minecraftArguments || '').toLowerCase()
  if (lower.includes('neoforge') || main.includes('neoforge') || libs.includes('net.neoforged')) {
    return 'neoforge'
  }
  // Quilt 的依赖里同样包含 net.fabricmc 的库，必须先于 Fabric 判断
  if (lower.includes('quilt') || main.includes('quiltmc') || libs.includes('org.quiltmc')) {
    return 'quilt'
  }
  if (lower.includes('fabric') || main.includes('fabricmc') || libs.includes('net.fabricmc')) {
    return 'fabric'
  }
  if (
    lower.includes('forge') ||
    main.includes('forge') ||
    libs.includes('net.minecraftforge') ||
    args.includes('forgeclient')
  ) {
    return 'forge'
  }
  if (lower.includes('optifine') || main.includes('optifine') || libs.includes('optifine')) {
    return 'optifine'
  }
  return 'vanilla'
}

/** 递归合并 inheritsFrom 版本，子版本优先 */
export function resolveVersionJson(gameDir: string, id: string, depth = 0): { json: RawVersionJson; chain: string[] } | null {
  if (depth > 8) return null

  // 合并后的加载器信息优先：即使核心 JSON 被重新安装覆盖，加载器也不会丢失
  const sidecar = depth === 0 ? readLoaderSidecar(gameDir, id) : null
  if (sidecar?.json) {
    return { json: { ...sidecar.json, id }, chain: [id] }
  }

  const json = readVersionJson(gameDir, id)
  if (!json) return null

  if (json.inheritsFrom) {
    const parent = resolveVersionJson(gameDir, json.inheritsFrom, depth + 1)
    if (parent) {
      const p = parent.json
      const merged: RawVersionJson = {
        ...p,
        ...json,
        libraries: [...(p.libraries || []), ...(json.libraries || [])],
      }
      if (p.arguments || json.arguments) {
        merged.arguments = {
          game: [...(p.arguments?.game || []), ...(json.arguments?.game || [])],
          jvm: [...(p.arguments?.jvm || []), ...(json.arguments?.jvm || [])],
        }
      }
      if (!json.assetIndex && p.assetIndex) merged.assetIndex = p.assetIndex
      if (!json.javaVersion && p.javaVersion) merged.javaVersion = p.javaVersion
      if (!json.minecraftArguments && p.minecraftArguments) merged.minecraftArguments = p.minecraftArguments
      if (!json.assets && p.assets) merged.assets = p.assets
      return { json: merged, chain: [id, ...parent.chain] }
    }
  }
  return { json, chain: [id] }
}

/** 客户端 jar：自身没有时查找合并记录与父版本 */
export function findClientJar(gameDir: string, id: string): string | null {
  let current: string | undefined = id
  let guard = 0
  while (current && guard++ < 8) {
    const jar = path.join(versionsDir(gameDir), current, `${current}.jar`)
    if (fs.existsSync(jar)) return jar
    const json = readVersionJson(gameDir, current) as
      | { inheritsFrom?: string; jar?: string; hyperzoCore?: string }
      | null
    // 合并后的自定义实例：核心 jar 记录在 hyperzoCore
    if (json?.hyperzoCore && json.hyperzoCore !== current) {
      const coreJar = path.join(versionsDir(gameDir), json.hyperzoCore, `${json.hyperzoCore}.jar`)
      if (fs.existsSync(coreJar)) return coreJar
    }
    // Forge 等加载器 json 的 jar 字段指向原版核心
    if (json?.jar && json.jar !== current) {
      const loaderJar = path.join(versionsDir(gameDir), json.jar, `${json.jar}.jar`)
      if (fs.existsSync(loaderJar)) return loaderJar
    }
    current = json?.inheritsFrom
  }
  return null
}

/** 标准 Minecraft 版本号：正式版、预览版、快照、远古 Beta / Alpha */
export function isStandardVersionId(id: string): boolean {
  const v = (id || '').trim()
  if (!v) return false
  return (
    /^\d+\.\d+(?:\.\d+)?(?:[-_](?:pre|rc|preview)\d*)?$/i.test(v) ||
    /^\d{2}w\d{2}[a-z]$/i.test(v) ||
    /^[ab]\d+\.\d+(?:\.\d+)?[a-z]?$/i.test(v)
  )
}

/** 版本号提取规则，另补 Alpha / Beta 版本 */
const VERSION_PATTERN =
  /(([1-9][0-9]w[0-9]{2}[a-g])|((1|[2-9][0-9])\.[0-9]+(\.[0-9]+)?(-(pre|rc|snapshot-?)[1-9]*| Pre-Release( [1-9])?)?))(_unobfuscated)?/i

function extractVersionName(text: string): string {
  const matched = text.match(VERSION_PATTERN)?.[0]
  if (matched) return matched
  return text.match(/\b[ab]\d+\.\d+(?:\.\d+)?[a-z]?\b/i)?.[0] || ''
}

function findGameArgument(json: RawVersionJson, name: string): string {
  const args = json.arguments?.game || []
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === name && typeof args[i + 1] === 'string') return args[i + 1]
  }
  return ''
}

/**
 * 从加载器版本目录名中解析真实游戏核心版本：
 * 1.20.1-forge-47.3.22 / 1.20.1-forge47.3.22 / 1.20.1-neoforge-47.1.106 → 1.20.1；
 * fabric-loader-0.15.11-1.20.1 → 1.20.1。
 */
export function coreVersionFromLoaderId(id: string): string {
  const value = (id || '').trim()
  if (!value) return ''
  const head = value.match(/^(\d+\.\d+(?:\.\d+)?)[-_ ]?(?:forge|neoforge|fabric|quilt)/i)
  if (head) return head[1]
  // Fabric / Quilt 把核心版本放在末尾，NeoForge 的 20.4.237 不是核心版本，不能按末尾解析
  if (/fabric|quilt/i.test(value)) {
    const tail = value.match(/[-_](\d+\.\d+(?:\.\d+)?)$/)
    if (tail) return tail[1]
  }
  return ''
}

/** 从版本 jar 内嵌的 version.json 读取名称，这是识别自定义命名版本的重要依据 */
function readJarVersionName(versionDir: string, id: string): string {
  const jarPath = path.join(versionDir, `${id}.jar`)
  if (!fs.existsSync(jarPath)) return ''
  try {
    const zip = new AdmZip(jarPath)
    const entry = zip.getEntry('version.json')
    if (!entry) return ''
    const data = JSON.parse(entry.getData().toString('utf-8')) as { name?: string }
    let name = String(data.name || '').trim()
    if (!name || name.length >= 32) return ''
    // 新版 jar 中可能是显示名，例如 26.1 Snapshot 1，转换为发布清单使用的 API 名
    const snapshot = name.match(
      /^((1|[2-9][0-9])\.[0-9]+(\.[0-9]+)?) Snapshot[ -]([1-9][0-9]*)$/i,
    )
    if (snapshot) name = `${snapshot[1]}-snapshot-${snapshot[4]}`
    return name
  } catch {
    return ''
  }
}

/**
 * 按多级元数据优先级识别真正的 Minecraft 核心版本：
 * 安装记录 / clientVersion → HMCL patches → FML 参数 → 继承版本 → 下载地址
 * → 加载器依赖 → jar 字段 → jar 内 version.json → JSON ID → 本地核心比对 → 名称正则。
 */
function detectCoreVersion(
  id: string,
  json: RawVersionJson,
  merged: RawVersionJson,
  versionDir: string,
  jarSize: number | undefined,
  byReleaseTime: Map<string, string>,
  byJarSize: Map<number, string | null>,
): string {
  const recorded = [merged.hyperzoCore, json.hyperzoCore, merged.clientVersion, json.clientVersion]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .find(Boolean)
  // 旧实例可能把加载器目录名记成核心版本（如 1.20.1-forge47.3.22），解析出真实核心
  if (recorded) return coreVersionFromLoaderId(recorded) || recorded
  if (isStandardVersionId(id)) return id
  if (merged.type === 'pending') return 'pending'

  // HMCL 格式：patches 中 id 为 game 的项记录原版版本
  if (Array.isArray(merged.patches)) {
    const gamePatch = merged.patches.find((p: any) => p?.id === 'game')
    if (gamePatch?.version) return String(gamePatch.version)
  }

  // Forge / NeoForge 启动参数
  const fmlVersion = findGameArgument(merged, '--fml.mcVersion')
  if (fmlVersion) return fmlVersion

  // 目录名自带核心版本：1.20.1-forge47.3.22 / 1.20.1-neoforge-47.1.106 等
  const loaderIdCore = coreVersionFromLoaderId(id)
  if (loaderIdCore) return loaderIdCore

  // 继承版本；LiteLoader 等格式优先使用 jar 字段
  const inherit = String(json.inheritsFrom || merged.inheritsFrom || '').trim()
  if (inherit) {
    const inherited = String(merged.jar || json.jar || inherit).trim()
    return coreVersionFromLoaderId(inherited) || inherited
  }

  // 旧版客户端下载地址中直接包含版本号
  const downloadMatch = JSON.stringify(merged.downloads || {}).match(
    /launcher\.mojang\.com\/mc\/game\/([^/"]+)/i,
  )
  if (downloadMatch?.[1]) return downloadMatch[1]

  // 从 Forge / OptiFine / Fabric / Quilt 的依赖坐标中识别核心版本
  // 坐标里的版本必须带核心前缀（1.20.1-47.3.22），避免把 47.3.22 当成核心版本
  const librariesText = JSON.stringify(merged.libraries || [])
  const libraryPatterns = [
    /net\.minecraftforge:(?:forge|fmlloader):(1\.\d+(?:\.\d+)?)(?=[-_])/i,
    /optifine:OptiFine:(1\.\d+(?:\.\d+)?)(?=[-_])/i,
    /(?:fabricmc|quiltmc):intermediary:([^\\"/:]+)/i,
  ]
  for (const pattern of libraryPatterns) {
    const matched = librariesText.match(pattern)?.[1]
    if (matched) return matched
  }

  const jarField = String(merged.jar || json.jar || '').trim()
  if (jarField) return jarField

  const jarVersionName = readJarVersionName(versionDir, id)
  if (jarVersionName) return jarVersionName

  const jsonId = extractVersionName(String(merged.id || json.id || ''))
  if (jsonId) return jsonId

  // 本地原版核心比对作为补充：发布时间相同，或 jar 大小唯一匹配
  const releaseTime = String(merged.releaseTime || json.releaseTime || '')
  const byTime = releaseTime ? byReleaseTime.get(releaseTime) : ''
  if (byTime) return byTime
  if (jarSize) {
    const bySize = byJarSize.get(jarSize)
    if (typeof bySize === 'string') return bySize
  }

  // 最后回退：从文件夹名或去除 libraries 后的 JSON 文本提取版本号
  const folderMatch = extractVersionName(id)
  if (folderMatch) return folderMatch
  const withoutLibraries = { ...merged }
  delete withoutLibraries.libraries
  return extractVersionName(JSON.stringify(withoutLibraries))
}

export function scanVersions(gameDirInput?: string): LocalVersion[] {
  const gameDir = resolveGameDir(gameDirInput)
  const root = versionsDir(gameDir)
  if (!fs.existsSync(root)) return []

  let dirs: fs.Dirent[]
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }

  interface Entry {
    id: string
    json: RawVersionJson
    merged: RawVersionJson
    dir: string
  }

  // 第一遍：读取所有版本信息，同时为「自定义名称」的版本准备核心版本反查索引
  const entries: Entry[] = []
  for (const d of dirs) {
    if (!d.isDirectory()) continue
    const id = d.name
    const jsonPath = path.join(root, id, `${id}.json`)
    if (!fs.existsSync(jsonPath)) continue
    let json: RawVersionJson
    try {
      json = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'))
    } catch {
      continue
    }
    const resolved = resolveVersionJson(gameDir, id)
    entries.push({ id, json, merged: resolved?.json || json, dir: path.join(root, id) })
  }

  // 核心版本反查索引：发布日期 / 客户端 jar 大小 → 标准版本号
  const byReleaseTime = new Map<string, string>()
  const byJarSize = new Map<number, string | null>()
  const jarSizes = new Map<string, number>()
  for (const e of entries) {
    const jar = path.join(e.dir, `${e.id}.jar`)
    try {
      if (fs.existsSync(jar)) jarSizes.set(e.id, fs.statSync(jar).size)
    } catch {
      /* 忽略无法读取的 jar */
    }
    if (!isStandardVersionId(e.id)) continue
    const rt = e.merged.releaseTime || e.json.releaseTime
    if (rt && !byReleaseTime.has(rt)) byReleaseTime.set(rt, e.id)
    const size = jarSizes.get(e.id)
    if (size) {
      // 多个标准版本 jar 大小相同时记为 null，表示无法唯一确定，避免误判
      byJarSize.set(size, byJarSize.has(size) ? null : e.id)
    }
  }

  const result: LocalVersion[] = []
  for (const e of entries) {
    const { id, json, merged } = e
    const jar = path.join(e.dir, `${id}.jar`)
    const hasJar = fs.existsSync(jar) || !!findClientJar(gameDir, id)
    result.push({
      id,
      type: ((json.type as VersionType) || 'release') as VersionType,
      releaseTime: merged.releaseTime || json.releaseTime || '',
      javaVersion: merged.javaVersion?.majorVersion,
      loader: detectLoader(merged, id),
      dir: e.dir,
      hasJar,
      inheritsFrom: json.inheritsFrom,
      size: jarSizes.get(id) || 0,
      coreVersion: detectCoreVersion(id, json, merged, e.dir, jarSizes.get(id), byReleaseTime, byJarSize),
    })
  }

  result.sort((a, b) => {
    const ta = a.releaseTime ? Date.parse(a.releaseTime) : 0
    const tb = b.releaseTime ? Date.parse(b.releaseTime) : 0
    return tb - ta
  })
  return result
}

export async function deleteVersion(gameDirInput: string | undefined, id: string): Promise<boolean> {
  const gameDir = resolveGameDir(gameDirInput)
  const dir = path.join(versionsDir(gameDir), id)
  if (!fs.existsSync(dir)) return false
  try {
    // 删除到系统回收站，误删后可以手动恢复
    await shell.trashItem(dir)
    return true
  } catch {
    return false
  }
}

/** Maven 坐标 -> 磁盘相对路径 */
export function mavenToPath(name: string): string {
  const parts = name.split(':')
  const [group, artifact, version, classifier] = parts
  const groupPath = group.replace(/\./g, '/')
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.jar`
  return `${groupPath}/${artifact}/${version}/${file}`
}

export function normalizeLibraryPath(p: string): string {
  return p.replace(/\//g, path.sep)
}

export interface VersionSelfCheck {
  ok: boolean
  mainClass?: string
  libraries: number
  missingLibraries: string[]
  hasClientJar: boolean
  message: string
}

/**
 * 后台静默自检：不启动游戏，只解析合并后的版本信息，
 * 校验主类、依赖库与客户端 jar 是否完整。
 */
export function selfCheckVersion(gameDir: string, id: string): VersionSelfCheck {
  const resolved = resolveVersionJson(gameDir, id)
  if (!resolved) {
    return {
      ok: false,
      libraries: 0,
      missingLibraries: [],
      hasClientJar: false,
      message: `版本 ${id} 无法解析，请重新安装`,
    }
  }
  const json = resolved.json
  const libRoot = librariesDir(gameDir)
  const missing: string[] = []
  let total = 0
  for (const lib of json.libraries || []) {
    if (!checkRules(lib.rules)) continue
    if (lib.natives) continue
    const rel: string = lib.downloads?.artifact?.path || (lib.name ? mavenToPath(lib.name) : '')
    if (!rel) continue
    total++
    if (!fs.existsSync(path.join(libRoot, normalizeLibraryPath(rel)))) missing.push(rel)
  }
  const hasClientJar = !!findClientJar(gameDir, id)
  const mainClass: string | undefined = json.mainClass
  const ok = !!mainClass && hasClientJar && missing.length === 0
  const parts = [
    `主类 ${mainClass || '缺失'}`,
    `依赖库 ${total - missing.length}/${total}`,
    hasClientJar ? '客户端 jar 正常' : '缺少客户端 jar',
  ]
  if (missing.length) parts.push(`缺失：${missing.slice(0, 3).join('、')}`)
  return {
    ok,
    mainClass,
    libraries: total,
    missingLibraries: missing,
    hasClientJar,
    message: `版本 ${id} 自检${ok ? '通过' : '发现异常'}：${parts.join('，')}`,
  }
}
