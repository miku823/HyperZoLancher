import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fetchJson, fetchRemoteManifest, type Source } from './download'
import { isStandardVersionId } from './versions'
import { log } from './log'
import type { LocalVersion, RemoteVersion } from '../../src/shared/types'

/** jar 文件哈希缓存，文件大小或修改时间变化后自动重新计算 */
const jarHashCache = new Map<string, { size: number; mtimeMs: number; sha1: string }>()

/** Mojang 发布清单缓存 */
let manifestCache: {
  source: Source
  fetchedAt: number
  byReleaseTime: Map<string, RemoteVersion[]>
} | null = null

/** 官方版本 JSON 中的客户端 SHA1 缓存 */
const clientHashCache = new Map<string, string>()

async function fileSha1(filePath: string): Promise<string> {
  const stat = await fs.promises.stat(filePath)
  const cached = jarHashCache.get(filePath)
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached.sha1
  const content = await fs.promises.readFile(filePath)
  const sha1 = crypto.createHash('sha1').update(content).digest('hex')
  jarHashCache.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, sha1 })
  return sha1
}

/** 读取版本文件夹自己的核心 jar，不借用其他版本的文件 */
async function versionJarSha1(version: LocalVersion): Promise<string> {
  const jarPath = path.join(version.dir, `${version.id}.jar`)
  if (!fs.existsSync(jarPath)) return ''
  try {
    return await fileSha1(jarPath)
  } catch {
    return ''
  }
}

async function publishedManifest(source: Source): Promise<Map<string, RemoteVersion[]>> {
  if (
    !manifestCache ||
    manifestCache.source !== source ||
    Date.now() - manifestCache.fetchedAt > 10 * 60 * 1000
  ) {
    const remote = await fetchRemoteManifest(source, AbortSignal.timeout(12000))
    const byReleaseTime = new Map<string, RemoteVersion[]>()
    for (const entry of remote) {
      if (!entry.releaseTime) continue
      const list = byReleaseTime.get(entry.releaseTime) || []
      list.push(entry)
      byReleaseTime.set(entry.releaseTime, list)
    }
    manifestCache = { source, fetchedAt: Date.now(), byReleaseTime }
  }
  return manifestCache.byReleaseTime
}

/** 获取某个官方版本的客户端 SHA1 */
async function publishedClientSha1(entry: RemoteVersion, source: Source): Promise<string> {
  const cacheKey = `${source}:${entry.id}`
  const cached = clientHashCache.get(cacheKey)
  if (cached) return cached
  const url =
    source === 'bmclapi'
      ? `https://bmclapi2.bangbang93.com/version/${entry.id}/json`
      : entry.url
  const json = await fetchJson<{
    downloads?: { client?: { sha1?: string } }
  }>(url, 2, AbortSignal.timeout(12000))
  const sha1 = json.downloads?.client?.sha1?.toLowerCase() || ''
  if (sha1) clientHashCache.set(cacheKey, sha1)
  return sha1
}

/**
 * PCL2 元数据识别仍无法确定版本时，通过核心 jar 比对补充识别。
 * 先与本地原版 jar 比较 SHA1，再与 Mojang 对应发布版本的客户端 SHA1 比较。
 */
export async function resolvePublishedCoreVersions(
  versions: LocalVersion[],
  source: Source,
): Promise<LocalVersion[]> {
  const custom = versions.filter((v) => !isStandardVersionId(v.id) && !v.coreVersion)
  if (!custom.length) return versions

  const result = versions.map((v) => ({ ...v }))
  const standardByHash = new Map<string, string>()
  for (const version of result) {
    if (!isStandardVersionId(version.id)) continue
    const sha1 = await versionJarSha1(version)
    if (sha1 && !standardByHash.has(sha1)) standardByHash.set(sha1, version.id)
  }

  const unresolved: Array<{ version: LocalVersion; sha1: string }> = []
  for (const version of result) {
    if (isStandardVersionId(version.id) || version.coreVersion) continue
    const sha1 = await versionJarSha1(version)
    if (!sha1) continue
    const localMatch = standardByHash.get(sha1)
    if (localMatch) {
      version.coreVersion = localMatch
    } else {
      unresolved.push({ version, sha1 })
    }
  }
  if (!unresolved.length) return result

  try {
    const byReleaseTime = await publishedManifest(source)
    for (const item of unresolved) {
      const candidates = byReleaseTime.get(item.version.releaseTime) || []
      for (const candidate of candidates) {
        try {
          const officialSha1 = await publishedClientSha1(candidate, source)
          if (officialSha1 && officialSha1 === item.sha1) {
            item.version.coreVersion = candidate.id
            break
          }
        } catch (err) {
          log('warn', `获取 ${candidate.id} 官方客户端哈希失败：${(err as Error).message}`)
        }
      }
    }
  } catch (err) {
    log('warn', `Minecraft 发布清单获取失败，无法继续比对官方核心：${(err as Error).message}`)
  }
  return result
}
