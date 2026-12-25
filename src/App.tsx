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

export default function App() {
  const page = useStore((s) => s.page)
  const config = useStore((s) => s.config)
  const init = useStore((s) => s.init)
  const [bgUrl, setBgUrl] = useState('')
  const [dragging, setDragging] = useState(false)
  const [importingPack, setImportingPack] = useState(false)
  const [importingMod, setImportingMod] = useState(false)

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
      // 拖入 .jar：直接安装到当前实例的 mods 目录
      if (/\.jar$/i.test(filePath)) {
        if (!state.config.selectedVersion) {
          state.toast('请先在版本管理中选择一个游戏版本，再安装模组', 'error')
          return
        }
        setImportingMod(true)
        try {
          const versionId = state.config.selectedVersion
          let res = await window.api.mods.importFile(
            filePath,
            state.config.gameDir || undefined,
            versionId,
            false,
          )
          if (!res.ok && res.conflicts?.length) {
            if (!window.confirm(`${res.message}\n是否删除旧版本文件并替换为拖入的版本？`)) {
              state.toast('已取消安装模组', 'info')
              return
            }
            res = await window.api.mods.importFile(
              filePath,
              state.config.gameDir || undefined,
              versionId,
              true,
            )
          }
          state.toast(res.message, res.ok ? 'success' : 'error')
        } catch (err) {
          state.toast(`安装模组失败：${(err as Error).message}`, 'error')
        } finally {
          setImportingMod(false)
        }
        return
      }
      if (!/\.(mrpack|zip)$/i.test(filePath)) {
        state.toast('仅支持拖入 .jar 模组或 .mrpack / .zip 整合包', 'error')
        return
      }
      setImportingPack(true)
      // 导入任务已进入下载队列：切回主页并展开下载任务中心
      state.setPage('home')
      setTimeout(() => window.dispatchEvent(new Event('launcher:openTasks')), 120)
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
    // 后台预下载完成：退出启动器时自动安装
    const offUpdateReady = window.api.launcher.onUpdateReady((info) => {
      useStore
        .getState()
        .toast(`新版本 ${info.version} 已下载，退出启动器时自动安装`, 'success')
    })
    // 游戏异常退出后，主进程会自动诊断并推送结论
    const offCrash = window.api.crash.onCrashReport((report) => {
      useStore.getState().setCrash(report)
      const first = report.findings[0]
      useStore
        .getState()
        .toast(`游戏异常退出：${first?.title || '已生成诊断'}，可在「日志」页查看`, 'error')
    })
    // 托盘菜单：启动游戏，或切回主页并打开下载任务
    const offTray = window.api.system.onTrayAction((action) => {
      const state = useStore.getState()
      if (action === 'launch') {
        void state.launch()
        return
      }
      state.setPage('home')
      window.dispatchEvent(new Event('launcher:openTasks'))
    })
    return () => {
      offLog()
      offProgress()
      offLaunch()
      offExit()
      offUpdate()
      offUpdateReady()
      offCrash()
      offTray()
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
      {dragging && !importingPack && !importingMod && (
        <div className="drop-overlay">
          <div className="drop-box">
            <Icon name="cube" size={30} />
            <div className="drop-title">松开以导入整合包或安装模组</div>
            <div className="drop-desc">支持 .jar 模组与 .mrpack / .zip 整合包，会自动识别并安装</div>
          </div>
        </div>
      )}
      {(importingPack || importingMod) && (
        <div className="drop-overlay busy">
          <div className="drop-box">
            <Icon name="refresh" size={26} className="spin" />
            <div className="drop-title">{importingMod ? '正在安装模组…' : '正在导入整合包…'}</div>
            <div className="drop-desc">可在左下角的下载任务中心查看进度</div>
          </div>
        </div>
      )}
      <div
        style={
          config.overlayEnabled
            ? { position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 130 }
            : undefined
        }
      >
        <div style={config.overlayEnabled ? { pointerEvents: 'auto' } : undefined}>
          <Toasts />
        </div>
      </div>
    </div>
  )
}
