import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { LOADER_LABEL, formatDate } from '../utils/format'
import type {
  DownloadProgress,
  LocalVersion,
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

const SOURCES: Array<{ key: ResourceSource; label: string }> = [
  { key: 'modrinth', label: 'Modrinth' },
  { key: 'curseforge', label: 'CurseForge' },
]

function formatCount(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return String(n)
}

/** 从版本 ID 中推断原版版本号，例如 fabric-loader-0.15.11-1.20.1 -> 1.20.1 */
function inferMcVersion(versionId: string): string {
  const m = versionId.match(/1\.\d+(?:\.\d+)?/)
  return m ? m[0] : ''
}

/** 大版本号，例如 1.20.1 -> 1.20 */
function majorOf(mcVersion: string): string {
  const m = mcVersion.match(/^(\d+\.\d+)/)
  return m ? m[1] : ''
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
  const [importing, setImporting] = useState(false)

  // 模组安装前的目标版本确认
  const [pendingMod, setPendingMod] = useState<{
    hit: ResourceHit
    version: ResourceVersion
    candidates: LocalVersion[]
    targetVersionId: string
  } | null>(null)

  const [mcVersions, setMcVersions] = useState<string[]>([])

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
    return mcVersions.filter((v) => v === majorVersion || v.startsWith(`${majorVersion}.`))
  }, [mcVersions, majorVersion])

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

  useEffect(() => {
    if (manualVersion.current) return
    // 已经有选择时不自动覆盖，避免小版本列表被重置后消失
    if (majorVersion || gameVersion) return
    // 自定义版本名的版本用识别出的核心版本，标准版本名则直接解析
    const local = versions.find((v) => v.id === config.selectedVersion)
    const inferred = local?.coreVersion || inferMcVersion(config.selectedVersion)
    if (inferred && mcVersions.includes(inferred)) {
      setGameVersion(inferred)
      setMajorVersion(majorOf(inferred))
    }
  }, [config.selectedVersion, versions, mcVersions, majorVersion, gameVersion])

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
      .then((res) => {
        if (cancelled) return
        setHits(res.hits)
        setTotal(res.total)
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
      setHits((prev) => [...prev, ...res.hits])
      setTotal(res.total)
    } catch (err) {
      toast((err as Error).message || '加载失败', 'error')
    } finally {
      setLoadingMore(false)
    }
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

  /** 在已安装版本中挑选与模组适配的版本（优先完全匹配，其次同版本号，最后交给用户选择） */
  function pickModTargets(version: ResourceVersion): LocalVersion[] {
    const mcSet = new Set(version.gameVersions)
    const loaders = version.loaders.filter((l) =>
      ['fabric', 'forge', 'neoforge', 'quilt'].includes(l),
    )
    const sameMc = versions.filter((v) => mcSet.has(v.coreVersion || inferMcVersion(v.id)))
    const exact = sameMc.filter((v) => loaders.length === 0 || loaders.includes(v.loader))
    if (exact.length) return exact
    if (sameMc.length) return sameMc
    return versions
  }

  async function installFromModal(hit: ResourceHit, version: ResourceVersion) {
    // 模组：先识别合适的已安装版本，并让用户确认安装到的 mods 文件夹
    if (hit.projectType === 'mod') {
      if (versions.length === 0) {
        toast('还没有安装任何版本，请先下载游戏版本', 'error')
        return
      }
      const candidates = pickModTargets(version)
      setPendingMod({
        hit,
        version,
        candidates,
        targetVersionId: candidates[0]?.id || '',
      })
      return
    }
    await installResource(hit, version)
  }

  async function installResource(hit: ResourceHit, version: ResourceVersion, targetVersionId?: string) {
    setProgress({ stage: 'resource', message: '准备下载…', current: 0, total: 0 })
    try {
      const res = await window.api.resources.install({
        projectId: hit.id,
        versionId: version.id,
        type: hit.projectType,
        source,
        gameVersion: gameVersion || undefined,
        loader: hit.projectType === 'mod' ? loader || undefined : undefined,
        targetVersionId,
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
    return `共 ${total} 个结果${gameVersion ? ` · 适配 ${gameVersion}` : ''}`
  }, [loading, error, total, gameVersion, sourceName])

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">资源下载</div>
          <div className="page-subtitle">{subtitle}</div>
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
            const list = major
              ? mcVersions.filter((v) => v === major || v.startsWith(`${major}.`))
              : mcVersions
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
      </div>

      {progress && <ProgressBar p={progress} />}

      {type === 'mod' && (
        <div className="field-desc" style={{ marginBottom: 10 }}>
          下载模组时会自动在已安装版本中匹配适配的版本，并在安装前确认要放入的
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
      ) : hits.length === 0 ? (
        <div className="empty">
          <div className="empty-icon">
            <Icon name="sparkles" size={24} />
          </div>
          <div className="empty-title">没有找到匹配的资源</div>
          <div className="empty-desc">换个关键词，或把游戏版本筛选改成「全部游戏版本」再试试。</div>
        </div>
      ) : (
        <>
          <div className="list">
            {hits.map((hit) => (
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
                    {hit.title}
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
                  <button className="btn sm primary" onClick={() => setTarget(hit)}>
                    <Icon name="download" size={13} />
                    安装
                  </button>
                </div>
              </div>
            ))}
          </div>
          {hits.length < total && (
            <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
              <button className="btn" disabled={loadingMore} onClick={loadMore}>
                {loadingMore ? <Icon name="refresh" size={14} className="spin" /> : <Icon name="chevronDown" size={14} />}
                加载更多
              </button>
            </div>
          )}
        </>
      )}

      {target && (
        <VersionModal
          hit={target}
          source={source}
          gameVersion={gameVersion}
          loader={loader}
          onClose={() => setTarget(null)}
          onInstall={(v) => installFromModal(target, v)}
        />
      )}

      {pendingMod && (
        <ModTargetModal
          hit={pendingMod.hit}
          candidates={pendingMod.candidates}
          targetVersionId={pendingMod.targetVersionId}
          gameDir={config.gameDir}
          onSelect={(id) => setPendingMod({ ...pendingMod, targetVersionId: id })}
          onCancel={() => setPendingMod(null)}
          onConfirm={async () => {
            const pending = pendingMod
            setPendingMod(null)
            await installResource(pending.hit, pending.version, pending.targetVersionId || undefined)
          }}
        />
      )}
    </div>
  )
}

/** 安装模组前的目标确认：显示将写入哪个版本的 mods 文件夹 */
function ModTargetModal({
  hit,
  candidates,
  targetVersionId,
  gameDir,
  onSelect,
  onCancel,
  onConfirm,
}: {
  hit: ResourceHit
  candidates: LocalVersion[]
  targetVersionId: string
  gameDir: string
  onSelect: (id: string) => void
  onCancel: () => void
  onConfirm: () => void | Promise<void>
}) {
  const version = candidates.find((v) => v.id === targetVersionId) || candidates[0]
  return (
    <div className="mask" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
        <div className="modal-head">
          <Icon name="folder" size={17} />
          <div className="modal-title">确认模组安装位置</div>
          <div style={{ flex: 1 }} />
          <button className="btn sm icon ghost" onClick={onCancel}>
            <Icon name="x" size={15} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontSize: 12.5 }}>
            将把《{hit.title}》安装到以下版本的 mods 文件夹：
          </div>
          <select
            className="input"
            value={version?.id || ''}
            onChange={(e) => onSelect(e.target.value)}
          >
            {candidates.map((v) => (
              <option key={v.id} value={v.id}>
                {v.id}
                {v.coreVersion && v.coreVersion !== v.id ? `（核心 ${v.coreVersion}）` : ''} ·{' '}
                {LOADER_LABEL[v.loader] || '未知加载器'}
              </option>
            ))}
          </select>
          <div className="mono muted" style={{ fontSize: 11 }}>
            {gameDir ? `${gameDir}\\versions\\${version?.id || ''}\\mods` : `versions\\${version?.id || ''}\\mods`}
          </div>
          <div className="field-desc" style={{ marginTop: 0 }}>
            启动该版本时会自动加载这里的模组。
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn" onClick={onCancel}>
              取消
            </button>
            <button className="btn primary" disabled={!version} onClick={onConfirm}>
              <Icon name="download" size={14} />
              安装到此文件夹
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function VersionModal({
  hit,
  source,
  gameVersion,
  loader,
  onClose,
  onInstall,
}: {
  hit: ResourceHit
  source: ResourceSource
  gameVersion: string
  loader: string
  onClose: () => void
  onInstall: (version: ResourceVersion) => void | Promise<void>
}) {
  const [list, setList] = useState<ResourceVersion[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [installing, setInstalling] = useState('')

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
    <div className="mask" onClick={onClose}>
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
          ) : list.length === 0 ? (
            <div className="empty-desc">没有找到{gameVersion ? `适配 ${gameVersion} ` : ''}的文件，请更换游戏版本筛选。</div>
          ) : (
            <div className="list" style={{ maxHeight: 420, overflowY: 'auto', paddingRight: 2 }}>
              {list.map((v) => (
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
    </div>
  )
}
