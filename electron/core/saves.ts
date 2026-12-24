import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import AdmZip from 'adm-zip'
import { app } from 'electron'
import { ensureDir } from './paths'
import { log } from './log'
import type { SaveBackup, SaveEntry } from '../../src/shared/types'

/**
 * 存档管理与备份：
 * 存档损坏、整合包覆盖是常见的数据丢失原因，这里提供存档列表与 zip 备份/恢复。
 */

/** 备份目录：启动器数据目录下的 backups/saves */
export function backupRoot(): string {
  return ensureDir(path.join(app.getPath('userData'), 'backups', 'saves'))
}

/** 从 level.dat（gzip + NBT）中按标签名取字符串值，用于读世界名称与版本 */
function readTagString(buf: Buffer, tag: string): string | undefined {
  const key = Buffer.from(tag, 'utf8')
  let index = buf.indexOf(key)
  while (index > 0) {
    // 结构：[TAG_String(0x08)][名称长度 2 字节][名称][值长度 2 字节][值]
    const tagPos = index - 3
    if (tagPos >= 0 && buf[tagPos] === 0x08 && buf.readUInt16BE(tagPos + 1) === key.length) {
      const dataStart = index + key.length
      if (dataStart + 2 <= buf.length) {
        const len = buf.readUInt16BE(dataStart)
        if (len > 0 && len <= 512 && dataStart + 2 + len <= buf.length) {
          return buf.toString('utf8', dataStart + 2, dataStart + 2 + len)
        }
      }
    }
    index = buf.indexOf(key, index + 1)
  }
  return undefined
}

function readLevelInfo(saveDir: string): { name?: string; versionName?: string } {
  try {
    const raw = fs.readFileSync(path.join(saveDir, 'level.dat'))
    const data = zlib.gunzipSync(raw)
    return { name: readTagString(data, 'LevelName'), versionName: readTagString(data, 'Version') }
  } catch {
    return {}
  }
}

function dirSize(dir: string, budget = 4000): number {
  let total = 0
  let visited = 0
  const walk = (current: string) => {
    if (visited > budget) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      visited++
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else {
        try {
          total += fs.statSync(full).size
        } catch {
          /* 文件可能已被删除 */
        }
      }
    }
  }
  walk(dir)
  return total
}

/** 列出存档目录下的所有世界 */
export function listSaves(savesDir: string): SaveEntry[] {
  if (!fs.existsSync(savesDir)) return []
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(savesDir, { withFileTypes: true })
  } catch {
    return []
  }
  const list: SaveEntry[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const full = path.join(savesDir, entry.name)
    if (!fs.existsSync(path.join(full, 'level.dat'))) continue
    const info = readLevelInfo(full)
    let lastPlayed = 0
    try {
      lastPlayed = fs.statSync(path.join(full, 'level.dat')).mtimeMs
    } catch {
      /* 忽略 */
    }
    list.push({
      id: entry.name,
      name: info.name || entry.name,
      path: full,
      size: dirSize(full),
      lastPlayed,
      versionName: info.versionName,
    })
  }
  return list.sort((a, b) => b.lastPlayed - a.lastPlayed)
}

function stamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes(),
  )}${pad(d.getSeconds())}`
}

/** 备份某个存档到备份目录 */
export function backupSave(savesDir: string, saveId: string): SaveBackup {
  const saveDir = path.join(savesDir, saveId)
  if (!fs.existsSync(path.join(saveDir, 'level.dat'))) {
    throw new Error('该存档不存在或已损坏（缺少 level.dat）')
  }
  const root = backupRoot()
  const file = path.join(root, `${saveId}-${stamp()}.zip`)
  const zip = new AdmZip()
  zip.addLocalFolder(saveDir, saveId)
  zip.writeZip(file)
  log('info', `已备份存档 ${saveId} → ${file}`)
  return {
    file,
    name: saveId,
    size: fs.statSync(file).size,
    time: Date.now(),
  }
}

/** 列出全部备份（按时间倒序） */
export function listBackups(): SaveBackup[] {
  const root = backupRoot()
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const list: SaveBackup[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.zip')) continue
    const file = path.join(root, entry.name)
    let size = 0
    let time = Date.now()
    try {
      const st = fs.statSync(file)
      size = st.size
      time = st.mtimeMs
    } catch {
      /* 忽略 */
    }
    // 文件名格式：<存档名>-<时间戳>.zip
    const base = entry.name.replace(/\.zip$/i, '')
    const matched = base.match(/^(.*)-(\d{8}-\d{6})$/)
    list.push({ file, name: matched ? matched[1] : base, size, time })
  }
  return list.sort((a, b) => b.time - a.time)
}

/** 从备份恢复存档；目标已存在时先改名保留，避免直接覆盖 */
export function restoreBackup(file: string, savesDir: string): { ok: boolean; message: string } {
  if (!fs.existsSync(file)) return { ok: false, message: '备份文件不存在' }
  ensureDir(savesDir)
  try {
    const zip = new AdmZip(file)
    const entries = zip.getEntries()
    const rootEntry = entries.find((e) => e.entryName.includes('/'))
    const rootName = rootEntry ? rootEntry.entryName.split('/')[0] : ''
    if (!rootName) return { ok: false, message: '备份文件结构异常' }
    const target = path.join(savesDir, rootName)
    if (fs.existsSync(target)) {
      fs.renameSync(target, path.join(savesDir, `${rootName}-恢复前-${stamp()}`))
    }
    zip.extractAllTo(savesDir, true)
    log('info', `已从备份恢复存档 ${rootName}`)
    return { ok: true, message: `已恢复存档「${rootName}」` }
  } catch (err) {
    return { ok: false, message: `恢复失败：${(err as Error).message}` }
  }
}

export function deleteBackup(file: string): boolean {
  try {
    fs.rmSync(file, { force: true })
    return true
  } catch {
    return false
  }
}
