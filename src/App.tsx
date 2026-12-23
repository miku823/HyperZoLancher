import { useEffect, useState } from 'react'
import { TitleBar } from './components/TitleBar'
import { Sidebar } from './components/Sidebar'
import { Toasts } from './components/Toasts'
import { DownloadCenter } from './components/DownloadCenter'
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

export default function App() {
  const page = useStore((s) => s.page)
  const config = useStore((s) => s.config)
  const init = useStore((s) => s.init)
  const [bgUrl, setBgUrl] = useState('')
  const [dragging, setDragging] = useState(false)
  const [importingPack, setImportingPack] = useState(false)

  // 拖入整合包：松开后自动识别文件并安装
  useEffect(() => {
    if (!window.api) return
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files')
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      setDragging(true)
    }
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget) return
      setDragging(false)
    }
    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      setDragging(false)
      const file = e.dataTransfer?.files?.[0]
      if (!file) return
      const state = useStore.getState()
      const filePath = window.api.system.filePath(file)
      if (!filePath) {
        state.toast('无法读取拖入文件的路径，请重新拖入', 'error')
        return
      }
      if (!/\.(mrpack|zip)$/i.test(filePath)) {
        state.toast('仅支持拖入 .mrpack 或 .zip 整合包', 'error')
        return
      }
      setImportingPack(true)
      try {
        const res = await window.api.modpack.importFile(
          filePath,
          state.config.gameDir || undefined,
          state.config.selectedVersion || undefined,
        )
        if (res.ok) {
          if (res.id) await state.saveConfig({ selectedVersion: res.id })
          await state.refreshVersions()
          state.toast(res.message, 'success')
        } else if (res.message.includes('取消')) {
          state.toast('已取消导入', 'info')
        } else {
          state.toast(res.message, 'error')
        }
      } catch (err) {
        state.toast(`导入失败：${(err as Error).message}`, 'error')
      } finally {
        setImportingPack(false)
      }
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('dragend', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('dragend', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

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
      <DownloadCenter />
      {dragging && !importingPack && (
        <div className="drop-overlay">
          <div className="drop-box">
            <Icon name="cube" size={30} />
            <div className="drop-title">松开以导入整合包</div>
            <div className="drop-desc">支持 .mrpack 与 .zip，会自动识别并安装</div>
          </div>
        </div>
      )}
      {importingPack && (
        <div className="drop-overlay busy">
          <div className="drop-box">
            <Icon name="refresh" size={26} className="spin" />
            <div className="drop-title">正在导入整合包…</div>
            <div className="drop-desc">可在左下角的下载任务中心查看进度</div>
          </div>
        </div>
      )}
      <Toasts />
    </div>
  )
}
