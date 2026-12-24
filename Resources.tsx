import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/icons'
import { Mask } from '../components/Mask'
import { ResourceDetail } from '../components/ResourceDetail'
import { useStore } from '../store/useStore'
import { LOADER_LABEL, formatDate } from '../utils/format'
import type {
  DownloadProgress,
  FavoriteUpdate,
  LocalVersion,
  ModDependency,
  ResourceFavorite,
  ResourceHit,
  ResourceSource,
  ResourceType,
  ResourceVersion,
} from '../shared/types'

const TABS: Array<{ key: ResourceType; label: string }> = [
  { key: 'mod', label: '模组' },
  { key: 'shader', label: '光影' },
  { key: 'resourcepack', label: '材质包' },
  { key: 'modpack', label: '整合包' },
]

const LOADERS = [
  { value: '', label: '全部加载器' },
  { value: 'fabric', label: 'Fabric' },
  { value: 'forge', label: 'Forge' },
  { value: 'neoforge', label: 'NeoForge' },
  { value: 'quilt', label: 'Quilt' },
]

const PAGE_SIZE = 25

function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/[\s_\-./\\]+/g, '')
}

/** 查询字符是否按顺序出现在目标中，允许中间隔着其他字符 */
function isSubsequence(query: string, target: string): boolean {
  let index = 0
  for (const char of target) {
    if (char === query[index]) index++
    if (index >= query.length) return true
  }
  return query.length > 0 && index >= query.length
}

/** Levenshtein 编辑距离，用于容忍少量拼写错误 */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    previous = current
  }
  return previous[b.length]
}

/** 模组搜索评分：精确匹配优先，其次顺序字符匹配，最后容忍少量拼写错误 */
function fuzzyModScore(query: string, hit: ResourceHit): number {
  const q = normalizeSearchText(query)
  if (!q) return 1
  const title = normalizeSearchText(hit.title)
  const slug = normalizeSearchText(hit.slug)
  const chinese = normalizeSearchText(hit.chineseName || '')
  if (chinese === q) return 11000
  if (chinese.includes(q)) return 9000
  if (title === q || slug === q) return 10000
  if (title.startsWith(q) || slug.startsWith(q)) return 8000
  const titleAt = title.indexOf(q)
  const slugAt = slug.indexOf(q)
  const exactAt = titleAt < 0 ? slugAt : slugAt < 0 ? titleAt : Math.min(titleAt, slugAt)
  if (exactAt >= 0) return 7000 - Math.min(exactAt, 100)
  if (normalizeSearchText(hit.description).includes(q)) return 5000
  if (isSubsequence(q, title) || isSubsequence(q, slug)) {
    return 4000 - Math.min(title.length + slug.length, 500)
  }
  const allowed = q.length <= 4 ? 1 : 2
  const tokens = `${hit.title} ${hit.slug}`
    .split(/[^\p{L}\p{N}]+/u)
    .map(normalizeSearchText)
    .filter((token) => token && Math.abs(token.length - q.length) <= allowed)
  let best = 0
  for (const token of tokens) {
    const distance = editDistance(q, token)
    if (distance <= allowed) best = Math.max(best, 2000 - distance * 200)
  }
  return best
}

function rankModHits(query: string, hits: ResourceHit[]): ResourceHit[] {
  if (!query.trim()) return hits
  return hits
    .map((hit) => ({ hit, score: fuzzyModScore(query, hit) }))
    .sort((a, b) => b.score - a.score || b.hit.downloads - a.hit.downloads)
    .map((item) => item.hit)
}

/** 无结果时扩大召回关键词，再由本地模糊比对筛选 */
function broadModQuery(query: string): string {
  const compact = normalizeSearchText(query)
  if (compact.length < 3) return ''
  const length = Math.min(8, Math.max(2, Math.ceil(compact.length / 2)))
  return compact.slice(0, length)
}

/** 从完整译名中提取放在英文名前的中文标题 */
function modChineseTitle(chineseName: string): string {
  if (chineseName.includes(' (')) return chineseName.split(' (')[0]
  const suffixAt = chineseName.lastIndexOf(' - ')
  return suffixAt > 0 ? chineseName.slice(0, suffixAt) : chineseName
}

const SOURCES: Array<{ key: ResourceSource; label: string }> = [
  { key: 'modrinth', label: 'Modrinth' },
  { key: 'curseforge', label: 'CurseForge' },
]

function favoriteKey(source: ResourceSource, projectId: string): string {
  return `${source}:${projectId}`
}

function favoriteToHit(favorite: ResourceFavorite): ResourceHit {
  return {
    id: favorite.projectId,
    slug: favorite.projectId,
    title: favorite.title,
    description: '',
    iconUrl: favorite.iconUrl,
    downloads: 0,
    follows: 0,
    categories: [],
    versions: [],
    projectType: favorite.type,
  }
}

function formatCount(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return String(n)
}

/** 大版本号，例如 1.20.1 -> 1.20 */
function majorOf(mcVersion: string): string {
  const m = mcVersion.match(/^(\d+\.\d+)/)
  return m ? m[1] : ''
}

function isWithinMajor(mcVersion: string, major: string): boolean {
  return mcVersion === major || mcVersion.startsWith(`${major}.`)
}

function ProgressBar({ p }: { p: DownloadProgress }) {
  const pct = p.total > 0 ? Math.min(100, Math.round((p.current / p.total) * 100)) : 0
  const done = p.stage === 'finish' || p.stage === 'error' || p.stage === 'cancelled'
  return (
    <div className="progress-box">
      <div className="progress-meta">
        <Icon name="download" size={14} />
        <span>{p.message || '处理中'}</span>
        <span className="progress-count">{p.total > 0 ? `${p.current} / ${p.total}` : ''}</span>
        {!done && (
          <button className="btn sm" title="取消下载" onClick={() => window.api.download.cancel()}>
            取消
          </button>
        )}
      </div>
      <div className="progress">
        <div
          className={`progress-fill${p.total > 0 ? '' : ' indeterminate'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {p.file && (
        <div className="mono muted" style={{ fontSize: 10.5 }}>
          {p.file}
        </div>
      )}
    </div>
  )
}

export function Resources() {
  const config = useStore((s) => s.config)
  const versions = useStore((s) => s.versions)
  const progress = useStore((s) => s.progress)
  const setProgress = useStore((s) => s.setProgress)
  const refreshVersions = useStore((s) => s.refreshVersions)
  const saveConfig = useStore((s) => s.saveConfig)
  const toast = useStore((s) => s.toast)
  const setPage = useStore((s) => s.setPage)

  const [type, setType] = useState<ResourceType>('mod')
  const [source, setSource] = useState<ResourceSource>('modrinth')
  const [query, setQuery] = useState('')
  const [applied, setApplied] = useState('')
  const [gameVersion, setGameVersion] = useState('')
  const [majorVersion, setMajorVersion] = useState('')
  // 用户手动选择过大版本 / 小版本后，不再被自动推断覆盖，避免小版本列表自动消失
  const manualVersion = useRef(false)
  const [loader, setLoader] = useState('')
  const [hits, setHits] = useState<ResourceHit[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [target, setTarget] = useState<ResourceHit | null>(null)
  const [detailTarget, setDetailTarget] = useState<{
    hit: ResourceHit
    source: ResourceSource
  } | null>(null)
  const [view, setView] = useState<'search' | 'favorites'>('search')
  const [favoritePending, setFavoritePending] = useState('')
  const [favoriteUpdates, setFavoriteUpdates] = useState<Record<string, FavoriteUpdate>>({})
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const [updateCheckError, setUpdateCheckError] = useState('')
  const [markingRead, setMarkingRead] = useState(false)
  const [importing, setImporting] = useState(false)
  const resourcesMounted = useRef(true)

  // 模组安装前的目标版本确认
  const [pendingMod, setPendingMod] = useState<{
    hit: ResourceHit
    version: ResourceVersion
    source: ResourceSource
    candidates: LocalVersion[]
    targetVersionId: string
    dependencies?: ModDependency[]
    loadingDependencies?: boolean
  } | null>(null)

  const [mcVersions, setMcVersions] = useState<string[]>([])

  useEffect(() => {
    resourcesMounted.current = true
    return () => {
      resourcesMounted.current = false
    }
  }, [])

  /** 大版本列表，例如 1.21、1.20、1.12 */
  const majorVersions = useMemo(() => {
    const set = new Set<string>()
    for (const v of mcVersions) {
      const m = majorOf(v)
      if (m) set.add(m)
    }
    return [...set]
  }, [mcVersions])

  /** 当前大版本下的小版本列表 */
  const minorVersions = useMemo(() => {
    if (!majorVersion) return mcVersions
    return mcVersions.filter((v) => isWithinMajor(v, majorVersion))
  }, [mcVersions, majorVersion])

  // 平台接口一次只能筛选一个小版本；选择“全部小版本”时在本地按大版本过滤。
  // hits 始终保留未过滤结果，加载更多时才能使用正确的分页偏移量。
  const majorFilterActive = !!majorVersion && !gameVersion
  const visibleHits = useMemo(() => {
    if (!majorFilterActive) return hits
    return hits.filter((hit) => hit.versions.some((v) => isWithinMajor(v, majorVersion)))
  }, [hits, majorFilterActive, majorVersion])
  const hasMore = hits.length < total
  const favoriteItems = useMemo(
    () => [...config.favorites].sort((a, b) => b.addedAt - a.addedAt),
    [config.favorites],
  )

  // 可选游戏版本列表（正式版），默认取当前版本的对应原版版本
  useEffect(() => {
    let cancelled = false
    window.api.versions
      .manifest(config.downloadSource)
      .then((list) => {
        if (cancelled) return
        setMcVersions(list.filter((v) => v.type === 'release').map((v) => v.id))
      })
      .catch(() => {
        /* 离线时忽略，仍可用手动输入的版本 */
      })
    return () => {
      cancelled = true
    }
  }, [config.downloadSource])

  // 默认按当前版本的加载器过滤模组
  useEffect(() => {
    const v = versions.find((x) => x.id === config.selectedVersion)
    if (v && v.loader !== 'vanilla' && v.loader !== 'unknown') {
      setLoader(v.loader === 'optifine' ? '' : v.loader)
    }
  }, [config.selectedVersion, versions])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    window.api.resources
      .search({
        type,
        source,
        query: applied,
        gameVersion: gameVersion || undefined,
        loader: type === 'mod' ? loader || undefined : undefined,
        limit: PAGE_SIZE,
      })
      .then(async (res) => {
        if (cancelled) return
        let nextHits = type === 'mod' ? rankModHits(applied, res.hits) : res.hits
        let nextTotal = res.total

        // 平台搜索没有结果时，扩大关键词召回，再进行本地模糊字符比对
        const broadQuery = type === 'mod' && applied && !res.hits.length ? broadModQuery(applied) : ''
        if (broadQuery) {
          try {
            const fuzzyRes = await window.api.resources.search({
              type,
              source,
              query: broadQuery,
              gameVersion: gameVersion || undefined,
              loader: loader || undefined,
              limit: PAGE_SIZE,
            })
            const matches = rankModHits(applied, fuzzyRes.hits).filter(
              (hit) => fuzzyModScore(applied, hit) > 0,
            )
            nextHits = matches
            nextTotal = matches.length
          } catch {
            // 扩大召回失败时保留原本的“无结果”，不覆盖为网络错误
          }
        }
        if (cancelled) return
        setHits(nextHits)
        setTotal(nextTotal)
      })
      .catch((err) => {
        if (cancelled) return
        setHits([])
        setTotal(0)
        setError((err as Error).message || '搜索失败，请检查网络连接')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [type, source, applied, gameVersion, loader])

  async function loadMore() {
    setLoadingMore(true)
    try {
      const res = await window.api.resources.search({
        type,
        source,
        query: applied,
        gameVersion: gameVersion || undefined,
        loader: type === 'mod' ? loader || undefined : undefined,
        offset: hits.length,
        limit: PAGE_SIZE,
      })
      setHits((prev) =>
        type === 'mod' ? rankModHits(applied, [...prev, ...res.hits]) : [...prev, ...res.hits],
      )
      setTotal(res.total)
    } catch (err) {
      toast((err as Error).message || '加载失败', 'error')
    } finally {
      setLoadingMore(false)
    }
  }

  function resetFilters() {
    setQuery('')
    setApplied('')
    setMajorVersion('')
    setGameVersion('')
    setLoader('')
  }

  async function toggleFavorite(
    hit: ResourceHit,
    favoriteSource: ResourceSource,
    latestVersion?: ResourceVersion,
  ) {
    const key = favoriteKey(favoriteSource, hit.id)
    if (favoritePending) return
    setFavoritePending(key)
    try {
      const current = useStore.getState().config.favorites
      const existing = current.some(
        (item) => item.projectId === hit.id && item.source === favoriteSource,
      )
      let next: ResourceFavorite[]
      if (existing) {
        next = current.filter(
          (item) => !(item.projectId === hit.id && item.source === favoriteSource),
        )
      } else {
        let latest = latestVersion
        if (!latest) {
          try {
            const list = await window.api.resources.versions(
              hit.id,
              undefined,
              undefined,
              favoriteSource,
            )
            latest = list[0]
          } catch {
            // 收藏不依赖版本接口，暂时无法获取最新版本时留空，等待下次更新检查。
          }
        }
        const favorite: ResourceFavorite = {
          source: favoriteSource,
          projectId: hit.id,
          title: hit.title,
          type: hit.projectType,
          iconUrl: hit.iconUrl,
          addedAt: Date.now(),
          knownVersionId: latest?.id,
          knownVersionNumber: latest?.versionNumber,
        }
        next = [favorite, ...current]
      }
      await saveConfig({ favorites: next })
      if (resourcesMounted.current) {
        setFavoriteUpdates((updates) => {
          const nextUpdates = { ...updates }
          delete nextUpdates[key]
          return nextUpdates
        })
      }
      toast(existing ? `已取消收藏《${hit.title}》` : `已收藏《${hit.title}》`, 'success')
    } catch (err) {
      toast(`收藏操作失败：${(err as Error).message}`, 'error')
    } finally {
      if (resourcesMounted.current) setFavoritePending('')
    }
  }

  async function checkFavoriteUpdates() {
    if (checkingUpdates || favoriteItems.length === 0) return
    setCheckingUpdates(true)
    setUpdateCheckError('')
    try {
      const results = await window.api.resources.favoritesCheck()
      if (!resourcesMounted.current) return
      const next: Record<string, FavoriteUpdate> = {}
      for (const result of results) {
        next[favoriteKey(result.source, result.projectId)] = result
      }
      setFavoriteUpdates(next)
      const count = results.filter((item) => item.hasUpdate && !item.error).length
      toast(count > 0 ? `检查完成，发现 ${count} 个收藏有新版本` : '检查完成，收藏均为最新版本', 'success')
    } catch (err) {
      if (!resourcesMounted.current) return
      const message = (err as Error).message || '检查收藏更新失败，请稍后重试'
      setUpdateCheckError(message)
      toast(`检查更新失败：${message}`, 'error')
    } finally {
      if (resourcesMounted.current) setCheckingUpdates(false)
    }
  }

  async function markAllFavoritesRead() {
    const readable = Object.values(favoriteUpdates).filter(
      (item) => !item.error && item.latestVersionId,
    )
    if (markingRead || readable.length === 0) return
    setMarkingRead(true)
    try {
      const updateMap = new Map(
        readable.map((item) => [favoriteKey(item.source, item.projectId), item]),
      )
      const current = useStore.getState().config.favorites
      const next = current.map((favorite) => {
        const update = updateMap.get(favoriteKey(favorite.source, favorite.projectId))
        if (!update) return favorite
        return {
          ...favorite,
          knownVersionId: update.latestVersionId,
          knownVersionNumber: update.latestVersionNumber,
        }
      })
      await saveConfig({ favorites: next })
      if (resourcesMounted.current) {
        setFavoriteUpdates((updates) =>
          Object.fromEntries(
            Object.entries(updates).map(([key, update]) => [
              key,
              updateMap.has(key) ? { ...update, hasUpdate: false } : update,
            ]),
          ),
        )
      }
      toast('已将本次检查结果全部标为已读', 'success')
    } catch (err) {
      toast(`标记已读失败：${(err as Error).message}`, 'error')
    } finally {
      if (resourcesMounted.current) setMarkingRead(false)
    }
  }

  function openDetail(hit: ResourceHit, detailSource: ResourceSource) {
    setTarget(null)
    setDetailTarget({ hit, source: detailSource })
  }

  async function importModpack() {
    setImporting(true)
    try {
      const res = await window.api.modpack.import(
        config.gameDir || undefined,
        config.selectedVersion || undefined,
      )
      if (res.ok) {
        if (res.id) await saveConfig({ selectedVersion: res.id })
        await refreshVersions()
        toast(res.message, 'success')
      } else if (res.message.includes('取消')) {
        toast('已取消导入', 'info')
        setProgress({ stage: 'cancelled', message: '已取消导入', current: 1, total: 1 })
      } else {
        toast(res.message, 'error')
      }
    } catch (err) {
      toast(`导入失败：${(err as Error).message}`, 'error')
    } finally {
      setImporting(false)
      const cur = useStore.getState().progress
      setProgress(cur?.stage === 'cancelled' ? cur : null)
    }
  }

  async function installFromModal(
    hit: ResourceHit,
    version: ResourceVersion,
    resourceSource: ResourceSource = source,
  ) {
    // 只列出与当前 Mod 文件兼容的本地版本，安装目标仍由用户手动选择
    if (hit.projectType === 'mod') {
      if (versions.length === 0) {
        toast('还没有安装任何版本，请先下载游戏版本', 'error')
        return
      }
      const supportedGames = new Set(version.gameVersions)
      const supportedLoaders = new Set(version.loaders.map((l) => l.toLowerCase()))
      const candidates = versions.filter((v) => {
        const coreVersion = v.coreVersion || v.inheritsFrom || v.id
        const gameMatches = supportedGames.size === 0 || supportedGames.has(coreVersion)
        const loaderMatches =
          supportedLoaders.size === 0 || supportedLoaders.has(v.loader.toLowerCase())
        return gameMatches && loaderMatches
      })
      setPendingMod({
        hit,
        version,
        source: resourceSource,
        candidates,
        targetVersionId: '',
      })
      return
    }
    await installResource(hit, version, undefined, [], false, resourceSource)
  }

  /** 点击必需前置：收起当前安装窗口，跳转到该前置的下载版本列表 */
  function openDependency(dependency: ModDependency) {
    setPendingMod(null)
    setDetailTarget(null)
    setView('search')
    if (dependency.source !== source) setSource(dependency.source)
    setTarget({
      id: dependency.projectId,
      slug: dependency.projectId,
      title: dependency.title,
      description: '必需前置',
      downloads: 0,
      follows: 0,
      categories: [],
      versions: [],
      projectType: 'mod',
    })
  }

  async function installResource(
    hit: ResourceHit,
    version: ResourceVersion,
    targetVersionId?: string,
    dependencies: ModDependency[] = [],
    replace = false,
    resourceSource: ResourceSource = source,
  ) {
    setProgress({ stage: 'resource', message: '准备下载…', current: 0, total: 0 })
    try {
      const res = await window.api.resources.install({
        title: hit.title,
        projectId: hit.id,
        versionId: version.id,
        type: hit.projectType,
        source: resourceSource,
        gameVersion: gameVersion || undefined,
        loader: hit.projectType === 'mod' ? loader || undefined : undefined,
        targetVersionId,
        replace,
        dependencies: dependencies
          .filter((dependency) => dependency.version)
          .map((dependency) => ({
            projectId: dependency.projectId,
            versionId: dependency.version!.id,
            type: 'mod' as const,
            source: dependency.source,
            targetVersionId,
          })),
      })
      if (res.ok) {
        toast(res.message, 'success')
        if (hit.projectType === 'modpack') {
          if (res.id) await saveConfig({ selectedVersion: res.id })
          await refreshVersions()
        }
        setTarget(null)
        setProgress(null)
      } else if (res.message.includes('取消')) {
        toast('已取消下载', 'info')
        setProgress({ stage: 'cancelled', message: '已取消下载', current: 1, total: 1 })
      } else {
        toast(res.message, 'error')
        setProgress(null)
      }
    } catch (err) {
      toast(`下载失败：${(err as Error).message}`, 'error')
      setProgress(null)
    }
  }

  const sourceName = source === 'curseforge' ? 'CurseForge' : 'Modrinth'

  const subtitle = useMemo(() => {
    if (loading) return `正在从 ${sourceName} 搜索…`
    if (error) return `无法连接 ${sourceName}`
    if (majorFilterActive) {
      return `已加载 ${visibleHits.length} 个匹配结果 · 适配 ${majorVersion} 全部小版本${
        hasMore ? ' · 可继续加载' : ''
      }`
    }
    return `共 ${total} 个结果${gameVersion ? ` · 适配 ${gameVersion}` : ''}`
  }, [loading, error, total, gameVersion, sourceName, majorFilterActive, majorVersion, visibleHits.length, hasMore])

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">资源下载</div>
          <div className="page-subtitle">
            {view === 'favorites' ? `共 ${favoriteItems.length} 个收藏资源` : subtitle}
          </div>
        </div>
        <div className="page-header-actions">
          <button className="btn" disabled={importing || !!progress} onClick={importModpack}>
            {importing ? <Icon name="refresh" size={15} className="spin" /> : <Icon name="plus" size={15} />}
            导入整合包
          </button>
          <button className="btn icon" title="打开游戏目录" onClick={() => window.api.game.openDir()}>
            <Icon name="folder" size={15} />
          </button>
        </div>
      </div>

      <div className="tabs fav-view-tabs">
        <button
          className={`tab${view === 'search' ? ' active' : ''}`}
          onClick={() => setView('search')}
        >
          资源搜索
        </button>
        <button
          className={`tab${view === 'favorites' ? ' active' : ''}`}
          onClick={() => setView('favorites')}
        >
          收藏夹{favoriteItems.length > 0 ? ` ${favoriteItems.length}` : ''}
        </button>
      </div>

      {view === 'search' ? (
        <>
      <div className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <span className="muted" style={{ fontSize: 12, marginRight: 2 }}>资源来源</span>
        {SOURCES.map((s) => (
          <button
            key={s.key}
            className={`btn sm${source === s.key ? ' primary' : ''}`}
            disabled={loading}
            onClick={() => {
              if (source === s.key) return
              setSource(s.key)
              setHits([])
              setTotal(0)
              setError('')
            }}
          >
            {s.label}
          </button>
        ))}
        <span className="muted" style={{ fontSize: 11 }}>
          {source === 'curseforge'
            ? '未配置 API Key 时使用公共镜像，可能受限'
            : '开源模组与整合包平台'}
        </span>
      </div>

      <div className="tabs">
        {TABS.map((t) => (
          <button
            key={t.key}
            className={`tab${type === t.key ? ' active' : ''}`}
            onClick={() => {
              setType(t.key)
              setHits([])
              setTotal(0)
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="row" style={{ gap: 8, margin: '12px 0' }}>
        <div style={{ position: 'relative', flex: 1 }}>
          <Icon
            name="search"
            size={14}
            style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-3)' }}
          />
          <input
            className="input"
            style={{ paddingLeft: 30 }}
            placeholder={`搜索${TABS.find((t) => t.key === type)?.label}，回车开始搜索`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') setApplied(query.trim())
            }}
          />
        </div>
        <select
          className="input"
          style={{ width: 130 }}
          value={majorVersion}
          onChange={(e) => {
            const major = e.target.value
            manualVersion.current = true
            setMajorVersion(major)
            const list = major ? mcVersions.filter((v) => isWithinMajor(v, major)) : mcVersions
            if (!list.includes(gameVersion)) setGameVersion(list[0] || '')
          }}
        >
          <option value="">全部大版本</option>
          {majorVersions.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <select
          className="input"
          style={{ width: 140 }}
          value={gameVersion}
          onChange={(e) => {
            manualVersion.current = true
            setGameVersion(e.target.value)
          }}
        >
          <option value="">{majorVersion ? `${majorVersion} 全部小版本` : '全部小版本'}</option>
          {minorVersions.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        {type === 'mod' && (
          <select className="input" style={{ width: 140 }} value={loader} onChange={(e) => setLoader(e.target.value)}>
            {LOADERS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        )}
        <button className="btn primary" onClick={() => setApplied(query.trim())}>
          <Icon name="search" size={14} />
          搜索
        </button>
        <button className="btn" title="重置所有筛选" onClick={resetFilters}>
          <Icon name="refresh" size={14} />
          重置
        </button>
      </div>

      {progress && <ProgressBar p={progress} />}

      {type === 'mod' && (
        <div className="field-desc" style={{ marginBottom: 10 }}>
          下载模组时会按所选文件适配的游戏版本与加载器筛选已安装版本，并在安装前确认要放入的
          mods 文件夹。
        </div>
      )}

      {type === 'modpack' && (
        <div className="field-desc" style={{ marginBottom: 10 }}>
          整合包会自动安装对应的 Minecraft 版本与加载器，并创建独立版本目录（自动版本隔离），存档与模组互不影响。
        </div>
      )}

      {loading ? (
        <div className="empty">
          <Icon name="refresh" size={22} className="spin" />
          <div className="empty-desc">正在从 {sourceName} 获取资源…</div>
        </div>
      ) : error ? (
        <div className="empty">
          <div className="empty-icon">
            <Icon name="alert" size={24} />
          </div>
          <div className="empty-title">搜索失败</div>
          <div className="empty-desc">{error}</div>
          {source === 'curseforge' && (
            <>
              <div className="field-desc" style={{ maxWidth: 420, textAlign: 'center' }}>
                CurseForge 搜索与文件下载需要免费的 API Key，填写后即可正常使用。
              </div>
              <button className="btn sm" onClick={() => setPage('settings')}>
                <Icon name="settings" size={13} />
                去设置填写 API Key
              </button>
            </>
          )}
          <button className="btn" style={{ marginTop: 6 }} onClick={() => setApplied(query.trim())}>
            <Icon name="refresh" size={14} />
            重试
          </button>
        </div>
      ) : visibleHits.length === 0 ? (
        <div className="empty">
          <div className="empty-icon">
            <Icon name="sparkles" size={24} />
          </div>
          <div className="empty-title">
            {majorFilterActive && hits.length > 0 ? '当前已加载结果中没有匹配项' : '没有找到匹配的资源'}
          </div>
          <div className="empty-desc">
            {hasMore ? '可以加载更多，继续查找该大版本下的资源。' : '换个关键词，或调整游戏版本筛选再试试。'}
          </div>
          {hasMore && (
            <button className="btn" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? <Icon name="refresh" size={14} className="spin" /> : <Icon name="chevronDown" size={14} />}
              加载更多
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="list">
            {visibleHits.map((hit) => {
              const favorited = favoriteItems.some(
                (item) => item.projectId === hit.id && item.source === source,
              )
              const key = favoriteKey(source, hit.id)
              return (
              <div key={hit.id} className="row-card">
                {hit.iconUrl ? (
                  <img className="res-icon" src={hit.iconUrl} alt="" />
                ) : (
                  <div className="res-icon res-fallback">
                    <Icon name={type === 'modpack' ? 'cube' : 'puzzle'} size={18} />
                  </div>
                )}
                <div className="row-main">
                  <div className="row-name">
                    <button
                      className="fav-title-link"
                      title={`查看《${hit.title}》详情`}
                      onClick={() => openDetail(hit, source)}
                    >
                      {hit.projectType === 'mod' &&
                      hit.chineseName &&
                      modChineseTitle(hit.chineseName) !== hit.title
                        ? `${modChineseTitle(hit.chineseName)} · ${hit.title}`
                        : hit.title}
                    </button>
                    {hit.author && <span className="tag">{hit.author}</span>}
                  </div>
                  <div className="res-desc">{hit.description}</div>
                  <div className="row-meta">
                    <span>{formatCount(hit.downloads)} 次下载</span>
                    {hit.categories.slice(0, 4).map((c) => (
                      <span key={c} className="chip">
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="row-actions" style={{ opacity: 1 }}>
                  <button
                    className={`btn sm${favorited ? ' primary' : ''}`}
                    disabled={!!favoritePending}
                    title={favorited ? '取消收藏' : '收藏资源'}
                    onClick={() => void toggleFavorite(hit, source)}
                  >
                    {favoritePending === key ? (
                      <Icon name="refresh" size={13} className="spin" />
                    ) : (
                      <Icon name="pin" size={13} filled={favorited} />
                    )}
                    {favorited ? '已收藏' : '收藏'}
                  </button>
                  <button className="btn sm" onClick={() => openDetail(hit, source)}>
                    详情
                  </button>
                  <button className="btn sm primary" onClick={() => setTarget(hit)}>
                    <Icon name="download" size={13} />
                    安装
                  </button>
                </div>
              </div>
              )
            })}
          </div>
          {hasMore && (
            <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
              <button className="btn" disabled={loadingMore} onClick={loadMore}>
                {loadingMore ? <Icon name="refresh" size={14} className="spin" /> : <Icon name="chevronDown" size={14} />}
                加载更多
              </button>
            </div>
          )}
        </>
      )}
        </>
      ) : (
        <div className="fav-view">
          <div className="fav-toolbar">
            <div className="fav-toolbar-text">
              收藏会保存到本地配置，可随时检查最新版本。
            </div>
            <div className="fav-toolbar-actions">
              <button
                className="btn sm"
                disabled={
                  markingRead ||
                  checkingUpdates ||
                  !Object.values(favoriteUpdates).some((item) => !item.error && item.latestVersionId)
                }
                onClick={() => void markAllFavoritesRead()}
              >
                {markingRead ? (
                  <Icon name="refresh" size={13} className="spin" />
                ) : (
                  <Icon name="check" size={13} />
                )}
                {markingRead ? '正在保存…' : '全部标为已读'}
              </button>
              <button
                className="btn sm primary"
                disabled={checkingUpdates || markingRead || favoriteItems.length === 0}
                onClick={() => void checkFavoriteUpdates()}
              >
                <Icon name="refresh" size={13} className={checkingUpdates ? 'spin' : undefined} />
                {checkingUpdates ? '正在检查…' : '检查更新'}
              </button>
            </div>
          </div>

          {updateCheckError && (
            <div className="fav-check-error">
              <Icon name="alert" size={14} />
              <span>{updateCheckError}</span>
              <button className="btn sm" onClick={() => void checkFavoriteUpdates()}>
                重试
              </button>
            </div>
          )}

          {favoriteItems.length === 0 ? (
            <div className="empty">
              <div className="empty-icon">
                <Icon name="pin" size={24} />
              </div>
              <div className="empty-title">收藏夹还是空的</div>
              <div className="empty-desc">在资源搜索中点击“收藏”，常用资源就会显示在这里。</div>
              <button className="btn primary" onClick={() => setView('search')}>
                去搜索资源
              </button>
            </div>
          ) : (
            <div className="list fav-list">
              {favoriteItems.map((favorite) => {
                const key = favoriteKey(favorite.source, favorite.projectId)
                const update = favoriteUpdates[key]
                const showUpdate =
                  update?.hasUpdate && update.latestVersionId !== favorite.knownVersionId
                return (
                  <div className="row-card fav-item" key={key}>
                    {favorite.iconUrl ? (
                      <img className="res-icon" src={favorite.iconUrl} alt="" />
                    ) : (
                      <div className="res-icon res-fallback">
                        <Icon name={favorite.type === 'modpack' ? 'cube' : 'puzzle'} size={18} />
                      </div>
                    )}
                    <div className="row-main fav-item-main">
                      <div className="row-name fav-item-title">
                        <button
                          className="fav-title-link"
                          title={`查看《${favorite.title}》详情`}
                          onClick={() => openDetail(favoriteToHit(favorite), favorite.source)}
                        >
                          {favorite.title}
                        </button>
                        {showUpdate && (
                          <span className="fav-update-badge">
                            新版本 {update.latestVersionNumber}
                          </span>
                        )}
                        {update?.error && (
                          <span className="fav-item-error" title={update.error}>
                            检查失败
                          </span>
                        )}
                      </div>
                      <div className="row-meta fav-item-meta">
                        <span>{favorite.source === 'curseforge' ? 'CurseForge' : 'Modrinth'}</span>
                        <span>{TABS.find((item) => item.key === favorite.type)?.label || favorite.type}</span>
                        <span>已记录版本 {favorite.knownVersionNumber || '未知'}</span>
                      </div>
                    </div>
                    <div className="row-actions fav-item-actions">
                      <button
                        className="btn sm"
                        disabled={!!favoritePending}
                        onClick={() =>
                          void toggleFavorite(favoriteToHit(favorite), favorite.source)
                        }
                      >
                        {favoritePending === key ? (
                          <Icon name="refresh" size={13} className="spin" />
                        ) : (
                          <Icon name="pin" size={13} filled />
                        )}
                        取消收藏
                      </button>
                      <button
                        className="btn sm primary"
                        onClick={() => openDetail(favoriteToHit(favorite), favorite.source)}
                      >
                        打开详情
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {target && (
        <VersionModal
          hit={target}
          source={source}
          gameVersion={gameVersion}
          majorVersion={majorVersion}
          loader={loader}
          onClose={() => setTarget(null)}
          onInstall={(v) => installFromModal(target, v)}
        />
      )}

      {detailTarget && (
        <ResourceDetail
          hit={detailTarget.hit}
          source={detailTarget.source}
          isFavorite={favoriteItems.some(
            (item) =>
              item.projectId === detailTarget.hit.id && item.source === detailTarget.source,
          )}
          favoritePending={
            favoritePending === favoriteKey(detailTarget.source, detailTarget.hit.id)
          }
          onToggleFavorite={toggleFavorite}
          onInstall={(version) =>
            installFromModal(detailTarget.hit, version, detailTarget.source)
          }
          onClose={() => setDetailTarget(null)}
        />
      )}

      {pendingMod && (
        <ModTargetModal
          hit={pendingMod.hit}
          modVersion={pendingMod.version}
          candidates={pendingMod.candidates}
          targetVersionId={pendingMod.targetVersionId}
          gameDir={config.gameDir}
          dependencies={pendingMod.dependencies}
          loadingDependencies={pendingMod.loadingDependencies}
          onOpenDependency={openDependency}
          onSelect={(id) =>
            setPendingMod({ ...pendingMod, targetVersionId: id, dependencies: undefined })
          }
          onCancel={() => setPendingMod(null)}
          onConfirm={async (mode) => {
            const pending = pendingMod
            if (!pending) return
            // 用户选择保留现有版本时，不下载也不改动现有的同名模组
            if (mode === 'keep') {
              setPendingMod(null)
              toast('已保留现有模组，未安装新版本', 'info')
              return
            }
            const targetVersionId = pending.targetVersionId || undefined
            if (!pending.dependencies) {
              setPendingMod({ ...pending, loadingDependencies: true })
              try {
                const dependencies = await window.api.resources.dependencies({
                  projectId: pending.hit.id,
                  versionId: pending.version.id,
                  type: 'mod',
                  source: pending.source,
                  gameVersion: gameVersion || undefined,
                  loader: loader || undefined,
                  targetVersionId,
                })
                setPendingMod((current) =>
                  current ? { ...current, dependencies, loadingDependencies: false } : null,
                )
              } catch (err) {
                setPendingMod((current) =>
                  current ? { ...current, loadingDependencies: false } : null,
                )
                toast(`解析前置依赖失败：${(err as Error).message}`, 'error')
              }
              return
            }
            setPendingMod(null)
            await installResource(
              pending.hit,
              pending.version,
              targetVersionId,
              pending.dependencies,
              mode === 'replace',
              pending.source,
            )
          }}
        />
      )}
    </div>
  )
}

/** 安装模组前的目标确认：仅显示与当前文件兼容的本地版本 */
function ModTargetModal({
  hit,
  modVersion,
  candidates,
  targetVersionId,
  gameDir,
  dependencies,
  loadingDependencies = false,
  onSelect,
  onCancel,
  onConfirm,
  onOpenDependency,
}: {
  hit: ResourceHit
  modVersion: ResourceVersion
  candidates: LocalVersion[]
  targetVersionId: string
  gameDir: string
  dependencies?: ModDependency[]
  loadingDependencies?: boolean
  onSelect: (id: string) => void
  onCancel: () => void
  onConfirm: (mode: 'install' | 'replace' | 'keep') => void | Promise<void>
  onOpenDependency: (dependency: ModDependency) => void
}) {
  const version = candidates.find((v) => v.id === targetVersionId) || null
  const unresolved = dependencies?.filter((item) => !item.version) || []
  const downloadCount = dependencies?.filter((item) => item.version).length || 0
  const incomingFile = (modVersion.files.find((f) => f.primary) || modVersion.files[0])?.filename || ''
  const [conflicts, setConflicts] = useState<string[]>([])
  // 检测到同名模组时，由用户决定保留现有版本还是用新下载的版本替换
  const [keepExisting, setKeepExisting] = useState(false)

  useEffect(() => {
    let cancelled = false
    if (!targetVersionId || !incomingFile) {
      setConflicts([])
      return
    }
    window.api.mods
      .conflicts(targetVersionId, incomingFile)
      .then((list) => {
        if (!cancelled) setConflicts(list)
      })
      .catch(() => {
        if (!cancelled) setConflicts([])
      })
    return () => {
      cancelled = true
    }
  }, [targetVersionId, incomingFile])

  const confirmMode: 'install' | 'replace' | 'keep' =
    conflicts.length === 0 ? 'install' : keepExisting ? 'keep' : 'replace'
  const compatibility = [
    modVersion.gameVersions.length > 0 ? `游戏版本 ${modVersion.gameVersions.join(' / ')}` : '',
    modVersion.loaders.length > 0
      ? `加载器 ${modVersion.loaders
          .map((l) => LOADERS.find((item) => item.value === l.toLowerCase())?.label || l)
          .join(' / ')}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Mask onClose={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
        <div className="modal-head">
          <Icon name="folder" size={17} />
          <div className="modal-title">选择模组安装版本</div>
          <div style={{ flex: 1 }} />
          <button className="btn sm icon ghost" onClick={onCancel}>
            <Icon name="x" size={15} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* 前置依赖固定显示在最上端，点击可跳转到该前置的下载 */}
          {loadingDependencies && (
            <div className="row muted" style={{ justifyContent: 'center', padding: 10 }}>
              <Icon name="refresh" size={14} className="spin" />
              正在解析必需前置并匹配兼容文件…
            </div>
          )}
          {dependencies && (
            <div className="dependency-plan">
              <div className="row-name" style={{ fontSize: 12.5 }}>
                必需前置依赖
                <span className="tag">{dependencies.length} 项</span>
                <span className="dep-hint">点击可跳转下载</span>
              </div>
              {dependencies.length === 0 ? (
                <div className="field-desc" style={{ margin: 0 }}>
                  所需前置都已在 mods 文件夹中，可以直接安装。
                </div>
              ) : (
                <div className="dep-list">
                  {dependencies.map((dependency) => (
                    <button
                      type="button"
                      key={dependency.projectId}
                      className="dep-item"
                      title={`查看《${dependency.title}》的可用下载版本`}
                      onClick={() => onOpenDependency(dependency)}
                    >
                      <Icon name={dependency.version ? 'download' : 'alert'} size={14} />
                      <span className="dep-text">
                        <span className="dep-name">{dependency.title}</span>
                        <span className="dep-meta">
                          {dependency.version
                            ? dependency.version.versionNumber
                            : dependency.error || '没有兼容文件'}
                        </span>
                      </span>
                      <Icon name="chevronRight" size={13} className="dep-arrow" />
                    </button>
                  ))}
                </div>
              )}
              {unresolved.length > 0 && (
                <div className="field-desc" style={{ margin: 0, color: 'var(--red)' }}>
                  有 {unresolved.length} 个必需前置无法解决，点击对应前置可手动下载后再试。
                </div>
              )}
            </div>
          )}
          {conflicts.length > 0 && (
            <div className="conflict-plan">
              <div className="row-name" style={{ fontSize: 12.5 }}>
                检测到同名模组
                <span className="tag">{conflicts.length} 个</span>
              </div>
              <div className="conflict-files">
                {conflicts.map((name) => (
                  <span key={name} title={name}>
                    {name}
                  </span>
                ))}
              </div>
              <label className="conflict-option">
                <input type="radio" checked={!keepExisting} onChange={() => setKeepExisting(false)} />
                用新版本替换：下载后删除上面的旧文件
              </label>
              <label className="conflict-option">
                <input type="radio" checked={keepExisting} onChange={() => setKeepExisting(true)} />
                保留现有版本：放弃本次下载
              </label>
            </div>
          )}
          <div style={{ fontSize: 12.5 }}>
            请选择要把《{hit.title}》安装到哪个版本的 mods 文件夹：
          </div>
          <div className="field-desc" style={{ marginTop: 0 }}>
            当前文件：{modVersion.versionNumber}
            {compatibility ? ` · 适配${compatibility}` : ' · 未标注适配范围'}
          </div>
          <select
            className="input"
            value={version?.id || ''}
            disabled={candidates.length === 0}
            onChange={(e) => onSelect(e.target.value)}
          >
            <option value="">请选择版本…</option>
            {candidates.map((v) => (
              <option key={v.id} value={v.id}>
                {v.id}
                {v.coreVersion && v.coreVersion !== v.id ? `（核心 ${v.coreVersion}）` : ''} ·{' '}
                {LOADER_LABEL[v.loader] || '未知加载器'}
              </option>
            ))}
          </select>
          {candidates.length === 0 ? (
            <div className="field-desc" style={{ marginTop: 0, color: 'var(--red)' }}>
              没有与该 Mod 文件兼容的已安装版本，请先安装对应的游戏版本与加载器。
            </div>
          ) : (
            <div className="field-desc" style={{ marginTop: 0 }}>
              已按适配范围筛选出 {candidates.length} 个本地版本。
            </div>
          )}
          {version && (
            <div className="mono muted" style={{ fontSize: 11 }}>
              {gameDir ? `${gameDir}\\versions\\${version.id}\\mods` : `versions\\${version.id}\\mods`}
            </div>
          )}
          <div className="field-desc" style={{ marginTop: 0 }}>
            启动该版本时会自动加载这里的模组。
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn" onClick={onCancel}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={!version || loadingDependencies || unresolved.length > 0}
              onClick={() => onConfirm(confirmMode)}
            >
              <Icon name={loadingDependencies ? 'refresh' : 'download'} size={14} className={loadingDependencies ? 'spin' : undefined} />
              {loadingDependencies
                ? '正在解析…'
                : confirmMode === 'keep'
                  ? '保留现有版本'
                  : dependencies
                    ? downloadCount > 0
                      ? `安装主 Mod 与 ${downloadCount} 个前置`
                      : '安装到此文件夹'
                    : '检查前置并安装'}
            </button>
          </div>
        </div>
      </div>
    </Mask>
  )
}

function VersionModal({
  hit,
  source,
  gameVersion,
  majorVersion,
  loader,
  onClose,
  onInstall,
}: {
  hit: ResourceHit
  source: ResourceSource
  gameVersion: string
  majorVersion: string
  loader: string
  onClose: () => void
  onInstall: (version: ResourceVersion) => void | Promise<void>
}) {
  const [list, setList] = useState<ResourceVersion[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [installing, setInstalling] = useState('')
  const visibleList = useMemo(() => {
    if (!majorVersion || gameVersion) return list
    return list.filter((item) => item.gameVersions.some((v) => isWithinMajor(v, majorVersion)))
  }, [list, majorVersion, gameVersion])
  const filterLabel = gameVersion || (majorVersion ? `${majorVersion} 全部小版本` : '')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    window.api.resources
      .versions(
        hit.id,
        gameVersion || undefined,
        hit.projectType === 'mod' ? loader || undefined : undefined,
        source,
      )
      .then((res) => {
        if (!cancelled) setList(res)
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [hit.id, hit.projectType, gameVersion, loader, source])

  return (
    <Mask onClose={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 620 }}>
        <div className="modal-head">
          <Icon name="download" size={17} />
          <div className="modal-title">选择 {hit.title} 的版本</div>
          <div style={{ flex: 1 }} />
          <button className="btn sm icon ghost" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {loading ? (
            <div className="empty" style={{ padding: 24 }}>
              <Icon name="refresh" size={22} className="spin" />
              <div className="empty-desc">正在获取可下载版本…</div>
            </div>
          ) : error ? (
            <div className="empty-desc" style={{ color: 'var(--red)' }}>{error}</div>
          ) : visibleList.length === 0 ? (
            <div className="empty-desc">没有找到{filterLabel ? `适配 ${filterLabel} ` : ''}的文件，请更换游戏版本筛选。</div>
          ) : (
            <div className="list" style={{ maxHeight: 420, overflowY: 'auto', paddingRight: 2 }}>
              {visibleList.map((v) => (
                <div key={v.id} className="row-card" style={{ padding: '9px 12px' }}>
                  <div className="row-main">
                    <div className="row-name">{v.name || v.versionNumber}</div>
                    <div className="row-meta">
                      <span>{v.versionNumber}</span>
                      {v.gameVersions.length > 0 && (
                        <>
                          <span>·</span>
                          <span>{v.gameVersions.slice(0, 3).join(' / ')}</span>
                        </>
                      )}
                      <span>·</span>
                      <span>{formatDate(v.datePublished)}</span>
                    </div>
                  </div>
                  <button
                    className="btn sm primary"
                    disabled={!!installing}
                    onClick={async () => {
                      setInstalling(v.id)
                      try {
                        await onInstall(v)
                      } finally {
                        setInstalling('')
                      }
                    }}
                  >
                    {installing === v.id ? <Icon name="refresh" size={13} className="spin" /> : '安装'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Mask>
  )
}
