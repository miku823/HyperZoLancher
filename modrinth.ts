import path from 'node:path'
import { ensureDir } from './paths'
import { downloadFile } from './download'
import { netFetch } from './http'
import type {
  DownloadProgress,
  ResourceDependencyRef,
  ResourceFile,
  ResourceHit,
  ResourceDetail,
  ResourceSearchResult,
  ResourceType,
  ResourceVersion,
} from '../../src/shared/types'

const UA = 'HyperZoLauncher/1.0.0 (Minecraft Launcher; local desktop app)'
const API = 'https://api.modrinth.com/v2'

async function api<T>(url: string): Promise<T> {
  const res = await netFetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
  })
  if (!res.ok) {
    if (res.status === 429) throw new Error('请求过于频繁，请稍后再试（Modrinth 限流）')
    throw new Error(`Modrinth 请求失败：HTTP ${res.status}`)
  }
  return (await res.json()) as T
}

interface RawHit {
  project_id: string
  slug?: string
  title: string
  description: string
  icon_url?: string | null
  author?: string
  downloads: number
  follows: number
  categories?: string[]
  versions?: string[]
  project_type?: string
}

function mapHit(h: RawHit): ResourceHit {
  return {
    id: h.project_id,
    slug: h.slug || h.project_id,
    title: h.title,
    description: h.description,
    iconUrl: h.icon_url || undefined,
    author: h.author,
    downloads: h.downloads || 0,
    follows: h.follows || 0,
    categories: h.categories || [],
    versions: h.versions || [],
    projectType: (h.project_type as ResourceType) || 'mod',
  }
}

interface RawDependency {
  version_id?: string | null
  project_id?: string | null
  dependency_type: ResourceDependencyRef['type']
}

interface RawVersion {
  id: string
  project_id?: string
  name: string
  version_number: string
  game_versions: string[]
  loaders: string[]
  downloads: number
  date_published: string
  changelog?: string
  dependencies?: RawDependency[]
  files: Array<{
    url: string
    filename: string
    size: number
    primary: boolean
  }>
}

function mapVersion(v: RawVersion): ResourceVersion {
  const files: ResourceFile[] = (v.files || []).map((f) => ({
    url: f.url,
    filename: f.filename,
    size: f.size || 0,
    primary: !!f.primary,
  }))
  return {
    id: v.id,
    name: v.name,
    versionNumber: v.version_number,
    gameVersions: v.game_versions || [],
    loaders: v.loaders || [],
    files,
    datePublished: v.date_published,
    downloads: v.downloads || 0,
    changelog: v.changelog || undefined,
    dependencies: (v.dependencies || []).map((d) => ({
      projectId: d.project_id || '',
      versionId: d.version_id || undefined,
      type: d.dependency_type,
    })),
  }
}

/** 获取 Modrinth 项目的规范 ID 与标题 */
export async function fetchResourceProject(projectId: string): Promise<{ id: string; title: string }> {
  const project = await api<{ id: string; title: string }>(`${API}/project/${encodeURIComponent(projectId)}`)
  return { id: project.id || projectId, title: project.title || projectId }
}

/** 按版本 ID 获取单个 Modrinth 版本及其项目 ID */
export async function fetchResourceVersion(
  versionId: string,
): Promise<{ projectId: string; version: ResourceVersion }> {
  const raw = await api<RawVersion>(`${API}/version/${encodeURIComponent(versionId)}`)
  return { projectId: raw.project_id || '', version: mapVersion(raw) }
}

/** 在 Modrinth 搜索资源（模组 / 光影 / 材质包 / 整合包） */
export async function searchResources(opts: {
  type: ResourceType
  query?: string
  gameVersion?: string
  loader?: string
  offset?: number
  limit?: number
}): Promise<ResourceSearchResult> {
  const facets: string[][] = [[`project_type:${opts.type}`]]
  if (opts.gameVersion) facets.push([`versions:${opts.gameVersion}`])
  if (opts.loader) facets.push([`categories:${opts.loader}`])

  const query = (opts.query || '').trim()
  const params = new URLSearchParams({
    query,
    facets: JSON.stringify(facets),
    limit: String(Math.min(50, Math.max(1, opts.limit ?? 20))),
    offset: String(Math.max(0, opts.offset ?? 0)),
    index: query ? 'relevance' : 'downloads',
  })
  const data = await api<{ hits: RawHit[]; total_hits: number }>(`${API}/search?${params}`)
  return { hits: (data.hits || []).map(mapHit), total: data.total_hits || 0 }
}

/** 获取 Modrinth 项目详情：正文简介、截图与外部链接 */
export async function fetchResourceDetail(projectId: string): Promise<ResourceDetail> {
  interface RawProject {
    id: string
    slug?: string
    title: string
    description: string
    body?: string
    icon_url?: string | null
    downloads?: number
    followers?: number
    categories?: string[]
    versions?: string[]
    project_type?: string
    gallery?: Array<{ url: string; title?: string }>
  }
  const p = await api<RawProject>(`${API}/project/${encodeURIComponent(projectId)}`)
  const type = (p.project_type as ResourceType) || 'mod'
  return {
    hit: {
      id: p.id || projectId,
      slug: p.slug || p.id || projectId,
      title: p.title,
      description: p.description,
      iconUrl: p.icon_url || undefined,
      downloads: p.downloads || 0,
      follows: p.followers || 0,
      categories: p.categories || [],
      versions: p.versions || [],
      projectType: type,
    },
    // 正文是 Markdown，界面按纯文本展示，不注入 HTML
    body: (p.body || p.description || '').trim(),
    gallery: (p.gallery || []).filter((g) => g.url).map((g) => ({ url: g.url, title: g.title })),
    url: `https://modrinth.com/${type}/${p.slug || p.id || projectId}`,
  }
}

/** 获取某个资源的版本列表，可按游戏版本 / 加载器过滤 */
export async function fetchResourceVersions(
  projectId: string,
  filter?: { gameVersion?: string; loader?: string },
): Promise<ResourceVersion[]> {
  const data = await api<RawVersion[]>(`${API}/project/${encodeURIComponent(projectId)}/version`)
  let list = (data || []).map(mapVersion)
  if (filter?.gameVersion) list = list.filter((v) => v.gameVersions.includes(filter.gameVersion!))
  if (filter?.loader) list = list.filter((v) => v.loaders.includes(filter.loader!))
  return list.sort((a, b) => Date.parse(b.datePublished) - Date.parse(a.datePublished))
}

function pickFile(version: ResourceVersion, type: ResourceType): ResourceFile | null {
  if (!version.files.length) return null
  if (type === 'modpack') {
    const mrpack = version.files.find((f) => /\.mrpack$/i.test(f.filename))
    if (mrpack) return mrpack
  }
  return version.files.find((f) => f.primary) || version.files[0]
}

/**
 * 下载资源文件到指定目录。
 * 整合包请把 destDir 指向临时目录，下载后可交给 importModpack 处理。
 */
export async function downloadResourceFile(opts: {
  projectId: string
  versionId?: string
  type: ResourceType
  destDir: string
  gameVersion?: string
  loader?: string
  onProgress: (p: DownloadProgress) => void
  signal?: AbortSignal
}): Promise<{ filePath: string; version: ResourceVersion }> {
  let version: ResourceVersion | undefined
  if (opts.versionId) {
    const raw = await api<RawVersion>(`${API}/version/${encodeURIComponent(opts.versionId)}`)
    version = mapVersion(raw)
  } else {
    const list = await fetchResourceVersions(opts.projectId, {
      gameVersion: opts.gameVersion,
      loader: opts.type === 'mod' ? opts.loader : undefined,
    })
    version = list[0]
  }
  if (!version) throw new Error('没有找到适配当前游戏版本的资源文件')

  const file = pickFile(version, opts.type)
  if (!file) throw new Error('该版本没有可下载的文件')

  const dir = ensureDir(opts.destDir)
  const dest = path.join(dir, file.filename.replace(/[\\/:*?"<>|]/g, '_'))
  opts.onProgress({
    stage: 'resource',
    message: `正在下载 ${file.filename}…`,
    current: 0,
    total: 1,
    file: file.filename,
  })
  await downloadFile(file.url, dest, 3, 300000, undefined, undefined, opts.signal)
  opts.onProgress({
    stage: 'resource',
    message: `已下载 ${file.filename}`,
    current: 1,
    total: 1,
    file: file.filename,
  })
  return { filePath: dest, version }
}
