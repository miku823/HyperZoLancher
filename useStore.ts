import { create } from 'zustand'
import { DEFAULT_CONFIG } from '../shared/defaults'
import type { AccountState } from '../shared/api'
import type {
  Account,
  CrashReport,
  DownloadProgress,
  HealthReport,
  JavaInfo,
  LaunchProgress,
  LauncherConfig,
  LocalVersion,
  LogLine,
  SkinInfo,
  SystemInfo,
} from '../shared/types'

export type PageKey =
  | 'home'
  | 'account'
  | 'versions'
  | 'mods'
  | 'resources'
  | 'saves'
  | 'multiplayer'
  | 'settings'
  | 'logs'

export interface ToastItem {
  id: number
  type: 'info' | 'success' | 'error'
  text: string
}

interface State {
  ready: boolean
  config: LauncherConfig
  versions: LocalVersion[]
  javas: JavaInfo[]
  system: SystemInfo | null
  accounts: Account[]
  currentAccountId: string
  /** 账号 ID → 皮肤信息 */
  skins: Record<string, SkinInfo>
  page: PageKey
  logs: LogLine[]
  progress: DownloadProgress | null
  launching: boolean
  /** 游戏启动的实时阶段与进度 */
  launchProgress: LaunchProgress | null
  gameRunning: boolean
  javaScanning: boolean
  /** 最近一次异常退出的诊断结果 */
  crash: CrashReport | null
  /** 最近一次启动前体检的结果 */
  healthReport: HealthReport | null
  /** 上述结果对应的游戏版本 */
  healthVersionId: string
  toasts: ToastItem[]

  init: () => Promise<void>
  setPage: (p: PageKey) => void
  saveConfig: (patch: Partial<LauncherConfig>) => Promise<void>
  refreshVersions: () => Promise<void>
  refreshJava: (custom?: string, deep?: boolean) => Promise<void>
  refreshAccounts: () => Promise<void>
  loadSkin: (accountId: string, force?: boolean) => Promise<void>
  setSkin: (info: SkinInfo) => void
  applyAccountState: (state: AccountState) => void
  setAccount: (id: string) => Promise<void>
  removeAccount: (id: string) => Promise<void>
  toast: (text: string, type?: ToastItem['type']) => void
  dismissToast: (id: number) => void
  appendLog: (line: LogLine) => void
  clearLogs: () => void
  setProgress: (p: DownloadProgress | null) => void
  setLaunchProgress: (p: LaunchProgress | null) => void
  setCrash: (report: CrashReport | null) => void
  setHealth: (report: HealthReport | null, versionId: string) => void
  launch: () => Promise<void>
  killGame: () => Promise<void>
}

let toastSeq = 0
const MAX_LOGS = 3000
/** 下载完成提示的停留时长（毫秒） */
const PROGRESS_DONE_HOLD_MS = 3000
let progressClearTimer: ReturnType<typeof setTimeout> | null = null

export const useStore = create<State>((set, get) => ({
  ready: false,
  config: { ...DEFAULT_CONFIG },
  versions: [],
  javas: [],
  system: null,
  accounts: [],
  currentAccountId: '',
  skins: {},
  page: 'home',
  logs: [],
  progress: null,
  launching: false,
  launchProgress: null,
  gameRunning: false,
  javaScanning: false,
  crash: null,
  healthReport: null,
  healthVersionId: '',
  toasts: [],

  init: async () => {
    try {
      const [config, system, accState] = await Promise.all([
        window.api.config.get(),
        window.api.system.info(),
        window.api.accounts.list(),
      ])
      set({
        config,
        system,
        ready: true,
        accounts: accState.accounts,
        currentAccountId: accState.currentId,
      })
      await Promise.all([get().refreshVersions(), get().refreshJava()])
      void get().loadSkin(accState.currentId)
      const running = await window.api.game.running()
      set({ gameRunning: running })
    } catch (err) {
      console.error(err)
      set({ ready: true })
    }
  },

  setPage: (page) => set({ page }),

  saveConfig: async (patch) => {
    const next = await window.api.config.set(patch)
    set({ config: next })
  },

  refreshVersions: async () => {
    const list = await window.api.versions.list(get().config.gameDir || undefined)
    set({ versions: list })
    const current = get().config.selectedVersion
    if (!current || !list.some((v) => v.id === current)) {
      if (list.length > 0) {
        await get().saveConfig({ selectedVersion: list[0].id })
      } else if (current) {
        await get().saveConfig({ selectedVersion: '' })
      }
    }
  },

  refreshJava: async (custom, deep) => {
    set({ javaScanning: true })
    try {
      const list = await window.api.java.detect(custom, deep)
      set({ javas: list })
    } finally {
      set({ javaScanning: false })
    }
  },

  refreshAccounts: async () => {
    const state = await window.api.accounts.list()
    get().applyAccountState(state)
  },

  loadSkin: async (accountId, force = false) => {
    if (!accountId) return
    const exists = get().skins[accountId]
    if (!force && exists && exists.fetchedAt > 0) return
    try {
      const info = await window.api.skin.get(accountId, force)
      get().setSkin(info)
    } catch {
      get().setSkin({
        accountId,
        dataUrl: null,
        variant: 'classic',
        source: 'none',
        fetchedAt: Date.now(),
      })
    }
  },

  setSkin: (info) => set({ skins: { ...get().skins, [info.accountId]: info } }),

  applyAccountState: (state) => {
    set({ accounts: state.accounts, currentAccountId: state.currentId })
    const current = state.accounts.find((a) => a.id === state.currentId)
    if (current && current.name !== get().config.playerName) {
      set({ config: { ...get().config, playerName: current.name } })
    }
    if (current) void get().loadSkin(current.id)
  },

  setAccount: async (id) => {
    const state = await window.api.accounts.setCurrent(id)
    get().applyAccountState(state)
  },

  removeAccount: async (id) => {
    const state = await window.api.accounts.remove(id)
    get().applyAccountState(state)
  },

  toast: (text, type = 'info') => {
    const id = ++toastSeq
    set({ toasts: [...get().toasts, { id, type, text }] })
    setTimeout(() => get().dismissToast(id), 3600)
  },

  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  appendLog: (line) =>
    set((s) => {
      const next = [...s.logs, line]
      return { logs: next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next }
    }),

  clearLogs: () => set({ logs: [] }),

  setProgress: (progress) => {
    if (progressClearTimer) {
      clearTimeout(progressClearTimer)
      progressClearTimer = null
    }
    if (progress) {
      set({ progress })
      // 主进程直接上报的完成 / 失败 / 取消状态同样自动收起，避免进度框一直停留
      if (
        progress.stage === 'finish' ||
        progress.stage === 'error' ||
        progress.stage === 'cancelled'
      ) {
        progressClearTimer = setTimeout(() => {
          progressClearTimer = null
          set({ progress: null })
        }, PROGRESS_DONE_HOLD_MS)
      }
      return
    }
    const prev = get().progress
    if (!prev) return
    // 下载结束后不立刻收起浮窗：先显示完成状态，停留 3 秒再自动消失
    const failed = prev.stage === 'error'
    const cancelled = prev.stage === 'cancelled'
    set({
      progress: {
        ...prev,
        stage: failed ? 'error' : cancelled ? 'cancelled' : 'finish',
        message: failed
          ? prev.message || '下载失败'
          : cancelled
            ? prev.message || '已取消下载'
            : prev.stage === 'finish'
              ? prev.message
              : '下载完成',
        current: 1,
        total: 1,
        speed: 0,
        file: '',
        bytesDone: prev.bytesTotal ?? prev.bytesDone,
      },
    })
    progressClearTimer = setTimeout(() => {
      progressClearTimer = null
      set({ progress: null })
    }, PROGRESS_DONE_HOLD_MS)
  },
  setLaunchProgress: (launchProgress) => set({ launchProgress }),
  setCrash: (crash) => set({ crash }),
  setHealth: (healthReport, healthVersionId) => set({ healthReport, healthVersionId }),

  killGame: async () => {
    try {
      await window.api.game.kill()
      set({
        gameRunning: false,
        launchProgress: { stage: 'exit', message: '已手动结束游戏', percent: 100 },
      })
      get().toast('已结束游戏', 'info')
    } catch (err) {
      get().toast(`结束游戏失败：${(err as Error).message}`, 'error')
    }
  },

  launch: async () => {
    const { config, versions } = get()
    if (!config.selectedVersion) {
      get().toast('请先选择一个游戏版本', 'error')
      return
    }
    if (!versions.some((v) => v.id === config.selectedVersion)) {
      get().toast('所选版本不存在，请重新选择', 'error')
      return
    }
    if (get().gameRunning) {
      get().toast('游戏已经在运行中', 'info')
      return
    }
    set({ launching: true, launchProgress: { stage: 'account', message: '正在准备启动…', percent: 3 } })
    try {
      const res = await window.api.game.launch()
      // 启动前的体检结果同步给主页的启动体检卡片
      if (res.health) get().setHealth(res.health, config.selectedVersion)
      if (res.ok) {
        set({ gameRunning: true })
        get().toast('游戏已启动', 'success')
      } else {
        set({
          launchProgress: {
            stage: 'error',
            message: res.message || '启动失败',
            percent: 100,
          },
        })
        // 启动失败若来自体检，回到主页查看体检结果
        if (res.health) set({ page: 'home' })
        get().toast(res.message, 'error')
      }
    } catch (err) {
      const message = `启动失败：${(err as Error).message}`
      set({ launchProgress: { stage: 'error', message, percent: 100 } })
      get().toast(message, 'error')
    } finally {
      set({ launching: false })
    }
  },
}))
