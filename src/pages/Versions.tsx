import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon } from '../components/icons'
import { Mask } from '../components/Mask'
import { useStore } from '../store/useStore'
import { LOADER_LABEL, LOADER_SHORT, TYPE_LABEL, formatDate, downloadPercent, downloadDetail, formatBytes } from '../utils/format'
import type {
  DiskCleanKind,
  DiskUsageReport,
  DownloadProgress,
  LocalVersion,
  RemoteVersion,
  ResourceVersion,
  VersionSettings,
} from '../shared/types'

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
  update: '下载更新',
  finish: '完成',
  cancelled: '已取消',
  error: '出错',
}

function ProgressBar({ p }: { p: DownloadProgress }) {
  const pct = downloadPercent(p)
  const done = p.stage === 'finish' || p.stage === 'error' || p.stage === 'cancelled'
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
        {!done && (
          <button className="btn sm" title="取消下载" onClick={() => window.api.download.cancel()}>
            取消
          </button>
        )}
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
  const [settingVersion, setSettingVersion] = useState<LocalVersion | null>(null)
  /** 打开实例工具（升级整合包 / 导出实例包 / 磁盘占用）的版本 */
  const [toolVersion, setToolVersion] = useState<LocalVersion | null>(null)
  /** 正在拖拽的版本，用于调整实例顺序 */
  const [dragId, setDragId] = useState('')

  const instanceOrder = config.instanceOrder
  /** 置顶的版本按置顶顺序排在前面，其余保持目录扫描顺序 */
  const sortedVersions = useMemo(() => {
    const order = new Map((instanceOrder || []).map((id, index) => [id, index]))
    const rank = (id: string) => (order.has(id) ? order.get(id)! : Number.MAX_SAFE_INTEGER)
    return [...versions].sort((a, b) => rank(a.id) - rank(b.id))
  }, [versions, instanceOrder])

  /** 置顶 / 取消置顶：新置顶的排在最前 */
  async function togglePin(id: string) {
    const order = instanceOrder || []
    const next = order.includes(id) ? order.filter((item) => item !== id) : [id, ...order]
    await saveConfig({ instanceOrder: next })
    toast(order.includes(id) ? `已取消置顶 ${id}` : `已置顶 ${id}`, 'success')
  }

  /** 拖拽排序：把源版本移动到目标版本的位置，并保存完整顺序 */
  async function moveVersion(sourceId: string, targetId: string) {
    if (!sourceId || sourceId === targetId) return
    const ids = sortedVersions.map((v) => v.id)
    const from = ids.indexOf(sourceId)
    const to = ids.indexOf(targetId)
    if (from < 0 || to < 0) return
    const next = [...ids]
    next.splice(to, 0, next.splice(from, 1)[0])
    await saveConfig({ instanceOrder: next })
  }

  /** 导入标准化实例包，可选指定新的版本名称 */
  async function importPackage() {
    const name = window.prompt('输入导入后的版本名称；留空则使用实例包中的原名称：', '')
    if (name === null) return
    const result = await window.api.instances.importPackage(name.trim() || undefined)
    toast(
      result.message,
      result.ok ? 'success' : result.message.includes('取消') ? 'info' : 'error',
    )
    if (result.ok) await refreshVersions()
  }

  async function handleRemove(id: string) {    if (!window.confirm(`确定要删除版本「${id}」吗？\n该操作会删除整个版本文件夹，且无法恢复。`)) return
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
          <button className="btn" onClick={() => void importPackage()}>
            <Icon name="restore" size={15} />
            导入实例包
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
          {sortedVersions.map((v) => {
            const active = v.id === config.selectedVersion
            const settings = config.versionSettings[v.id] || {}
            const pinned = (instanceOrder || []).includes(v.id)
            return (
              <div
                key={v.id}
                className={`row-card${active ? ' selected' : ''}`}
                onClick={() => saveConfig({ selectedVersion: v.id })}
                draggable
                onDragStart={(e) => {
                  setDragId(v.id)
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', v.id)
                }}
                onDragEnd={() => setDragId('')}
                onDragOver={(e) => {
                  if (!dragId) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  const sourceId = dragId || e.dataTransfer.getData('text/plain')
                  setDragId('')
                  void moveVersion(sourceId, v.id)
                }}
                style={{ cursor: 'pointer', opacity: dragId === v.id ? 0.5 : 1 }}
                title="拖动可调整版本顺序"
              >
                <div className={`loader-badge ${v.loader}`} title={settings.icon ? '自定义图标' : undefined}>
                  {settings.icon || LOADER_SHORT[v.loader]}
                </div>
                <div className="row-main">
                  <div className="row-name">
                    {v.id}
                    {active && <span className="tag primary">当前</span>}
                    {pinned && <span className="tag">置顶</span>}
                    {v.coreVersion && v.coreVersion !== v.id && (
                      <span className="tag" title="该版本实际使用的游戏核心版本">
                        核心 {v.coreVersion}
                      </span>
                    )}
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
                  {settings.note && (
                    <div className="row-meta" title={settings.note}>
                      <span className="muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {settings.note}
                      </span>
                    </div>
                  )}
                </div>
                <div className="row-actions">
                  <button
                    className={`btn sm icon${pinned ? ' primary' : ''}`}
                    title={pinned ? '取消置顶' : '置顶该版本'}
                    onClick={(e) => {
                      e.stopPropagation()
                      void togglePin(v.id)
                    }}
                  >
                    <Icon name="pin" size={14} />
                  </button>
                  <button
                    className="btn sm icon"
                    title="实例工具：升级整合包 / 导出实例包 / 磁盘占用"
                    onClick={(e) => {
                      e.stopPropagation()
                      setToolVersion(v)
                    }}
                  >
                    <Icon name="sparkles" size={14} />
                  </button>
                  <button
                    className="btn sm icon"
                    title="版本设置"
                    onClick={(e) => {
                      e.stopPropagation()
                      setSettingVersion(v)
                    }}
                  >
                    <Icon name="settings" size={14} />
                  </button>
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
      {settingVersion && (
        <VersionSettingsModal version={settingVersion} onClose={() => setSettingVersion(null)} />
      )}
      {toolVersion && (
        <InstanceToolsModal
          version={toolVersion}
          onClose={() => setToolVersion(null)}
          onDone={async () => {
            await refreshVersions()
          }}
        />
      )}
    </div>
  )
}

/** 单实例工具：升级整合包、导出实例包与磁盘占用清理 */
function InstanceToolsModal({
  version,
  onClose,
  onDone,
}: {
  version: LocalVersion
  onClose: () => void
  onDone: () => Promise<void>
}) {
  const toast = useStore((s) => s.toast)
  const [busy, setBusy] = useState('')
  const [includeSaves, setIncludeSaves] = useState(false)
  const [usage, setUsage] = useState<DiskUsageReport | null>(null)
  const [loadingUsage, setLoadingUsage] = useState(false)

  const loadUsage = useCallback(async () => {
    setLoadingUsage(true)
    try {
      setUsage(await window.api.disk.usage(version.id))
    } catch (err) {
      toast(`统计磁盘占用失败：${(err as Error).message}`, 'error')
    } finally {
      setLoadingUsage(false)
    }
  }, [toast, version.id])

  useEffect(() => {
    void loadUsage()
  }, [loadUsage])

  /** 用新整合包升级：升级前自动完整备份，失败时保留原实例 */
  async function upgrade() {
    const confirmed = window.confirm(
      `用新整合包升级「${version.id}」？\n\n保留：世界存档、游戏设置、自行安装的模组\n替换：版本核心与整合包自带的模组和配置\n\n升级前会自动生成完整实例备份，是否继续？`,
    )
    if (!confirmed) return
    setBusy('upgrade')
    try {
      const result = await window.api.instances.upgrade(version.id)
      toast(
        result.message,
        result.ok ? 'success' : result.message.includes('取消') ? 'info' : 'error',
      )
      if (result.ok) {
        await onDone()
        onClose()
      }
    } finally {
      setBusy('')
    }
  }

  async function exportPackage() {
    setBusy('export')
    try {
      const result = await window.api.instances.exportPackage(version.id, includeSaves)
      toast(
        result.message,
        result.ok ? 'success' : result.message.includes('取消') ? 'info' : 'error',
      )
    } finally {
      setBusy('')
    }
  }

  /** 生成清单分享码并复制到剪贴板 */
  async function shareList(kind: 'instance' | 'mods') {
    setBusy(kind === 'instance' ? 'share-instance' : 'share-mods')
    try {
      const result = await window.api.share.generate({
        versionId: version.id,
        kind,
        mcVersion: version.coreVersion,
        loader: LOADER_LABEL[version.loader] || version.loader,
      })
      if (!result.ok || !result.code) {
        toast(result.message, 'error')
        return
      }
      await navigator.clipboard.writeText(result.code)
      toast(`${result.message}，已复制到剪贴板`, 'success')
    } catch (err) {
      toast(`生成分享码失败：${(err as Error).message}`, 'error')
    } finally {
      setBusy('')
    }
  }

  async function clean(kinds: DiskCleanKind[], label: string) {
    if (!window.confirm(`确定清理${label}吗？\n删除后无法恢复，旧备份只保留最近 3 个。`)) return
    setBusy('clean')
    try {
      const result = await window.api.disk.clean(kinds)
      toast(result.message, 'success')
      await loadUsage()
    } finally {
      setBusy('')
    }
  }

  const instanceTotal = usage?.instances.find((item) => item.versionId === version.id)?.total ?? 0
  const cleanable: Array<{ kind: DiskCleanKind; label: string; size: number }> = usage
    ? [
        { kind: 'logs', label: '游戏日志', size: usage.cleanable.logs },
        { kind: 'crashReports', label: '崩溃报告', size: usage.cleanable.crashReports },
        { kind: 'cache', label: '启动器缓存', size: usage.cleanable.cache },
        { kind: 'oldBackups', label: '旧备份（保留最近 3 个）', size: usage.cleanable.oldBackups },
      ]
    : []

  return (
    <Mask onClose={onClose}>
      <div className="modal" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <Icon name="sparkles" size={17} />
          <div className="modal-title">实例工具 · {version.id}</div>
          <div style={{ flex: 1 }} />
          <button className="btn sm icon ghost" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="field">
            <div className="field-label">升级整合包</div>
            <div className="field-body">
              <button
                className="btn primary"
                disabled={!!busy}
                onClick={() => void upgrade()}
              >
                <Icon
                  name={busy === 'upgrade' ? 'refresh' : 'download'}
                  size={14}
                  className={busy === 'upgrade' ? 'spin' : undefined}
                />
                选择新整合包并升级
              </button>
            </div>
          </div>
          <div className="field-desc" style={{ marginBottom: 10 }}>
            保留世界存档、游戏设置与自行安装的模组，替换版本核心与整合包自带内容；升级前自动生成完整实例备份。
          </div>

          <div className="field">
            <div className="field-label">导出实例包</div>
            <div className="field-body">
              <button
                className={`btn sm${includeSaves ? ' primary' : ''}`}
                onClick={() => setIncludeSaves((value) => !value)}
              >
                <Icon name={includeSaves ? 'check' : 'minus'} size={13} />
                {includeSaves ? '包含世界存档' : '不包含世界存档'}
              </button>
              <button className="btn sm" disabled={!!busy} onClick={() => void exportPackage()}>
                <Icon name="file" size={13} />
                导出实例包
              </button>
            </div>
          </div>
          <div className="field-desc" style={{ marginBottom: 10 }}>
            标准格式 zip：instance.json 清单 + version/ 核心与配置 + game/ 模组与存档，可直接发给他人导入。
          </div>

          <div className="field">
            <div className="field-label">分享清单</div>
            <div className="field-body">
              <button className="btn sm" disabled={!!busy} onClick={() => void shareList('instance')}>
                <Icon name="file" size={13} />
                复制实例清单分享码
              </button>
              <button className="btn sm" disabled={!!busy} onClick={() => void shareList('mods')}>
                <Icon name="file" size={13} />
                复制 Mod 清单分享码
              </button>
            </div>
          </div>
          <div className="field-desc" style={{ marginBottom: 10 }}>
            分享码只包含模组文件名与实例信息，不会包含存档或账号；对方可在设置 → 分享与云同步导入为只读清单。
          </div>

          <div className="field">
            <div className="field-label">磁盘占用</div>
            <div className="field-body">
              <button className="btn sm" disabled={loadingUsage} onClick={() => void loadUsage()}>
                <Icon name="refresh" size={13} className={loadingUsage ? 'spin' : undefined} />
                重新统计
              </button>
              {usage && <span className="muted">当前实例 {formatBytes(instanceTotal)}</span>}
            </div>
          </div>

          {usage && (
            <>
              <div className="field-desc">游戏目录总计 {formatBytes(usage.total)}</div>
              <div className="list" style={{ marginTop: 6 }}>
                {usage.parts.map((part) => (
                  <div key={part.key} className="row-card" style={{ padding: '8px 12px' }}>
                    <div className="row-main">
                      <div className="row-name">{part.label}</div>
                    </div>
                    <span className="muted">{formatBytes(part.size)}</span>
                  </div>
                ))}
              </div>

              <div className="field-desc" style={{ margin: '10px 0 6px' }}>
                可清理项（作用于游戏目录内全部实例）
              </div>
              <div className="list">
                {cleanable.map((item) => (
                  <div key={item.kind} className="row-card" style={{ padding: '8px 12px' }}>
                    <div className="row-main">
                      <div className="row-name">{item.label}</div>
                      <div className="row-meta">
                        <span>{formatBytes(item.size)}</span>
                      </div>
                    </div>
                    <button
                      className="btn sm danger"
                      disabled={item.size === 0 || busy === 'clean'}
                      onClick={() => void clean([item.kind], item.label)}
                    >
                      清理
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="modal-foot">
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </Mask>
  )
}

type Tri = 'global' | 'on' | 'off'

function triOf(v: boolean | undefined): Tri {
  return v === undefined ? 'global' : v ? 'on' : 'off'
}

function triToBool(v: Tri): boolean | undefined {
  return v === 'global' ? undefined : v === 'on'
}

/** 三态设置行：跟随全局 / 开启 / 关闭 */
function TriField({
  label,
  value,
  globalText,
  onChange,
  desc,
}: {
  label: string
  value: Tri
  globalText: string
  onChange: (v: Tri) => void
  desc?: string
}) {
  return (
    <div className="field">
      <div className="field-label">{label}</div>
      <div className="field-body">
        <select className="input" value={value} onChange={(e) => onChange(e.target.value as Tri)}>
          <option value="global">跟随全局（{globalText}）</option>
          <option value="on">开启</option>
          <option value="off">关闭</option>
        </select>
        {desc && <span className="field-desc">{desc}</span>}
      </div>
    </div>
  )
}

/** 版本独立设置：只覆盖填写过的项，其余沿用全局设置 */
function VersionSettingsModal({ version, onClose }: { version: LocalVersion; onClose: () => void }) {
  const config = useStore((s) => s.config)
  const javas = useStore((s) => s.javas)
  const saveConfig = useStore((s) => s.saveConfig)
  const toast = useStore((s) => s.toast)

  const saved: VersionSettings = config.versionSettings[version.id] || {}
  const [note, setNote] = useState(saved.note || '')
  const [icon, setIcon] = useState(saved.icon || '')
  const [memory, setMemory] = useState(saved.memoryMB ? String(saved.memoryMB) : '')
  const [javaPath, setJavaPath] = useState(saved.javaPath || '')
  const [jvmArgs, setJvmArgs] = useState(saved.jvmArgs || '')
  const [gameArgs, setGameArgs] = useState(saved.gameArgs || '')
  const [gameDir, setGameDir] = useState(saved.gameDir || '')
  const [width, setWidth] = useState(saved.gameWidth ? String(saved.gameWidth) : '')
  const [height, setHeight] = useState(saved.gameHeight ? String(saved.gameHeight) : '')
  const [fullscreen, setFullscreen] = useState<Tri>(triOf(saved.fullscreen))
  const [keepOpen, setKeepOpen] = useState<Tri>(triOf(saved.keepLauncherOpen))
  const [isolation, setIsolation] = useState<Tri>(triOf(saved.versionIsolation))
  const [autoOptimize, setAutoOptimize] = useState<Tri>(triOf(saved.autoMemoryOptimize))

  async function pickDir() {
    const dir = await window.api.dialog.pickDir()
    if (dir) setGameDir(dir)
  }

  async function handleSave() {
    const next: VersionSettings = {}
    if (note.trim()) next.note = note.trim()
    if (icon.trim()) next.icon = icon.trim()
    const mem = parseInt(memory, 10)
    if (mem > 0) next.memoryMB = mem
    if (javaPath) next.javaPath = javaPath
    if (jvmArgs.trim()) next.jvmArgs = jvmArgs.trim()
    if (gameArgs.trim()) next.gameArgs = gameArgs.trim()
    if (gameDir.trim()) next.gameDir = gameDir.trim()
    const w = parseInt(width, 10)
    const h = parseInt(height, 10)
    if (w > 0) next.gameWidth = w
    if (h > 0) next.gameHeight = h
    const fs = triToBool(fullscreen)
    if (fs !== undefined) next.fullscreen = fs
    const keep = triToBool(keepOpen)
    if (keep !== undefined) next.keepLauncherOpen = keep
    const iso = triToBool(isolation)
    if (iso !== undefined) next.versionIsolation = iso
    const opt = triToBool(autoOptimize)
    if (opt !== undefined) next.autoMemoryOptimize = opt

    await saveConfig({ versionSettings: { ...config.versionSettings, [version.id]: next } })
    toast(`已保存版本「${version.id}」的独立设置`, 'success')
    onClose()
  }

  async function handleReset() {
    const map = { ...config.versionSettings }
    delete map[version.id]
    await saveConfig({ versionSettings: map })
    toast(`版本「${version.id}」已恢复为全局设置`, 'success')
    onClose()
  }

  return (
    <Mask onClose={onClose}>
      <div className="modal" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <Icon name="settings" size={17} />
          <div className="modal-title">版本设置 · {version.id}</div>
          <div style={{ flex: 1 }} />
          <button className="btn sm icon ghost" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="field-desc" style={{ marginBottom: 8 }}>
            内存、Java、窗口等设置只对当前版本生效；留空的项与「跟随全局」的开关继续使用全局设置。
          </div>

          <div className="field">
            <div className="field-label">备注与图标</div>
            <div className="field-body">
              <input
                className="input"
                style={{ width: 56, textAlign: 'center' }}
                value={icon}
                maxLength={2}
                placeholder="图标"
                title="支持一个 Emoji 或 1–2 个字符，显示在版本卡片左侧"
                onChange={(e) => setIcon(e.target.value)}
              />
              <input
                className="input"
                style={{ flex: 1, minWidth: 160 }}
                value={note}
                placeholder="备注，例如：生存存档 / 朋友服 1.20.1"
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <div className="field-label">内存上限</div>
            <div className="field-body">
              <input
                className="input"
                style={{ width: 110 }}
                value={memory}
                placeholder={`跟随全局（${config.memoryMB}）`}
                onChange={(e) => setMemory(e.target.value.replace(/\D/g, ''))}
              />
              <span className="muted">MB</span>
            </div>
          </div>

          <div className="field">
            <div className="field-label">Java 路径</div>
            <div className="field-body">
              <select
                className="input"
                value={javaPath}
                onChange={(e) => setJavaPath(e.target.value)}
              >
                <option value="">跟随全局（自动按版本匹配）</option>
                {javaPath && !javas.some((j) => j.path === javaPath) && (
                  <option value={javaPath}>已保存的 Java · {javaPath}</option>
                )}
                {javas.map((j) => (
                  <option key={j.path} value={j.path}>
                    Java {j.major} · {j.vendor}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field">
            <div className="field-label">JVM 参数</div>
            <div className="field-body">
              <input
                className="input"
                value={jvmArgs}
                placeholder={config.jvmArgs ? `跟随全局：${config.jvmArgs}` : '跟随全局（无）'}
                onChange={(e) => setJvmArgs(e.target.value)}
              />
            </div>
          </div>
          <div className="field-desc" style={{ marginBottom: 6 }}>
            版本参数会追加在全局 JVM 参数之后，可填写 <code>-XX:+UseG1GC</code> 等优化参数。
          </div>

          <div className="field">
            <div className="field-label">附加游戏参数</div>
            <div className="field-body">
              <input
                className="input"
                value={gameArgs}
                placeholder="跟随全局（无），例如 --server example.com"
                onChange={(e) => setGameArgs(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <div className="field-label">游戏目录</div>
            <div className="field-body">
              <input
                className="input"
                value={gameDir}
                placeholder={`跟随全局（${config.gameDir || '.minecraft'}）`}
                onChange={(e) => setGameDir(e.target.value)}
              />
              <button className="btn icon" title="选择目录" onClick={pickDir}>
                <Icon name="folder" size={15} />
              </button>
              {gameDir && (
                <button className="btn sm" onClick={() => setGameDir('')}>
                  跟随全局
                </button>
              )}
            </div>
          </div>

          <div className="field">
            <div className="field-label">窗口大小</div>
            <div className="field-body">
              <input
                className="input"
                style={{ width: 78 }}
                value={width}
                placeholder={String(config.gameWidth)}
                onChange={(e) => setWidth(e.target.value.replace(/\D/g, ''))}
              />
              <span className="muted">×</span>
              <input
                className="input"
                style={{ width: 78 }}
                value={height}
                placeholder={String(config.gameHeight)}
                onChange={(e) => setHeight(e.target.value.replace(/\D/g, ''))}
              />
            </div>
          </div>

          <TriField
            label="全屏启动"
            value={fullscreen}
            globalText={config.fullscreen ? '开启' : '关闭'}
            onChange={setFullscreen}
          />
          <TriField
            label="启动后保留窗口"
            value={keepOpen}
            globalText={config.keepLauncherOpen ? '开启' : '关闭'}
            onChange={setKeepOpen}
          />
          <TriField
            label="版本隔离"
            value={isolation}
            globalText={config.versionIsolation ? '开启' : '关闭'}
            onChange={setIsolation}
            desc="开启后模组、存档、配置存放于 versions/版本名/"
          />
          <TriField
            label="启动前优化内存"
            value={autoOptimize}
            globalText={config.autoMemoryOptimize ? '开启' : '关闭'}
            onChange={setAutoOptimize}
          />
        </div>

        <div className="modal-foot">
          <button className="btn ghost" onClick={handleReset}>
            恢复全局设置
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={handleSave}>
            保存
          </button>
        </div>
      </div>
    </Mask>
  )
}

/** 愚人节版本 ID：Mojang 清单中标记为快照，实际是愚人节玩笑版本 */
const APRIL_FOOLS = new Set([
  '15w14a',
  '1.RV-Pre1',
  '3D Shareware v1.34',
  '20w14infinite',
  '22w13oneblockatatime',
  '23w13a_or_b',
  '24w14potato',
  '25w14craftmine',
])

type VersionCategory = 'release' | 'snapshot' | 'legacy' | 'fools'

const CATEGORY_LABEL: Record<VersionCategory, string> = {
  release: '正式版',
  snapshot: '快照版',
  legacy: '远古版',
  fools: '愚人节版',
}

const CATEGORY_ORDER: VersionCategory[] = ['release', 'snapshot', 'legacy', 'fools']

function categoryOf(v: RemoteVersion): VersionCategory {
  if (APRIL_FOOLS.has(v.id)) return 'fools'
  if (v.type === 'release') return 'release'
  if (v.type === 'old_beta' || v.type === 'old_alpha') return 'legacy'
  return 'snapshot'
}

const KIND_LABEL: Record<'vanilla' | 'fabric' | 'quilt' | 'forge' | 'neoforge', string> = {
  vanilla: '原版',
  fabric: 'Fabric',
  quilt: 'Quilt',
  forge: 'Forge',
  neoforge: 'NeoForge',
}

/** 加载器安装用的 Minecraft 版本选择：与原版下载一致的分类标签 + 列表观感 */
function McVersionPicker({
  category,
  onCategory,
  q,
  onQuery,
  grouped,
  loading,
  value,
  onChange,
  maxHeight = 200,
}: {
  category: VersionCategory
  onCategory: (c: VersionCategory) => void
  q: string
  onQuery: (v: string) => void
  grouped: Record<VersionCategory, RemoteVersion[]>
  loading: boolean
  value: string
  onChange: (v: string) => void
  maxHeight?: number
}) {
  const list = useMemo(() => {
    let items = grouped[category]
    if (q.trim()) {
      const key = q.trim().toLowerCase()
      items = items.filter((v) => v.id.toLowerCase().includes(key))
    }
    return items.slice(0, 300)
  }, [grouped, category, q])

  return (
    <>
      <div className="tabs" style={{ alignSelf: 'flex-start' }}>
        {CATEGORY_ORDER.map((key) => (
          <button
            key={key}
            className={`tab${category === key ? ' active' : ''}`}
            onClick={() => onCategory(key)}
          >
            {CATEGORY_LABEL[key]}
            <span className="muted" style={{ marginLeft: 5, fontSize: 11 }}>
              {grouped[key].length}
            </span>
          </button>
        ))}
      </div>
      <div style={{ position: 'relative' }}>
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
          onChange={(e) => onQuery(e.target.value)}
        />
      </div>
      <div className="list" style={{ maxHeight, overflowY: 'auto', paddingRight: 2 }}>
        {loading && (
          <div className="empty" style={{ padding: 18 }}>
            <Icon name="refresh" size={18} className="spin" />
            <div className="empty-desc">正在获取版本列表…</div>
          </div>
        )}
        {!loading && list.length === 0 && (
          <div className="empty" style={{ padding: 18 }}>
            <div className="empty-desc">
              {q.trim() ? '没有匹配的版本' : `「${CATEGORY_LABEL[category]}」暂无可安装版本`}
            </div>
          </div>
        )}
        {!loading &&
          list.map((v) => {
            const active = v.id === value
            return (
              <div
                key={v.id}
                className={`row-card${active ? ' selected' : ''}`}
                style={{ padding: '8px 12px', cursor: 'pointer' }}
                onClick={() => onChange(v.id)}
              >
                <div className="row-main">
                  <div className="row-name">
                    {v.id}
                    {active && <span className="tag primary">已选</span>}
                  </div>
                  <div className="row-meta">
                    <span>{categoryOf(v) === 'fools' ? '愚人节' : TYPE_LABEL[v.type] || v.type}</span>
                    <span>·</span>
                    <span>{formatDate(v.releaseTime)}</span>
                  </div>
                </div>
                {active && <Icon name="check" size={15} style={{ color: 'var(--primary)' }} />}
              </div>
            )
          })}
      </div>
    </>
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
  const setPage = useStore((s) => s.setPage)

  const [tab, setTab] = useState<'vanilla' | 'fabric' | 'quilt' | 'forge' | 'neoforge'>('vanilla')
  const [manifest, setManifest] = useState<RemoteVersion[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [category, setCategory] = useState<VersionCategory>('release')
  const [installing, setInstalling] = useState('')
  // 安装前可修改版本名称（原版与所有模组加载器通用）
  const [rename, setRename] = useState<{
    kind: 'vanilla' | 'fabric' | 'quilt' | 'forge' | 'neoforge'
    mc: string
    name: string
  } | null>(null)

  /** 校验自定义版本名称，返回错误信息，空字符串表示合法 */
  function nameIssue(
    value: string,
    kind: 'vanilla' | 'fabric' | 'quilt' | 'forge' | 'neoforge',
    mc: string,
  ): string {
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

  // Fabric / Quilt 共用：所选 Minecraft 版本与 Loader 核心版本
  const [loomMc, setLoomMc] = useState('')
  const [loomLoader, setLoomLoader] = useState('')
  const [loomLoaderList, setLoomLoaderList] = useState<Array<{ version: string; stable: boolean }>>([])
  const [loomLoaderLoading, setLoomLoaderLoading] = useState(false)

  // Fabric API：安装 Fabric / Quilt 时可一并下载到该版本的 mods 目录
  const [apiOn, setApiOn] = useState(true)
  const [apiVer, setApiVer] = useState('')
  const [apiList, setApiList] = useState<ResourceVersion[]>([])
  const [apiLoading, setApiLoading] = useState(false)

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
    if (!loomMc && releases.length) setLoomMc(releases[0].id)
  }, [releases, loomMc])

  useEffect(() => {
    if (!loaderMc && releases.length) setLoaderMc(releases[0].id)
  }, [releases, loaderMc])

  // Fabric / Quilt Loader 核心版本列表
  useEffect(() => {
    if ((tab !== 'fabric' && tab !== 'quilt') || !loomMc) return
    let cancelled = false
    setLoomLoaderLoading(true)
    setLoomLoaderList([])
    setLoomLoader('')
    const task =
      tab === 'quilt'
        ? window.api.versions.quiltLoaders(loomMc)
        : window.api.versions.fabricLoaders(loomMc)
    task
      .then((list) => {
        if (cancelled) return
        setLoomLoaderList(list)
        setLoomLoader(list[0]?.version || '')
      })
      .catch(() => {
        if (!cancelled) setLoomLoaderList([])
      })
      .finally(() => {
        if (!cancelled) setLoomLoaderLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [tab, loomMc])

  // Fabric API 版本列表（来自 Modrinth，按 Minecraft 版本筛选；Quilt 同样兼容）
  useEffect(() => {
    if ((tab !== 'fabric' && tab !== 'quilt') || !loomMc) return
    let cancelled = false
    setApiLoading(true)
    setApiList([])
    setApiVer('')
    window.api.resources
      .versions('fabric-api', loomMc, 'fabric', 'modrinth')
      .then((list) => {
        if (cancelled) return
        setApiList(list)
        setApiVer(list[0]?.id || '')
      })
      .catch(() => {
        if (!cancelled) setApiList([])
      })
      .finally(() => {
        if (!cancelled) setApiLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [tab, loomMc])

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

  /** 按类别分组：正式版 / 快照版 / 远古版 / 愚人节版 */
  const grouped = useMemo(() => {
    const map: Record<VersionCategory, RemoteVersion[]> = {
      release: [],
      snapshot: [],
      legacy: [],
      fools: [],
    }
    for (const v of manifest) map[categoryOf(v)].push(v)
    return map
  }, [manifest])

  const filtered = useMemo(() => {
    let list = grouped[category]
    if (q.trim()) {
      const key = q.trim().toLowerCase()
      list = list.filter((v) => v.id.toLowerCase().includes(key))
    }
    return list.slice(0, 200)
  }, [grouped, category, q])

  async function installVanilla(id: string, name?: string) {
    setInstalling(id)
    setProgress({ stage: 'prepare', message: '准备安装…', current: 0, total: 0 })
    // 开始下载后回到主页，在下载任务卡片中查看进度
    setPage('home')
    onClose()
    const res = await window.api.versions.install(
      id,
      config.gameDir || undefined,
      config.downloadSource,
      name,
    )
    setInstalling('')
    const cancelled = !res.ok && res.message.includes('取消')
    setProgress(
      cancelled ? { stage: 'cancelled', message: '已取消下载', current: 1, total: 1 } : null,
    )
    if (res.ok) {
      await refreshVersions()
      // 安装完成后自动切换到新版本，避免启动时仍使用原来的原版版本
      if (res.id) await saveConfig({ selectedVersion: res.id })
      toast(`${res.id || id} 安装完成，已切换到该版本`, 'success')
      onClose()
    } else if (cancelled) {
      toast('已取消下载', 'info')
    } else {
      toast(res.message, 'error')
    }
  }

  async function installLoom(name?: string) {
    if (!loomMc) return
    const isQuilt = tab === 'quilt'
    const label = isQuilt ? 'Quilt' : 'Fabric'
    setInstalling(isQuilt ? 'quilt' : 'fabric')
    setProgress({ stage: 'prepare', message: `准备安装 ${label}…`, current: 0, total: 0 })
    setPage('home')
    onClose()
    const res = isQuilt
      ? await window.api.versions.installQuilt(
          loomMc,
          loomLoader.trim() || undefined,
          config.gameDir || undefined,
          config.downloadSource,
          name,
        )
      : await window.api.versions.installFabric(
          loomMc,
          loomLoader.trim() || undefined,
          config.gameDir || undefined,
          config.downloadSource,
          name,
        )
    setInstalling('')
    const cancelled = !res.ok && res.message.includes('取消')
    setProgress(
      cancelled ? { stage: 'cancelled', message: '已取消下载', current: 1, total: 1 } : null,
    )
    if (res.ok) {
      await refreshVersions()
      if (res.id) await saveConfig({ selectedVersion: res.id })
      toast(`${label} ${loomMc} 安装完成，加载器已合并到该版本`, 'success')
      // 可选：同时下载 Fabric API 到该版本的 mods 目录（Quilt 兼容）
      if (apiOn && apiVer) {
        setProgress({ stage: 'resource', message: '下载 Fabric API…', current: 0, total: 0 })
        try {
          const api = await window.api.resources.install({
            projectId: 'fabric-api',
            versionId: apiVer,
            type: 'mod',
            source: 'modrinth',
            gameVersion: loomMc,
            loader: 'fabric',
            targetVersionId: res.id,
          })
          if (api.ok) toast('Fabric API 已下载到该版本 mods 目录', 'success')
          else if (api.message.includes('取消')) {
            toast('已取消下载 Fabric API', 'info')
            setProgress({ stage: 'cancelled', message: '已取消下载', current: 1, total: 1 })
          } else toast(`Fabric API 下载失败：${api.message}`, 'error')
        } catch (err) {
          toast(`Fabric API 下载失败：${(err as Error).message}`, 'error')
        } finally {
          setProgress(null)
        }
      }
      onClose()
    } else if (cancelled) {
      toast('已取消下载', 'info')
    } else {
      toast(res.message, 'error')
    }
  }

  async function installForgeLike(name?: string) {
    if (!loaderMc || !loaderVer) return
    const label = tab === 'forge' ? 'Forge' : 'NeoForge'
    setInstalling(tab)
    setProgress({ stage: 'prepare', message: `准备安装 ${label}…`, current: 0, total: 0 })
    setPage('home')
    onClose()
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
    const cancelled = !res.ok && res.message.includes('取消')
    setProgress(
      cancelled ? { stage: 'cancelled', message: '已取消下载', current: 1, total: 1 } : null,
    )
    if (res.ok) {
      await refreshVersions()
      if (res.id) await saveConfig({ selectedVersion: res.id })
      toast(`${label} ${loaderVer} 安装完成，加载器已合并到该版本`, 'success')
      onClose()
    } else if (cancelled) {
      toast('已取消下载', 'info')
    } else {
      toast(res.message, 'error')
    }
  }

  return (
    <Mask onClose={onClose}>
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
            <button className={`tab${tab === 'quilt' ? ' active' : ''}`} onClick={() => setTab('quilt')}>
              Quilt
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
              <div className="tabs" style={{ alignSelf: 'flex-start' }}>
                {CATEGORY_ORDER.map((key) => (
                  <button
                    key={key}
                    className={`tab${category === key ? ' active' : ''}`}
                    onClick={() => setCategory(key)}
                  >
                    {CATEGORY_LABEL[key]}
                    <span className="muted" style={{ marginLeft: 5, fontSize: 11 }}>
                      {grouped[key].length}
                    </span>
                  </button>
                ))}
              </div>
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
              </div>

              <div className="list" style={{ maxHeight: 340, overflowY: 'auto', paddingRight: 2 }}>
                {loading && (
                  <div className="empty" style={{ padding: 24 }}>
                    <Icon name="refresh" size={22} className="spin" />
                    <div className="empty-desc">正在从 {config.downloadSource === 'bmclapi' ? 'BMCLAPI 镜像' : 'Mojang 官方'} 获取版本列表…</div>
                  </div>
                )}
                {error && <div className="empty-desc" style={{ color: 'var(--red)' }}>{error}</div>}
                {!loading && !error && filtered.length === 0 && (
                  <div className="empty" style={{ padding: 24 }}>
                    <div className="empty-desc">
                      {q.trim() ? `「${CATEGORY_LABEL[category]}」中没有匹配「${q.trim()}」的版本` : `「${CATEGORY_LABEL[category]}」暂无可安装版本`}
                    </div>
                  </div>
                )}
                {!loading &&
                  filtered.map((v) => (
                    <div key={v.id} className="row-card" style={{ padding: '9px 12px' }}>
                      <div className="row-main">
                        <div className="row-name">{v.id}</div>
                        <div className="row-meta">
                          <span>
                            {categoryOf(v) === 'fools' ? '愚人节' : TYPE_LABEL[v.type] || v.type}
                          </span>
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

          {(tab === 'fabric' || tab === 'quilt') && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="row">
                <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>Minecraft 版本</span>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  当前：{loomMc || '未选择'}
                </span>
              </div>
              <McVersionPicker
                category={category}
                onCategory={setCategory}
                q={q}
                onQuery={setQ}
                grouped={grouped}
                loading={loading}
                value={loomMc}
                onChange={setLoomMc}
              />
              <div className="field">
                <div className="field-label">Loader 核心版本</div>
                <div className="field-body">
                  <select
                    className="input"
                    value={loomLoader}
                    disabled={loomLoaderLoading}
                    onChange={(e) => setLoomLoader(e.target.value)}
                  >
                    {loomLoaderLoading && <option value="">正在获取 Loader 版本…</option>}
                    {!loomLoaderLoading && loomLoaderList.length === 0 && (
                      <option value="">暂无版本，安装时自动选择稳定版</option>
                    )}
                    {loomLoaderList.map((v) => (
                      <option key={v.version} value={v.version}>
                        {tab === 'quilt' ? 'Quilt' : 'Fabric'} Loader {v.version}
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
                    className={`switch${apiOn ? ' on' : ''}`}
                    title={apiOn ? '点击关闭同时下载 Fabric API' : '点击开启同时下载 Fabric API'}
                    onClick={() => setApiOn(!apiOn)}
                  />
                  <select
                    className="input"
                    value={apiVer}
                    disabled={!apiOn || apiLoading}
                    onChange={(e) => setApiVer(e.target.value)}
                  >
                    {apiLoading && <option value="">正在获取 Fabric API 版本…</option>}
                    {!apiLoading && apiList.length === 0 && (
                      <option value="">该版本暂无 Fabric API</option>
                    )}
                    {apiList.map((v) => (
                      <option key={v.id} value={v.id}>
                        Fabric API {v.versionNumber}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field-desc" style={{ marginTop: 0 }}>
                可选择全部 {tab === 'quilt' ? 'Quilt' : 'Fabric'} Loader 版本（含测试版），默认最新稳定版；开启
                Fabric API 后会把所选 API 版本一并下载到该版本的 mods 目录（Quilt 兼容 Fabric API）。
              </div>
              <button
                className="btn primary"
                disabled={!loomMc || !!installing || loomLoaderLoading}
                onClick={() => setRename({ kind: tab, mc: loomMc, name: loomMc })}
              >
                {installing === tab ? (
                  <>
                    <Icon name="refresh" size={14} className="spin" />
                    安装中…
                  </>
                ) : (
                  <>
                    <Icon name="download" size={14} />
                    安装 {tab === 'quilt' ? 'Quilt' : 'Fabric'}
                  </>
                )}
              </button>
            </div>
          )}

          {(tab === 'forge' || tab === 'neoforge') && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="row">
                <span style={{ fontSize: 12.5, color: 'var(--text-2)' }}>Minecraft 版本</span>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  当前：{loaderMc || '未选择'}
                </span>
              </div>
              <McVersionPicker
                category={category}
                onCategory={setCategory}
                q={q}
                onQuery={setQ}
                grouped={grouped}
                loading={loading}
                value={loaderMc}
                onChange={setLoaderMc}
              />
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
          <Mask
            style={{ zIndex: 600 }}
            onClose={() => {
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
                    : `正在安装 ${KIND_LABEL[rename.kind]}（Minecraft ${rename.mc}），可以给合并后的版本起一个便于区分的名称。`}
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
                      else if (rename.kind === 'fabric' || rename.kind === 'quilt') installLoom(name)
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
          </Mask>
        )}
      </div>
    </Mask>
  )
}
