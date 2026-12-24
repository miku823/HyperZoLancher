import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { APP_DIR, ensureDir } from './paths'
import { log } from './log'

/**
 * 资源文件去重缓存：同一资源版本只保留一份文件，安装到实例时直接复制。
 * 缓存键由来源、项目、版本与文件类型组成，旁车 .name 文件记录原始文件名。
 * 超过上限时按最后访问时间删除最旧的缓存文件。
 */

const CACHE_DIR = path.join(APP_DIR, 'cache', 'resources')
const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024

export interface ResourceCacheKey {
  provider: string
  projectId: string
  versionId?: string
  type?: string
  /** 原始文件名，用于复制到实例目录时保持命名 */
  fileName?: string
}

function hashOf(key: ResourceCacheKey): string {
  const raw = [key.provider, key.projectId, key.versionId || '', key.type || ''].join('|')
  return crypto.createHash('sha1').update(raw).digest('hex')
}

function providerDir(provider: string): string {
  return ensureDir(path.join(CACHE_DIR, provider.replace(/[^\w-]/g, '_') || 'other'))
}

function metaFile(dir: string, hash: string): string {
  return path.join(dir, `${hash}.name`)
}

/** 查找缓存，命中时返回缓存文件与原始文件名 */
export function findCached(key: ResourceCacheKey): { file: string; fileName: string } | undefined {
  try {
    const dir = providerDir(key.provider)
    const hash = hashOf(key)
    const meta = metaFile(dir, hash)
    if (!fs.existsSync(meta)) return undefined
    const fileName = fs.readFileSync(meta, 'utf8').trim()
    const file = path.join(dir, hash + (path.extname(fileName) || '.jar'))
    if (!fs.existsSync(file)) return undefined
    // 更新访问时间，供清理时按最近使用排序
    const now = new Date()
    fs.utimesSync(file, now, now)
    return { file, fileName: fileName || path.basename(file) }
  } catch {
    return undefined
  }
}

/** 下载完成后写入缓存 */
export function storeCached(key: ResourceCacheKey, sourceFile: string): void {
  try {
    const dir = providerDir(key.provider)
    const hash = hashOf(key)
    const fileName = key.fileName || path.basename(sourceFile)
    const target = path.join(dir, hash + (path.extname(fileName) || path.extname(sourceFile) || '.jar'))
    if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(sourceFile).size) {
      fs.copyFileSync(sourceFile, target)
    }
    fs.writeFileSync(metaFile(dir, hash), fileName, 'utf8')
  } catch (err) {
    log('warn', `写入资源缓存失败：${(err as Error).message}`)
  }
}

/** 清理缓存：超过上限时删除最久未使用的文件，返回释放的字节数 */
export function trimResourceCache(maxBytes = DEFAULT_MAX_BYTES): number {
  let files: Array<{ file: string; size: number; atime: number }> = []
  try {
    for (const provider of fs.readdirSync(CACHE_DIR)) {
      const dir = path.join(CACHE_DIR, provider)
      let names: string[] = []
      try {
        names = fs.readdirSync(dir)
      } catch {
        continue
      }
      for (const name of names) {
        if (name.endsWith('.name')) continue
        const file = path.join(dir, name)
        try {
          const stat = fs.statSync(file)
          files.push({ file, size: stat.size, atime: stat.atimeMs })
        } catch {
          /* 忽略单个文件错误 */
        }
      }
    }
  } catch {
    return 0
  }
  let total = files.reduce((sum, item) => sum + item.size, 0)
  if (total <= maxBytes) return 0
  let removed = 0
  files.sort((a, b) => a.atime - b.atime)
  for (const item of files) {
    if (total <= maxBytes) break
    try {
      fs.rmSync(item.file, { force: true })
      fs.rmSync(path.join(path.dirname(item.file), path.basename(item.file, path.extname(item.file)) + '.name'), {
        force: true,
      })
      total -= item.size
      removed += item.size
    } catch {
      /* 忽略 */
    }
  }
  if (removed > 0) log('info', `资源缓存已清理 ${Math.round(removed / 1024 / 1024)} MB`)
  return removed
}
