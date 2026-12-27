import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { formatBytes } from '../utils/format'
import type { ModEnvOverview, ModFile, ModUpdate, ModUpdatePolicy } from '../shared/types'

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
  updatable: { title: '没有可更新的模组', desc: '已安装的模组都是最新版本，或未收录在 Modrinth / CurseForge 中无法检测。' },
}

/** 更新检测节流：同一实例 10 分钟内且 Mod 文件未变化时直接复用结果 */
const CHECK_TTL = 10 * 60 * 1000
const checkCache = new Map<string, { at: number; fingerprint: string; result: Record<string, ModUpdate> }>()

/** Mod 文件指纹，用于判断扫描结果是否发生变化（增删、大小、启用状态） */
function fingerprintOf(list: ModFile[]): string {
  return list.map((m) => `${m.fileName}:${m.size}:${m.enabled ? 1 : 0}`).join('|')
}

export function Mods() {
  const config = useStore((s) => s.config)
  const toast = useStore((s) => s.toast)
  const setPage = useStore((s) => s.setPage)

  const [mods, setMods] = useState<ModFile[]>([])
  const [updates, setUpdates] = useState<Record<string, ModUpdate>>({})
  const [policies, setPolicies] = useState<ModUpdatePolicy[]>([])
  const [env, setEnv] = useState<ModEnvOverview | null>(null)
  const [checkedAt, setCheckedAt] = useState(0)
  const [tab, setTab] = useState<ModTab>('all')
  const [loading, setLoading] = useState(false)
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState('')

  /** 检测可更新模组；force 为 true（手动检测）时忽略节流缓存 */
  const runCheck = useCallback(
    async (force: boolean, list: ModFile[]) => {
      const key = `${config.gameDir || ''}|${config.selectedVersion || ''}`
      const fingerprint = fingerprintOf(list)
      const cached = checkCache.get(key)
      if (!force && cached && cached.fingerprint === fingerprint && Date.now() - cached.at < CHECK_TTL) {
        setUpdates(cached.result)
        setCheckedAt(cached.at)
        return cached.result
      }
      setChecking(true)
      try {
        const found = await window.api.mods.checkUpdates(
          config.gameDir || undefined,
          config.selectedVersion || undefined,
        )
        setUpdates(found)
        setCheckedAt(Date.now())
        checkCache.set(key, { at: Date.now(), fingerprint, result: found })
        return found
      } catch (err) {
        setUpdates({})
        // 自动检测失败不打扰用户，手动检测时给出提示
        if (force) toast((err as Error).message || '检测更新失败', 'error')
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
    // 更新策略与 Mod 环境总览独立加载，不阻塞列表显示
    void window.api.mods
      .updatePolicies()
      .then(setPolicies)
      .catch(() => setPolicies([]))
    if (list.length) {
      void window.api.mods
        .environment(config.gameDir || undefined, config.selectedVersion || undefined)
        .then(setEnv)
        .catch(() => setEnv(null))
    } else {
      setEnv(null)
    }
    if (!list.length) {
      setUpdates({})
      return
    }
    // 设置中关闭自动检测后，进入页面不再自动联网检测
    if (config.autoCheckModUpdates) await runCheck(false, list)
    else setUpdates({})
  }, [config.gameDir, config.selectedVersion, config.autoCheckModUpdates, runCheck])

  useEffect(() => {
    load()
  }, [load])

  // 拖入 .jar 安装完成后自动刷新列表（与主页拖拽导入逻辑一致）
  useEffect(() => {
    const refresh = () => void load()
    window.addEventListener('launcher:modsChanged', refresh)
    return () => window.removeEventListener('launcher:modsChanged', refresh)
  }, [load])

  const policyMap = useMemo(() => {
    const map: Record<string, ModUpdatePolicy> = {}
    for (const policy of policies) map[policy.key] = policy
    return map
  }, [policies])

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
    checkCache.clear()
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
    checkCache.clear()
    await load()
  }

  /** 保存更新策略（忽略此版本 / 锁定更新），策略变化后重新检测 */
  async function savePolicy(mod: ModFile, mode: 'ignore' | 'lock') {
    const key = mod.key || mod.fileName.toLowerCase()
    const update = mod.update
    setBusy(mod.path)
    try {
      const next = await window.api.mods.setUpdatePolicy({
        key,
        fileName: mod.fileName,
        mode,
        versionId: mode === 'ignore' ? update?.versionId : undefined,
        versionNumber: mode === 'ignore' ? update?.versionNumber : undefined,
        projectId: update?.projectId,
      })
      setPolicies(next)
      checkCache.clear()
      toast(
        mode === 'lock'
          ? `已锁定「${mod.displayName}」，后续不再提示更新`
          : `已忽略「${mod.displayName}」的版本 ${update?.versionNumber || ''}`,
        'success',
      )
      await load()
    } finally {
      setBusy('')
    }
  }

  /** 解除某个模组的更新策略 */
  async function clearPolicy(mod: ModFile) {
    const key = mod.key || mod.fileName.toLowerCase()
    setBusy(mod.path)
    try {
      setPolicies(await window.api.mods.clearUpdatePolicy(key))
      checkCache.clear()
      toast(`已解除「${mod.displayName}」的更新策略`, 'success')
      await load()
    } finally {
      setBusy('')
    }
  }

  /** 导出当前实例的 Mod 列表 */
  async function exportList() {
    try {
      const file = await window.api.mods.exportList(
        config.gameDir || undefined,
        config.selectedVersion || undefined,
      )
      if (file) toast(`已导出 Mod 列表：${file}`, 'success')
    } catch (err) {
      toast(`导出失败：${(err as Error).message}`, 'error')
    }
  }

  /** 安全模式启动：临时禁用全部 Mod，游戏退出后由主进程自动恢复 */
  async function safeLaunch() {
    if (
      !window.confirm(
        '安全模式会临时禁用当前实例的全部模组后再启动游戏，游戏退出后自动恢复。\n用于排查模组冲突导致的崩溃，确定继续吗？',
      )
    )
      return
    setBusy('__safe__')
    try {
      const count = await window.api.mods.enterSafeMode(
        config.gameDir || undefined,
        config.selectedVersion || undefined,
      )
      toast(`已在安全模式下禁用 ${count} 个模组，正在启动游戏…`, 'info')
      const res = await window.api.game.launch()
      if (!res.ok) {
        await window.api.mods.exitSafeMode()
        toast(res.message || '启动失败，已恢复模组', 'error')
      }
    } catch (err) {
      await window.api.mods.exitSafeMode()
      toast(`安全模式启动失败：${(err as Error).message}`, 'error')
    } finally {
      setBusy('')
      await load()
    }
  }

  const envIssues = (env?.duplicates.length || 0) + (env?.missingDeps.length || 0)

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
            onClick={() => runCheck(true, mods)}
            disabled={checking || loading || counts.all === 0}
            title="立即联网检测更新（忽略 10 分钟节流）"
          >
            <Icon name="refresh" size={15} className={checking ? 'spin' : undefined} />
            {checking ? '检测中' : '检测更新'}
          </button>
          <button
            className="btn"
            onClick={() => void exportList()}
            disabled={loading || counts.all === 0}
            title="把当前实例的 Mod 列表导出为文本文件"
          >
            <Icon name="file" size={15} />
            导出列表
          </button>
          <button
            className="btn"
            onClick={() => void safeLaunch()}
            disabled={loading || busy === '__safe__' || counts.enabled === 0}
            title="临时禁用全部 Mod 后启动，用于排查模组冲突；游戏退出后自动恢复"
          >
            <Icon name="shield" size={15} />
            安全模式启动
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

      {envIssues > 0 && env && (
        <div className="card card-pad" style={{ display: 'grid', gap: 7 }}>
          <div className="row" style={{ gap: 6 }}>
            <Icon name="alert" size={14} />
            <div className="box-title" style={{ fontSize: 12.5 }}>
              Mod 环境检查
            </div>
            <span className="muted" style={{ fontSize: 11 }}>
              仅识别加载器声明的必需前置，结果仅供参考
            </span>
          </div>
          {env.duplicates.map((item) => (
            <div key={item.name} className="field-desc" style={{ marginTop: 0 }}>
              同名模组：{item.files.join('、')}，建议只保留一个版本
            </div>
          ))}
          {env.missingDeps.map((item) => (
            <div key={item.mod} className="field-desc" style={{ marginTop: 0 }}>
              缺少前置：{item.mod} 需要 {item.requires.join('、')}
            </div>
          ))}
        </div>
      )}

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
            把 .jar 格式的模组文件拖入窗口或放进 mods 目录后点击刷新即可看到，也可以在「资源下载」里一键下载模组、光影、材质包和整合包。禁用模组只会修改文件后缀，不会删除文件。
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
            {!checking && checkedAt > 0 && (
              <span className="muted" style={{ fontSize: 11.5 }}>
                上次检测 {new Date(checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
            {!checking && !checkedAt && !config.autoCheckModUpdates && (
              <span className="muted" style={{ fontSize: 11.5 }}>
                已关闭自动检测，点击「检测更新」手动检测
              </span>
            )}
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
              {shown.map((m) => {
                const policy = policyMap[m.key || m.fileName.toLowerCase()]
                return (
                  <div key={m.path} className="row-card" style={{ opacity: m.enabled ? 1 : 0.62 }}>
                    <div className={`loader-badge ${m.loader || 'vanilla'}`}>
                      {(m.loader || 'jar').slice(0, 2).toUpperCase()}
                    </div>
                    <div className="row-main">
                      <div className="row-name">
                        {m.displayName}
                        {!m.enabled && <span className="tag">已禁用</span>}
                        {m.update && <span className="tag primary">可更新</span>}
                        {m.update?.source === 'curseforge' && (
                          <span className="tag" title="该更新由 CurseForge 指纹反查得到">
                            CurseForge
                          </span>
                        )}
                        {policy?.mode === 'lock' && <span className="tag">已锁定</span>}
                        {policy?.mode === 'ignore' && (
                          <span className="tag" title="已忽略该版本，出现更新的版本会重新提示">
                            已忽略 {policy.versionNumber || ''}
                          </span>
                        )}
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
                          <button
                            className="btn sm ghost"
                            disabled={busy === m.path}
                            title="忽略这个版本，出现更新的版本时仍会提示"
                            onClick={() => void savePolicy(m, 'ignore')}
                          >
                            忽略此版本
                          </button>
                          <button
                            className="btn sm ghost"
                            disabled={busy === m.path}
                            title="锁定该模组，以后不再提示任何更新"
                            onClick={() => void savePolicy(m, 'lock')}
                          >
                            锁定
                          </button>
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
                      {policy && (
                        <button
                          className="btn sm icon"
                          title="解除更新策略"
                          disabled={busy === m.path}
                          onClick={() => void clearPolicy(m)}
                        >
                          <Icon name="restore" size={14} />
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
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
