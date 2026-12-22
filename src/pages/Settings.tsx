import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Icon } from '../components/icons'
import { AccountAvatar } from '../components/SkinAvatar'
import { AccountModal } from '../components/AccountModal'
import { useStore } from '../store/useStore'
import { LOADER_LABEL, TYPE_LABEL } from '../utils/format'
import type { LauncherUpdate } from '../shared/types'

const COLORS = ['#0a84ff', '#0078d4', '#7c4dff', '#00a86b', '#ff6b35', '#e91e63', '#0fb5ba', '#5c6bc0']

const THEME_MODES: Array<{ key: 'light' | 'dark' | 'system'; label: string }> = [
  { key: 'light', label: '浅色' },
  { key: 'dark', label: '深色' },
  { key: 'system', label: '跟随系统' },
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

  const [nameDraft, setNameDraft] = useState(config.playerName)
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
  const [accountOpen, setAccountOpen] = useState(false)

  // 启动器更新
  const [repoDraft, setRepoDraft] = useState(config.updateRepo)
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateInstalling, setUpdateInstalling] = useState(false)
  const [updateMessage, setUpdateMessage] = useState('')
  const [updateInfo, setUpdateInfo] = useState<LauncherUpdate | null>(null)

  const accounts = useStore((s) => s.accounts)
  const currentAccountId = useStore((s) => s.currentAccountId)
  const account = accounts.find((a) => a.id === currentAccountId) || null

  useEffect(() => setNameDraft(config.playerName), [config.playerName])
  useEffect(() => setDirDraft(config.gameDir), [config.gameDir])
  useEffect(() => setJvmDraft(config.jvmArgs), [config.jvmArgs])
  useEffect(() => setWidthDraft(String(config.gameWidth)), [config.gameWidth])
  useEffect(() => setHeightDraft(String(config.gameHeight)), [config.gameHeight])
  useEffect(() => setCfKeyDraft(config.curseforgeApiKey), [config.curseforgeApiKey])
  useEffect(() => setRepoDraft(config.updateRepo), [config.updateRepo])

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

  const activeVersion = versions.find((v) => v.id === config.selectedVersion)

  async function pickJavaFile() {
    const p = await window.api.dialog.pickJava()
    if (!p) return
    await saveConfig({ javaPath: p })
    await refreshJava(p)
    toast('Java 路径已更新', 'success')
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

  /** 检查启动器更新 */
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
    }
  }

  /** 下载并安装启动器更新 */
  async function installUpdate() {
    if (!updateInfo) return
    if (!updateInfo.assetUrl) {
      toast('该版本没有可自动安装的安装包，已打开发布页，请手动下载', 'info')
      window.api.system.openExternal(updateInfo.htmlUrl)
      return
    }
    if (
      !window.confirm(
        `将下载并安装 HyperZoLauncher ${updateInfo.version}，安装完成后启动器会自动重启。\n是否继续？`,
      )
    ) {
      return
    }
    setUpdateInstalling(true)
    setProgress({ stage: 'update', message: '准备下载启动器更新…', current: 0, total: 0 })
    try {
      const res = await window.api.launcher.installUpdate(updateInfo.assetUrl, updateInfo.assetName)
      if (res.ok) {
        setProgress({ stage: 'update', message: res.message, current: 1, total: 1 })
        toast(res.message, 'success')
      } else if (res.message.includes('取消')) {
        toast('已取消更新', 'info')
        setProgress({ stage: 'cancelled', message: '已取消更新', current: 1, total: 1 })
      } else {
        toast(res.message, 'error')
        setProgress(null)
      }
    } catch (err) {
      toast(`更新失败：${(err as Error).message}`, 'error')
      setProgress(null)
    } finally {
      setUpdateInstalling(false)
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
          <Section title="账号与外观" icon="user">
            <div className="row" style={{ gap: 14, marginBottom: 10 }}>
              <AccountAvatar
                accountId={account?.id}
                name={account?.name || nameDraft || 'steve'}
                size={54}
                radius={12}
              />
              <div className="grow">
                <div style={{ fontSize: 14, fontWeight: 600 }}>{account?.name || nameDraft || '未命名玩家'}</div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                  {account
                    ? account.type === 'microsoft'
                      ? '微软正版账号 · 已登录'
                      : account.type === 'authlib'
                        ? `外置登录 · ${account.authlibName || '皮肤站'}`
                        : '离线登录模式'
                    : '离线登录模式 · 支持 3-16 位字符'}
                </div>
              </div>
              <button className="btn sm" onClick={() => setAccountOpen(true)}>
                <Icon name="user" size={13} />
                管理账号
              </button>
            </div>
            <Field label="玩家名称">
              <input
                className="input"
                maxLength={16}
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={() => {
                  const v = nameDraft.trim() || 'Steve'
                  setNameDraft(v)
                  saveConfig({ playerName: v })
                }}
                placeholder="请输入玩家名"
              />
            </Field>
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
            <div className="field-desc">
              所有外观选项全部免费开放，无需付费解锁；修改后立即生效。
            </div>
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
                placeholder="留空使用默认 .minecraft"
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
            <Field label="启动时自动优化内存">
              <Switch
                on={config.autoMemoryOptimize}
                onChange={(v) => saveConfig({ autoMemoryOptimize: v })}
              />
            </Field>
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
                title="扫描所有磁盘，查找便携版 / 绿色版 JDK"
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
                  </div>
                ))}
              </div>
            )}

            <div className="field-desc" style={{ paddingBottom: 6 }}>
              {javaScanning
                ? '正在扫描系统中的 Java…（深度扫描会遍历所有磁盘，耗时较长）'
                : javas.length === 0
                  ? '未检测到 Java，请手动指定 java.exe 路径，或点击「深度扫描」查找便携版 JDK。'
                  : `已检测到 ${javas.length} 个 Java 运行时，最高 Java ${javas[0].major}。点击列表中的项目即可指定使用。`}
            </div>
            <Field label="JVM 参数">
              <textarea
                className="input"
                style={{ height: 60, padding: '8px 11px', resize: 'vertical', lineHeight: 1.6 }}
                value={jvmDraft}
                placeholder="-XX:+UseG1GC 等，用空格分隔"
                onChange={(e) => setJvmDraft(e.target.value)}
                onBlur={() => saveConfig({ jvmArgs: jvmDraft.trim() })}
              />
            </Field>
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

          <Section
            title="启动器更新"
            icon="refresh"
            hint={system?.appVersion ? `当前 ${system.appVersion}` : ''}
          >
            <Field label="更新仓库">
              <input
                className="input"
                value={repoDraft}
                placeholder="owner/repo，例如 miku823/HyperZoLancher"
                onChange={(e) => setRepoDraft(e.target.value)}
                onBlur={() => saveConfig({ updateRepo: repoDraft.trim() })}
              />
              <button
                className="btn icon"
                title="打开发布页"
                onClick={() =>
                  window.api.system.openExternal(
                    `https://github.com/${repoDraft.trim() || 'miku823/HyperZoLancher'}/releases`,
                  )
                }
              >
                <Icon name="info" size={15} />
              </button>
            </Field>
            <div className="field-desc">
              通过该仓库的 GitHub Releases 检查新版本；便携版可一键下载并自动替换重启，留空则关闭检查。
            </div>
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
                <button className="btn sm" disabled={updateInstalling} onClick={installUpdate}>
                  <Icon name="download" size={13} />
                  下载并安装 {updateInfo.version}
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
            </Field>
            {updateMessage && <div className="field-desc">{updateMessage}</div>}
            {updateInfo && updateInfo.notes && (
              <pre
                className="mono muted"
                style={{
                  maxHeight: 120,
                  overflow: 'auto',
                  fontSize: 11,
                  whiteSpace: 'pre-wrap',
                  margin: 0,
                }}
              >
                {updateInfo.notes.slice(0, 600)}
              </pre>
            )}
          </Section>

          <Section title="关于" icon="info">
            <div className="field">
              <div className="field-label">启动器版本</div>
              <div className="field-body muted">
                HyperZoLauncher {system?.appVersion || '1.0.3'}
              </div>
            </div>
            <div className="field">
              <div className="field-label">运行环境</div>
              <div className="field-body muted" style={{ fontSize: 11.5 }}>
                {system ? `${system.os} · ${system.arch}` : '—'}
              </div>
            </div>
            <div className="field">
              <div className="field-label">当前版本</div>
              <div className="field-body muted">
                {activeVersion
                  ? `${activeVersion.id} · ${LOADER_LABEL[activeVersion.loader]}`
                  : '未选择'}
              </div>
            </div>
            <div className="field">
              <div className="field-label">日志目录</div>
              <div className="field-body">
                <button className="btn sm" onClick={() => window.api.log.openFolder()}>
                  <Icon name="folder" size={13} />
                  打开
                </button>
              </div>
            </div>
          </Section>
        </div>
      </div>

      {accountOpen && <AccountModal onClose={() => setAccountOpen(false)} />}
    </div>
  )
}
