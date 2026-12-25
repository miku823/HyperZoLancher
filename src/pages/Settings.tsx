import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { LOADER_LABEL, TYPE_LABEL } from '../utils/format'
import type {
  LauncherUpdate,
  LauncherUpdateStatus,
  ModUpdatePolicy,
  SharedListRecord,
} from '../shared/types'
import { LAUNCHER_UPDATE_REPO } from '../shared/defaults'

const COLORS = ['#0a84ff', '#0078d4', '#7c4dff', '#00a86b', '#ff6b35', '#e91e63', '#0fb5ba', '#5c6bc0']

const THEME_MODES: Array<{ key: 'light' | 'dark' | 'system'; label: string }> = [
  { key: 'light', label: '浅色' },
  { key: 'dark', label: '深色' },
  { key: 'system', label: '跟随系统' },
]

/** JVM 参数模板：只写 GC 与堆相关参数，内存由启动器按上限单独传入 */
const JVM_TEMPLATES: Array<{ key: string; label: string; args: string; hint: string }> = [
  { key: 'default', label: '默认', args: '', hint: '不附加任何参数，使用 JVM 默认垃圾回收器' },
  {
    key: 'g1',
    label: 'G1',
    args: '-XX:+UseG1GC -XX:+ParallelRefProcEnabled -XX:MaxGCPauseMillis=200',
    hint: '适合大多数版本，兼顾吞吐与停顿',
  },
  {
    key: 'zgc',
    label: 'ZGC',
    args: '-XX:+UseZGC -XX:+UnlockExperimentalVMOptions -XX:+DisableExplicitGC',
    hint: '低延迟回收器，需要 Java 17 及以上',
  },
  {
    key: 'aikar',
    label: 'Aikar',
    args: [
      '-XX:+UseG1GC',
      '-XX:+ParallelRefProcEnabled',
      '-XX:MaxGCPauseMillis=200',
      '-XX:+UnlockExperimentalVMOptions',
      '-XX:+DisableExplicitGC',
      '-XX:+AlwaysPreTouch',
      '-XX:G1NewSizePercent=30',
      '-XX:G1MaxNewSizePercent=40',
      '-XX:G1HeapRegionSize=8M',
      '-XX:G1ReservePercent=20',
      '-XX:G1HeapWastePercent=5',
      '-XX:G1MixedGCCountTarget=4',
      '-XX:InitiatingHeapOccupancyPercent=15',
      '-XX:G1MixedGCLiveThresholdPercent=90',
      '-XX:G1RSetUpdatingPauseTimePercent=5',
      '-XX:SurvivorRatio=32',
      '-XX:+PerfDisableSharedMem',
      '-XX:MaxTenuringThreshold=1',
    ].join(' '),
    hint: '社区常用的 G1 调优参数，适合大型整合包',
  },
]

/** 从 java.exe 路径中取出 JDK 目录名，便于区分多个同版本 Java */
function javaDirName(javaPath: string): string {
  const parts = javaPath.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 3] || parts[parts.length - 2] || javaPath
}

function Switch({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className={`switch${on ? ' on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!on)}
      style={disabled ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
    />
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field">
      <div className="field-label">{label}</div>
      <div className="field-body">{children}</div>
    </div>
  )
}

function Section({ title, icon, hint, children }: { title: string; icon: string; hint?: string; children: ReactNode }) {
  return (
    <div className="card card-pad">
      <div className="card-title">
        <Icon name={icon} size={15} />
        {title}
        {hint && <span className="hint">{hint}</span>}
      </div>
      {children}
    </div>
  )
}

/** 分享码与配置云同步 */
function ShareCloudSection() {
  const config = useStore((s) => s.config)
  const saveConfig = useStore((s) => s.saveConfig)
  const toast = useStore((s) => s.toast)
  const [code, setCode] = useState('')
  const [lists, setLists] = useState<SharedListRecord[]>([])
  const [busy, setBusy] = useState('')

  const refreshLists = useCallback(async () => {
    setLists(await window.api.share.lists())
  }, [])

  useEffect(() => {
    void refreshLists()
  }, [refreshLists])

  async function importList() {
    if (!code.trim()) {
      toast('请先粘贴分享码', 'info')
      return
    }
    setBusy('import')
    try {
      const result = await window.api.share.import(code)
      toast(result.message, result.ok ? 'success' : 'error')
      if (result.ok) {
        setCode('')
        await refreshLists()
      }
    } finally {
      setBusy('')
    }
  }

  async function removeList(id: string) {
    if (await window.api.share.remove(id)) {
      toast('已删除只读清单', 'success')
      await refreshLists()
    }
  }

  async function upload() {
    setBusy('upload')
    try {
      const result = await window.api.cloud.upload()
      toast(result.message, result.ok ? 'success' : 'error')
      if (result.ok) await saveConfig({})
    } finally {
      setBusy('')
    }
  }

  async function download() {
    const confirmed = window.confirm('从云端下载并应用设置？会覆盖本机的同类设置，账号与密钥不受影响。')
    if (!confirmed) return
    setBusy('download')
    try {
      const result = await window.api.cloud.download()
      toast(result.message, result.ok ? 'success' : 'error')
      if (result.ok) await saveConfig({})
    } finally {
      setBusy('')
    }
  }

  return (
    <Section title="分享与云同步" icon="link">
      <Field label="云同步地址">
        <input
          className="input"
          value={config.cloudSyncUrl}
          placeholder="https://dav.example.com/hzl/config.json"
          onChange={(e) => saveConfig({ cloudSyncUrl: e.target.value })}
        />
      </Field>
      <Field label="云同步账号">
        <input
          className="input"
          value={config.cloudSyncUser}
          placeholder="用户名（可留空）"
          onChange={(e) => saveConfig({ cloudSyncUser: e.target.value })}
        />
        <input
          className="input"
          type="password"
          value={config.cloudSyncPassword}
          placeholder="密码（可留空）"
          onChange={(e) => saveConfig({ cloudSyncPassword: e.target.value })}
        />
      </Field>
      <Field label="同步操作">
        <button className="btn sm" disabled={!!busy} onClick={() => void upload()}>
          <Icon name="link" size={13} className={busy === 'upload' ? 'spin' : undefined} />
          上传配置
        </button>
        <button className="btn sm" disabled={!!busy} onClick={() => void download()}>
          <Icon name="download" size={13} className={busy === 'download' ? 'spin' : undefined} />
          下载并应用
        </button>
      </Field>
      <div className="field-desc">
        仅同步外观、启动、下载与更新设置及实例清单，不包含账号令牌、API Key 与本机路径。
        {config.cloudSyncLastAt
          ? ` 上次同步：${new Date(config.cloudSyncLastAt).toLocaleString('zh-CN')}`
          : ''}
      </div>

      <Field label="导入只读清单">
        <input
          className="input"
          value={code}
          placeholder="粘贴以 HZL1: 开头的分享码"
          onChange={(e) => setCode(e.target.value)}
        />
        <button className="btn sm" disabled={busy === 'import'} onClick={() => void importList()}>
          <Icon name="file" size={13} />
          导入
        </button>
      </Field>
      <div className="field-desc" style={{ marginBottom: lists.length ? 8 : 0 }}>
        实例工具「分享清单」生成的分享码可在这里导入；导入后只读保存，不会改动当前实例。
      </div>
      {lists.length > 0 && (
        <div className="list">
          {lists.map((item) => (
            <div key={item.id} className="row-card" style={{ padding: '8px 12px' }}>
              <div className="row-main">
                <div className="row-name">
                  {item.versionId || '未知实例'} · {item.kind === 'mods' ? 'Mod 清单' : '实例清单'}
                </div>
                <div className="row-meta">
                  <span>
                    {item.mods.length} 个模组
                    {item.mcVersion ? ` · ${item.mcVersion}` : ''}
                    {item.loader ? ` · ${item.loader}` : ''}
                  </span>
                </div>
              </div>
              <button className="btn sm danger" onClick={() => void removeList(item.id)}>
                删除
              </button>
            </div>
          ))}
        </div>
      )}
    </Section>
  )
}

export function Settings() {
  const config = useStore((s) => s.config)
  const versions = useStore((s) => s.versions)
  const javas = useStore((s) => s.javas)
  const system = useStore((s) => s.system)
  const javaScanning = useStore((s) => s.javaScanning)
  const saveConfig = useStore((s) => s.saveConfig)
  const refreshJava = useStore((s) => s.refreshJava)
  const refreshVersions = useStore((s) => s.refreshVersions)
  const toast = useStore((s) => s.toast)
  const setProgress = useStore((s) => s.setProgress)

  const [dirDraft, setDirDraft] = useState(config.gameDir)
  const [jvmDraft, setJvmDraft] = useState(config.jvmArgs)
  const [widthDraft, setWidthDraft] = useState(String(config.gameWidth))
  const [heightDraft, setHeightDraft] = useState(String(config.gameHeight))
  const [cfKeyDraft, setCfKeyDraft] = useState(config.curseforgeApiKey)
  const [cfKeyChecking, setCfKeyChecking] = useState(false)
  const [bgPreview, setBgPreview] = useState('')
  const [memOptimizing, setMemOptimizing] = useState(false)
  const [memResult, setMemResult] = useState('')
  const [cfKeyStatus, setCfKeyStatus] = useState<{ ok: boolean; message: string } | null>(
    config.curseforgeApiKey
      ? { ok: true, message: '已保存 API Key，可点击「验证并保存」复查是否仍然有效' }
      : null,
  )
  const [proxyDraft, setProxyDraft] = useState(config.proxyUrl)
  const [sourceTesting, setSourceTesting] = useState(false)
  const [javaDownloading, setJavaDownloading] = useState(false)
  /** Mod 更新策略：忽略此版本 / 锁定更新的记录 */
  const [policies, setPolicies] = useState<ModUpdatePolicy[]>([])

  useEffect(() => {
    void window.api.mods
      .updatePolicies()
      .then(setPolicies)
      .catch(() => setPolicies([]))
  }, [])

  async function clearPolicy(key: string) {
    try {
      setPolicies(await window.api.mods.clearUpdatePolicy(key))
      toast('已解除该模组的更新策略', 'success')
    } catch (err) {
      toast(`解除失败：${(err as Error).message}`, 'error')
    }
  }

  async function clearAllPolicies() {
    if (!window.confirm(`确定解除全部 ${policies.length} 条更新策略吗？解除后会重新参与更新检测。`)) return
    try {
      setPolicies(await window.api.mods.clearAllUpdatePolicies())
      toast('已解除全部更新策略', 'success')
    } catch (err) {
      toast(`解除失败：${(err as Error).message}`, 'error')
    }
  }

  // 启动器更新
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateInstalling, setUpdateInstalling] = useState(false)
  const [updateMessage, setUpdateMessage] = useState('')
  const [updateInfo, setUpdateInfo] = useState<LauncherUpdate | null>(null)
  const [updateStatus, setUpdateStatus] = useState<LauncherUpdateStatus | null>(null)
  const [mirrorDraft, setMirrorDraft] = useState(config.updateMirror)

  /** 当前所选版本要求的 Java 大版本 */
  const requiredJava = versions.find((v) => v.id === config.selectedVersion)?.javaVersion || 17

  useEffect(() => setDirDraft(config.gameDir), [config.gameDir])
  useEffect(() => setJvmDraft(config.jvmArgs), [config.jvmArgs])
  useEffect(() => setProxyDraft(config.proxyUrl), [config.proxyUrl])
  useEffect(() => setWidthDraft(String(config.gameWidth)), [config.gameWidth])
  useEffect(() => setHeightDraft(String(config.gameHeight)), [config.gameHeight])
  useEffect(() => setCfKeyDraft(config.curseforgeApiKey), [config.curseforgeApiKey])
  useEffect(() => setMirrorDraft(config.updateMirror), [config.updateMirror])

  // 进入设置页时读取已下载的更新与可回滚版本
  useEffect(() => {
    void window.api.launcher
      .updateStatus()
      .then(setUpdateStatus)
      .catch(() => setUpdateStatus(null))
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!config.backgroundImage) {
      setBgPreview('')
      return
    }
    window.api.appearance
      .getBackground()
      .then((url) => {
        if (!cancelled) setBgPreview(url || '')
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [config.backgroundImage])

  async function pickBackground() {
    const res = await window.api.appearance.pickBackground()
    if (res.ok && res.path) {
      setBgPreview(res.dataUrl || '')
      await saveConfig({ backgroundImage: res.path })
    } else if (res.message) {
      toast(res.message, 'error')
    }
  }

  function clearBackground() {
    setBgPreview('')
    saveConfig({ backgroundImage: '' })
  }

  const maxMem = useMemo(() => {
    const total = system?.totalMemoryMB ?? 8192
    return Math.max(1024, Math.floor((total - 1024) / 256) * 256)
  }, [system])

  /** 推荐内存：物理内存的一半，限制在 2048–8192 MB 并按 256 MB 对齐 */
  const recommendedMem = useMemo(() => {
    const total = system?.totalMemoryMB ?? 8192
    return Math.min(8192, Math.max(2048, Math.round((total * 0.5) / 256) * 256))
  }, [system])

  const activeVersion = versions.find((v) => v.id === config.selectedVersion)

  async function pickJavaFile() {
    const p = await window.api.dialog.pickJava()
    if (!p) return
    await saveConfig({
      javaPath: p,
      javaIgnoredPaths: (config.javaIgnoredPaths || []).filter(
        (saved) => saved.toLowerCase() !== p.toLowerCase(),
      ),
    })
    await refreshJava(p)
    toast('Java 路径已更新', 'success')
  }

  /** 仅从列表移除 Java，不删除磁盘上的运行时文件 */
  async function removeJavaFromList(javaPath: string) {
    const removed = javas.find((j) => j.path === javaPath)
    if (!removed) return
    await saveConfig({
      javaPath: config.javaPath.toLowerCase() === javaPath.toLowerCase() ? '' : config.javaPath,
      javaDeepPaths: (config.javaDeepPaths || []).filter(
        (saved) => saved.toLowerCase() !== javaPath.toLowerCase(),
      ),
      javaIgnoredPaths: [
        ...(config.javaIgnoredPaths || []).filter(
          (saved) => saved.toLowerCase() !== javaPath.toLowerCase(),
        ),
        javaPath,
      ],
    })
    await refreshJava()
    toast(`已从列表移除 Java ${removed.major}`, 'success')
  }

  /** 下载并安装当前版本需要的 Java */
  async function downloadJava() {
    setJavaDownloading(true)
    try {
      const res = await window.api.java.download(requiredJava)
      toast(res.message, res.ok ? 'success' : 'error')
      if (res.ok) {
        if (res.path) {
          await saveConfig({
            javaPath: res.path,
            javaIgnoredPaths: (config.javaIgnoredPaths || []).filter(
              (saved) => saved.toLowerCase() !== res.path!.toLowerCase(),
            ),
          })
        }
        await refreshJava()
      }
    } catch (err) {
      toast(`Java 下载失败：${(err as Error).message}`, 'error')
    } finally {
      setJavaDownloading(false)
    }
  }

  /** 测速后自动选择更快的下载源 */
  async function testDownloadSource() {
    setSourceTesting(true)
    try {
      const res = await window.api.system.testSource()
      const text = (ms: number) => (ms >= 999999 ? '超时' : `${ms} ms`)
      await saveConfig({ downloadSource: res.source })
      toast(
        `已选用${res.source === 'bmclapi' ? ' BMCLAPI 镜像' : ' Mojang 官方源'}（官方源 ${text(
          res.officialMs,
        )} / 镜像 ${text(res.bmclapiMs)}）`,
        'success',
      )
    } catch (err) {
      toast(`测速失败：${(err as Error).message}`, 'error')
    } finally {
      setSourceTesting(false)
    }
  }

  /** 校验 CurseForge API Key，通过后写入配置 */
  async function verifyCfKey() {
    const key = cfKeyDraft.trim()
    if (!key) {
      setCfKeyStatus({ ok: false, message: '请先粘贴 CurseForge API Key' })
      return
    }
    setCfKeyChecking(true)
    setCfKeyStatus(null)
    try {
      const res = await window.api.resources.verifyKey(key)
      setCfKeyStatus(res)
      if (res.ok) {
        await saveConfig({ curseforgeApiKey: key })
        toast('CurseForge API Key 已保存', 'success')
      }
    } catch (err) {
      setCfKeyStatus({ ok: false, message: `校验失败：${(err as Error).message}` })
    } finally {
      setCfKeyChecking(false)
    }
  }

  async function clearCfKey() {
    setCfKeyDraft('')
    setCfKeyStatus({ ok: true, message: '已清除 API Key，CurseForge 将尝试使用公共镜像' })
    await saveConfig({ curseforgeApiKey: '' })
  }

  /** 立即执行一次内存优化 */
  async function optimizeMemoryNow() {
    setMemOptimizing(true)
    setMemResult('')
    try {
      const res = await window.api.system.optimizeMemory()
      setMemResult(res.message)
      toast(res.message, res.ok ? 'success' : 'error')
    } catch (err) {
      const msg = `内存优化失败：${(err as Error).message}`
      setMemResult(msg)
      toast(msg, 'error')
    } finally {
      setMemOptimizing(false)
    }
  }

  /** 刷新更新状态：待安装版本与可回滚版本 */
  async function refreshUpdateStatus() {
    try {
      setUpdateStatus(await window.api.launcher.updateStatus())
    } catch {
      setUpdateStatus(null)
    }
  }

  async function checkUpdate() {
    setUpdateChecking(true)
    setUpdateMessage('')
    setUpdateInfo(null)
    try {
      const res = await window.api.launcher.checkUpdate()
      setUpdateMessage(res.message)
      if (res.update) setUpdateInfo(res.update)
      toast(res.message, res.ok ? 'info' : 'error')
    } catch (err) {
      const msg = `检查更新失败：${(err as Error).message}`
      setUpdateMessage(msg)
      toast(msg, 'error')
    } finally {
      setUpdateChecking(false)
      void refreshUpdateStatus()
    }
  }

  /** 下载更新包：只下载并校验，退出启动器时自动安装 */
  async function downloadUpdate() {
    if (!updateInfo) return
    if (!updateInfo.assetUrl) {
      toast('该版本没有可自动安装的安装包，已打开发布页，请手动下载', 'info')
      window.api.system.openExternal(updateInfo.htmlUrl)
      return
    }
    setUpdateInstalling(true)
    setProgress({ stage: 'update', message: '准备下载启动器更新…', current: 0, total: 0 })
    try {
      const res = await window.api.launcher.downloadUpdate({
        assetUrl: updateInfo.assetUrl,
        assetName: updateInfo.assetName,
        sha256: updateInfo.sha256,
        version: updateInfo.version,
        notes: updateInfo.notes,
      })
      if (res.ok) {
        setProgress({ stage: 'update', message: res.message, current: 1, total: 1 })
        setUpdateMessage(res.message)
        toast(res.message, 'success')
      } else if (res.message.includes('取消')) {
        toast('已取消更新', 'info')
        setProgress({ stage: 'cancelled', message: '已取消更新', current: 1, total: 1 })
      } else {
        toast(res.message, 'error')
        setUpdateMessage(res.message)
        setProgress(null)
      }
    } catch (err) {
      toast(`更新下载失败：${(err as Error).message}`, 'error')
      setProgress(null)
    } finally {
      setUpdateInstalling(false)
      void refreshUpdateStatus()
    }
  }

  /** 立即用已下载的更新替换当前版本并重启 */
  async function applyUpdateNow() {
    const pending = updateStatus?.pending
    if (!pending) return
    if (!window.confirm(`将用 ${pending.version || '已下载的新版本'} 替换当前启动器并重启，是否继续？`)) return
    setUpdateInstalling(true)
    try {
      const res = await window.api.launcher.applyUpdate()
      toast(res.message, res.ok ? 'success' : 'error')
      await refreshUpdateStatus()
    } catch (err) {
      toast(`安装失败：${(err as Error).message}`, 'error')
    } finally {
      setUpdateInstalling(false)
    }
  }

  /** 回滚到上次更新前的版本 */
  async function rollbackUpdate() {
    if (!updateStatus?.backup) return
    if (!window.confirm(`回滚到 ${updateStatus.backup.version} 并重启启动器？`)) return
    setUpdateInstalling(true)
    try {
      const res = await window.api.launcher.rollbackUpdate()
      toast(res.message, res.ok ? 'success' : 'error')
      await refreshUpdateStatus()
    } catch (err) {
      toast(`回滚失败：${(err as Error).message}`, 'error')
    } finally {
      setUpdateInstalling(false)
    }
  }

  /** 跳过当前提示的版本，不再主动提醒 */
  async function skipUpdateVersion() {
    if (!updateInfo) return
    try {
      await window.api.launcher.skipVersion(updateInfo.version)
      setUpdateInfo({ ...updateInfo, skipped: true })
      toast(`已跳过 ${updateInfo.version}，之后可在同一位置取消`, 'info')
      await refreshUpdateStatus()
    } catch (err) {
      toast(`跳过版本失败：${(err as Error).message}`, 'error')
    }
  }

  async function unskipUpdateVersion() {
    try {
      await window.api.launcher.skipVersion('')
      if (updateInfo) setUpdateInfo({ ...updateInfo, skipped: false })
      toast('已取消跳过，后续检查会重新提示', 'success')
    } catch (err) {
      toast(`取消跳过失败：${(err as Error).message}`, 'error')
    }
  }

  async function pickGameDir() {
    const p = await window.api.dialog.pickDir()
    if (!p) return
    setDirDraft(p)
    await saveConfig({ gameDir: p })
    await refreshVersions()
    toast('游戏目录已切换', 'success')
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">设置</div>
          <div className="page-subtitle">所有更改会自动保存</div>
        </div>
      </div>

      <div className="settings-grid">
        <div className="settings-stack">
          <Section title="外观设置" icon="sparkles">
            <Field label="主题模式">
              <div className="row" style={{ gap: 6 }}>
                {THEME_MODES.map((m) => (
                  <button
                    key={m.key}
                    className={`btn sm${config.themeMode === m.key ? ' primary' : ''}`}
                    onClick={() => saveConfig({ themeMode: m.key })}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="主题色">
              <div className="color-swatches">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    className={`swatch${config.themeColor === c ? ' active' : ''}`}
                    style={{ background: c }}
                    onClick={() => saveConfig({ themeColor: c })}
                    title={c}
                  />
                ))}
              </div>
              <input
                className="color-input"
                type="color"
                value={config.themeColor}
                title="自定义主题色"
                onChange={(e) => saveConfig({ themeColor: e.target.value })}
              />
              <button className="btn sm" onClick={() => saveConfig({ themeColor: '#0a84ff' })}>
                默认
              </button>
            </Field>
            <Field label="背景图片">
              <div
                className={`bg-preview${bgPreview ? '' : ' empty'}`}
                style={bgPreview ? { backgroundImage: `url("${bgPreview}")` } : undefined}
              >
                {!bgPreview && '未选择'}
              </div>
              <button className="btn sm" onClick={pickBackground}>
                选择图片
              </button>
              {config.backgroundImage && (
                <button className="btn sm" onClick={clearBackground}>
                  清除
                </button>
              )}
            </Field>
            {config.backgroundImage && (
              <>
                <Field label="背景不透明度">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={config.backgroundOpacity}
                    onChange={(e) => saveConfig({ backgroundOpacity: Number(e.target.value) })}
                  />
                  <span className="field-desc" style={{ width: 42, textAlign: 'right' }}>
                    {config.backgroundOpacity}%
                  </span>
                </Field>
                <Field label="背景模糊">
                  <input
                    type="range"
                    min={0}
                    max={30}
                    step={1}
                    value={config.backgroundBlur}
                    onChange={(e) => saveConfig({ backgroundBlur: Number(e.target.value) })}
                  />
                  <span className="field-desc" style={{ width: 42, textAlign: 'right' }}>
                    {config.backgroundBlur}px
                  </span>
                </Field>
              </>
            )}
            <Field label="界面动效">
              <Switch on={config.animations} onChange={(v) => saveConfig({ animations: v })} />
            </Field>
            <div className="field-desc">修改后立即生效。</div>
          </Section>

          <Section title="游戏设置" icon="cube">
            <Field label="启动版本">
              <select
                className="input"
                value={config.selectedVersion}
                onChange={(e) => saveConfig({ selectedVersion: e.target.value })}
              >
                {versions.length === 0 && <option value="">暂无版本</option>}
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.id}
                    {v.coreVersion && v.coreVersion !== v.id ? `（${v.coreVersion}）` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="游戏目录">
              <input
                className="input"
                value={dirDraft}
                placeholder="留空使用启动器目录下的 .minecraft"
                onChange={(e) => setDirDraft(e.target.value)}
                onBlur={() => saveConfig({ gameDir: dirDraft.trim() })}
              />
              <button className="btn icon" title="选择目录" onClick={pickGameDir}>
                <Icon name="folder" size={15} />
              </button>
            </Field>
            <Field label="窗口大小">
              <input
                className="input"
                style={{ width: 78 }}
                value={widthDraft}
                onChange={(e) => setWidthDraft(e.target.value.replace(/\D/g, ''))}
                onBlur={() => saveConfig({ gameWidth: Math.max(320, parseInt(widthDraft, 10) || 854) })}
              />
              <span className="muted">×</span>
              <input
                className="input"
                style={{ width: 78 }}
                value={heightDraft}
                onChange={(e) => setHeightDraft(e.target.value.replace(/\D/g, ''))}
                onBlur={() => saveConfig({ gameHeight: Math.max(240, parseInt(heightDraft, 10) || 480) })}
              />
            </Field>
            <Field label="全屏启动">
              <Switch on={config.fullscreen} onChange={(v) => saveConfig({ fullscreen: v })} />
            </Field>
            <Field label="启动后保留窗口">
              <Switch on={config.keepLauncherOpen} onChange={(v) => saveConfig({ keepLauncherOpen: v })} />
            </Field>
            <Field label="版本隔离">
              <Switch
                on={config.versionIsolation}
                onChange={(v) => saveConfig({ versionIsolation: v })}
              />
            </Field>
            <div className="field-desc" style={{ paddingBottom: 6 }}>
              开启后每个版本使用独立的游戏目录：模组、存档、配置分别存放于
              <code> versions/版本名/ </code>
              下，互不影响；关闭则共用同一套 .minecraft 数据。
            </div>
            <div className="field-desc">
              以上为全局设置。需要为某个版本单独指定内存、Java、窗口大小、游戏目录时，在「版本管理」
              中点击该版本的设置按钮，未填写的项继续沿用这里的全局设置。
            </div>
          </Section>

          <Section title="系统集成" icon="power">
            <Field label="关闭到托盘">
              <Switch on={config.closeToTray} onChange={(v) => saveConfig({ closeToTray: v })} />
            </Field>
            <div className="field-desc">
              开启后点击关闭按钮只会隐藏窗口，启动器继续在托盘运行，可从托盘菜单重新打开、启动游戏、查看下载任务或退出。
            </div>
            <Field label="系统通知">
              <Switch
                on={config.showNotifications}
                onChange={(v) => saveConfig({ showNotifications: v })}
              />
            </Field>
            <div className="field-desc">
              下载完成、发现启动器新版本时在系统通知中心提示；关闭后只保留启动器内的提示。
            </div>
            <Field label="覆盖层实验">
              <Switch
                on={config.overlayEnabled}
                onChange={(v) => saveConfig({ overlayEnabled: v })}
              />
            </Field>
            <div className="field-desc">
              把提示浮层统一挂到窗口最上层，避免被页面内容遮挡；如遇弹窗层级异常可关闭。
            </div>
          </Section>

          <Section title="下载设置" icon="download">
            <Field label="下载源">
              <select
                className="input"
                value={config.downloadSource}
                onChange={(e) => saveConfig({ downloadSource: e.target.value as 'official' | 'bmclapi' })}
              >
                <option value="bmclapi">BMCLAPI 镜像（国内推荐）</option>
                <option value="official">Mojang 官方源</option>
              </select>
            </Field>
            <div className="field-desc">
              镜像源速度更快，适合国内网络环境；若镜像不可用可切换为官方源。
            </div>
            <Field label="下载源测速">
              <button
                className="btn sm"
                disabled={sourceTesting}
                onClick={() => void testDownloadSource()}
              >
                <Icon name="refresh" size={13} className={sourceTesting ? 'spin' : undefined} />
                {sourceTesting ? '测速中…' : '测速并选择最快'}
              </button>
            </Field>
            <Field label="下载并发上限">
              <select
                className="input"
                value={config.downloadConcurrency}
                onChange={(e) => saveConfig({ downloadConcurrency: Number(e.target.value) })}
              >
                {[1, 2, 3, 4, 6, 8].map((n) => (
                  <option key={n} value={n}>
                    {n} 个任务同时下载
                  </option>
                ))}
              </select>
            </Field>
            <div className="field-desc">
              超出上限的下载会进入队列等待，任务中心显示「排队中」，可随时取消排队任务；用于避免多个大文件互相抢占带宽。
            </div>
            <Field label="网络代理">
              <select
                className="input"
                value={config.proxyMode}
                onChange={(e) => saveConfig({ proxyMode: e.target.value as 'system' | 'custom' | 'off' })}
              >
                <option value="system">跟随系统代理（推荐）</option>
                <option value="custom">自定义代理</option>
                <option value="off">不使用代理（直连）</option>
              </select>
              {config.proxyMode === 'custom' && (
                <>
                  <input
                    className="input"
                    value={proxyDraft}
                    placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:7891"
                    onChange={(e) => setProxyDraft(e.target.value)}
                    onBlur={() => saveConfig({ proxyUrl: proxyDraft.trim() })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveConfig({ proxyUrl: proxyDraft.trim() })
                    }}
                  />
                  <button
                    className="btn sm"
                    onClick={() => void saveConfig({ proxyUrl: proxyDraft.trim() })}
                  >
                    保存
                  </button>
                </>
              )}
            </Field>
            <div className="field-desc">
              代理同时作用于版本下载、模组下载、资源搜索与启动器更新，修改后立即生效。
            </div>
            <Field label="CurseForge API Key">
              <input
                className="input"
                type="password"
                value={cfKeyDraft}
                placeholder="粘贴 CurseForge API Key"
                onChange={(e) => {
                  setCfKeyDraft(e.target.value)
                  setCfKeyStatus(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void verifyCfKey()
                }}
              />
              <button className="btn sm primary" disabled={cfKeyChecking} onClick={verifyCfKey}>
                {cfKeyChecking ? (
                  <Icon name="refresh" size={13} className="spin" />
                ) : (
                  <Icon name="check" size={13} />
                )}
                验证并保存
              </button>
              <button
                className="btn sm"
                title="清除已保存的 API Key"
                disabled={cfKeyChecking}
                onClick={clearCfKey}
              >
                清除
              </button>
            </Field>
            {cfKeyStatus && (
              <div
                className="field-desc"
                style={{ color: cfKeyStatus.ok ? '#1a7f37' : 'var(--red)' }}
              >
                {cfKeyStatus.message}
              </div>
            )}
            <div className="field-desc">
              未填写时会尝试公共镜像；若提示 403，请免费申请 Key 后粘贴到上方并验证。
            </div>
            <button
              className="btn sm"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => window.api.system.openExternal('https://console.curseforge.com/#/api-keys')}
            >
              <Icon name="info" size={13} />
              申请 CurseForge API Key
            </button>
          </Section>

          <Section title="模组" icon="puzzle">
            <Field label="进入模组页时自动检测更新">
              <Switch
                on={config.autoCheckModUpdates}
                onChange={(v) => saveConfig({ autoCheckModUpdates: v })}
              />
            </Field>
            <div className="field-desc">
              开启后，进入「模组管理」会自动联网检测可更新的模组；同一实例 10 分钟内且 Mod
              文件未变化时直接复用上次结果，点击「检测更新」可强制刷新。关闭后只能手动检测。
            </div>
          </Section>

          <Section title="Mod 更新策略" icon="shield" hint={policies.length ? `${policies.length} 条` : ''}>
            <div className="field-desc">
              被「忽略此版本」或「锁定」的模组不会出现在模组页的可更新列表中。这里可以集中查看记录并解除。
            </div>
            {policies.length === 0 ? (
              <div className="field-desc">当前没有生效的更新策略，全部模组都会参与更新检测。</div>
            ) : (
              <div style={{ display: 'grid', gap: 6, width: '100%' }}>
                {policies.map((policy) => (
                  <div key={policy.key} className="row" style={{ gap: 8 }}>
                    <span className={`tag${policy.mode === 'lock' ? ' primary' : ''}`}>
                      {policy.mode === 'lock' ? '锁定' : '忽略'}
                    </span>
                    <span
                      className="grow"
                      title={policy.fileName}
                      style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {policy.fileName}
                    </span>
                    {policy.versionNumber && (
                      <span className="muted" style={{ fontSize: 11 }}>
                        {policy.versionNumber}
                      </span>
                    )}
                    <button className="btn sm" onClick={() => void clearPolicy(policy.key)}>
                      解除
                    </button>
                  </div>
                ))}
                <button
                  className="btn sm danger"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => void clearAllPolicies()}
                >
                  全部解除
                </button>
              </div>
            )}
          </Section>
        </div>

        <div className="settings-stack">
          <Section title="Java 与性能" icon="memory" hint={activeVersion ? TYPE_LABEL[activeVersion.type] : ''}>
            <Field label="自动分配内存">
              <Switch on={config.autoMemory} onChange={(v) => saveConfig({ autoMemory: v })} />
            </Field>
            <Field label="内存上限">
              <input
                type="range"
                className="range"
                min={512}
                max={maxMem}
                step={256}
                value={Math.min(config.memoryMB, maxMem)}
                disabled={config.autoMemory}
                onChange={(e) => saveConfig({ memoryMB: parseInt(e.target.value, 10), autoMemory: false })}
              />
              <span className="mono" style={{ width: 78, textAlign: 'right' }}>
                {config.memoryMB} MB
              </span>
            </Field>
            <Field label="内存推荐">
              <button
                className="btn sm"
                disabled={config.memoryMB === recommendedMem}
                onClick={() => saveConfig({ memoryMB: recommendedMem, autoMemory: false })}
                title="按物理内存的一半分配，过高的内存反而会增加 GC 停顿"
              >
                <Icon name="memory" size={13} />
                使用推荐 {recommendedMem} MB
              </button>
              <span className="field-desc" style={{ maxWidth: 320, marginTop: 0 }}>
                物理内存 {Math.round((system?.totalMemoryMB ?? 0) / 1024)} GB，当前可用{' '}
                {((system?.freeMemoryMB ?? 0) / 1024).toFixed(1)} GB；大型整合包建议 6144–8192 MB。
              </span>
            </Field>
            <Field label="启动游戏时进行内存优化">
              <Switch
                on={config.autoMemoryOptimize}
                onChange={(v) => saveConfig({ autoMemoryOptimize: v })}
              />
            </Field>
            <div className="field-desc">
              开启后，每次启动游戏前都会自动整理后台进程内存并回收启动器内存，再启动游戏。
            </div>
            <Field label="内存优化">
              <button className="btn sm" disabled={memOptimizing} onClick={optimizeMemoryNow}>
                {memOptimizing ? (
                  <Icon name="refresh" size={13} className="spin" />
                ) : (
                  <Icon name="memory" size={13} />
                )}
                立即优化内存
              </button>
              {memResult && (
                <span className="field-desc" style={{ maxWidth: 300 }}>
                  {memResult}
                </span>
              )}
            </Field>
            <div className="field-desc">
              压缩后台进程占用的物理内存，缓解游戏启动时的内存压力；不会影响正在运行的 Java
              游戏进程。
            </div>
            <Field label="Java 路径">
              <select
                className="input"
                value={config.javaPath}
                onChange={(e) => saveConfig({ javaPath: e.target.value })}
              >
                <option value="">自动选择（按版本匹配）</option>
                {config.javaPath && !javas.some((j) => j.path === config.javaPath) && (
                  <option value={config.javaPath}>已保存的 Java · {config.javaPath}</option>
                )}
                {javas.map((j) => (
                  <option key={j.path} value={j.path}>
                    Java {j.major} · {j.vendor} · {javaDirName(j.path)}
                  </option>
                ))}
              </select>
              <button className="btn icon" title="浏览 Java" onClick={pickJavaFile}>
                <Icon name="folder" size={15} />
              </button>
              <button
                className="btn icon"
                title="重新检测"
                disabled={javaScanning}
                onClick={() => refreshJava()}
              >
                <Icon name="refresh" size={15} className={javaScanning ? 'spin' : undefined} />
              </button>
              <button
                className="btn sm"
                title="扫描所有磁盘，查找便携版 / 绿色版 JDK；扫描结果会被记住，下次启动无需再扫描"
                disabled={javaScanning}
                onClick={() => refreshJava(undefined, true)}
              >
                <Icon name="search" size={13} className={javaScanning ? 'spin' : undefined} />
                深度扫描
              </button>
            </Field>

            {javas.length > 0 && (
              <div className="java-list">
                {javas.map((j) => (
                  <div
                    key={j.path}
                    className={`java-item${config.javaPath === j.path ? ' active' : ''}`}
                    title={j.path}
                    onClick={() => saveConfig({ javaPath: j.path })}
                  >
                    <span className="tag primary">Java {j.major}</span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {j.vendor} · {j.version}
                      </div>
                      <div
                        className="mono muted"
                        style={{ fontSize: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >
                        {j.path}
                      </div>
                    </div>
                    {config.javaPath === j.path && <Icon name="check" size={14} />}
                    <button
                      className="btn sm icon ghost"
                      title="从列表移除（不删除磁盘文件）"
                      disabled={javaScanning}
                      onClick={(e) => {
                        e.stopPropagation()
                        void removeJavaFromList(j.path)
                      }}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="field-desc" style={{ paddingBottom: 6 }}>
              {javaScanning
                ? '正在扫描系统中的 Java…（深度扫描会遍历所有磁盘，耗时较长）'
                : javas.length === 0
                  ? '未检测到 Java，请手动指定 java.exe 路径，或点击「深度扫描」查找便携版 JDK。'
                  : `已检测到 ${javas.length} 个 Java 运行时，最高 Java ${javas[0].major}。点击列表中的项目即可指定使用；删除按钮只从列表移除，不删除磁盘文件，手动浏览可重新添加。`}
            </div>
            <Field label="一键安装 Java">
              <button className="btn sm" disabled={javaDownloading} onClick={() => void downloadJava()}>
                <Icon
                  name={javaDownloading ? 'refresh' : 'java'}
                  size={13}
                  className={javaDownloading ? 'spin' : undefined}
                />
                {javaDownloading ? '正在下载…' : `下载 Java ${requiredJava}`}
              </button>
              <span className="field-desc" style={{ maxWidth: 320, marginTop: 0 }}>
                {activeVersion
                  ? `「${activeVersion.id}」需要 Java ${requiredJava}，缺失时可自动下载到启动器目录的 java 文件夹。`
                  : `下载 Temurin JDK 到启动器目录的 java 文件夹，安装后自动设为默认 Java。`}
              </span>
            </Field>
            <Field label="JVM 参数">
              <div style={{ display: 'grid', gap: 6, width: '100%' }}>
                <div className="row" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 11 }}>
                    模板
                  </span>
                  {JVM_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.key}
                      className={`btn sm${jvmDraft.trim() === tpl.args ? ' primary' : ''}`}
                      title={tpl.hint}
                      onClick={() => {
                        setJvmDraft(tpl.args)
                        void saveConfig({ jvmArgs: tpl.args })
                      }}
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
                <textarea
                  className="input"
                  style={{ height: 60, padding: '8px 11px', resize: 'vertical', lineHeight: 1.6 }}
                  value={jvmDraft}
                  placeholder="-XX:+UseG1GC 等，用空格分隔"
                  onChange={(e) => setJvmDraft(e.target.value)}
                  onBlur={() => saveConfig({ jvmArgs: jvmDraft.trim() })}
                />
              </div>
            </Field>
          </Section>

          <ShareCloudSection />

          <Section title="启动器信息与更新" icon="refresh">
            <Field label="更新通道">
              <select
                className="input"
                value={config.updateChannel}
                onChange={(e) => saveConfig({ updateChannel: e.target.value as 'stable' | 'beta' })}
              >
                <option value="stable">稳定版（只接收正式发布）</option>
                <option value="beta">测试版（包含预发布）</option>
              </select>
            </Field>
            <Field label="检查频率">
              <select
                className="input"
                value={config.updateCheckInterval}
                onChange={(e) => saveConfig({ updateCheckInterval: Number(e.target.value) })}
              >
                <option value={0}>仅启动时检查</option>
                <option value={12}>每 12 小时</option>
                <option value={24}>每天</option>
                <option value={72}>每 3 天</option>
              </select>
            </Field>
            <Field label="后台预下载">
              <Switch
                on={config.autoDownloadUpdates}
                onChange={(v) => saveConfig({ autoDownloadUpdates: v })}
              />
              <span className="field-desc">发现新版本后自动下载，退出启动器后自动替换并启动新版本</span>
            </Field>
            <Field label="检查更新">
              <button
                className="btn sm primary"
                disabled={updateChecking || updateInstalling}
                onClick={checkUpdate}
              >
                <Icon name="refresh" size={13} className={updateChecking ? 'spin' : undefined} />
                {updateChecking ? '检查中' : '检查更新'}
              </button>
              {updateInfo && updateInfo.assetUrl && (
                <button className="btn sm" disabled={updateInstalling} onClick={downloadUpdate}>
                  <Icon name="download" size={13} />
                  下载 {updateInfo.version}
                </button>
              )}
              {updateInfo && !updateInfo.assetUrl && (
                <button
                  className="btn sm"
                  onClick={() => window.api.system.openExternal(updateInfo.htmlUrl)}
                >
                  <Icon name="download" size={13} />
                  打开发布页手动下载
                </button>
              )}
              {updateInfo &&
                (updateInfo.skipped ? (
                  <button className="btn sm" onClick={() => void unskipUpdateVersion()}>
                    取消跳过此版本
                  </button>
                ) : (
                  <button className="btn sm" onClick={() => void skipUpdateVersion()}>
                    跳过此版本
                  </button>
                ))}
            </Field>
            {updateMessage && <div className="field-desc">{updateMessage}</div>}
            {updateInfo && (
              <div className="field-desc">
                新版本 {updateInfo.version}
                {updateInfo.prerelease ? ' · 测试通道' : ''}
                {updateInfo.releaseCount && updateInfo.releaseCount > 1
                  ? ` · 已汇总 ${updateInfo.releaseCount} 个版本的更新说明`
                  : ''}
                {updateInfo.skipped ? ' · 你已跳过此版本' : ''}
              </div>
            )}
            {updateInfo && updateInfo.notes && (
              <pre
                className="mono muted"
                style={{
                  maxHeight: 160,
                  overflow: 'auto',
                  fontSize: 11,
                  whiteSpace: 'pre-wrap',
                  margin: 0,
                }}
              >
                {updateInfo.notes.slice(0, 2000)}
              </pre>
            )}
            {updateStatus?.pending && (
              <Field label="待安装更新">
                <span className="field-desc" style={{ margin: 0 }}>
                  {updateStatus.pending.version || '已下载'} ·{' '}
                  {(updateStatus.pending.size / 1024 / 1024).toFixed(1)} MB
                </span>
                <button
                  className="btn sm primary"
                  disabled={updateInstalling}
                  onClick={() => void applyUpdateNow()}
                >
                  <Icon name="refresh" size={13} />
                  立即安装并重启
                </button>
              </Field>
            )}
            {updateStatus?.backup && (
              <Field label="版本回滚">
                <span className="field-desc" style={{ margin: 0 }}>
                  上一版本 {updateStatus.backup.version} 已保留
                </span>
                <button
                  className="btn sm"
                  disabled={updateInstalling}
                  onClick={() => void rollbackUpdate()}
                >
                  回滚到 {updateStatus.backup.version}
                </button>
              </Field>
            )}
            {updateStatus?.lastError && (
              <Field label="上次更新失败">
                <span className="field-desc" style={{ margin: 0, color: 'var(--red)' }}>
                  {updateStatus.lastError}
                </span>
                <button
                  className="btn sm"
                  onClick={() =>
                    window.api.system.openExternal(
                      `https://github.com/${LAUNCHER_UPDATE_REPO}/releases`,
                    )
                  }
                >
                  <Icon name="download" size={13} />
                  打开发布页手动下载
                </button>
              </Field>
            )}
            <Field label="GitHub 加速前缀">
              <input
                className="input"
                value={mirrorDraft}
                placeholder="https://gh-proxy.com/"
                onChange={(e) => setMirrorDraft(e.target.value)}
                onBlur={() => {
                  if (mirrorDraft.trim() !== config.updateMirror) {
                    void saveConfig({ updateMirror: mirrorDraft.trim() })
                  }
                }}
              />
            </Field>
            <div className="field-desc">
              留空使用内置镜像；直连 GitHub 失败或更新包下载缓慢时可换用其他加速地址，需以 / 结尾。
            </div>
            <Field label="更新目录">
              <button className="btn sm" onClick={() => window.api.launcher.openUpdateDir()}>
                <Icon name="folder" size={13} />
                打开
              </button>
            </Field>
            {updateStatus?.updateDir && (
              <div className="field-desc mono" style={{ wordBreak: 'break-all' }}>
                {updateStatus.updateDir}
              </div>
            )}
            <div className="settings-about-grid">
              <div className="settings-about-item">
                <span>启动器版本</span>
                <b>HyperZoLauncher {system?.appVersion || updateStatus?.current || '1.5.0'}</b>
              </div>
              <div className="settings-about-item">
                <span>运行环境</span>
                <b>{system ? `${system.os} · ${system.arch}` : '—'}</b>
              </div>
              <div className="settings-about-item">
                <span>当前游戏版本</span>
                <b title={activeVersion ? `${activeVersion.id} · ${LOADER_LABEL[activeVersion.loader]}` : '未选择'}>
                  {activeVersion
                    ? `${activeVersion.id} · ${LOADER_LABEL[activeVersion.loader]}`
                    : '未选择'}
                </b>
              </div>
              <div className="settings-about-item">
                <span>日志目录</span>
                <button className="btn sm" onClick={() => window.api.log.openFolder()}>
                  <Icon name="folder" size={13} />
                  打开
                </button>
              </div>
            </div>
          </Section>
        </div>
      </div>
    </div>
  )
}
