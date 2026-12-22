import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { formatBytes } from '../utils/format'
import type { SaveBackup, SaveEntry } from '../shared/types'

function formatTime(ts: number): string {
  if (!ts) return '未知'
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function Saves() {
  const config = useStore((s) => s.config)
  const toast = useStore((s) => s.toast)
  const [saves, setSaves] = useState<SaveEntry[]>([])
  const [backups, setBackups] = useState<SaveBackup[]>([])
  const [loading, setLoading] = useState(true)
  /** 正在处理的项目标识，避免重复点击 */
  const [busy, setBusy] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [list, backupList] = await Promise.all([
        window.api.saves.list(undefined, config.selectedVersion || undefined),
        window.api.saves.backups(),
      ])
      setSaves(list)
      setBackups(backupList)
    } catch (err) {
      toast(`读取存档失败：${(err as Error).message}`, 'error')
    } finally {
      setLoading(false)
    }
  }, [config.selectedVersion, toast])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function backup(save: SaveEntry) {
    setBusy(save.id)
    try {
      const res = await window.api.saves.backup(save.id, undefined, config.selectedVersion || undefined)
      toast(res.message, res.ok ? 'success' : 'error')
      if (res.ok) setBackups(await window.api.saves.backups())
    } finally {
      setBusy('')
    }
  }

  async function restore(item: SaveBackup) {
    if (!window.confirm(`确定用「${item.name}」的备份覆盖当前存档吗？\n原有存档会自动改名保留。`)) return
    setBusy(item.file)
    try {
      const res = await window.api.saves.restore(item.file, undefined, config.selectedVersion || undefined)
      toast(res.message, res.ok ? 'success' : 'error')
      if (res.ok) await refresh()
    } finally {
      setBusy('')
    }
  }

  async function removeBackup(item: SaveBackup) {
    if (!window.confirm(`删除备份「${item.name}」（${formatTime(item.time)}）？`)) return
    const ok = await window.api.saves.removeBackup(item.file)
    toast(ok ? '已删除备份' : '删除失败，文件可能被占用', ok ? 'success' : 'error')
    if (ok) setBackups(await window.api.saves.backups())
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">存档</div>
          <div className="page-subtitle">
            当前版本{config.selectedVersion ? `「${config.selectedVersion}」` : ''}的世界与备份
          </div>
        </div>
        <div className="page-header-actions">
          <button className="btn sm" onClick={() => window.api.saves.openDir('game')}>
            <Icon name="folder" size={13} />
            存档目录
          </button>
          <button className="btn sm" onClick={() => window.api.saves.openDir('backup')}>
            <Icon name="folder" size={13} />
            备份目录
          </button>
          <button className="btn sm" disabled={loading} onClick={() => void refresh()}>
            <Icon name="refresh" size={13} className={loading ? 'spin' : undefined} />
            刷新
          </button>
        </div>
      </div>

      <div className="card card-pad">
        <div className="card-title">
          <Icon name="cube" size={14} />
          世界列表
          <span className="hint">共 {saves.length} 个</span>
        </div>
        {saves.length === 0 ? (
          <div className="empty" style={{ padding: 24 }}>
            <div className="empty-icon">
              <Icon name="cube" size={22} />
            </div>
            <div className="empty-desc">
              {loading ? '正在读取存档…' : '当前游戏目录下还没有存档，进入游戏创建世界后会显示在这里。'}
            </div>
          </div>
        ) : (
          <div className="list">
            {saves.map((save) => (
              <div key={save.id} className="row-card" style={{ padding: '10px 12px' }}>
                <div className="row-main">
                  <div className="row-name">
                    {save.name}
                    {save.versionName && <span className="tag">{save.versionName}</span>}
                  </div>
                  <div className="row-meta">
                    <span>{formatBytes(save.size)}</span>
                    <span>·</span>
                    <span>最近保存 {formatTime(save.lastPlayed)}</span>
                  </div>
                </div>
                <button
                  className="btn sm primary"
                  disabled={busy === save.id}
                  onClick={() => void backup(save)}
                >
                  <Icon
                    name={busy === save.id ? 'refresh' : 'download'}
                    size={13}
                    className={busy === save.id ? 'spin' : undefined}
                  />
                  备份
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card card-pad">
        <div className="card-title">
          <Icon name="restore" size={14} />
          备份记录
          <span className="hint">共 {backups.length} 个</span>
        </div>
        {backups.length === 0 ? (
          <div className="empty-desc" style={{ padding: '6px 0' }}>
            还没有备份。点击世界右侧的「备份」即可生成带时间戳的压缩包。
          </div>
        ) : (
          <div className="list">
            {backups.map((item) => (
              <div key={item.file} className="row-card" style={{ padding: '10px 12px' }}>
                <div className="row-main">
                  <div className="row-name">{item.name}</div>
                  <div className="row-meta">
                    <span>{formatTime(item.time)}</span>
                    <span>·</span>
                    <span>{formatBytes(item.size)}</span>
                  </div>
                </div>
                <button
                  className="btn sm"
                  disabled={busy === item.file}
                  onClick={() => void restore(item)}
                >
                  <Icon name="restore" size={13} />
                  恢复
                </button>
                <button className="btn sm icon danger" title="删除备份" onClick={() => void removeBackup(item)}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
