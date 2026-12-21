import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { formatBytes } from '../utils/format'
import type { ModFile } from '../shared/types'

export function Mods() {
  const config = useStore((s) => s.config)
  const toast = useStore((s) => s.toast)
  const setPage = useStore((s) => s.setPage)

  const [mods, setMods] = useState<ModFile[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const list = await window.api.mods.list(
        config.gameDir || undefined,
        config.selectedVersion || undefined,
      )
      setMods(list)
    } finally {
      setLoading(false)
    }
  }, [config.gameDir, config.selectedVersion, config.versionIsolation])

  useEffect(() => {
    load()
  }, [load])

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

  const enabledCount = mods.filter((m) => m.enabled).length

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">模组管理</div>
          <div className="page-subtitle">
            共 {mods.length} 个模组 · 已启用 {enabledCount} 个
          </div>
        </div>
        <div className="page-header-actions">
          <button className="btn primary" onClick={() => setPage('resources')}>
            <Icon name="sparkles" size={15} />
            下载模组
          </button>
          <button className="btn" onClick={() => window.api.mods.openDir()}>
            <Icon name="folder" size={15} />
            打开目录
          </button>
          <button className="btn icon" title="刷新" onClick={load}>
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
        <div className="list">
          {mods.map((m) => (
            <div key={m.path} className="row-card" style={{ opacity: m.enabled ? 1 : 0.62 }}>
              <div className={`loader-badge ${m.loader || 'vanilla'}`}>
                {(m.loader || 'jar').slice(0, 2).toUpperCase()}
              </div>
              <div className="row-main">
                <div className="row-name">
                  {m.displayName}
                  {!m.enabled && <span className="tag">已禁用</span>}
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
              </div>
              <div className="row-actions" style={{ opacity: 1 }}>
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
    </div>
  )
}
