import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { versionsDir } from './paths'
import { instanceBackupRoot } from './instanceBackups'
import { backupRoot } from './saves'
import { log } from './log'
import type {
  DiskCleanKind,
  DiskCleanResult,
  DiskUsagePart,
  DiskUsageReport,
  InstanceDiskUsage,
} from '../../src/shared/types'

/**
 * 磁盘占用统计与清理：
 * 分项统计游戏目录、版本、依赖库、资源、备份与启动器缓存的占用，
 * 并支持清理游戏日志、崩溃报告、缓存与多余的旧备份。
 */

const MAX_VISITS = 200000
const DEFAULT_KEEP_BACKUPS = 3

/** 让出一次事件循环：磁盘扫描动辄几万文件，必须保持窗口与其它 IPC 可响应 */
function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

async function dirSize(dir: string): Promise<number> {
  let total = 0
  let visited = 0
  const walk = async (current: string): Promise<void> => {
    if (visited > MAX_VISITS) return
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      visited++
      if (visited > MAX_VISITS) return
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else {
        try {
          total += (await fs.promises.stat(full)).size
        } catch {
          /* 文件可能已被删除 */
        }
      }
      // 每处理一批文件让出事件循环，避免界面与其它页面操作被阻塞
      if (visited % 300 === 0) await yieldToLoop()
    }
  }
  await walk(dir)
  return total
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function listVersionDirs(rootDir: string): string[] {
  const dir = versionsDir(rootDir)
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

function backupDirs(): string[] {
  const dirs = new Set<string>()
  try {
    dirs.add(instanceBackupRoot())
  } catch {
    /* 目录不可用 */
  }
  try {
    dirs.add(backupRoot())
  } catch {
    /* 目录不可用 */
  }
  return [...dirs]
}

function launcherCacheDir(): string {
  return path.join(app.getPath('userData'), 'cache')
}

/** 可清理目录：根目录日志 / 崩溃报告 / 缓存，以及各实例下的日志与崩溃报告 */
function cleanableDirs(rootDir: string, kind: 'logs' | 'crashReports' | 'cache'): string[] {
  const dirs: string[] = []
  if (kind === 'cache') {
    dirs.push(path.join(rootDir, 'cache'), launcherCacheDir())
    return dirs
  }
  const sub = kind === 'logs' ? 'logs' : 'crash-reports'
  dirs.push(path.join(rootDir, sub))
  for (const id of listVersionDirs(rootDir)) {
    dirs.push(path.join(versionsDir(rootDir), id, sub))
  }
  return dirs
}

function groupKey(file: string): string {
  const base = path.basename(file, path.extname(file))
  const stripped = base.replace(/-(?:恢复前-)?\d{8}-\d{6}(?:-\d+)?$/i, '')
  return stripped || base
}

interface BackupPlan {
  keep: string[]
  remove: string[]
  bytes: number
}

function planOldBackups(keep: number): BackupPlan {
  const plan: BackupPlan = { keep: [], remove: [], bytes: 0 }
  for (const dir of backupDirs()) {
    let files: string[] = []
    try {
      files = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.zip'))
        .map((entry) => path.join(dir, entry.name))
    } catch {
      continue
    }
    const groups = new Map<string, Array<{ file: string; time: number; size: number }>>()
    for (const file of files) {
      let stat: fs.Stats
      try {
        stat = fs.statSync(file)
      } catch {
        continue
      }
      const key = groupKey(file)
      const list = groups.get(key) || []
      list.push({ file, time: stat.mtimeMs, size: stat.size })
      groups.set(key, list)
    }
    for (const list of groups.values()) {
      list.sort((a, b) => b.time - a.time)
      for (let index = 0; index < list.length; index++) {
        if (index < keep) plan.keep.push(list[index].file)
        else {
          plan.remove.push(list[index].file)
          plan.bytes += list[index].size
        }
      }
    }
  }
  return plan
}

async function clearDir(dir: string): Promise<number> {
  let freed = 0
  let entries: fs.Dirent[]
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let index = 0
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    try {
      if (entry.isDirectory()) {
        freed += await dirSize(full)
        await fs.promises.rm(full, { recursive: true, force: true })
      } else {
        freed += (await fs.promises.stat(full)).size
        await fs.promises.rm(full, { force: true })
      }
    } catch (err) {
      log('warn', `清理 ${full} 失败：${(err as Error).message}`)
    }
    if (++index % 20 === 0) await yieldToLoop()
  }
  return freed
}

/** 统计磁盘占用：异步遍历并定期让出事件循环，扫描期间界面保持可操作 */
export async function scanDiskUsage(args: {
  rootDir: string
  versionId?: string
}): Promise<DiskUsageReport> {
  const { rootDir } = args
  const versions = versionsDir(rootDir)
  const parts: DiskUsagePart[] = []
  const push = async (key: string, label: string, dir: string) => {
    const size = await dirSize(dir)
    if (size > 0) parts.push({ key, label, size })
    await yieldToLoop()
  }
  await push('versions', '游戏实例', versions)
  await push('libraries', '依赖库', path.join(rootDir, 'libraries'))
  await push('assets', '游戏资源', path.join(rootDir, 'assets'))
  await push('mods', '全局模组', path.join(rootDir, 'mods'))
  await push('saves', '全局存档', path.join(rootDir, 'saves'))
  let backupsSize = 0
  for (const dir of backupDirs()) backupsSize += await dirSize(dir)
  if (backupsSize > 0) parts.push({ key: 'backups', label: '实例与存档备份', size: backupsSize })
  await push('cache', '启动器缓存', launcherCacheDir())

  const instances: InstanceDiskUsage[] = []
  for (const id of listVersionDirs(rootDir)) {
    if (args.versionId && id !== args.versionId) continue
    const dir = path.join(versionsDir(rootDir), id)
    instances.push({
      versionId: id,
      total: await dirSize(dir),
      mods: await dirSize(path.join(dir, 'mods')),
      saves: await dirSize(path.join(dir, 'saves')),
      logs: await dirSize(path.join(dir, 'logs')),
    })
    await yieldToLoop()
  }
  instances.sort((a, b) => b.total - a.total)

  const sumDirs = async (kind: 'logs' | 'crashReports' | 'cache') => {
    let total = 0
    for (const dir of cleanableDirs(rootDir, kind)) total += await dirSize(dir)
    return total
  }
  const cleanable: Record<DiskCleanKind, number> = {
    logs: await sumDirs('logs'),
    crashReports: await sumDirs('crashReports'),
    cache: await sumDirs('cache'),
    oldBackups: planOldBackups(DEFAULT_KEEP_BACKUPS).bytes,
  }

  return {
    time: Date.now(),
    gameDir: rootDir,
    total: parts.reduce((sum, part) => sum + part.size, 0),
    parts,
    instances,
    cleanable,
  }
}

const KIND_LABEL: Record<DiskCleanKind, string> = {
  logs: '游戏日志',
  crashReports: '崩溃报告',
  cache: '启动器缓存',
  oldBackups: '旧备份',
}

/** 清理指定项，返回释放的字节数；异步删除避免阻塞界面 */
export async function cleanDisk(args: {
  rootDir: string
  kinds: DiskCleanKind[]
  keepBackups?: number
}): Promise<DiskCleanResult> {
  const keep = Math.max(1, args.keepBackups ?? DEFAULT_KEEP_BACKUPS)
  const detail: Array<{ kind: DiskCleanKind; freed: number }> = []
  let freed = 0

  for (const kind of args.kinds) {
    let amount = 0
    if (kind === 'oldBackups') {
      const plan = planOldBackups(keep)
      for (const file of plan.remove) {
        try {
          await fs.promises.rm(file, { force: true })
        } catch (err) {
          log('warn', `删除旧备份失败：${file} (${(err as Error).message})`)
        }
        await yieldToLoop()
      }
      amount = plan.bytes
    } else {
      for (const dir of cleanableDirs(args.rootDir, kind)) {
        amount += await clearDir(dir)
      }
    }
    detail.push({ kind, freed: amount })
    freed += amount
  }

  const changed = detail.filter((item) => item.freed > 0)
  return {
    ok: true,
    freed,
    detail,
    message: changed.length
      ? `已清理${changed.map((item) => KIND_LABEL[item.kind]).join('、')}，释放 ${formatSize(freed)}`
      : '没有可清理的内容',
  }
}

/** 供主进程直接格式化的简易体积文本 */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
}
