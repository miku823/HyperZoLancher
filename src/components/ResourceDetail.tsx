import { useEffect, useRef, useState } from 'react'
import { Icon } from './icons'
import { Mask } from './Mask'
import { formatDate } from '../utils/format'
import type {
  ResourceDetail as ResourceDetailData,
  ResourceHit,
  ResourceSource,
  ResourceVersion,
} from '../shared/types'

function formatCount(count: number): string {
  if (count >= 1000000) return `${(count / 1000000).toFixed(1)}M`
  if (count >= 1000) return `${Math.round(count / 1000)}K`
  return String(count)
}

type ChangelogState = {
  loading?: boolean
  text?: string
  error?: string
}

export function ResourceDetail({
  hit,
  source,
  isFavorite,
  favoritePending = false,
  onToggleFavorite,
  onInstall,
  onClose,
}: {
  hit: ResourceHit
  source: ResourceSource
  isFavorite: boolean
  favoritePending?: boolean
  onToggleFavorite: (
    hit: ResourceHit,
    source: ResourceSource,
    latestVersion?: ResourceVersion,
  ) => void | Promise<void>
  onInstall: (version: ResourceVersion) => void | Promise<void>
  onClose: () => void
}) {
  const mounted = useRef(false)
  const changelogCache = useRef(new Map<string, string>())
  const changelogRequests = useRef(new Set<string>())
  const [detail, setDetail] = useState<ResourceDetailData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reloadToken, setReloadToken] = useState(0)
  const [versions, setVersions] = useState<ResourceVersion[]>([])
  const [versionsLoading, setVersionsLoading] = useState(true)
  const [versionsError, setVersionsError] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [changelogs, setChangelogs] = useState<Record<string, ChangelogState>>({})
  const [installing, setInstalling] = useState('')
  const [openingExternal, setOpeningExternal] = useState(false)
  const [externalError, setExternalError] = useState('')

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    setDetail(null)
    setVersionsLoading(true)
    setVersionsError('')
    setVersions([])
    setExpanded(new Set())
    setChangelogs({})
    changelogCache.current.clear()

    window.api.resources
      .detail(hit.id, source, hit.projectType)
      .then((result) => {
        if (active) setDetail(result)
      })
      .catch((err) => {
        if (active) setError((err as Error).message || '获取资源详情失败，请稍后重试')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    window.api.resources
      .versions(hit.id, undefined, undefined, source)
      .then((result) => {
        if (active) setVersions(result)
      })
      .catch((err) => {
        if (active) setVersionsError((err as Error).message || '获取版本历史失败，请稍后重试')
      })
      .finally(() => {
        if (active) setVersionsLoading(false)
      })

    return () => {
      active = false
    }
  }, [hit.id, hit.projectType, source, reloadToken])

  async function loadChangelog(version: ResourceVersion) {
    if (
      source !== 'curseforge' ||
      changelogCache.current.has(version.id) ||
      changelogRequests.current.has(version.id)
    ) {
      return
    }
    changelogRequests.current.add(version.id)
    setChangelogs((current) => ({
      ...current,
      [version.id]: { loading: true },
    }))
    try {
      const text = await window.api.resources.changelog(hit.id, version.id, source)
      changelogCache.current.set(version.id, text)
      if (!mounted.current) return
      setChangelogs((current) => ({
        ...current,
        [version.id]: { text },
      }))
    } catch (err) {
      if (!mounted.current) return
      setChangelogs((current) => ({
        ...current,
        [version.id]: { error: (err as Error).message || '更新日志加载失败' },
      }))
    } finally {
      changelogRequests.current.delete(version.id)
    }
  }

  function toggleVersion(version: ResourceVersion) {
    const willExpand = !expanded.has(version.id)
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(version.id)) next.delete(version.id)
      else next.add(version.id)
      return next
    })
    if (willExpand && source === 'curseforge') void loadChangelog(version)
  }

  async function openExternal() {
    if (!detail?.url) return
    setOpeningExternal(true)
    setExternalError('')
    try {
      await window.api.system.openExternal(detail.url)
    } catch (err) {
      if (mounted.current) {
        setExternalError((err as Error).message || '无法打开浏览器，请稍后重试')
      }
    } finally {
      if (mounted.current) setOpeningExternal(false)
    }
  }

  return (
    <Mask onClose={onClose}>
      <div
        className="modal rd-modal"
        role="dialog"
        aria-modal="true"
        aria-label="资源详情"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head rd-modal-head">
          <Icon name="info" size={17} />
          <div className="modal-title">资源详情</div>
          <div style={{ flex: 1 }} />
          <button className="btn sm icon ghost" title="关闭" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>

        {loading ? (
          <div className="rd-empty">
            <Icon name="refresh" size={24} className="spin" />
            <div className="empty-title">正在加载资源详情</div>
            <div className="empty-desc">正在获取简介、截图与版本历史…</div>
          </div>
        ) : error || !detail ? (
          <div className="rd-empty">
            <Icon name="alert" size={25} />
            <div className="empty-title">详情加载失败</div>
            <div className="empty-desc">{error || '暂时没有可显示的资源详情'}</div>
            <button className="btn" onClick={() => setReloadToken((value) => value + 1)}>
              <Icon name="refresh" size={14} />
              重试
            </button>
          </div>
        ) : (
          <div className="rd-scroll">
            <div className="rd-summary">
              {detail.hit.iconUrl ? (
                <img className="rd-icon" src={detail.hit.iconUrl} alt="" />
              ) : (
                <div className="rd-icon rd-icon-fallback">
                  <Icon name={detail.hit.projectType === 'modpack' ? 'cube' : 'puzzle'} size={25} />
                </div>
              )}
              <div className="rd-heading">
                <div className="rd-title" title={detail.hit.title}>
                  {detail.hit.chineseName
                    ? `${detail.hit.chineseName} · ${detail.hit.title}`
                    : detail.hit.title}
                </div>
                <div className="rd-meta">
                  <span>作者 {detail.hit.author || '未知'}</span>
                  <span>{formatCount(detail.hit.downloads)} 次下载</span>
                  <span>{source === 'curseforge' ? 'CurseForge' : 'Modrinth'}</span>
                </div>
              </div>
              <div className="rd-actions">
                <button
                  className={`btn sm${isFavorite ? ' primary' : ''}`}
                  disabled={favoritePending}
                  onClick={() => void onToggleFavorite(detail.hit, source, versions[0])}
                >
                  {favoritePending ? (
                    <Icon name="refresh" size={13} className="spin" />
                  ) : (
                    <Icon name="pin" size={13} filled={isFavorite} />
                  )}
                  {isFavorite ? '已收藏' : '收藏'}
                </button>
                <button
                  className="btn sm"
                  disabled={!detail.url || openingExternal}
                  title={detail.url ? '在浏览器打开资源页面' : '该资源没有外部链接'}
                  onClick={() => void openExternal()}
                >
                  {openingExternal ? (
                    <Icon name="refresh" size={13} className="spin" />
                  ) : (
                    <Icon name="link" size={13} />
                  )}
                  在浏览器打开
                </button>
              </div>
            </div>
            {externalError && <div className="rd-error">{externalError}</div>}

            <section className="rd-section">
              <div className="rd-section-title">
                资源简介
                {/* 中文简介由 MC 百科提供，找不到条目时回退到平台原文 */}
                {detail.bodySource === 'mcmod' && <span>来自 MC 百科</span>}
              </div>
              <div className="rd-body">{detail.body.trim() || '暂无简介。'}</div>
            </section>

            {detail.gallery.length > 0 && (
              <section className="rd-section">
                <div className="rd-section-title">截图</div>
                <div className="rd-gallery">
                  {detail.gallery.map((image, index) => (
                    <img
                      key={`${image.url}-${index}`}
                      className="rd-screenshot"
                      src={image.url}
                      alt={image.title || `${detail.hit.title} 截图 ${index + 1}`}
                      title={image.title}
                      loading="lazy"
                    />
                  ))}
                </div>
              </section>
            )}

            <section className="rd-section">
              <div className="rd-section-title">
                版本历史
                {!versionsLoading && !versionsError && <span>{versions.length} 个版本</span>}
              </div>
              {versionsLoading ? (
                <div className="rd-inline-empty">
                  <Icon name="refresh" size={15} className="spin" />
                  正在获取版本历史…
                </div>
              ) : versionsError ? (
                <div className="rd-inline-empty rd-error">
                  <Icon name="alert" size={15} />
                  <span>{versionsError}</span>
                  <button className="btn sm" onClick={() => setReloadToken((value) => value + 1)}>
                    重试
                  </button>
                </div>
              ) : versions.length === 0 ? (
                <div className="rd-inline-empty">暂无可下载版本。</div>
              ) : (
                <div className="rd-versions">
                  {versions.map((version) => {
                    const isExpanded = expanded.has(version.id)
                    const changelog =
                      source === 'modrinth'
                        ? { text: version.changelog || '' }
                        : changelogs[version.id]
                    return (
                      <div className="rd-version" key={version.id}>
                        <div className="rd-version-row">
                          <button
                            type="button"
                            className="rd-version-toggle"
                            aria-expanded={isExpanded}
                            onClick={() => toggleVersion(version)}
                          >
                            <Icon
                              name={isExpanded ? 'chevronDown' : 'chevronRight'}
                              size={14}
                              className="rd-version-chevron"
                            />
                            <span className="rd-version-main">
                              <span className="rd-version-name">
                                <b title={version.versionNumber}>{version.versionNumber}</b>
                                {version.name && version.name !== version.versionNumber && (
                                  <span title={version.name}>{version.name}</span>
                                )}
                              </span>
                              <span className="rd-version-meta">
                                <span>{formatDate(version.datePublished)}</span>
                                <span title={version.gameVersions.join(' / ')}>
                                  游戏版本 {version.gameVersions.join(' / ') || '未标注'}
                                </span>
                                <span title={version.loaders.join(' / ')}>
                                  加载器 {version.loaders.join(' / ') || '未标注'}
                                </span>
                                <span>依赖 {version.dependencies?.length || 0} 项</span>
                              </span>
                            </span>
                          </button>
                          <button
                            className="btn sm primary rd-install"
                            disabled={!!installing}
                            onClick={async () => {
                              setInstalling(version.id)
                              try {
                                await onInstall(version)
                              } finally {
                                if (mounted.current) setInstalling('')
                              }
                            }}
                          >
                            {installing === version.id ? (
                              <Icon name="refresh" size={13} className="spin" />
                            ) : (
                              <Icon name="download" size={13} />
                            )}
                            安装
                          </button>
                        </div>
                        {isExpanded && (
                          <div className="rd-changelog">
                            <div className="rd-changelog-title">更新日志</div>
                            {changelog?.loading ? (
                              <div className="rd-inline-empty">
                                <Icon name="refresh" size={14} className="spin" />
                                正在获取更新日志…
                              </div>
                            ) : changelog?.error ? (
                              <div className="rd-inline-empty rd-error">
                                <span>{changelog.error}</span>
                                <button className="btn sm" onClick={() => void loadChangelog(version)}>
                                  重试
                                </button>
                              </div>
                            ) : (
                              <div className="rd-changelog-body">
                                {changelog?.text?.trim() || '该版本暂无更新日志。'}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </Mask>
  )
}
