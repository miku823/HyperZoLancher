import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { formatBytes } from '../utils/format'
import type { InstanceBackup, SaveBackup, SaveEntry } from '../shared/types'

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
  const refreshVersions = useStore((s) => s.refreshVersions)
  const saveConfig = useStore((s) => s.saveConfig)
  const [saves, setSaves] = useState<SaveEntry[]>([])
  const [backups, setBackups] = useState<SaveBackup[]>([])
  const [instances, setInstances] = useState<InstanceBackup[]>([])
  const [loading, setLoading] = useState(true)
  /** 正在处理的项目标识，避免重复点击 */
  const [busy, setBusy] = useState('')

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [list, backupList, instanceList] = await Promise.all([
        window.api.saves.list(undefined, config.selectedVersion || undefined),
        window.api.saves.backups(),
        window.api.instances.list(),
      ])
      setSaves(list)
      setBackups(backupList)
      setInstances(instanceList)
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

  async function backupInstance() {
    setBusy('instance')
    try {
      const result = await window.api.instances.backup(config.selectedVersion || undefined)
      toast(result.message, result.ok ? 'success' : 'error')
      if (result.ok) setInstances(await window.api.instances.list())
    } finally {
      setBusy('')
    }
  }

  async function finishRestore(result: { ok: boolean; message: string; id?: string }) {
    toast(result.message, result.ok ? 'success' : result.message.includes('取消') ? 'info' : 'error')
    if (result.ok) {
      if (result.id) await saveConfig({ selectedVersion: result.id })
      await refreshVersions()
      await refresh()
    }
  }

  async function restoreInstance(item: InstanceBackup) {
    if (!window.confirm(
      `确定恢复完整实例「${item.versionId}」吗？\n现有同名单版本会先自动安全备份，恢复后将启用版本隔离。`,
    )) return
    setBusy(item.file)
    try {
      await finishRestore(await window.api.instances.restore(item.file))
    } finally {
      setBusy('')
    }
  }

  async function importInstance() {
    const suggested = `${config.selectedVersion || 'instance'}-导入`
    const name = window.prompt('输入导入后的版本名称；留空则使用备份中的原名称：', suggested)
    if (name === null) return
    setBusy('import')
    try {
      await finishRestore(await window.api.instances.import(name.trim() || undefined))
    } finally {
      setBusy('')
    }
  }

  async function removeInstance(item: InstanceBackup) {
    if (!window.confirm(`删除实例备份「${item.versionId}」（${formatTime(item.time)}）？`)) return
    const ok = await window.api.instances.remove(item.file)
    toast(ok ? '已删除实例备份' : '删除失败，文件可能被占用', ok ? 'success' : 'error')
    if (ok) setInstances(await window.api.instances.list())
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
          <button className="btn sm primary" disabled={!config.selectedVersion || busy === 'instance'} onClick={() => void backupInstance()}>
            <Icon name={busy === 'instance' ? 'refresh' : 'download'} size={13} className={busy === 'instance' ? 'spin' : undefined} />
            备份当前实例
          </button>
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
          <Icon name="restore" size={14} />
          完整实例备份
          <span className="hint">Mod、配置、存档、光影、材质包与版本核心</span>
          <button className="btn sm" onClick={() => void importInstance()} disabled={busy === 'import'}>
            <Icon name="plus" size={13} />导入备份
          </button>
          <button className="btn sm icon" title="打开实例备份目录" onClick={() => window.api.instances.openDir()}>
            <Icon name="folder" size={13} />
          </button>
        </div>
        <div className="field-desc">
          备份可用于迁移和分享。恢复会生成独立实例；覆盖同名版本前自动生成“恢复前”安全备份。
        </div>
        {instances.length === 0 ? (
          <div className="empty-desc">还没有完整实例备份，点击右上角「备份当前实例」创建。</div>
        ) : (
          <div className="list">
            {instances.map((item) => (
              <div key={item.file} className="row-card" style={{ padding: '10px 12px' }}>
                <div className="row-main">
                  <div className="row-name">
                    {item.versionId}
                    <span className="tag">核心 {item.coreVersion}</span>
                  </div>
                  <div className="row-meta">
                    <span>{formatTime(item.time)}</span><span>·</span><span>{formatBytes(item.size)}</span>
                  </div>
                </div>
                <button className="btn sm" disabled={busy === item.file} onClick={() => void restoreInstance(item)}>
                  <Icon name="restore" size={13} />恢复
                </button>
                <button className="btn sm icon danger" title="删除实例备份" onClick={() => void removeInstance(item)}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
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
