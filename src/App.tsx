import { useEffect, useState } from 'react'
import { TitleBar } from './components/TitleBar'
import { Sidebar } from './components/Sidebar'
import { Toasts } from './components/Toasts'
import { Icon } from './components/icons'
import { Home } from './pages/Home'
import { Account } from './pages/Account'
import { Versions } from './pages/Versions'
import { Mods } from './pages/Mods'
import { Resources } from './pages/Resources'
import { Saves } from './pages/Saves'
import { Multiplayer } from './pages/Multiplayer'
import { Settings } from './pages/Settings'
import { Logs } from './pages/Logs'
import { useStore } from './store/useStore'
import { downloadDetail, downloadPercent, formatBytes } from './utils/format'
import type { DownloadProgress } from './shared/types'

/** 全局下载进度浮窗：切换页面或关闭下载弹窗后仍能看到实时进度 */
function DownloadFloat({ p }: { p: DownloadProgress }) {
  const pct = downloadPercent(p)
  const done = p.stage === 'finish' || p.stage === 'cancelled'
  const failed = p.stage === 'error'
  const running = !done && !failed
  return (
    <div className={`download-float${done ? ' done' : ''}${failed ? ' failed' : ''}`}>
      <div className="row" style={{ gap: 8, marginBottom: 7 }}>
        <Icon name={done ? 'check' : failed ? 'alert' : 'download'} size={14} />
        <span className="grow" style={{ fontSize: 12.5 }}>
          {p.message || (done ? '下载完成' : '正在下载…')}
        </span>
        {running && (
          <>
            <b style={{ fontSize: 12 }}>{p.total > 0 || p.bytesTotal ? `${pct}%` : '…'}</b>
            <button
              className="btn sm"
              title="取消当前下载"
              onClick={() => window.api.download.cancel()}
            >
              取消
            </button>
          </>
        )}
      </div>
      <div className="progress">
        <div
          className={`progress-fill${p.total > 0 || p.bytesTotal ? '' : ' indeterminate'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {running && (
        <div className="row" style={{ marginTop: 6, fontSize: 11, color: 'var(--text-3)' }}>
          <span
            className="grow"
            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {p.file || ''}
          </span>
          <span>
            {p.speed ? `${formatBytes(p.speed)}/s · ` : ''}
            {downloadDetail(p)}
          </span>
        </div>
      )}
    </div>
  )
}

export default function App() {
  const page = useStore((s) => s.page)
  const config = useStore((s) => s.config)
  const init = useStore((s) => s.init)
  const progress = useStore((s) => s.progress)
  const [bgUrl, setBgUrl] = useState('')

  useEffect(() => {
    init()
  }, [init])

  // 主题模式 / 主题色 / 动效 / 背景标记
  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark =
        config.themeMode === 'dark' || (config.themeMode === 'system' && media.matches)
      root.style.setProperty('--primary', config.themeColor)
      root.setAttribute('data-theme', dark ? 'dark' : 'light')
      root.setAttribute('data-animations', config.animations ? 'on' : 'off')
      root.setAttribute('data-bg', config.backgroundImage ? 'true' : 'false')
    }
    apply()
    if (config.themeMode === 'system') {
      media.addEventListener('change', apply)
      return () => media.removeEventListener('change', apply)
    }
  }, [config.themeColor, config.themeMode, config.animations, config.backgroundImage])

  // 读取背景图片数据，供渲染层直接显示
  useEffect(() => {
    let cancelled = false
    if (!config.backgroundImage || !window.api) {
      setBgUrl('')
      return
    }
    window.api.appearance
      .getBackground()
      .then((url) => {
        if (!cancelled) setBgUrl(url || '')
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [config.backgroundImage])

  useEffect(() => {
    if (!window.api) return
    const offLog = window.api.onLog((line) => useStore.getState().appendLog(line))
    const offProgress = window.api.onProgress((p) => useStore.getState().setProgress(p))
    const offLaunch = window.api.game.onLaunchProgress((p) =>
      useStore.getState().setLaunchProgress(p),
    )
    const offExit = window.api.onGameExit((code) => {
      useStore.setState({ gameRunning: false })
      const ok = code === 0
      useStore.getState().toast(ok ? '游戏已正常退出' : `游戏已退出（代码 ${code}）`, ok ? 'info' : 'error')
    })
    const offUpdate = window.api.launcher.onUpdateAvailable((u) => {
      useStore
        .getState()
        .toast(`发现启动器新版本 ${u.version}，可在「设置 → 启动器信息与更新」中安装`, 'info')
    })
    // 游戏异常退出后，主进程会自动诊断并推送结论
    const offCrash = window.api.crash.onCrashReport((report) => {
      useStore.getState().setCrash(report)
      const first = report.findings[0]
      useStore
        .getState()
        .toast(`游戏异常退出：${first?.title || '已生成诊断'}，可在「日志」页查看`, 'error')
    })
    return () => {
      offLog()
      offProgress()
      offLaunch()
      offExit()
      offUpdate()
      offCrash()
    }
  }, [])

  return (
    <div className="app">
      {bgUrl && (
        <div
          className="app-bg"
          style={{
            backgroundImage: `url("${bgUrl}")`,
            opacity: Math.min(100, Math.max(0, config.backgroundOpacity)) / 100,
            filter: config.backgroundBlur > 0 ? `blur(${config.backgroundBlur}px)` : undefined,
          }}
        />
      )}
      <TitleBar />
      <div className="layout">
        <Sidebar />
        <main className="content">
          {page === 'home' && <Home />}
          {page === 'account' && <Account />}
          {page === 'versions' && <Versions />}
          {page === 'mods' && <Mods />}
          {page === 'resources' && <Resources />}
          {page === 'saves' && <Saves />}
          {page === 'multiplayer' && <Multiplayer />}
          {page === 'settings' && <Settings />}
          {page === 'logs' && <Logs />}
        </main>
      </div>
      {progress && <DownloadFloat p={progress} />}
      <Toasts />
    </div>
  )
}
