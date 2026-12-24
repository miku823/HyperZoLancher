import path from 'node:path'
import fs from 'node:fs'
import { ensureDir } from './paths'
import { downloadFile } from './download'
import { loadConfig } from './config'
import { httpFetch } from './http'
import { log } from './log'
import type {
  DownloadProgress,
  ModUpdate,
  ResourceDependencyRef,
  ResourceDetail,
  ResourceFile,
  ResourceHit,
  ResourceSearchResult,
  ResourceType,
  ResourceVersion,
} from '../../src/shared/types'

const OFFICIAL_API = 'https://api.curseforge.com/v1'
/** 无 API Key 时使用的公共只读代理（结构与官方 v1 一致），按顺序尝试 */
const MIRROR_APIS = [
  // 社区 MCIM 代理，可用于 CurseForge 接口
  'https://mod.mcimirror.top/curseforge/v1',
  'https://api.curse.tools/v1/cf',
]
const UA = 'HyperZoLauncher/1.0.0 (Minecraft Launcher; local desktop app)'

const CLASS_IDS: Record<ResourceType, number> = {
  mod: 6,
  resourcepack: 12,
  modpack: 4471,
  shader: 6552,
}

const LOADER_IDS: Record<string, number> = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
}

interface CfMod {
  id: number
  name: string
  slug: string
  summary: string
  downloadCount: number
  thumbsUpCount?: number
  logo?: { thumbnailUrl?: string; url?: string } | null
  authors?: Array<{ name: string }>
  categories?: Array<{ name: string }>
  latestFilesIndexes?: Array<{ gameVersion?: string; modLoader?: number }>
  links?: { websiteUrl?: string }
  screenshots?: Array<{ title?: string; url?: string; thumbnailUrl?: string }>
}

interface CfFile {
  id: number
  modId: number
  displayName: string
  fileName: string
  fileDate: string
  fileLength: number
  downloadCount?: number
  downloadUrl?: string | null
  gameVersions?: string[]
  isAvailable?: boolean
  /** 1 正式版 / 2 测试版 / 3 Alpha */
  releaseType?: number
  dependencies?: Array<{ modId: number; relationType: number }>
}

function apiConfig(): { bases: string[]; key: string } {
  const cfg = loadConfig()
  const key = (cfg.curseforgeApiKey || process.env.CURSEFORGE_API_KEY || '').trim()
  return key ? { bases: [OFFICIAL_API], key } : { bases: MIRROR_APIS, key: '' }
}

export function cfDownloadHeaders(): Record<string, string> {
  const key = (loadConfig().curseforgeApiKey || process.env.CURSEFORGE_API_KEY || '').trim()
  return key ? { 'x-api-key': key } : {}
}

async function apiFull<T>(pathAndQuery: string): Promise<{ data: T; pagination?: { totalCount: number } }> {
  const { bases, key } = apiConfig()
  let lastErr: unknown = null
  for (const base of bases) {
    let res: Response
    try {
      res = await httpFetch(base + pathAndQuery, {
        headers: {
          Accept: 'application/json',
          'User-Agent': UA,
          ...(key ? { 'x-api-key': key } : {}),
        },
      })
    } catch (err) {
      lastErr = err
      log('warn', `CurseForge 接口不可达（${base}）：${(err as Error).message}`)
      continue
    }
    if (res.ok) {
      return (await res.json()) as { data: T; pagination?: { totalCount: number } }
    }
    if (res.status === 403) {
      lastErr = new Error(
        'CurseForge 拒绝访问：请在「设置 → 下载设置」填写 CurseForge API Key（可在 console.curseforge.com 免费申请），或稍后再试。',
      )
    } else if (res.status === 429) {
      lastErr = new Error('CurseForge 请求过于频繁，请稍后再试。')
    } else {
      lastErr = new Error(`CurseForge 请求失败：HTTP ${res.status}`)
    }
    log('warn', `CurseForge 接口返回 ${res.status}（${base}），尝试下一个地址`)
  }
  throw lastErr instanceof Error ? lastErr : new Error('CurseForge 请求失败')
}

async function api<T>(pathAndQuery: string): Promise<T> {
  return (await apiFull<T>(pathAndQuery)).data
}

function mapMod(m: CfMod, type: ResourceType): ResourceHit {
  const versions = new Set<string>()
  for (const idx of m.latestFilesIndexes || []) {
    if (idx.gameVersion) versions.add(idx.gameVersion)
  }
  return {
    id: String(m.id),
    slug: m.slug || String(m.id),
    title: m.name,
    description: m.summary,
    iconUrl: m.logo?.thumbnailUrl || m.logo?.url || undefined,
    author: m.authors?.[0]?.name,
    downloads: m.downloadCount || 0,
    follows: m.thumbsUpCount || 0,
    categories: (m.categories || []).map((c) => c.name),
    versions: [...versions].slice(0, 40),
    projectType: type,
  }
}

function loaderNames(gameVersions: string[] | undefined): string[] {
  const known = ['forge', 'fabric', 'quilt', 'neoforge']
  return (gameVersions || []).filter((v) => known.includes(v.toLowerCase()))
}

function dependencyType(relationType: number): ResourceDependencyRef['type'] {
  if (relationType === 1) return 'embedded'
  if (relationType === 3) return 'required'
  if (relationType === 6) return 'incompatible'
  return 'optional'
}

function mapFile(f: CfFile): ResourceVersion {
  const files: ResourceFile[] = [
    {
      url: f.downloadUrl || '',
      filename: f.fileName,
      size: f.fileLength || 0,
      primary: true,
    },
  ]
  return {
    id: String(f.id),
    name: f.displayName || f.fileName,
    versionNumber: f.displayName || f.fileName,
    gameVersions: f.gameVersions || [],
    loaders: loaderNames(f.gameVersions),
    files,
    datePublished: f.fileDate,
    downloads: f.downloadCount || 0,
    dependencies: (f.dependencies || []).map((d) => ({
      projectId: String(d.modId),
      type: dependencyType(d.relationType),
    })),
  }
}

/** 获取 CurseForge 项目的规范 ID 与标题 */
export async function cfProject(projectId: string): Promise<{ id: string; title: string }> {
  const project = await api<CfMod>(`/mods/${encodeURIComponent(projectId)}`)
  return { id: String(project.id || projectId), title: project.name || projectId }
}

/** 按文件 ID 获取单个 CurseForge 版本 */
export async function cfVersion(projectId: string, versionId: string): Promise<ResourceVersion> {
  const file = await api<CfFile>(
    `/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(versionId)}`,
  )
  return mapFile(file)
}

/** 在 CurseForge 搜索资源 */
export async function cfSearch(opts: {
  type: ResourceType
  query?: string
  gameVersion?: string
  loader?: string
  offset?: number
  limit?: number
}): Promise<ResourceSearchResult> {
  const params = new URLSearchParams({
    gameId: '432',
    classId: String(CLASS_IDS[opts.type] ?? 6),
    index: String(Math.max(0, opts.offset ?? 0)),
    pageSize: String(Math.min(50, Math.max(1, opts.limit ?? 20))),
    sortField: '2',
    sortOrder: 'desc',
  })
  const query = (opts.query || '').trim()
  if (query) params.set('searchFilter', query)
  if (opts.gameVersion) params.set('gameVersion', opts.gameVersion)
  if (opts.loader && (opts.type === 'mod' || opts.type === 'modpack')) {
    const id = LOADER_IDS[opts.loader.toLowerCase()]
    if (id) params.set('modLoaderType', String(id))
  }

  const body = await apiFull<CfMod[]>(`/mods/search?${params}`)
  const list = body.data || []
  const total = body.pagination?.totalCount ?? list.length
  return { hits: list.map((m) => mapMod(m, opts.type)), total }
}

/** 获取 CurseForge 项目的文件列表 */
export async function cfVersions(
  projectId: string,
  filter?: { gameVersion?: string; loader?: string },
): Promise<ResourceVersion[]> {
  const params = new URLSearchParams({
    pageSize: '50',
    index: '0',
  })
  if (filter?.gameVersion) params.set('gameVersion', filter.gameVersion)
  if (filter?.loader) {
    const id = LOADER_IDS[filter.loader.toLowerCase()]
    if (id) params.set('modLoaderType', String(id))
  }
  const files = await api<CfFile[]>(`/mods/${encodeURIComponent(projectId)}/files?${params}`)
  let list = (files || []).filter((f) => f.isAvailable !== false).map(mapFile)
  if (filter?.gameVersion) list = list.filter((v) => v.gameVersions.includes(filter.gameVersion!))
  if (filter?.loader) {
    list = list.filter((v) => v.loaders.some((l) => l.toLowerCase() === filter.loader!.toLowerCase()))
  }
  return list.sort((a, b) => Date.parse(b.datePublished) - Date.parse(a.datePublished))
}

/** 解析文件的真实下载地址（作者关闭第三方下载时需调用 download-url 接口） */
export async function cfResolveDownload(
  projectId: string,
  fileId: string,
  knownUrl?: string,
  knownName?: string,
): Promise<{ url: string; fileName: string }> {
  if (knownUrl && knownName) return { url: knownUrl, fileName: knownName }
  const file = await api<CfFile>(`/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`)
  let url = knownUrl || file.downloadUrl || ''
  if (!url) {
    url = await api<string>(
      `/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/download-url`,
    )
  }
  if (!url) throw new Error('该文件未提供下载地址（作者可能禁止第三方下载）')
  return { url, fileName: file.fileName }
}

/** 下载 CurseForge 资源到指定目录 */
export async function cfDownloadResource(opts: {
  projectId: string
  versionId?: string
  type: ResourceType
  destDir: string
  gameVersion?: string
  loader?: string
  onProgress: (p: DownloadProgress) => void
  signal?: AbortSignal
}): Promise<{ filePath: string; version: ResourceVersion }> {
  let target: ResourceVersion | undefined
  if (opts.versionId) {
    const file = await api<CfFile>(
      `/mods/${encodeURIComponent(opts.projectId)}/files/${encodeURIComponent(opts.versionId)}`,
    )
    target = mapFile(file)
  } else {
    const list = await cfVersions(opts.projectId, {
      gameVersion: opts.gameVersion,
      loader: opts.type === 'mod' ? opts.loader : undefined,
    })
    target = list[0]
  }
  if (!target) throw new Error('没有找到适配当前游戏版本的资源文件')

  const picked = target.files[0]
  const { url, fileName } = await cfResolveDownload(
    opts.projectId,
    target.id,
    picked?.url,
    picked?.filename,
  )
  const dir = ensureDir(opts.destDir)
  const dest = path.join(dir, fileName.replace(/[\\/:*?"<>|]/g, '_'))
  opts.onProgress({
    stage: 'resource',
    message: `正在下载 ${fileName}…`,
    current: 0,
    total: 1,
    file: fileName,
  })
  try {
    await downloadFile(url, dest, 3, 300000, cfDownloadHeaders(), undefined, opts.signal)
  } catch (err) {
    const msg = (err as Error).message || ''
    if (/40[13]/.test(msg)) {
      throw new Error('CurseForge 拒绝下载该文件：请在「设置 → 下载设置」填写 API Key 后重试。')
    }
    throw err
  }
  log('info', `CurseForge 资源已下载：${fileName}`)
  opts.onProgress({
    stage: 'resource',
    message: `已下载 ${fileName}`,
    current: 1,
    total: 1,
    file: fileName,
  })
  return { filePath: dest, version: target }
}

/** 供整合包导入使用：按 projectID / fileID 解析文件名与下载地址 */
export async function cfFileInfo(
  projectId: number | string,
  fileId: number | string,
): Promise<{ url: string; fileName: string }> {
  const file = await api<CfFile>(
    `/mods/${encodeURIComponent(String(projectId))}/files/${encodeURIComponent(String(fileId))}`,
  )
  let url = file.downloadUrl || ''
  if (!url) {
    url = await api<string>(
      `/mods/${encodeURIComponent(String(projectId))}/files/${encodeURIComponent(String(fileId))}/download-url`,
    )
  }
  if (!url) throw new Error(`文件 ${file.fileName} 未提供下载地址`)
  return { url, fileName: file.fileName }
}

/** 校验 CurseForge API Key 是否有效（直接请求官方接口，不走镜像） */
export async function verifyCurseForgeApiKey(key: string): Promise<{ ok: boolean; message: string }> {
  const trimmed = (key || '').trim()
  if (!trimmed) return { ok: false, message: '请先填写 CurseForge API Key' }
  if (trimmed.length < 10 || /\s/.test(trimmed)) {
    return { ok: false, message: 'Key 格式不正确，请粘贴 CurseForge 控制台生成的完整 Key' }
  }
  try {
    const res = await httpFetch(`${OFFICIAL_API}/games/432`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': UA,
        'x-api-key': trimmed,
      },
    })
    if (res.ok) return { ok: true, message: '验证通过，CurseForge 资源已可用' }
    if (res.status === 403 || res.status === 401) {
      return { ok: false, message: 'Key 无效或没有访问权限（HTTP 401/403），请检查后重试' }
    }
    if (res.status === 429) {
      return { ok: false, message: '请求过于频繁，请稍后再验证' }
    }
    return { ok: false, message: `验证失败：HTTP ${res.status}` }
  } catch (err) {
    return { ok: false, message: `无法连接 CurseForge：${(err as Error).message}` }
  }
}

/** POST 请求（指纹反查等），与 apiFull 一样按顺序尝试官方与镜像 */
async function apiPost<T>(pathAndQuery: string, payload: unknown): Promise<T> {
  const { bases, key } = apiConfig()
  let lastErr: unknown = null
  for (const base of bases) {
    try {
      const res = await httpFetch(base + pathAndQuery, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': UA,
          ...(key ? { 'x-api-key': key } : {}),
        },
        body: JSON.stringify(payload),
      })
      if (res.ok) return ((await res.json()) as { data: T }).data
      lastErr = new Error(`CurseForge 请求失败：HTTP ${res.status}`)
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('CurseForge 请求失败')
}

/** CurseForge 返回的 HTML 转纯文本，界面不直接注入 HTML */
export function htmlToText(html: string): string {
  return (html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** CurseForge 项目详情：简介正文、截图与外部链接 */
export async function cfDetail(projectId: string, type: ResourceType = 'mod'): Promise<ResourceDetail> {
  const mod = await api<CfMod>(`/mods/${encodeURIComponent(projectId)}`)
  let body = mod.summary || ''
  try {
    body = htmlToText(await api<string>(`/mods/${encodeURIComponent(projectId)}/description`)) || body
  } catch {
    // 简介接口不可用时退化为列表摘要
  }
  return {
    hit: mapMod(mod, type),
    body,
    gallery: (mod.screenshots || [])
      .map((s) => ({ url: s.url || s.thumbnailUrl || '', title: s.title }))
      .filter((g) => g.url),
    url: mod.links?.websiteUrl,
  }
}

/** 单个 CurseForge 文件的更新日志（HTML 转纯文本） */
export async function cfChangelog(projectId: string, fileId: string): Promise<string> {
  const text = await api<string>(
    `/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/changelog`,
  )
  return htmlToText(text || '')
}

/** CurseForge 指纹算法：MurmurHash2（seed=1），计算前剔除空白字符 */
function murmur2(bytes: Uint8Array): number {
  const data: number[] = []
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]
    if (b !== 9 && b !== 10 && b !== 13 && b !== 32) data.push(b)
  }
  const m = 0x5bd1e995
  let h = (1 ^ data.length) >>> 0
  let i = 0
  for (; i + 4 <= data.length; i += 4) {
    let k = (data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24)) >>> 0
    k = Math.imul(k, m) >>> 0
    k ^= k >>> 24
    k = Math.imul(k, m) >>> 0
    h = Math.imul(h, m) >>> 0
    h ^= k
  }
  const rest = data.length - i
  if (rest === 3) h ^= data[i + 2] << 16
  if (rest >= 2) h ^= data[i + 1] << 8
  if (rest >= 1) {
    h ^= data[i]
    h = Math.imul(h, m) >>> 0
  }
  h ^= h >>> 13
  h = Math.imul(h, m) >>> 0
  h ^= h >>> 15
  return h >>> 0
}

/** 用 Jar 指纹在 CurseForge 反查文件，再挑选同游戏版本 / 加载器下的更新版本 */
export async function cfCheckModUpdate(filePath: string): Promise<ModUpdate | null> {
  const fingerprint = murmur2(new Uint8Array(await fs.promises.readFile(filePath)))
  const matched = await apiPost<{ exactMatches?: Array<{ file?: CfFile }> }>('/fingerprints', {
    fingerprints: [fingerprint],
  })
  const current = matched.exactMatches?.[0]?.file
  if (!current) return null

  const files = await api<CfFile[]>(`/mods/${current.modId}/files?pageSize=50&index=0`)
  const currentGames = current.gameVersions || []
  const currentLoaders = loaderNames(current.gameVersions)
  const candidates = (files || []).filter(
    (f) =>
      f.isAvailable !== false &&
      f.id !== current.id &&
      Date.parse(f.fileDate) > Date.parse(current.fileDate) &&
      !!f.gameVersions?.some((g) => currentGames.includes(g)) &&
      (!currentLoaders.length || loaderNames(f.gameVersions).some((l) => currentLoaders.includes(l))),
  )
  // 当前为正式版时只推荐正式版
  const pool = current.releaseType === 1 ? candidates.filter((f) => f.releaseType === 1) : candidates
  if (!pool.length) return null
  pool.sort((a, b) => Date.parse(b.fileDate) - Date.parse(a.fileDate))
  const latest = pool[0]
  const { url, fileName } = await cfResolveDownload(
    String(current.modId),
    String(latest.id),
    latest.downloadUrl || '',
    latest.fileName,
  )
  return {
    projectId: String(current.modId),
    versionId: String(latest.id),
    versionNumber: latest.displayName || latest.fileName,
    currentVersionNumber: current.displayName || current.fileName,
    gameVersions: latest.gameVersions || [],
    loaders: loaderNames(latest.gameVersions),
    fileName,
    url,
    source: 'curseforge',
  }
}
