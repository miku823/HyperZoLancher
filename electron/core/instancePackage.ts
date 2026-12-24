import fs from 'node:fs'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { ensureDir, versionsDir } from './paths'
import { log } from './log'
import type { InstancePackageInfo } from '../../src/shared/types'

/**
 * 实例标准化导入导出：
 * 导出为带 instance.json 清单的 zip，版本核心、模组与配置在 version/ 下，
 * 世界与游戏设置按需放在 game/ 下；导入时还原为独立实例。
 */

const FORMAT = 'hyperzo-instance-package'
const FORMAT_VERSION = 1

/** 属于游戏数据（放到 game/），避免与 version/ 重复 */
const GAME_DIRECTORIES = ['mods', 'config', 'saves', 'shaderpacks', 'resourcepacks']
const GAME_FILES = ['options.txt', 'optionsof.txt', 'optionsshaders.txt', 'servers.dat']
const GAME_ENTRIES = new Set([...GAME_DIRECTORIES, ...GAME_FILES].map((name) => name.toLowerCase()))
/** 导出时可安全跳过的临时与日志目录 */
const SKIP_DIRECTORIES = new Set(['logs', 'crash-reports', 'screenshots', '.mixin.out'])

interface InstancePackageManifest {
  format: typeof FORMAT
  formatVersion: number
  versionId: string
  name: string
  mcVersion?: string
  loader?: string
  inheritsFrom?: string
  type?: string
  includeSaves: boolean
  createdAt: number
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function isReservedWindowsName(name: string): boolean {
  const base = name.split('.')[0]
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)
}

function validSegment(segment: string): boolean {
  return (
    !!segment &&
    segment !== '.' &&
    segment !== '..' &&
    !/[<>:"|?*\x00-\x1f]/.test(segment) &&
    !/[. ]$/.test(segment) &&
    !isReservedWindowsName(segment)
  )
}

function validVersionId(name: string): boolean {
  return (
    !!name &&
    name === name.trim() &&
    name !== '.' &&
    name !== '..' &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
    !/[. ]$/.test(name) &&
    !isReservedWindowsName(name)
  )
}

function sanitizeName(name: string): string {
  const cleaned = (name || 'instance')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[\r\n\t]/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  return cleaned.slice(0, 48) || 'instance'
}

function uniqueVersionId(rootDir: string, base: string): string {
  let id = base
  let index = 2
  while (fs.existsSync(path.join(versionsDir(rootDir), id))) {
    id = `${base}-${index++}`
  }
  return id
}

function addFolder(
  zip: AdmZip,
  sourceDir: string,
  zipDir: string,
  skip?: Set<string>,
  skipDirs?: Set<string>,
): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(sourceDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const lower = entry.name.toLowerCase()
    if (skip?.has(lower)) continue
    const source = path.join(sourceDir, entry.name)
    const target = `${zipDir}/${entry.name}`
    if (entry.isDirectory()) {
      if (skipDirs?.has(lower)) continue
      addFolder(zip, source, target, undefined, skipDirs)
    } else if (entry.isFile()) {
      try {
        zip.addFile(target, fs.readFileSync(source))
      } catch {
        /* 文件被占用时跳过 */
      }
    }
  }
}

/** 读取实例元信息，用于包清单展示 */
function readInstanceMeta(versionDir: string, versionId: string): Partial<InstancePackageManifest> {
  const versionJson = readJson(path.join(versionDir, `${versionId}.json`))
  const modpack = readJson(path.join(versionDir, 'modpack.json'))
  const inheritsFrom =
    (typeof versionJson?.inheritsFrom === 'string' && versionJson.inheritsFrom) ||
    (typeof modpack?.base === 'string' && modpack.base) ||
    undefined
  const mcVersion =
    (typeof modpack?.mcVersion === 'string' && modpack.mcVersion) ||
    (typeof versionJson?.clientVersion === 'string' && versionJson.clientVersion) ||
    (typeof versionJson?.inheritsFrom === 'string' && versionJson.inheritsFrom) ||
    undefined
  return {
    name: (typeof modpack?.name === 'string' && modpack.name) || versionId,
    mcVersion,
    loader: (typeof modpack?.loader === 'string' && modpack.loader) || undefined,
    inheritsFrom,
    type: (typeof versionJson?.type === 'string' && versionJson.type) || 'custom',
  }
}

export interface ExportInstanceOptions {
  rootDir: string
  versionId: string
  instanceDir: string
  /** 目标 zip 路径 */
  file: string
  /** 是否包含世界存档 */
  includeSaves: boolean
}

/** 导出实例包 */
export function exportInstancePackage(opts: ExportInstanceOptions): InstancePackageInfo {
  if (!validVersionId(opts.versionId)) throw new Error('版本名称包含非法字符，无法导出')
  const versionDir = path.join(versionsDir(opts.rootDir), opts.versionId)
  if (!isDirectory(versionDir)) throw new Error('实例目录不存在')
  const target = path.resolve(opts.file)
  ensureDir(path.dirname(target))

  const createdAt = Date.now()
  const meta = readInstanceMeta(versionDir, opts.versionId)
  const manifest: InstancePackageManifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    versionId: opts.versionId,
    name: meta.name || opts.versionId,
    mcVersion: meta.mcVersion,
    loader: meta.loader,
    inheritsFrom: meta.inheritsFrom,
    type: meta.type,
    includeSaves: opts.includeSaves,
    createdAt,
  }

  const zip = new AdmZip()
  zip.addFile('instance.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8'))
  // 版本核心与配置文件
  addFolder(zip, versionDir, 'version', GAME_ENTRIES, SKIP_DIRECTORIES)
  // 游戏数据：模组、配置、资源包与（可选的）世界
  zip.addFile('game/', Buffer.alloc(0))
  for (const name of GAME_DIRECTORIES) {
    if (!opts.includeSaves && name === 'saves') continue
    const source = path.join(opts.instanceDir, name)
    if (isDirectory(source)) addFolder(zip, source, `game/${name}`)
  }
  for (const name of GAME_FILES) {
    const source = path.join(opts.instanceDir, name)
    if (fs.existsSync(source) && fs.statSync(source).isFile()) {
      try {
        zip.addFile(`game/${name}`, fs.readFileSync(source))
      } catch {
        /* 忽略被占用的设置文件 */
      }
    }
  }
  // 版本隔离时核心目录即游戏目录，上面的循环已经从 instanceDir 收集了模组与配置

  zip.writeZip(target)
  const size = fs.statSync(target).size
  log('info', `已导出实例包 ${opts.versionId} → ${target}（${size} 字节）`)
  return {
    file: target,
    name: manifest.name,
    versionId: opts.versionId,
    mcVersion: manifest.mcVersion,
    loader: manifest.loader,
    size,
    time: createdAt,
  }
}

function parseManifest(zip: AdmZip): InstancePackageManifest {
  const entry = zip.getEntry('instance.json')
  if (!entry || entry.isDirectory) throw new Error('实例包缺少 instance.json')
  const value: unknown = JSON.parse(entry.getData().toString('utf-8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('实例包清单格式异常')
  const manifest = value as Partial<InstancePackageManifest>
  if (manifest.format !== FORMAT || manifest.formatVersion !== FORMAT_VERSION) {
    throw new Error('不支持的实例包格式')
  }
  if (typeof manifest.versionId !== 'string' || !validVersionId(manifest.versionId)) {
    throw new Error('实例包中的版本名称无效')
  }
  return manifest as InstancePackageManifest
}

/** 导入实例包，返回导入后的版本 ID */
export function importInstancePackage(args: {
  file: string
  rootDir: string
  targetVersionId?: string
}): { ok: boolean; message: string; versionId?: string } {
  let staging = ''
  try {
    if (!fs.existsSync(args.file)) return { ok: false, message: '实例包文件不存在' }
    const zip = new AdmZip(args.file)
    const manifest = parseManifest(zip)
    const base = args.targetVersionId?.trim()
      ? sanitizeName(args.targetVersionId.trim())
      : sanitizeName(manifest.versionId)
    const versionId = uniqueVersionId(args.rootDir, base)
    const parent = ensureDir(versionsDir(args.rootDir))
    staging = fs.mkdtempSync(path.join(parent, '.instance-package-'))

    let files = 0
    for (const entry of zip.getEntries()) {
      const raw = entry.entryName.replace(/\\/g, '/')
      if (!raw || raw.includes('\0') || /^[a-z]:/i.test(raw) || raw.startsWith('/')) {
        throw new Error('实例包包含非法绝对路径')
      }
      const normalized = raw.replace(/\/+$/, '')
      if (normalized === 'instance.json') continue
      if (/(^|\/)__MACOSX(\/|$)/.test(normalized) || /(^|\/)\.DS_Store$/.test(normalized)) continue
      const segments = normalized.split('/')
      if (!segments.every(validSegment)) throw new Error('实例包包含路径穿越或非法文件名')
      const section = segments.shift()
      if (section !== 'version' && section !== 'game') continue
      const relative = segments.join('/')
      if (!relative) continue
      const destination = path.resolve(staging, relative)
      if (!destination.startsWith(path.resolve(staging) + path.sep)) {
        throw new Error('实例包包含路径穿越条目')
      }
      if (entry.isDirectory || /\/$/.test(raw)) {
        ensureDir(destination)
        continue
      }
      ensureDir(path.dirname(destination))
      fs.writeFileSync(destination, entry.getData())
      files++
    }

    if (files === 0) throw new Error('实例包内没有可导入的文件')

    // 修正版本 JSON 的 ID，并补一份实例标记，确保按独立实例启动
    const versionJsonPath = path.join(staging, `${manifest.versionId}.json`)
    const versionJson = readJson(versionJsonPath)
    if (!versionJson) {
      fs.writeFileSync(
        path.join(staging, `${versionId}.json`),
        JSON.stringify(
          {
            id: versionId,
            inheritsFrom: manifest.inheritsFrom || manifest.mcVersion || versionId,
            type: manifest.type || 'custom',
            releaseTime: new Date().toISOString(),
            time: new Date().toISOString(),
          },
          null,
          2,
        ),
        'utf-8',
      )
    } else {
      versionJson.id = versionId
      if (typeof versionJson.jar === 'string' && versionJson.jar.startsWith(`${manifest.versionId}.`)) {
        const nextJar = `${versionId}${versionJson.jar.slice(manifest.versionId.length)}`
        try {
          fs.renameSync(path.join(staging, versionJson.jar), path.join(staging, nextJar))
          versionJson.jar = nextJar
        } catch {
          /* 忽略 */
        }
      }
      try {
        fs.rmSync(versionJsonPath, { force: true })
      } catch {
        /* 忽略 */
      }
      fs.writeFileSync(
        path.join(staging, `${versionId}.json`),
        JSON.stringify(versionJson, null, 2),
        'utf-8',
      )
    }

    const modpack = readJson(path.join(staging, 'modpack.json'))
    fs.writeFileSync(
      path.join(staging, 'modpack.json'),
      JSON.stringify(
        {
          ...(modpack || {}),
          name: manifest.name || versionId,
          importedAt: Date.now(),
          base: manifest.inheritsFrom || manifest.mcVersion || versionId,
          source: 'package',
          mcVersion: manifest.mcVersion,
          loader: manifest.loader,
        },
        null,
        2,
      ),
      'utf-8',
    )

    const target = path.join(versionsDir(args.rootDir), versionId)
    fs.renameSync(staging, target)
    staging = ''
    log('info', `已导入实例包「${manifest.name || versionId}」→ ${versionId}`)
    return {
      ok: true,
      message: `已导入实例包「${manifest.name || versionId}」为版本 ${versionId}${
        manifest.includeSaves ? '（含世界存档）' : ''
      }`,
      versionId,
    }
  } catch (error) {
    return { ok: false, message: `导入实例包失败：${(error as Error).message}` }
  } finally {
    if (staging) {
      try {
        fs.rmSync(staging, { recursive: true, force: true })
      } catch {
        /* 临时目录可稍后清理 */
      }
    }
  }
}
