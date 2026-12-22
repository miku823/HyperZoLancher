import fs from 'node:fs'
import path from 'node:path'
import { versionsDir, resolveGameDir } from './paths'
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
  if (lower.includes('fabric') || main.includes('fabricmc') || libs.includes('net.fabricmc')) {
    return 'fabric'
  }
  if (lower.includes('quilt') || main.includes('quiltmc') || libs.includes('org.quiltmc')) {
    return 'quilt'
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

/** 客户端 jar：自身没有时向上找父版本 */
export function findClientJar(gameDir: string, id: string): string | null {
  let current: string | undefined = id
  let guard = 0
  while (current && guard++ < 8) {
    const jar = path.join(versionsDir(gameDir), current, `${current}.jar`)
    if (fs.existsSync(jar)) return jar
    const json = readVersionJson(gameDir, current)
    current = json?.inheritsFrom
  }
  return null
}

export function scanVersions(gameDirInput?: string): LocalVersion[] {
  const gameDir = resolveGameDir(gameDirInput)
  const root = versionsDir(gameDir)
  if (!fs.existsSync(root)) return []

  const result: LocalVersion[] = []
  let dirs: fs.Dirent[]
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }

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
    const merged = resolved?.json || json
    const jar = path.join(root, id, `${id}.jar`)
    const hasJar = fs.existsSync(jar) || !!findClientJar(gameDir, id)
    let size = 0
    try {
      if (fs.existsSync(jar)) size = fs.statSync(jar).size
    } catch {
      /* ignore */
    }
    result.push({
      id,
      type: ((json.type as VersionType) || 'release') as VersionType,
      releaseTime: merged.releaseTime || json.releaseTime || '',
      javaVersion: merged.javaVersion?.majorVersion,
      loader: detectLoader(merged, id),
      dir: path.join(root, id),
      hasJar,
      inheritsFrom: json.inheritsFrom,
      size,
    })
  }

  result.sort((a, b) => {
    const ta = a.releaseTime ? Date.parse(a.releaseTime) : 0
    const tb = b.releaseTime ? Date.parse(b.releaseTime) : 0
    return tb - ta
  })
  return result
}

export function deleteVersion(gameDirInput: string | undefined, id: string): boolean {
  const gameDir = resolveGameDir(gameDirInput)
  const dir = path.join(versionsDir(gameDir), id)
  if (!fs.existsSync(dir)) return false
  fs.rmSync(dir, { recursive: true, force: true })
  return true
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
