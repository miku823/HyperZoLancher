import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import type {
  SaveBackup,
  SaveHealthEntry,
  SaveHealthReport,
  SaveIssue,
} from '../../src/shared/types'

/**
 * 存档体检：
 * 检查 level.dat 是否可读、region 文件头部与体积是否正常，
 * 并统计每个世界是否已有备份，给出修复建议。
 */

const REGION_HEADER_SIZE = 8192
const SECTOR = 4096
/** 单个 region 超过该体积时提示异常（正常世界区块文件通常远小于此值） */
const LARGE_REGION_BYTES = 512 * 1024 * 1024
/** 单个存档超过该体积时提示 */
const LARGE_SAVE_BYTES = 2 * 1024 * 1024 * 1024

function dirSize(dir: string, budget = 20000): number {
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
          /* 文件可能已删除 */
        }
      }
    }
  }
  walk(dir)
  return total
}

/** 读取 level.dat，gzip 解压失败说明文件损坏 */
function inspectLevelDat(saveDir: string): SaveIssue[] {
  const file = path.join(saveDir, 'level.dat')
  const issues: SaveIssue[] = []
  if (!fs.existsSync(file)) {
    issues.push({
      level: 'error',
      title: '缺少 level.dat',
      detail: '世界主记录文件不存在，游戏无法识别该存档。',
      suggestion: '从备份恢复该存档；没有备份时只能删除残留目录。',
    })
    return issues
  }
  try {
    const raw = fs.readFileSync(file)
    if (raw.length === 0) throw new Error('文件为空')
    zlib.gunzipSync(raw)
  } catch (err) {
    issues.push({
      level: 'error',
      title: 'level.dat 无法解析',
      detail: `世界主记录文件读取失败：${(err as Error).message}`,
      suggestion: '优先用存档备份恢复；若有 level.dat_old，可尝试将其改名替换 level.dat。',
    })
  }
  return issues
}

interface RegionInspection {
  chunks: number
  invalid: number
  outOfRange: number
}

function inspectRegionHeader(file: string, size: number): RegionInspection | null {
  let fd: number | null = null
  try {
    fd = fs.openSync(file, 'r')
    const header = Buffer.alloc(REGION_HEADER_SIZE)
    const read = fs.readSync(fd, header, 0, REGION_HEADER_SIZE, 0)
    if (read < REGION_HEADER_SIZE) return null
    const result: RegionInspection = { chunks: 0, invalid: 0, outOfRange: 0 }
    for (let index = 0; index < 1024; index++) {
      const offset = header.readUIntBE(index * 4, 3)
      const sectors = header[index * 4 + 3]
      if (offset === 0 && sectors === 0) continue
      if (sectors === 0) {
        result.invalid++
        continue
      }
      if ((offset + sectors) * SECTOR > size) {
        result.outOfRange++
        continue
      }
      result.chunks++
    }
    return result
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        /* 忽略 */
      }
    }
  }
}

/** 检查 region 目录下的 .mca 文件 */
function inspectRegions(saveDir: string): SaveIssue[] {
  const regionDir = path.join(saveDir, 'region')
  const issues: SaveIssue[] = []
  if (!fs.existsSync(regionDir)) {
    issues.push({
      level: 'warn',
      title: '缺少 region 目录',
      detail: '世界可能只创建了部分结构，或区块数据被删除。',
      suggestion: '进入一次游戏让客户端重新生成区块；若存档刚恢复，请检查备份是否完整。',
    })
    return issues
  }

  let files: string[] = []
  try {
    files = fs
      .readdirSync(regionDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.mca$/i.test(entry.name))
      .map((entry) => entry.name)
  } catch {
    return issues
  }

  if (files.length === 0) {
    issues.push({
      level: 'warn',
      title: '没有区块文件',
      detail: 'region 目录为空，世界内可能没有已生成的地形。',
      suggestion: '进入游戏移动一段距离触发区块生成，或从备份恢复。',
    })
    return issues
  }

  let corrupt: string[] = []
  let misaligned: string[] = []
  let large: string[] = []
  let invalidChunks = 0
  for (const name of files) {
    const file = path.join(regionDir, name)
    let size = 0
    try {
      size = fs.statSync(file).size
    } catch {
      continue
    }
    if (size === 0) {
      corrupt.push(name)
      continue
    }
    if (size % SECTOR !== 0 || size < REGION_HEADER_SIZE) {
      misaligned.push(name)
      continue
    }
    if (size > LARGE_REGION_BYTES) large.push(name)
    const result = inspectRegionHeader(file, size)
    if (!result || result.outOfRange > 0 || result.invalid > 0) {
      corrupt.push(name)
      continue
    }
    invalidChunks += result.invalid
  }

  if (corrupt.length > 0) {
    issues.push({
      level: 'error',
      title: `${corrupt.length} 个区块文件损坏`,
      detail: `区块索引越界或文件为空：${corrupt.slice(0, 5).join('、')}${
        corrupt.length > 5 ? ' 等' : ''
      }`,
      suggestion: '先用备份恢复；无法恢复时可删除损坏的 .mca 文件，让游戏重新生成对应区域。',
    })
  }
  if (misaligned.length > 0) {
    issues.push({
      level: 'warn',
      title: `${misaligned.length} 个区块文件体积异常`,
      detail: `文件长度不是 4KB 的整数倍，可能是写入中断：${misaligned.slice(0, 5).join('、')}${
        misaligned.length > 5 ? ' 等' : ''
      }`,
      suggestion: '先备份该存档再进入游戏；若区块异常，用删除对应 .mca 后重新生成的方式修复。',
    })
  }
  if (large.length > 0) {
    issues.push({
      level: 'warn',
      title: `${large.length} 个区块文件体积过大`,
      detail: `单个 .mca 超过 512MB：${large.slice(0, 3).join('、')}${large.length > 3 ? ' 等' : ''}`,
      suggestion: '检查是否有大量实体或区块被频繁写入；必要时清理实体后重新保存。',
    })
  }
  if (invalidChunks > 0) {
    issues.push({
      level: 'warn',
      title: `${invalidChunks} 个区块索引异常`,
      detail: '区块索引声明了分区数量为 0，读取时可能被跳过。',
      suggestion: '用备份恢复该存档；单个异常区块也可通过删除对应 .mca 重新生成。',
    })
  }
  return issues
}

function countBackups(id: string, backups: SaveBackup[]): number {
  const lower = id.toLowerCase()
  return backups.filter((item) => item.name.toLowerCase() === lower).length
}

function readLevelName(saveDir: string): { name?: string; versionName?: string } {
  // 与 saves.ts 保持一致的简易 NBT 字符串读取，失败时回退文件夹名
  try {
    const raw = fs.readFileSync(path.join(saveDir, 'level.dat'))
    const data = zlib.gunzipSync(raw)
    const pick = (tag: string): string | undefined => {
      const key = Buffer.from(tag, 'utf8')
      let index = data.indexOf(key)
      while (index > 0) {
        const tagPos = index - 3
        if (tagPos >= 0 && data[tagPos] === 0x08 && data.readUInt16BE(tagPos + 1) === key.length) {
          const start = index + key.length
          if (start + 2 <= data.length) {
            const len = data.readUInt16BE(start)
            if (len > 0 && len <= 512 && start + 2 + len <= data.length) {
              return data.toString('utf8', start + 2, start + 2 + len)
            }
          }
        }
        index = data.indexOf(key, index + 1)
      }
      return undefined
    }
    return { name: pick('LevelName'), versionName: pick('Version') }
  } catch {
    return {}
  }
}

/** 对存档目录做一次体检 */
export function checkSaveHealth(savesDir: string, backups: SaveBackup[]): SaveHealthReport {
  const entries: SaveHealthEntry[] = []
  const time = Date.now()
  let directoryEntries: fs.Dirent[] = []
  try {
    directoryEntries = fs.readdirSync(savesDir, { withFileTypes: true })
  } catch {
    return { time, ok: true, entries, totalSize: 0, errorCount: 0, warnCount: 0 }
  }

  for (const entry of directoryEntries) {
    if (!entry.isDirectory()) continue
    const saveDir = path.join(savesDir, entry.name)
    const hasLevel = fs.existsSync(path.join(saveDir, 'level.dat'))
    const hasRegion = fs.existsSync(path.join(saveDir, 'region'))
    if (!hasLevel && !hasRegion) continue

    const issues = [...inspectLevelDat(saveDir), ...inspectRegions(saveDir)]
    const size = dirSize(saveDir)
    const backupCount = countBackups(entry.name, backups)
    if (backupCount === 0) {
      issues.push({
        level: 'warn',
        title: '没有备份',
        detail: '该世界尚未生成任何备份，出现损坏时无法恢复。',
        suggestion: '在存档页点击「备份」生成一次完整备份；重要世界建议定期备份。',
      })
    }
    if (size > LARGE_SAVE_BYTES) {
      issues.push({
        level: 'warn',
        title: '存档体积偏大',
        detail: `世界目录约 ${(size / 1024 / 1024 / 1024).toFixed(2)} GB，备份与读写会明显变慢。`,
        suggestion: '清理无用的截图、日志与旧备份，或删除不再游玩的世界。',
      })
    }

    let lastPlayed = 0
    try {
      lastPlayed = fs.statSync(path.join(saveDir, 'level.dat')).mtimeMs
    } catch {
      /* 忽略 */
    }
    const info = readLevelName(saveDir)
    const status = issues.some((issue) => issue.level === 'error')
      ? 'error'
      : issues.length > 0
        ? 'warn'
        : 'ok'
    entries.push({
      id: entry.name,
      name: info.name || entry.name,
      path: saveDir,
      size,
      lastPlayed,
      versionName: info.versionName,
      status,
      issues,
      hasBackup: backupCount > 0,
    })
  }

  entries.sort((a, b) => {
    if (a.status !== b.status) {
      const weight = { error: 0, warn: 1, ok: 2 }
      return weight[a.status] - weight[b.status]
    }
    return b.lastPlayed - a.lastPlayed
  })
  const errorCount = entries.filter((item) => item.status === 'error').length
  const warnCount = entries.filter((item) => item.status === 'warn').length
  return {
    time,
    ok: errorCount === 0,
    entries,
    totalSize: entries.reduce((sum, item) => sum + item.size, 0),
    errorCount,
    warnCount,
  }
}
