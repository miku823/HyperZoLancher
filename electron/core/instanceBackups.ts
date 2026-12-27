import fs from 'node:fs'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { app } from 'electron'
import { ensureDir, versionsDir } from './paths'
import { coreVersionFromLoaderId } from './versions'
import type { InstanceBackup } from '../../src/shared/types'

const GAME_DIRECTORIES = ['mods', 'config', 'saves', 'shaderpacks', 'resourcepacks']
const GAME_FILES = ['options.txt', 'optionsof.txt', 'optionsshaders.txt', 'servers.dat']
const GAME_ENTRIES = new Set([...GAME_DIRECTORIES, ...GAME_FILES].map((name) => name.toLowerCase()))

interface InstanceManifest {
  format: 'hyperzo-instance'
  formatVersion: 1
  versionId: string
  coreVersion: string
  time: number
}

interface RestoreEntry {
  entry: AdmZip.IZipEntry
  section: 'version' | 'game'
  relativePath: string
  directory: boolean
}

export function instanceBackupRoot(): string {
  return ensureDir(path.join(app.getPath('userData'), 'backups', 'instances'))
}

function isReservedWindowsName(name: string): boolean {
  const base = name.split('.')[0]
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)
}

function isValidVersionId(name: string): boolean {
  return (
    !!name &&
    name === name.trim() &&
    name !== '.' &&
    name !== '..' &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
    !/[. ]$/.test(name) &&
    !path.isAbsolute(name) &&
    !path.win32.isAbsolute(name) &&
    !isReservedWindowsName(name)
  )
}

function resolveVersionDir(rootDir: string, versionId: string): string {
  if (!isValidVersionId(versionId)) throw new Error('版本名称为空或包含 Windows 非法字符')
  const root = path.resolve(versionsDir(rootDir))
  const target = path.resolve(root, versionId)
  if (target === root || !target.startsWith(root + path.sep)) throw new Error('版本名称包含非法路径')
  return target
}

function resolveInside(root: string, relativePath: string): string {
  const rootPath = path.resolve(root)
  const target = path.resolve(rootPath, relativePath)
  if (target !== rootPath && !target.startsWith(rootPath + path.sep)) {
    throw new Error('备份包含路径穿越条目')
  }
  return target
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function samePath(a: string, b: string): boolean {
  const left = path.resolve(a)
  const right = path.resolve(b)
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function timestamp(time: number): string {
  const date = new Date(time)
  const pad = (value: number, length = 2) => String(value).padStart(length, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`
}

function safeFilePart(name: string): string {
  let cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 80)
    .replace(/[. ]+$/g, '')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') cleaned = 'instance'
  if (isReservedWindowsName(cleaned)) cleaned = `_${cleaned}`
  return cleaned
}

function nextBackupFile(root: string, versionId: string, time: number, beforeRestore: boolean): string {
  const base = `${safeFilePart(versionId)}${beforeRestore ? '-恢复前' : ''}-${timestamp(time)}`
  let file = path.join(root, `${base}.zip`)
  let index = 2
  while (fs.existsSync(file)) file = path.join(root, `${base}-${index++}.zip`)
  return file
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

function detectCoreVersion(versionDir: string, versionId: string): string {
  const json = readJson(path.join(versionDir, `${versionId}.json`))
  const sidecar = readJson(path.join(versionDir, '.loader.json'))
  const loaderJson = sidecar?.json
  const loader = loaderJson && typeof loaderJson === 'object' && !Array.isArray(loaderJson)
    ? (loaderJson as Record<string, unknown>)
    : null
  const modpack = readJson(path.join(versionDir, 'modpack.json'))
  const candidates = [
    json?.hyperzoCore,
    loader?.hyperzoCore,
    json?.clientVersion,
    loader?.clientVersion,
    json?.jar,
    loader?.jar,
    json?.inheritsFrom,
    loader?.inheritsFrom,
    modpack?.base,
    json?.id,
    loader?.id,
    versionId,
  ]
  const raw =
    candidates.find((value): value is string => typeof value === 'string' && !!value.trim()) || versionId
  // 旧数据可能把加载器目录名记成核心版本，统一解析成真实核心
  return coreVersionFromLoaderId(raw) || raw
}

function addFolder(
  zip: AdmZip,
  sourceDir: string,
  zipDir: string,
  excludedRootEntries?: Set<string>,
): void {
  zip.addFile(`${zipDir.replace(/\/$/, '')}/`, Buffer.alloc(0))
  const entries = fs.readdirSync(sourceDir, { withFileTypes: true })
  for (const entry of entries) {
    if (excludedRootEntries?.has(entry.name.toLowerCase())) continue
    const source = path.join(sourceDir, entry.name)
    const target = `${zipDir.replace(/\/$/, '')}/${entry.name}`
    if (entry.isDirectory()) addFolder(zip, source, target)
    else if (entry.isFile()) zip.addFile(target, fs.readFileSync(source))
  }
}

function writeInstanceBackup(
  args: { rootDir: string; instanceDir: string; versionId: string },
  beforeRestore = false,
): InstanceBackup {
  const versionDir = resolveVersionDir(args.rootDir, args.versionId)
  if (!isDirectory(versionDir)) throw new Error('版本目录不存在')
  if (!isDirectory(args.instanceDir)) throw new Error('实例目录不存在')

  const time = Date.now()
  const coreVersion = detectCoreVersion(versionDir, args.versionId)
  const manifest: InstanceManifest = {
    format: 'hyperzo-instance',
    formatVersion: 1,
    versionId: args.versionId,
    coreVersion,
    time,
  }
  const root = instanceBackupRoot()
  const file = nextBackupFile(root, args.versionId, time, beforeRestore)
  const zip = new AdmZip()
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf-8'))

  // 版本隔离时核心与游戏文件同目录，按用途分到两个 zip 目录，避免重复。
  const isolated = samePath(args.instanceDir, versionDir)
  addFolder(zip, versionDir, 'version', isolated ? GAME_ENTRIES : undefined)
  zip.addFile('game/', Buffer.alloc(0))
  for (const name of GAME_DIRECTORIES) {
    const source = path.join(args.instanceDir, name)
    if (isDirectory(source)) addFolder(zip, source, `game/${name}`)
  }
  for (const name of GAME_FILES) {
    const source = path.join(args.instanceDir, name)
    if (isFile(source)) zip.addFile(`game/${name}`, fs.readFileSync(source))
  }

  try {
    zip.writeZip(file)
    return {
      file,
      name: args.versionId,
      versionId: args.versionId,
      coreVersion,
      size: fs.statSync(file).size,
      time,
    }
  } catch (error) {
    try {
      fs.rmSync(file, { force: true })
    } catch {
      /* 保留原始写入错误 */
    }
    throw error
  }
}

export function createInstanceBackup(args: {
  rootDir: string
  instanceDir: string
  versionId: string
}): InstanceBackup {
  return writeInstanceBackup(args)
}

function parseManifest(zip: AdmZip): InstanceManifest {
  const entry = zip.getEntry('manifest.json')
  if (!entry || entry.isDirectory) throw new Error('备份缺少 manifest.json')
  const value: unknown = JSON.parse(entry.getData().toString('utf-8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('备份清单格式异常')
  const manifest = value as Partial<InstanceManifest>
  if (manifest.format !== 'hyperzo-instance' || manifest.formatVersion !== 1) {
    throw new Error('不支持的实例备份格式')
  }
  if (typeof manifest.versionId !== 'string' || !isValidVersionId(manifest.versionId)) {
    throw new Error('备份清单中的版本名称无效')
  }
  if (typeof manifest.coreVersion !== 'string' || !manifest.coreVersion.trim()) {
    throw new Error('备份清单中的核心版本无效')
  }
  if (typeof manifest.time !== 'number' || !Number.isFinite(manifest.time) || manifest.time < 0) {
    throw new Error('备份清单中的时间无效')
  }
  return manifest as InstanceManifest
}

export function listInstanceBackups(): InstanceBackup[] {
  const root = instanceBackupRoot()
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const list: InstanceBackup[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.zip')) continue
    const file = path.join(root, entry.name)
    try {
      const manifest = parseManifest(new AdmZip(file))
      list.push({
        file,
        name: manifest.versionId,
        versionId: manifest.versionId,
        coreVersion: manifest.coreVersion,
        size: fs.statSync(file).size,
        time: manifest.time,
      })
    } catch {
      /* 损坏或格式不受支持的压缩包不显示 */
    }
  }
  return list.sort((a, b) => b.time - a.time)
}

function validArchiveSegment(segment: string): boolean {
  return (
    !!segment &&
    segment !== '.' &&
    segment !== '..' &&
    !/[<>:"|?*\x00-\x1f]/.test(segment) &&
    !/[. ]$/.test(segment) &&
    !isReservedWindowsName(segment)
  )
}

function collectRestoreEntries(zip: AdmZip): RestoreEntry[] {
  const result: RestoreEntry[] = []
  for (const entry of zip.getEntries()) {
    const raw = entry.entryName
    if (!raw || raw.includes('\0') || /^[a-z]:/i.test(raw) || /^[\\/]/.test(raw)) {
      throw new Error('备份包含非法绝对路径')
    }
    const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '')
    const segments = normalized.split('/')
    if (!segments.every(validArchiveSegment)) throw new Error('备份包含路径穿越或非法文件名')
    const directory = entry.isDirectory || /[\\/]$/.test(raw)
    if (normalized === 'manifest.json') {
      if (directory) throw new Error('备份清单结构异常')
      continue
    }
    const section = segments.shift()
    if (section !== 'version' && section !== 'game') throw new Error('备份包含未知顶层条目')
    const relativePath = segments.join('/')
    if (!relativePath && !directory) throw new Error('备份条目结构异常')
    result.push({ entry, section, relativePath, directory })
  }
  if (!result.some((item) => item.section === 'version' && !item.directory)) {
    throw new Error('备份缺少版本核心文件')
  }
  return result
}

function restoredPath(item: RestoreEntry, sourceVersionId: string, targetVersionId: string): string {
  if (item.section === 'version' && sourceVersionId !== targetVersionId) {
    if (item.relativePath === `${sourceVersionId}.json`) return `${targetVersionId}.json`
    if (item.relativePath === `${sourceVersionId}.jar`) return `${targetVersionId}.jar`
  }
  return item.relativePath
}

function updateRestoredVersionId(staging: string, sourceVersionId: string, targetVersionId: string): void {
  if (sourceVersionId === targetVersionId) return
  const versionJson = readJson(path.join(staging, `${targetVersionId}.json`))
  if (versionJson) {
    versionJson.id = targetVersionId
    fs.writeFileSync(
      path.join(staging, `${targetVersionId}.json`),
      JSON.stringify(versionJson, null, 2),
      'utf-8',
    )
  }
  const sidecarPath = path.join(staging, '.loader.json')
  const sidecar = readJson(sidecarPath)
  const loaderJson = sidecar?.json
  if (loaderJson && typeof loaderJson === 'object' && !Array.isArray(loaderJson)) {
    Object.assign(loaderJson, { id: targetVersionId })
    fs.writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 2), 'utf-8')
  }
}

export function restoreInstanceBackup(args: {
  file: string
  rootDir: string
  targetVersionId?: string
}): { ok: boolean; message: string; versionId?: string } {
  let staging = ''
  let previous = ''
  try {
    if (!isFile(args.file)) return { ok: false, message: '备份文件不存在' }
    const zip = new AdmZip(args.file)
    const manifest = parseManifest(zip)
    const targetVersionId = args.targetVersionId?.trim() ? args.targetVersionId : manifest.versionId
    const target = resolveVersionDir(args.rootDir, targetVersionId)
    const entries = collectRestoreEntries(zip)
    const parent = ensureDir(versionsDir(args.rootDir))

    if (fs.existsSync(target)) {
      writeInstanceBackup(
        { rootDir: args.rootDir, instanceDir: target, versionId: targetVersionId },
        true,
      )
    }

    staging = fs.mkdtempSync(path.join(parent, '.instance-restore-'))
    const outputs = new Set<string>()
    for (const item of entries) {
      const relativePath = restoredPath(item, manifest.versionId, targetVersionId)
      const destination = resolveInside(staging, relativePath)
      if (item.directory) {
        ensureDir(destination)
        continue
      }
      const outputKey = process.platform === 'win32' ? destination.toLowerCase() : destination
      if (outputs.has(outputKey)) throw new Error('备份包含重复的目标文件路径')
      outputs.add(outputKey)
      ensureDir(path.dirname(destination))
      fs.writeFileSync(destination, item.entry.getData())
    }
    updateRestoredVersionId(staging, manifest.versionId, targetVersionId)

    if (fs.existsSync(target)) {
      previous = `${staging}-previous`
      fs.renameSync(target, previous)
    }
    try {
      fs.renameSync(staging, target)
    } catch (error) {
      if (previous && fs.existsSync(previous) && !fs.existsSync(target)) {
        fs.renameSync(previous, target)
        previous = ''
      }
      throw error
    }
    staging = ''
    if (previous) {
      try {
        fs.rmSync(previous, { recursive: true, force: true })
      } catch {
        /* 安全 zip 已生成，旧目录清理失败不影响恢复结果 */
      }
      previous = ''
    }
    return { ok: true, message: `已恢复实例「${targetVersionId}」`, versionId: targetVersionId }
  } catch (error) {
    return { ok: false, message: `恢复失败：${(error as Error).message}` }
  } finally {
    if (staging) {
      try {
        fs.rmSync(staging, { recursive: true, force: true })
      } catch {
        /* 临时目录可稍后由系统清理 */
      }
    }
  }
}

export function deleteInstanceBackup(file: string): boolean {
  try {
    fs.rmSync(file, { force: true })
    return true
  } catch {
    return false
  }
}
