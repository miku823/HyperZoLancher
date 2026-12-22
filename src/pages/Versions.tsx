import { useEffect, useMemo, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { LOADER_LABEL, LOADER_SHORT, TYPE_LABEL, formatDate, downloadPercent, downloadDetail, formatBytes } from '../utils/format'
import type { DownloadProgress, RemoteVersion, ResourceVersion } from '../shared/types'

const STAGE_LABEL: Record<string, string> = {
  prepare: '准备中',
  manifest: '获取版本信息',
  client: '下载客户端',
  libraries: '下载依赖库',
  assets: '下载游戏资源',
  natives: '解压运行库',
  installer: '运行安装器',
  resource: '下载资源',
  modpack: '导入整合包',
  finish: '完成',
  error: '出错',
}

function ProgressBar({ p }: { p: DownloadProgress }) {
  const pct = downloadPercent(p)
  return (
    <div className="progress-box">
      <div className="progress-meta">
        <Icon name="download" size={14} />
        <span>{p.message || STAGE_LABEL[p.stage] || '处理中'}</span>
        <span className="progress-count">
          {p.speed ? `${formatBytes(p.speed)}/s · ` : ''}
          {downloadDetail(p)}
          {p.total > 0 || p.bytesTotal ? ` · ${pct}%` : ''}
        </span>
      </div>
      <div className="progress">
        <div
          className={`progress-fill${p.total > 0 || p.bytesTotal ? '' : ' indeterminate'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {p.file && <div className="mono muted" style={{ fontSize: 10.5 }}>{p.file}</div>}
    </div>
  )
}

export function Versions() {
  const versions = useStore((s) => s.versions)
  const config = useStore((s) => s.config)
  const saveConfig = useStore((s) => s.saveConfig)
  const refreshVersions = useStore((s) => s.refreshVersions)
  const toast = useStore((s) => s.toast)

  const [installOpen, setInstallOpen] = useState(false)
  const [removing, setRemoving] = useState('')

  async function handleRemove(id: string) {
    if (!window.confirm(`确定要删除版本「${id}」吗？\n该操作会删除整个版本文件夹，且无法恢复。`)) return
    setRemoving(id)
    const ok = await window.api.versions.remove(config.gameDir || undefined, id)
    setRemoving('')
    if (ok) {
      toast(`已删除版本 ${id}`, 'success')
      await refreshVersions()
    } else {
      toast('删除失败', 'error')
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">版本管理</div>
          <div className="page-subtitle">
            已安装 {versions.length} 个版本
            {config.gameDir ? ` · ${config.gameDir}` : ''}
          </div>
        </div>
        <div className="page-header-actions">
          <button className="btn primary" onClick={() => setInstallOpen(true)}>
            <Icon name="download" size={15} />
            下载新版本
          </button>
          <button className="btn icon" title="刷新" onClick={() => refreshVersions()}>
            <Icon name="refresh" size={15} />
          </button>
          <button
            className="btn icon"
            title="打开游戏目录"
            onClick={() => window.api.game.openDir()}
          >
            <Icon name="folder" size={15} />
          </button>
        </div>
      </div>

      {versions.length === 0 ? (
        <div className="empty">
          <div className="empty-icon">
            <Icon name="layers" size={24} />
          </div>
          <div className="empty-title">还没有安装游戏版本</div>
          <div className="empty-desc">
            点击右上角「下载新版本」，选择一个 Minecraft 版本开始安装。安装完成后即可在启动页启动游戏。
          </div>
          <button className="btn primary" style={{ marginTop: 6 }} onClick={() => setInstallOpen(true)}>
            <Icon name="download" size={15} />
            下载新版本
          </button>
        </div>
      ) : (
        <div className="list">
          {versions.map((v) => {
            const active = v.id === config.selectedVersion
            return (
              <div
                key={v.id}
                className={`row-card${active ? ' selected' : ''}`}
                onClick={() => saveConfig({ selectedVersion: v.id })}
                style={{ cursor: 'pointer' }}
              >
                <div className={`loader-badge ${v.loader}`}>{LOADER_SHORT[v.loader]}</div>
                <div className="row-main">
                  <div className="row-name">
                    {v.id}
                    {active && <span className="tag primary">当前</span>}
                    {!v.hasJar && <span className="tag red">缺主文件</span>}
                  </div>
                  <div className="row-meta">
                    <span>{TYPE_LABEL[v.type] || v.type}</span>
                    <span>·</span>
                    <span>{LOADER_LABEL[v.loader]}</span>
                    <span>·</span>
                    <span>{formatDate(v.releaseTime)}</span>
                    {v.javaVersion && (
                      <>
                        <span>·</span>
                        <span>Java {v.javaVersion}+</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="row-actions">
                  <button
                    className="btn sm icon"
                    title="打开版本文件夹"
                    onClick={(e) => {
                      e.stopPropagation()
                      window.api.game.openDir(v.dir)
                    }}
                  >
                    <Icon name="folder" size={14} />
                  </button>
                  <button
                    className="btn sm icon danger"
                    title="删除版本"
                    disabled={removing === v.id}
                    onClick={(e) => {
                      e.stopPropagation()
                      handleRemove(v.id)
                    }}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {installOpen && <InstallModal onClose={() => setInstallOpen(false)} />}
    </div>
  )
}

function InstallModal({ onClose }: { onClose: () => void }) {
  const config = useStore((s) => s.config)
  const progress = useStore((s) => s.progress)
  const versions = useStore((s) => s.versions)
  const refreshVersions = useStore((s) => s.refreshVersions)
  const toast = useStore((s) => s.toast)
  const saveConfig = useStore((s) => s.saveConfig)
  const setProgress = useStore((s) => s.setProgress)

  const [tab, setTab] = useState<'vanilla' | 'fabric' | 'forge' | 'neoforge'>('vanilla')
  const [manifest, setManifest] = useState<RemoteVersion[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [typeFilter, setTypeFilter] = useState<'release' | 'all'>('release')
  const [installing, setInstalling] = useState('')
  // 安装前可修改版本名称（原版与所有模组加载器通用）
  const [rename, setRename] = useState<{
    kind: 'vanilla' | 'fabric' | 'forge' | 'neoforge'
    mc: string
    name: string
  } | null>(null)

  /** 校验自定义版本名称，返回错误信息，空字符串表示合法 */
  function nameIssue(value: string, kind: 'vanilla' | 'fabric' | 'forge' | 'neoforge', mc: string): string {
    const name = value.trim()
    if (!name) return '版本名称不能为空'
    if (/[<>:"/\\|?*\x00-\x1f]/.test(name)) {
      return '版本名称不能包含 \\ / : * ? " < > | 等字符'
    }
    if (/[. ]$/.test(name)) return '版本名称不能以点或空格结尾'
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) {
      return `「${name}」是 Windows 保留名称，请更换`
    }
    // 加载器默认合并进同名游戏核心，允许同名；其余情况禁止重名
    if (kind !== 'vanilla' && name === mc) return ''
    if (versions.some((v) => v.id === name)) return '已存在同名版本，请修改版本名称'
    return ''
  }

  const [fabricMc, setFabricMc] = useState('')
  const [fabricLoader, setFabricLoader] = useState('')
  const [fabricLoaderList, setFabricLoaderList] = useState<Array<{ version: string; stable: boolean }>>([])
  const [fabricLoaderLoading, setFabricLoaderLoading] = useState(false)

  // Fabric API：安装 Fabric 时可一并下载到该版本的 mods 目录
  const [fabricApiOn, setFabricApiOn] = useState(true)
  const [fabricApiVer, setFabricApiVer] = useState('')
  const [fabricApiList, setFabricApiList] = useState<ResourceVersion[]>([])
  const [fabricApiLoading, setFabricApiLoading] = useState(false)

  const [loaderMc, setLoaderMc] = useState('')
  const [loaderVer, setLoaderVer] = useState('')
  const [loaderList, setLoaderList] = useState<string[]>([])
  const [loaderLoading, setLoaderLoading] = useState(false)
  const [loaderError, setLoaderError] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    window.api.versions
      .manifest(config.downloadSource)
      .then((list) => {
        if (!cancelled) setManifest(list)
      })
      .catch((err) => {
        if (!cancelled) setError(`获取版本列表失败：${(err as Error).message}`)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [config.downloadSource])

  const releases = useMemo(() => manifest.filter((v) => v.type === 'release'), [manifest])

  useEffect(() => {
    if (!fabricMc && releases.length) setFabricMc(releases[0].id)
  }, [releases, fabricMc])

  useEffect(() => {
    if (!loaderMc && releases.length) setLoaderMc(releases[0].id)
  }, [releases, loaderMc])

  // Fabric Loader 核心版本列表
  useEffect(() => {
    if (tab !== 'fabric' || !fabricMc) return
    let cancelled = false
    setFabricLoaderLoading(true)
    setFabricLoaderList([])
    window.api.versions
      .fabricLoaders(fabricMc)
      .then((list) => {
        if (cancelled) return
        setFabricLoaderList(list)
        setFabricLoader(list[0]?.version || '')
      })
      .catch(() => {
        if (!cancelled) setFabricLoaderList([])
      })
      .finally(() => {
        if (!cancelled) setFabricLoaderLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [tab, fabricMc])

  // Fabric API 版本列表（来自 Modrinth，按 Minecraft 版本与 Fabric 加载器筛选）
  useEffect(() => {
    if (tab !== 'fabric' || !fabricMc) return
    let cancelled = false
    setFabricApiLoading(true)
    setFabricApiList([])
    setFabricApiVer('')
    window.api.resources
      .versions('fabric-api', fabricMc, 'fabric', 'modrinth')
      .then((list) => {
        if (cancelled) return
        setFabricApiList(list)
        setFabricApiVer(list[0]?.id || '')
      })
      .catch(() => {
        if (!cancelled) setFabricApiList([])
      })
      .finally(() => {
        if (!cancelled) setFabricApiLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [tab, fabricMc])

  // Forge / NeoForge 版本列表
  useEffect(() => {
    if ((tab !== 'forge' && tab !== 'neoforge') || !loaderMc) return
    let cancelled = false
    setLoaderLoading(true)
    setLoaderError('')
    setLoaderList([])
    setLoaderVer('')
    const task =
      tab === 'forge'
        ? window.api.versions.forgeVersions(loaderMc)
        : window.api.versions.neoforgeVersions(loaderMc)
    task
      .then((list) => {
        if (cancelled) return
        setLoaderList(list)
        setLoaderVer(list[0] || '')
      })
      .catch((err) => {
        if (!cancelled) {
          setLoaderList([])
          setLoaderError((err as Error).message || '获取版本列表失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoaderLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [tab, loaderMc])

  const filtered = useMemo(() => {
    let list = manifest
    if (typeFilter === 'release') list = list.filter((v) => v.type === 'release')
    if (q.trim()) {
      const key = q.trim().toLowerCase()
      list = list.filter((v) => v.id.toLowerCase().includes(key))
    }
    return list.slice(0, 200)
  }, [manifest, typeFilter, q])

  async function installVanilla(id: string, name?: string) {
    setInstalling(id)
    setProgress({ stage: 'prepare', message: '准备安装…', current: 0, total: 0 })
    const res = await window.api.versions.install(
      id,
      config.gameDir || undefined,
      config.downloadSource,
      name,
    )
    setInstalling('')
    setProgress(null)
    if (res.ok) {
      await refreshVersions()
      // 安装完成后自动切换到新版本，避免启动时仍使用原来的原版版本
      if (res.id) await saveConfig({ selectedVersion: res.id })
      toast(`${res.id || id} 安装完成，已切换到该版本`, 'success')
      onClose()
    } else {
      toast(res.message, 'error')
    }
  }

  async function installFabric(name?: string) {
    if (!fabricMc) return
    setInstalling('fabric')
    setProgress({ stage: 'prepare', message: '准备安装 Fabric…', current: 0, total: 0 })
    const res = await window.api.versions.installFabric(
      fabricMc,
      fabricLoader.trim() || undefined,
      config.gameDir || undefined,
      config.downloadSource,
      name,
    )
    setInstalling('')
    setProgress(null)
    if (res.ok) {
      await refreshVersions()
      if (res.id) await saveConfig({ selectedVersion: res.id })
      toast(`Fabric ${fabricMc} 安装完成，加载器已合并到该版本`, 'success')
      // 可选：同时下载 Fabric API 到该版本的 mods 目录
      if (fabricApiOn && fabricApiVer) {
        setProgress({ stage: 'resource', message: '下载 Fabric API…', current: 0, total: 0 })
        try {
          const api = await window.api.resources.install({
            projectId: 'fabric-api',
            versionId: fabricApiVer,
            type: 'mod',
            source: 'modrinth',
            gameVersion: fabricMc,
            loader: 'fabric',
            targetVersionId: res.id,
          })
          if (api.ok) toast('Fabric API 已下载到该版本 mods 目录', 'success')
          else toast(`Fabric API 下载失败：${api.message}`, 'error')
        } catch (err) {
          toast(`Fabric API 下载失败：${(err as Error).message}`, 'error')
        } finally {
          setProgress(null)
        }
      }
      onClose()
    } else {
      toast(res.message, 'error')
    }
  }

  async function installForgeLike(name?: string) {
    if (!loaderMc || !loaderVer) return
    const label = tab === 'forge' ? 'Forge' : 'NeoForge'
    setInstalling(tab)
    setProgress({ stage: 'prepare', message: `准备安装 ${label}…`, current: 0, total: 0 })
    const res =
      tab === 'forge'
        ? await window.api.versions.installForge(
            loaderMc,
            loaderVer,
            config.gameDir || undefined,
            config.downloadSource,
            name,
          )
        : await window.api.versions.installNeoForge(
            loaderMc,
            loaderVer,
            config.gameDir || undefined,
            config.downloadSource,
            name,
          )
    setInstalling('')
    setProgress(null)
    if (res.ok) {
      await refreshVersions()
      if (res.id) await saveConfig({ selectedVersion: res.id })
      toast(`${label} ${loaderVer} 安装完成，加载器已合并到该版本`, 'success')
      onClose()
    } else {
      toast(res.message, 'error')
    }
  }

  return (
    <div className="mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 660 }}>
        <div className="modal-head">
          <Icon name="download" size={17} />
          <div className="modal-title">下载游戏版本</div>
          <div style={{ flex: 1 }} />
          <button className="btn sm icon ghost" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="tabs">
            <button className={`tab${tab === 'vanilla' ? ' active' : ''}`} onClick={() => setTab('vanilla')}>
              原版
            </button>
            <button className={`tab${tab === 'fabric' ? ' active' : ''}`} onClick={() => setTab('fabric')}>
              Fabric
            </button>
            <button className={`tab${tab === 'forge' ? ' active' : ''}`} onClick={() => setTab('forge')}>
              Forge
            </button>
            <button
              className={`tab${tab === 'neoforge' ? ' active' : ''}`}
              onClick={() => setTab('neoforge')}
            >
              NeoForge
            </button>
          </div>

          {progress && <ProgressBar p={progress} />}

          {tab === 'vanilla' && (
            <>
              <div className="row">
                <div style={{ position: 'relative', flex: 1 }}>
                  <Icon
                    name="search"
                    size={14}
                    style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-3)' }}
                  />
                  <input
                    className="input"
                    style={{ paddingLeft: 30 }}
                    placeholder="搜索版本，例如 1.20"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                  />
                </div>
                <div className="tabs">
                  <button
                    className={`tab${typeFilter === 'release' ? ' active' : ''}`}
                    onClick={() => setTypeFilter('release')}
                  >
                    正式版
                  </button>
                  <button
                    className={`tab${typeFilter === 'all' ? ' active' : ''}`}
                    onClick={() => setTypeFilter('all')}
                  >
                    全部
                  </button>
                </div>
              </div>

              <div className="list" style={{ maxHeight: 340, overflowY: 'auto', paddingRight: 2 }}>
                {loading && (
                  <div className="empty" style={{ padding: 24 }}>
                    <Icon name="refresh" size={22} className="spin" />
                    <div className="empty-desc">正在从 {config.downloadSource === 'bmclapi' ? 'BMCLAPI 镜像' : 'Mojang 官方'} 获取版本列表…</div>
                  </div>
                )}
                {error && <div className="empty-desc" style={{ color: 'var(--red)' }}>{error}</div>}
                {!loading &&
                  filtered.map((v) => (
                    <div key={v.id} className="row-card" style={{ padding: '9px 12px' }}>
                      <div className="row-main">
                        <div className="row-name">{v.id}</div>
                        <div className="row-meta">
                          <span>{TYPE_LABEL[v.type] || v.type}</span>
                          <span>·</span>
                          <span>{formatDate(v.releaseTime)}</span>
                        </div>
                      </div>
                      <button
                        className="btn sm primary"
                        disabled={!!installing}
                        onClick={() => setRename({ kind: 'vanilla', mc: v.id, name: v.id })}
                      >
                        {installing === v.id ? (
                          <>
                            <Icon name="refresh" size={13} className="spin" />
                            安装中
                          </>
                        ) : (
                          '安装'
                        )}
                      </button>
                    </div>
                  ))}
              </div>
            </>
          )}

          {tab === 'fabric' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="field">
                <div className="field-label">Minecraft 版本</div>
                <div className="field-body">
                  <select
                    className="input"
                    value={fabricMc}
                    onChange={(e) => setFabricMc(e.target.value)}
                  >
                    {releases.length === 0 && <option value="">{loading ? '加载中…' : '暂无'}</option>}
                    {releases.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.id}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <div className="field-label">Loader 核心版本</div>
                <div className="field-body">
                  <select
                    className="input"
                    value={fabricLoader}
                    disabled={fabricLoaderLoading}
                    onChange={(e) => setFabricLoader(e.target.value)}
                  >
                    {fabricLoaderLoading && <option value="">正在获取 Loader 版本…</option>}
                    {!fabricLoaderLoading && fabricLoaderList.length === 0 && (
                      <option value="">暂无版本，安装时自动选择稳定版</option>
                    )}
                    {fabricLoaderList.map((v) => (
                      <option key={v.version} value={v.version}>
                        Fabric Loader {v.version}
                        {v.stable ? '' : '（测试版）'}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <div className="field-label">Fabric API</div>
                <div className="field-body">
                  <button
                    className={`switch${fabricApiOn ? ' on' : ''}`}
                    title={fabricApiOn ? '点击关闭同时下载 Fabric API' : '点击开启同时下载 Fabric API'}
                    onClick={() => setFabricApiOn(!fabricApiOn)}
                  />
                  <select
                    className="input"
                    value={fabricApiVer}
                    disabled={!fabricApiOn || fabricApiLoading}
                    onChange={(e) => setFabricApiVer(e.target.value)}
                  >
                    {fabricApiLoading && <option value="">正在获取 Fabric API 版本…</option>}
                    {!fabricApiLoading && fabricApiList.length === 0 && (
                      <option value="">该版本暂无 Fabric API</option>
                    )}
                    {fabricApiList.map((v) => (
                      <option key={v.id} value={v.id}>
                        Fabric API {v.versionNumber}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field-desc" style={{ marginTop: 0 }}>
                可选择全部 Fabric Loader 版本（含测试版），默认最新稳定版；开启 Fabric API
                后会把所选 API 版本一并下载到该版本的 mods 目录。
              </div>
              <button
                className="btn primary"
                disabled={!fabricMc || !!installing || fabricLoaderLoading}
                onClick={() => setRename({ kind: 'fabric', mc: fabricMc, name: fabricMc })}
              >
                {installing === 'fabric' ? (
                  <>
                    <Icon name="refresh" size={14} className="spin" />
                    安装中…
                  </>
                ) : (
                  <>
                    <Icon name="download" size={14} />
                    安装 Fabric
                  </>
                )}
              </button>
            </div>
          )}

          {(tab === 'forge' || tab === 'neoforge') && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="field">
                <div className="field-label">Minecraft 版本</div>
                <div className="field-body">
                  <select className="input" value={loaderMc} onChange={(e) => setLoaderMc(e.target.value)}>
                    {releases.length === 0 && <option value="">{loading ? '加载中…' : '暂无'}</option>}
                    {releases.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.id}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <div className="field-label">{tab === 'forge' ? 'Forge' : 'NeoForge'} 版本</div>
                <div className="field-body">
                  <select
                    className="input"
                    value={loaderVer}
                    disabled={loaderLoading}
                    onChange={(e) => setLoaderVer(e.target.value)}
                  >
                    {loaderLoading && <option value="">正在获取版本列表…</option>}
                    {!loaderLoading && loaderList.length === 0 && (
                      <option value="">{tab === 'neoforge' ? '该版本暂无 NeoForge（需 1.20.2+）' : '暂无可用版本'}</option>
                    )}
                    {loaderList.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {loaderError && (
                <div className="field-desc" style={{ marginTop: 0, color: 'var(--red)' }}>
                  获取版本列表失败：{loaderError}
                </div>
              )}
              <div className="field-desc" style={{ marginTop: 0 }}>
                将自动安装对应原版版本，下载 {tab === 'forge' ? 'Forge' : 'NeoForge'} 安装器并使用已检测的
                Java 执行安装，首次安装需要联网下载依赖，耗时较长。
              </div>
              <button
                className="btn primary"
                disabled={!loaderMc || !loaderVer || !!installing || loaderLoading}
                onClick={() => setRename({ kind: tab, mc: loaderMc, name: loaderMc })}
              >
                {installing === tab ? (
                  <>
                    <Icon name="refresh" size={14} className="spin" />
                    安装中…
                  </>
                ) : (
                  <>
                    <Icon name="download" size={14} />
                    安装 {tab === 'forge' ? 'Forge' : 'NeoForge'}
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {rename && (
          <div
            className="mask"
            style={{ zIndex: 320 }}
            onClick={(e) => {
              e.stopPropagation()
              if (!installing) setRename(null)
            }}
          >
            <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
              <div className="modal-head">
                <Icon name="file" size={16} />
                <div className="modal-title">设置版本名称</div>
                <div style={{ flex: 1 }} />
                <button className="btn sm icon ghost" onClick={() => setRename(null)}>
                  <Icon name="x" size={15} />
                </button>
              </div>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="field-desc" style={{ marginTop: 0 }}>
                  {rename.kind === 'vanilla'
                    ? `正在下载原版 ${rename.mc}，可以给它起一个便于区分的名称。`
                    : `正在安装 ${
                        rename.kind === 'fabric'
                          ? 'Fabric'
                          : rename.kind === 'forge'
                            ? 'Forge'
                            : 'NeoForge'
                      }（Minecraft ${rename.mc}），可以给合并后的版本起一个便于区分的名称。`}
                </div>
                <input
                  className="input"
                  autoFocus
                  value={rename.name}
                  disabled={!!installing}
                  onChange={(e) => setRename({ ...rename, name: e.target.value })}
                />
                <div className="field-desc" style={{ marginTop: 0 }}>
                  安装到 versions\{rename.name.trim() || '…'}\ ，不能以点或空格结尾
                  {rename.kind === 'vanilla' ? '，且不能与已有版本重名。' : '，与已有版本重名时会合并加载器。'}
                </div>
                {nameIssue(rename.name, rename.kind, rename.mc) && (
                  <div className="field-desc" style={{ marginTop: 0, color: 'var(--red)' }}>
                    {nameIssue(rename.name, rename.kind, rename.mc)}
                  </div>
                )}
                <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                  <button className="btn" disabled={!!installing} onClick={() => setRename(null)}>
                    取消
                  </button>
                  <button
                    className="btn primary"
                    disabled={!!installing || !!nameIssue(rename.name, rename.kind, rename.mc)}
                    onClick={() => {
                      const name = rename.name.trim()
                      if (rename.kind === 'vanilla') installVanilla(rename.mc, name)
                      else if (rename.kind === 'fabric') installFabric(name)
                      else installForgeLike(name)
                    }}
                  >
                    {installing ? (
                      <>
                        <Icon name="refresh" size={14} className="spin" />
                        安装中…
                      </>
                    ) : (
                      <>
                        <Icon name="download" size={14} />
                        开始安装
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
