import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { formatBytes } from '../utils/format'
import type { ModFile, ModUpdate } from '../shared/types'

type ModTab = 'all' | 'enabled' | 'disabled' | 'updatable'

const TABS: Array<{ key: ModTab; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'enabled', label: '已启用' },
  { key: 'disabled', label: '未启用' },
  { key: 'updatable', label: '可更新' },
]

const EMPTY: Record<ModTab, { title: string; desc: string }> = {
  all: { title: '没有模组', desc: '把 .jar 格式的模组文件放进 mods 目录后点击刷新即可看到。' },
  enabled: { title: '没有已启用的模组', desc: '在「全部」或「未启用」中打开开关即可启用模组。' },
  disabled: { title: '没有未启用的模组', desc: '关闭开关的模组会出现在这里，文件只会改后缀，不会被删除。' },
  updatable: { title: '没有可更新的模组', desc: '已安装的模组都是最新版本，或未收录在 Modrinth 中无法检测。' },
}

export function Mods() {
  const config = useStore((s) => s.config)
  const toast = useStore((s) => s.toast)
  const setPage = useStore((s) => s.setPage)

  const [mods, setMods] = useState<ModFile[]>([])
  const [updates, setUpdates] = useState<Record<string, ModUpdate>>({})
  const [tab, setTab] = useState<ModTab>('all')
  const [loading, setLoading] = useState(false)
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState('')

  /** 检测可更新模组；silent 为 true 时不弹错误提示（自动检测用） */
  const runCheck = useCallback(
    async (silent = false) => {
      setChecking(true)
      try {
        const found = await window.api.mods.checkUpdates(
          config.gameDir || undefined,
          config.selectedVersion || undefined,
        )
        setUpdates(found)
        return found
      } catch (err) {
        setUpdates({})
        if (!silent) toast((err as Error).message || '检测更新失败', 'error')
        return {}
      } finally {
        setChecking(false)
      }
    },
    [config.gameDir, config.selectedVersion, toast],
  )

  const load = useCallback(async () => {
    let list: ModFile[] = []
    setLoading(true)
    try {
      list = await window.api.mods.list(config.gameDir || undefined, config.selectedVersion || undefined)
      setMods(list)
    } finally {
      setLoading(false)
    }
    if (list.length) await runCheck(true)
    else setUpdates({})
  }, [config.gameDir, config.selectedVersion, runCheck])

  useEffect(() => {
    load()
  }, [load])

  /** 扫描结果与更新检测结果合并 */
  const merged = useMemo(
    () => mods.map((m) => ({ ...m, update: updates[m.path] })),
    [mods, updates],
  )

  const enabledMods = useMemo(() => merged.filter((m) => m.enabled), [merged])
  const disabledMods = useMemo(() => merged.filter((m) => !m.enabled), [merged])
  const updatable = useMemo(() => merged.filter((m) => m.update), [merged])

  const counts: Record<ModTab, number> = {
    all: merged.length,
    enabled: enabledMods.length,
    disabled: disabledMods.length,
    updatable: updatable.length,
  }

  const shown =
    tab === 'all' ? merged : tab === 'enabled' ? enabledMods : tab === 'disabled' ? disabledMods : updatable

  async function toggle(mod: ModFile) {
    setBusy(mod.path)
    const ok = await window.api.mods.toggle(mod.path, !mod.enabled)
    setBusy('')
    if (ok) {
      await load()
      toast(mod.enabled ? `已禁用 ${mod.displayName}` : `已启用 ${mod.displayName}`, 'success')
    } else {
      toast('操作失败，文件可能被占用', 'error')
    }
  }

  async function remove(mod: ModFile) {
    if (!window.confirm(`确定要删除模组「${mod.displayName}」吗？`)) return
    setBusy(mod.path)
    const ok = await window.api.mods.remove(mod.path)
    setBusy('')
    if (ok) {
      await load()
      toast(`已删除 ${mod.displayName}`, 'success')
    } else {
      toast('删除失败', 'error')
    }
  }

  /** 用户自行选择是否更新：单个更新 */
  async function applyUpdate(mod: ModFile) {
    const update = mod.update
    if (!update || busy) return
    setBusy(mod.path)
    const res = await window.api.mods.update(mod.path, update)
    setBusy('')
    if (res.ok) toast(`已更新 ${mod.displayName} 至 ${update.versionNumber}`, 'success')
    else if (res.cancelled) toast('已取消更新', 'info')
    else toast(`更新 ${mod.displayName} 失败，文件可能被占用`, 'error')
    await load()
  }

  /** 用户自行选择是否更新：一键更新当前可更新的全部模组 */
  async function updateAll() {
    if (!updatable.length) return
    if (!window.confirm(`确定要更新全部 ${updatable.length} 个可更新模组吗？`)) return
    let ok = 0
    let cancelled = false
    for (const mod of updatable) {
      const update = mod.update
      if (!update) continue
      setBusy(mod.path)
      const res = await window.api.mods.update(mod.path, update)
      if (res.ok) ok++
      if (res.cancelled) {
        cancelled = true
        break
      }
    }
    setBusy('')
    if (cancelled) {
      toast(`已取消更新，已完成 ${ok}/${updatable.length} 个模组`, 'info')
    } else {
      toast(
        `已更新 ${ok}/${updatable.length} 个模组`,
        ok === updatable.length ? 'success' : 'error',
      )
    }
    await load()
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">模组管理</div>
          <div className="page-subtitle">
            共 {counts.all} 个模组 · 已启用 {counts.enabled} 个 · 未启用 {counts.disabled} 个 · 可更新{' '}
            {counts.updatable} 个
          </div>
        </div>
        <div className="page-header-actions">
          <button className="btn primary" onClick={() => setPage('resources')}>
            <Icon name="sparkles" size={15} />
            下载模组
          </button>
          <button
            className="btn"
            onClick={() => runCheck(false)}
            disabled={checking || loading || counts.all === 0}
          >
            <Icon name="refresh" size={15} className={checking ? 'spin' : undefined} />
            {checking ? '检测中' : '检测更新'}
          </button>
          <button className="btn" onClick={() => window.api.mods.openDir()}>
            <Icon name="folder" size={15} />
            打开目录
          </button>
          <button className="btn icon" title="刷新" onClick={() => load()}>
            <Icon name="refresh" size={15} />
          </button>
        </div>
      </div>

      {loading ? (
        <div className="empty">
          <Icon name="refresh" size={22} className="spin" />
          <div className="empty-desc">正在扫描模组…</div>
        </div>
      ) : mods.length === 0 ? (
        <div className="empty">
          <div className="empty-icon">
            <Icon name="puzzle" size={24} />
          </div>
          <div className="empty-title">模组文件夹是空的</div>
          <div className="empty-desc">
            把 .jar 格式的模组文件放进 mods 目录后点击刷新即可看到，也可以在「资源下载」里一键下载模组、光影、材质包和整合包。禁用模组只会修改文件后缀，不会删除文件。
          </div>
          <button className="btn primary" style={{ marginTop: 6 }} onClick={() => window.api.mods.openDir()}>
            <Icon name="folder" size={15} />
            打开 mods 目录
          </button>
        </div>
      ) : (
        <>
          <div className="row" style={{ gap: 8 }}>
            <div className="tabs">
              {TABS.map((t) => (
                <button
                  key={t.key}
                  className={`tab${tab === t.key ? ' active' : ''}`}
                  onClick={() => setTab(t.key)}
                >
                  {t.label}
                  <span className="muted" style={{ marginLeft: 5, fontSize: 11 }}>
                    {counts[t.key]}
                  </span>
                </button>
              ))}
            </div>
            {tab === 'updatable' && updatable.length > 0 && (
              <button className="btn sm" onClick={updateAll} disabled={!!busy}>
                <Icon name="download" size={13} />
                全部更新
              </button>
            )}
            {checking && <span className="muted" style={{ fontSize: 11.5 }}>正在检测更新…</span>}
          </div>

          {shown.length === 0 ? (
            <div className="empty">
              <div className="empty-icon">
                <Icon name="puzzle" size={24} />
              </div>
              <div className="empty-title">{EMPTY[tab].title}</div>
              <div className="empty-desc">{EMPTY[tab].desc}</div>
            </div>
          ) : (
            <div className="list">
              {shown.map((m) => (
                <div key={m.path} className="row-card" style={{ opacity: m.enabled ? 1 : 0.62 }}>
                  <div className={`loader-badge ${m.loader || 'vanilla'}`}>
                    {(m.loader || 'jar').slice(0, 2).toUpperCase()}
                  </div>
                  <div className="row-main">
                    <div className="row-name">
                      {m.displayName}
                      {!m.enabled && <span className="tag">已禁用</span>}
                      {m.update && <span className="tag primary">可更新</span>}
                    </div>
                    <div className="row-meta">
                      {m.version && <span>{m.version}</span>}
                      {m.version && <span>·</span>}
                      <span>{formatBytes(m.size)}</span>
                      <span>·</span>
                      <span className="mono" style={{ fontSize: 10.5 }}>
                        {m.fileName}
                      </span>
                    </div>
                    {m.update && (
                      <div className="row-meta">
                        <span className="muted">{m.update.currentVersionNumber}</span>
                        <span>→</span>
                        <span style={{ color: 'var(--primary)', fontWeight: 600 }}>
                          {m.update.versionNumber}
                        </span>
                        {m.update.gameVersions.length > 0 && (
                          <span className="muted">
                            · {m.update.gameVersions.slice(0, 3).join(' / ')}
                            {m.update.gameVersions.length > 3 ? ' …' : ''}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="row-actions" style={{ opacity: 1 }}>
                    {m.update && (
                      <button
                        className="btn sm primary"
                        disabled={busy === m.path}
                        onClick={() => applyUpdate(m)}
                        title={`更新到 ${m.update.versionNumber}`}
                      >
                        更新
                      </button>
                    )}
                    <button
                      className={`switch${m.enabled ? ' on' : ''}`}
                      disabled={busy === m.path}
                      onClick={() => toggle(m)}
                      title={m.enabled ? '点击禁用' : '点击启用'}
                    />
                    <button
                      className="btn sm icon danger"
                      title="删除模组"
                      disabled={busy === m.path}
                      onClick={() => remove(m)}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
