import './env'
import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { loadConfig, saveConfig } from './core/config'
import { ensureDir, resolveGameDir, versionsDir, LOG_DIR, APP_DIR, totalMemoryMB, freeMemoryMB, defaultGameDir, launcherRootDir } from './core/paths'
import { scanVersions, deleteVersion } from './core/versions'
import { resolvePublishedCoreVersions } from './core/coreVersion'
import { detectJava, probeJava, pickJava, requiredJavaMajor } from './core/java'
import { installVersion, installFabric, installQuilt, fetchQuiltLoaders, fetchRemoteManifest, fetchJson, hosts } from './core/download'
import { fetchForgeVersions, fetchNeoForgeVersions, installForge, installNeoForge } from './core/loaders'
import { searchResources, fetchResourceVersions, downloadResourceFile, fetchResourceDetail } from './core/modrinth'
import { cfSearch, cfVersions, cfDownloadResource, verifyCurseForgeApiKey, cfDetail, cfChangelog } from './core/curseforge'
import { withChineseModNames, findEnglishModQuery, chineseNameFor } from './core/modNames'
import { mcmodIntro } from './core/mcmod'
import { importModpack } from './core/modpack'
import { launchGame, killGame, isGameRunning, setGameExitHandler, offlineUuid, type LaunchAccount } from './core/launch'
import { watchGameWindow } from './core/gameWindow'
import { optimizeMemory } from './core/memory'
import { getSakuraStatus, setSakuraToken, startSakuraTunnel, stopSakuraTunnel, stopAllSakura } from './core/sakura'
import { loadAccounts, upsertAccount, removeAccount, getAccount } from './core/accounts'
import { requestDeviceCode, pollDeviceCode, loginWithMicrosoft, refreshMicrosoftToken } from './core/auth/microsoft'
import { webLogin } from './core/auth/msWebLogin'
import { friendlyAuthError, applyProxy } from './core/http'
import { authlibLogin, ensureAuthlibJar, normalizeServer } from './core/auth/authlib'
import { getSkin, uploadSkin, resetSkin, uploadOfflineAvatar, setOfflineSkinVariant, offlineSkinFile, getCapes, activateCape, hideCape } from './core/skin'
import { ensureSkinServer, registerOfflineSkin, stopSkinServer } from './core/skinServer'
import { isCancelled } from './core/cancel'
import {
  attachDownloadProgress,
  cancelAllDownloadTasks,
  cancelDownloadTask,
  clearFinishedDownloadTasks,
  flushDownloadTaskHistory,
  listDownloadTasks,
  loadPersistedDownloadTasks,
  pauseAllDownloadTasks,
  pauseDownloadTask,
  resumeAllDownloadTasks,
  resumeDownloadTask,
  retryDownloadTask,
  runDownloadTask,
  setDownloadTaskRestorer,
  setDownloadTaskSink,
  type DownloadTaskResult,
} from './core/downloadTasks'
import { resolveModDependencies } from './core/dependencies'
import {
  createInstanceBackup,
  deleteInstanceBackup,
  instanceBackupRoot,
  listInstanceBackups,
  restoreInstanceBackup,
} from './core/instanceBackups'
import { checkHealth, repairHealth } from './core/health'
import {
  checkLauncherUpdate,
  downloadUpdate,
  applyPendingUpdate,
  rollbackToPrevious,
  getUpdateStatus,
  initUpdateState,
  installPendingUpdateOnQuit,
  readPendingUpdate,
  readUpdateLog,
  stagePendingUpdate,
  updateDir,
} from './core/update'
import type { Account, FavoriteUpdate, ResourceSource, ResourceType } from '../src/shared/types'
import {
  scanMods,
  toggleMod,
  deleteMod,
  checkModUpdates,
  updateMod,
  findSameModFiles,
  modsEnvironment,
  enterSafeMode,
  exitSafeMode,
  importModFile,
  modListText,
} from './core/mods'
import {
  clearAllModUpdatePolicies,
  clearModUpdatePolicy,
  listModUpdatePolicies,
  setModUpdatePolicy,
} from './core/modUpdatePolicy'
import { downloadJavaRuntime } from './core/javaDownload'
import { listSaves, backupSave, listBackups, restoreBackup, deleteBackup, backupRoot } from './core/saves'
import { upgradeModpack } from './core/modpackUpgrade'
import { exportInstancePackage, importInstancePackage } from './core/instancePackage'
import { checkSaveHealth } from './core/saveHealth'
import { scanDiskUsage, cleanDisk, formatSize } from './core/diskUsage'
import { findCached, storeCached, trimResourceCache } from './core/resourceCache'
import { generateShareCode, importShareCode, listSharedLists, removeSharedList } from './core/shareCode'
import { uploadConfig, downloadConfig } from './core/cloudSync'
import { diagnose, exportBundle } from './core/crash'
import { createTray, destroyTray, isTrayReady } from './core/tray'
import { notify } from './core/notify'
import { log, setLogSink } from './core/log'
import type {
  CrashReport,
  DownloadProgress,
  HealthCheckId,
  LaunchProgress,
  MemoryOptimizeResult,
  ModUpdate,
} from '../src/shared/types'
import type { ResourceInstallArgs } from '../src/shared/api'

// 允许主进程与渲染进程手动触发 GC，配合内存优化使用
app.commandLine.appendSwitch('js-flags', '--expose-gc')

let mainWindow: BrowserWindow | null = null
/** 等待游戏窗口的轮询句柄 */
let stopWindowWatch: (() => void) | null = null
/** 是否由用户在启动器中主动结束游戏（用于抑制重复提示） */
let manualKill = false
/** 最近一次启动的版本与退出码，供崩溃诊断使用 */
let lastLaunchVersion = ''
let lastExitCode: number | null = null
/** 后台预下载启动器更新的互斥标记，避免重复入队 */
let autoDownloadRunning = false
/** 定时检查启动器更新的计时器 */
let updateCheckTimer: ReturnType<typeof setInterval> | null = null
/** 正在退出：此时关闭窗口不再隐藏到托盘 */
let isQuitting = false
/** 已完成下载任务的上一轮状态，用于只对「刚完成」的任务发通知 */
let lastTaskStatus = new Map<string, string>()
/** 已通知过的启动器更新版本，避免定时检查重复弹窗 */
let notifiedUpdateVersion = ''

// 捕获主进程异常，写入日志并尽量保持启动器运行，避免点击登录时直接退出
process.on('uncaughtException', (err) => {
  log('error', `主进程未捕获异常：${err.stack || err.message}`)
})
process.on('unhandledRejection', (reason) => {
  const err = reason as Error
  log('error', `未处理的 Promise 拒绝：${err?.stack || String(reason)}`)
})

const devUrl = process.env.VITE_DEV_SERVER_URL

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 720,
    minWidth: 1000,
    minHeight: 640,
    frame: false,
    show: true,
    backgroundColor: '#eef1f6',
    title: 'HyperZoLauncher',
    // 开发模式下窗口与任务栏使用自定义图标；生产模式下 Windows 自动读取 exe 内嵌图标
    icon: path.join(__dirname, '../build/icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    log('error', `页面加载失败 [${code}] ${desc} ${url}`)
  })
  mainWindow.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) log('error', `渲染进程: ${message}`)
  })

  if (devUrl) {
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  // 点击关闭：开启「关闭到托盘」时隐藏窗口，托盘菜单可重新打开
  mainWindow.on('close', (event) => {
    if (isQuitting || !loadConfig().closeToTray || !isTrayReady()) return
    event.preventDefault()
    mainWindow?.hide()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

/** 显示并聚焦主窗口，窗口已销毁时重新创建 */
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

/** 托盘菜单动作：显示窗口后通知渲染进程启动游戏或打开下载任务 */
function sendTrayAction(action: 'launch' | 'tasks') {
  showMainWindow()
  mainWindow?.webContents.send('launcher:trayAction', action)
}

function sendProgress(p: DownloadProgress) {
  mainWindow?.webContents.send('launcher:progress', attachDownloadProgress(p))
}

function sendLaunchProgress(p: LaunchProgress) {
  mainWindow?.webContents.send('launcher:launchProgress', p)
}

/** 取消引起的失败统一返回「已取消下载」，供模块级任务复用 */
function cancelResult(err: unknown): DownloadTaskResult | null {
  if (!isCancelled(err)) return null
  log('info', '用户已取消下载')
  sendProgress({ stage: 'cancelled', message: '已取消下载', current: 1, total: 1 })
  return { ok: false, cancelled: true, message: '已取消下载' }
}

/** 资源安装任务：IPC 与重启后续传共用同一套流程 */
async function installResourceTask(
  args: ResourceInstallArgs,
  signal: AbortSignal,
): Promise<DownloadTaskResult> {
  const downloaded: string[] = []
  let existingFiles = new Set<string>()
  const ordered =
    args.type === 'mod' && args.dependencies?.length ? [...args.dependencies, args] : [args]
  try {
    const cfg = loadConfig()
    if (args.type === 'modpack') {
      const cache = ensureDir(path.join(APP_DIR, 'cache', 'modpacks'))
      const dl =
        args.source === 'curseforge'
          ? await cfDownloadResource({
              projectId: args.projectId,
              versionId: args.versionId,
              type: 'modpack',
              destDir: cache,
              gameVersion: args.gameVersion,
              onProgress: sendProgress,
              signal,
            })
          : await downloadResourceFile({
              projectId: args.projectId,
              versionId: args.versionId,
              type: 'modpack',
              destDir: cache,
              gameVersion: args.gameVersion,
              onProgress: sendProgress,
              signal,
            })
      const result = await importModpack({
        filePath: dl.filePath,
        gameDir: cfg.gameDir,
        fallbackVersionId: cfg.selectedVersion,
        javaPath: cfg.javaPath || undefined,
        source: cfg.downloadSource,
        onProgress: sendProgress,
        signal,
      })
      if (result.ok && result.versionId) saveConfig({ selectedVersion: result.versionId })
      return { ok: result.ok, message: result.message, id: result.versionId }
    }

    const destDir = resourcesTargetDir(args.type, args.targetVersionId)
    existingFiles = new Set(fs.readdirSync(destDir))
    let rootFile = ''
    for (const item of ordered) {
      const cacheKey = {
        provider: item.source || 'modrinth',
        projectId: item.projectId,
        versionId: item.versionId,
        type: item.type,
      }
      // 命中本地缓存时直接复制，避免同一资源版本重复下载
      const cached = findCached(cacheKey)
      if (cached) {
        const target = path.join(destDir, cached.fileName)
        fs.copyFileSync(cached.file, target)
        downloaded.push(target)
        sendProgress({ stage: 'resource', message: `使用本地缓存：${cached.fileName}`, current: 1, total: 1 })
        if (item === args) rootFile = target
        continue
      }
      const common = {
        projectId: item.projectId,
        versionId: item.versionId,
        type: item.type,
        destDir,
        gameVersion: item.gameVersion || args.gameVersion,
        loader: item.loader || args.loader,
        onProgress: sendProgress,
        signal,
      }
      const { filePath } =
        item.source === 'curseforge'
          ? await cfDownloadResource(common)
          : await downloadResourceFile(common)
      storeCached({ ...cacheKey, fileName: path.basename(filePath) }, filePath)
      downloaded.push(filePath)
      if (item === args) rootFile = filePath
    }
    for (const file of downloaded) {
      // 用户明确安装启用版本后，移除同名禁用副本，避免实例中出现重复条目
      fs.rmSync(`${file}.disabled`, { force: true })
    }
    // 用户选择用新版本替换时，删除同名模组的其他版本，避免重复加载
    if (args.type === 'mod' && args.replace) {
      for (const file of downloaded) {
        for (const name of findSameModFiles(destDir, path.basename(file))) {
          fs.rmSync(path.join(destDir, name), { force: true })
        }
      }
    }
    const message =
      ordered.length > 1
        ? `已安装主 Mod 与 ${ordered.length - 1} 个必需前置到 ${destDir}`
        : `已下载到 ${destDir}：${path.basename(rootFile)}`
    return { ok: true, message, id: path.basename(rootFile) }
  } catch (err) {
    if (ordered.length > 1) {
      for (const file of downloaded) {
        if (!existingFiles.has(path.basename(file))) fs.rmSync(file, { force: true })
      }
    }
    const cancelled = cancelResult(err)
    if (cancelled) return cancelled
    log('error', `资源下载失败：${(err as Error).message}`)
    return { ok: false, message: `下载失败：${(err as Error).message}` }
  }
}

/** Mod 更新任务：IPC 与重启后续传共用 */
async function updateModTask(
  filePath: string,
  update: ModUpdate,
  signal: AbortSignal,
): Promise<DownloadTaskResult> {
  const result = await updateMod(filePath, update, sendProgress, signal)
  return {
    ok: result === 'ok',
    cancelled: result === 'cancelled',
    message:
      result === 'ok'
        ? `已更新 ${update.fileName}`
        : result === 'cancelled'
          ? '已取消下载'
          : 'Mod 更新失败',
  }
}

/** Java 运行时下载任务：IPC 与重启后续传共用 */
async function downloadJavaTask(major: number, signal: AbortSignal): Promise<DownloadTaskResult> {
  try {
    return await downloadJavaRuntime(major, sendProgress, signal)
  } catch (err) {
    const cancelled = cancelResult(err)
    if (cancelled) return cancelled
    return { ok: false, message: `Java 下载失败：${(err as Error).message}` }
  }
}

interface StageUpdateArgs {
  assetUrl: string
  assetName?: string
  sha256?: string
  version?: string
  notes?: string
}

/** 启动器更新下载任务：只下载并校验，真正替换在退出或用户点击安装时进行 */
async function stageLauncherUpdateTask(
  args: StageUpdateArgs,
  signal: AbortSignal,
): Promise<DownloadTaskResult> {
  try {
    const dl = await downloadUpdate(args.assetUrl, args.assetName, sendProgress, signal, args.sha256)
    stagePendingUpdate({
      version: args.version || '',
      file: dl.path,
      size: dl.size,
      downloadedAt: Date.now(),
      sha256: dl.sha256,
      notes: args.notes,
    })
    const label = args.version ? `新版本 ${args.version}` : '更新包'
    return { ok: true, message: `${label}已下载，退出启动器时自动安装`, path: dl.path }
  } catch (err) {
    const cancelled = cancelResult(err)
    if (cancelled) return cancelled
    log('error', `启动器更新下载失败：${(err as Error).message}`)
    return {
      ok: false,
      message: `更新下载失败：${(err as Error).message}（可手动下载到 ${updateDir()}）`,
    }
  }
}

/** 静默检查更新：通知界面，并在开启时后台预下载 */
async function silentLauncherUpdateCheck(): Promise<void> {
  const cfg = loadConfig()
  try {
    const res = await checkLauncherUpdate()
    const update = res.update
    if (!res.ok || !update) return
    const skipped = update.skipped || cfg.skippedLauncherVersion === update.version
    if (!skipped && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('launcher:updateAvailable', update)
    }
    // 同一版本只在首次发现时发系统通知，避免定时检查反复打扰
    if (!skipped && notifiedUpdateVersion !== update.version) {
      notifiedUpdateVersion = update.version
      notify('发现启动器新版本', `新版本 ${update.version} 可在「设置 → 启动器信息与更新」中安装`)
    }
    if (!cfg.autoDownloadUpdates || skipped || !update.assetUrl || autoDownloadRunning) return
    const staged = readPendingUpdate()
    if (staged?.version === update.version) return
    autoDownloadRunning = true
    try {
      const result = await runDownloadTask(
        'launcher-update',
        `更新启动器 ${update.version}`,
        (signal) =>
          stageLauncherUpdateTask(
            {
              assetUrl: update.assetUrl!,
              assetName: update.assetName,
              sha256: update.sha256,
              version: update.version,
              notes: update.notes,
            },
            signal,
          ),
        {
          kind: 'launcher-update',
          args: {
            assetUrl: update.assetUrl,
            assetName: update.assetName,
            sha256: update.sha256,
            version: update.version,
            notes: update.notes,
          },
        },
      )
      if (result.ok && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('launcher:updateReady', {
          version: update.version,
          message: result.message,
        })
        notify('启动器更新已下载', `新版本 ${update.version} 将在退出启动器时自动安装`)
      }
    } finally {
      autoDownloadRunning = false
    }
  } catch {
    /* 离线或仓库未发布时忽略 */
  }
}

/** 按配置的间隔定时检查更新；0 表示只在启动时检查 */
function scheduleUpdateChecks(): void {
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer)
    updateCheckTimer = null
  }
  const hours = Number(loadConfig().updateCheckInterval) || 0
  if (!hours) return
  updateCheckTimer = setInterval(() => void silentLauncherUpdateCheck(), Math.max(1, hours) * 3600_000)
  ;(updateCheckTimer as unknown as { unref?: () => void }).unref?.()
}

// 重启后可通过任务记录重放未完成的下载；版本安装与整合包导入另行重新发起
setDownloadTaskRestorer(async (task, signal) => {
  const restore = task.restore
  if (!restore) return { ok: false, message: '该任务无法继续，请重新发起' }
  const args = restore.args as Record<string, unknown>
  switch (restore.kind) {
    case 'resource':
      return installResourceTask(args.args as ResourceInstallArgs, signal)
    case 'mod-update':
      return updateModTask(args.filePath as string, args.update as ModUpdate, signal)
    case 'java':
      return downloadJavaTask(args.major as number, signal)
    case 'launcher-update':
      return stageLauncherUpdateTask(
        {
          assetUrl: args.assetUrl as string,
          assetName: args.assetName as string | undefined,
          sha256: args.sha256 as string | undefined,
          version: args.version as string | undefined,
          notes: args.notes as string | undefined,
        },
        signal,
      )
    default:
      return { ok: false, message: '该任务无法继续，请重新发起' }
  }
})

/** 主动回收主进程与渲染进程的 V8 内存 */
function collectGarbage() {
  const g = global as unknown as { gc?: () => void }
  try {
    for (let i = 0; i < 2; i++) g.gc?.()
  } catch {
    /* 未启用 expose-gc 时忽略 */
  }
  mainWindow?.webContents.executeJavaScript('window.gc && window.gc()').catch(() => {})
}

function gameDirOf(explicit?: string) {
  const cfg = loadConfig()
  return resolveGameDir(explicit ?? cfg.gameDir)
}

/** 整合包版本带 modpack.json 标记，始终使用独立目录启动 */
function isModpackVersion(rootDir: string, versionId?: string) {
  if (!versionId) return false
  return fs.existsSync(path.join(versionsDir(rootDir), versionId, 'modpack.json'))
}

/** 该版本是否使用独立游戏目录：整合包、版本独立设置、版本隔离开关，或已存放该版本自己的模组 */
function versionOwnDir(rootDir: string, versionId?: string): boolean {
  if (!versionId) return false
  if (isModpackVersion(rootDir, versionId)) return true
  const override = loadConfig().versionSettings?.[versionId]?.versionIsolation
  if (typeof override === 'boolean') return override
  if (loadConfig().versionIsolation) return true
  return fs.existsSync(path.join(versionsDir(rootDir), versionId, 'mods'))
}

/** 该版本实际使用的游戏目录（考虑版本独立设置与版本隔离） */
function effectiveGameDirFor(versionId?: string): string {
  const cfg = loadConfig()
  const version = versionId || cfg.selectedVersion
  const custom = version ? cfg.versionSettings?.[version]?.gameDir?.trim() : ''
  const root = resolveGameDir(custom || cfg.gameDir)
  if (version && versionOwnDir(root, version)) return path.join(versionsDir(root), version)
  return root
}

/** 合并全局设置与版本独立设置，得到该版本实际生效的启动参数 */
function effectiveLaunchSettings(versionId: string) {
  const cfg = loadConfig()
  const vs = cfg.versionSettings?.[versionId] || {}
  return {
    gameDir: vs.gameDir?.trim() || cfg.gameDir,
    memoryMB: vs.memoryMB && vs.memoryMB > 0 ? vs.memoryMB : cfg.memoryMB,
    jvmArgs: [cfg.jvmArgs, vs.jvmArgs].map((s) => (s || '').trim()).filter(Boolean).join(' '),
    gameArgs: (vs.gameArgs || '').trim(),
    javaPath: vs.javaPath || cfg.versionJava[versionId] || cfg.javaPath,
    width: vs.gameWidth && vs.gameWidth > 0 ? vs.gameWidth : cfg.gameWidth,
    height: vs.gameHeight && vs.gameHeight > 0 ? vs.gameHeight : cfg.gameHeight,
    fullscreen: typeof vs.fullscreen === 'boolean' ? vs.fullscreen : cfg.fullscreen,
    keepLauncherOpen:
      typeof vs.keepLauncherOpen === 'boolean' ? vs.keepLauncherOpen : cfg.keepLauncherOpen,
    autoMemoryOptimize:
      typeof vs.autoMemoryOptimize === 'boolean' ? vs.autoMemoryOptimize : cfg.autoMemoryOptimize,
  }
}

/** 为 Forge / NeoForge 安装器挑选合适的 Java */
async function resolveInstallerJava(mcVersion: string): Promise<string> {
  const required = requiredJavaMajor(mcVersion)
  const cfg = loadConfig()
  if (cfg.javaPath && fs.existsSync(cfg.javaPath)) {
    const info = await probeJava(cfg.javaPath)
    if (info && info.major === required) return cfg.javaPath
  }
  const list = await detectJava()
  const picked = pickJava(list, required)
  if (!picked) {
    throw new Error('未检测到可用的 Java，请先在设置中指定 Java 路径后再安装。')
  }
  return picked.path
}

/** 模组 / 光影 / 材质包的安装目录（模组按安装时确认的版本目录存放） */
function resourcesTargetDir(type: ResourceType, targetVersionId?: string): string {
  const cfg = loadConfig()
  // 模组使用用户确认的版本目录，未指定时沿用当前所选版本
  const version = type === 'mod' ? targetVersionId || cfg.selectedVersion : cfg.selectedVersion
  // 该版本如果有独立游戏目录，优先使用
  const versionDir = version ? cfg.versionSettings?.[version]?.gameDir?.trim() : ''
  const root = resolveGameDir(versionDir || cfg.gameDir)
  const perVersion = type === 'mod' ? !!version : versionOwnDir(root, version)
  const base = perVersion && version ? path.join(versionsDir(root), version) : root
  const sub = type === 'mod' ? 'mods' : type === 'shader' ? 'shaderpacks' : 'resourcepacks'
  return ensureDir(path.join(base, sub))
}

/** 解析当前账号为启动参数，令牌过期时自动刷新 */
async function resolveLaunchAccount(): Promise<LaunchAccount> {
  const cfg = loadConfig()
  const acc = cfg.currentAccountId ? getAccount(cfg.currentAccountId) : null

  if (!acc) {
    const name = (cfg.playerName || 'Player').trim()
    return { name, uuid: offlineUuid(name), accessToken: '0', userType: 'legacy' }
  }

  if (acc.type === 'offline') {
    const launch: LaunchAccount = {
      name: acc.name,
      uuid: acc.uuid || offlineUuid(acc.name),
      accessToken: '0',
      userType: 'legacy',
    }
    // 有本地皮肤时启动本地皮肤服务，并注入 authlib-injector 让游戏读取
    const skin = offlineSkinFile(launch.uuid)
    if (skin) {
      try {
        const url = await ensureSkinServer()
        registerOfflineSkin(launch.uuid, launch.name, skin.file, skin.variant)
        launch.skinServerUrl = url
        launch.skinJar = await ensureAuthlibJar()
      } catch (err) {
        // 注入失败不阻塞启动，游戏内会回退为默认皮肤
        log('warn', `离线皮肤注入失败，已跳过：${(err as Error).message}`)
      }
    }
    return launch
  }

  if (acc.type === 'microsoft') {
    let { accessToken, uuid, name } = acc
    if (!accessToken || (acc.expiresAt && acc.expiresAt < Date.now() + 60_000)) {
      if (!acc.refreshToken) throw new Error('微软登录已过期，请重新登录。')
      const refreshed = await refreshMicrosoftToken(cfg.microsoftClientId, acc.refreshToken)
      const mc = await loginWithMicrosoft(refreshed.accessToken)
      accessToken = mc.accessToken
      uuid = mc.uuid
      name = mc.name
      upsertAccount({
        ...acc,
        accessToken,
        uuid,
        name,
        refreshToken: refreshed.refreshToken,
        expiresAt: Date.now() + 20 * 3600 * 1000,
      })
    }
    return { name, uuid, accessToken, userType: 'msa' }
  }

  if (acc.type === 'authlib') {
    const jar = await ensureAuthlibJar()
    return {
      name: acc.name,
      uuid: acc.uuid,
      accessToken: acc.accessToken,
      userType: 'mojang',
      authlibUrl: acc.authlibUrl,
      authlibJar: jar,
    }
  }

  throw new Error('未知的账号类型，请重新登录。')
}

function healthArgs(versionId: string) {
  const effective = effectiveLaunchSettings(versionId)
  const rootDir = resolveGameDir(effective.gameDir)
  return {
    rootDir,
    instanceDir: effectiveGameDirFor(versionId),
    versionId,
    javaPath: effective.javaPath || undefined,
    memoryMB: effective.memoryMB,
  }
}

async function repairHealthItem(
  id: HealthCheckId,
  versionId: string,
  signal: AbortSignal,
): Promise<DownloadTaskResult> {
  const args = healthArgs(versionId)
  if (id === 'java') {
    const version = scanVersions(args.rootDir).find((item) => item.id === versionId)
    const major = requiredJavaMajor(version?.coreVersion || versionId, version?.javaVersion)
    const result = await downloadJavaRuntime(major, sendProgress, signal)
    if (result.ok && result.path) {
      const cfg = loadConfig()
      saveConfig({
        versionJava: { ...cfg.versionJava, [versionId]: result.path },
        versionSettings: {
          ...cfg.versionSettings,
          [versionId]: { ...cfg.versionSettings[versionId], javaPath: result.path },
        },
      })
    }
    return result
  }
  return repairHealth({ ...args, id, onProgress: sendProgress, signal })
}

function accountState() {
  return { accounts: loadAccounts(), currentId: loadConfig().currentAccountId }
}

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
}

function imageToDataUrl(file: string): string {
  const ext = path.extname(file).toLowerCase()
  const mime = IMAGE_MIME[ext] || 'image/png'
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`
}

function registerIpc() {
  ipcMain.handle('config:get', () => loadConfig())
  ipcMain.handle('config:set', (_e, patch) => {
    const next = saveConfig(patch)
    // 代理设置变化后立即应用到 Chromium 网络栈
    if ('proxyMode' in patch || 'proxyUrl' in patch) void applyProxy(next)
    // 更新检查频率变化后重新计时
    if ('updateCheckInterval' in patch) scheduleUpdateChecks()
    return next
  })

  ipcMain.handle('system:info', () => {
    const cfg = loadConfig()
    return {
      totalMemoryMB: totalMemoryMB(),
      freeMemoryMB: freeMemoryMB(),
      os: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      cpu: os.cpus()[0]?.model?.trim() || '未知',
      gameDir: resolveGameDir(cfg.gameDir),
      appVersion: app.getVersion(),
    }
  })

  ipcMain.handle('versions:list', (_e, gameDir?: string) => {
    return resolvePublishedCoreVersions(
      scanVersions(gameDirOf(gameDir)),
      loadConfig().downloadSource,
    )
  })

  ipcMain.handle('versions:remove', (_e, gameDir: string | undefined, id: string) => {
    return deleteVersion(gameDirOf(gameDir), id)
  })

  ipcMain.handle('versions:manifest', async (_e, source: 'official' | 'bmclapi') => {
    return fetchRemoteManifest(source)
  })

  /**
   * 校验自定义版本名称：
   * Windows 不允许 \ / : * ? " < > | ，且文件名不能以点或空格结尾。
   */
  function validateVersionName(name: string): string {
    if (!name) return '版本名称不能为空'
    if (/[<>:"/\\|?*\x00-\x1f]/.test(name)) {
      return '版本名称不能包含 \\ / : * ? " < > | 等字符'
    }
    if (/[. ]$/.test(name)) return '版本名称不能以点或空格结尾'
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) {
      return `「${name}」是 Windows 保留名称，请更换`
    }
    return ''
  }

  /**
   * 取消引起的失败统一返回「已取消下载」，避免界面提示成安装失败。
   * 返回 null 表示不是取消引起的错误。
   */
  function cancelledResult(err: unknown): { ok: false; message: string } | null {
    if (!isCancelled(err)) return null
    log('info', '用户已取消下载')
    sendProgress({ stage: 'cancelled', message: '已取消下载', current: 1, total: 1 })
    return { ok: false, message: '已取消下载' }
  }

  ipcMain.handle(
    'versions:install',
    async (
      _e,
      id: string,
      gameDir: string | undefined,
      source: 'official' | 'bmclapi',
      name?: string,
    ) => {
      return runDownloadTask('version', `安装版本 ${name?.trim() || id}`, async (signal) => {
      let root = ''
      let targetId = ''
      let targetExisted = false
      try {
        root = gameDirOf(gameDir)
        targetId = (name || '').trim() || id
        targetExisted = fs.existsSync(path.join(versionsDir(root), targetId))
        const invalid = validateVersionName(targetId)
        if (invalid) return { ok: false, message: invalid }
        if (fs.existsSync(path.join(versionsDir(root), targetId))) {
          return { ok: false, message: `已存在同名版本「${targetId}」，请修改版本名称` }
        }
        await installVersion({
          versionId: id,
          gameDir: root,
          source,
          onProgress: sendProgress,
          targetId,
          signal,
        })
        return { ok: true, message: '安装完成', id: targetId }
      } catch (err) {
        if (root && targetId && !targetExisted) {
          fs.rmSync(path.join(versionsDir(root), targetId), { recursive: true, force: true })
        }
        const cancelled = cancelledResult(err)
        if (cancelled) return cancelled
        log('error', `安装失败：${(err as Error).message}`)
        return { ok: false, message: `安装失败：${(err as Error).message}` }
      }
    })
    },
  )

  ipcMain.handle(
    'versions:installFabric',
    async (
      _e,
      mc: string,
      loader: string | undefined,
      gameDir: string | undefined,
      source: 'official' | 'bmclapi',
      name?: string,
    ) => {
      return runDownloadTask('version', `安装 Fabric ${name?.trim() || mc}`, async (signal) => {
      let root = ''
      let targetId = ''
      let targetExisted = false
      try {
        root = gameDirOf(gameDir)
        targetId = (name || '').trim() || mc
        targetExisted = fs.existsSync(path.join(versionsDir(root), targetId))
        const invalid = validateVersionName(targetId)
        if (invalid) return { ok: false, message: invalid }
        if (targetId !== mc && fs.existsSync(path.join(versionsDir(root), targetId))) {
          return { ok: false, message: `已存在同名版本「${targetId}」，请修改版本名称` }
        }
        const id = await installFabric(root, mc, loader, source, sendProgress, targetId, signal)
        return { ok: true, message: '安装完成', id }
      } catch (err) {
        if (root && targetId && !targetExisted) {
          fs.rmSync(path.join(versionsDir(root), targetId), { recursive: true, force: true })
        }
        const cancelled = cancelledResult(err)
        if (cancelled) return cancelled
        log('error', `Fabric 安装失败：${(err as Error).message}`)
        return { ok: false, message: `安装失败：${(err as Error).message}` }
      }
    })
    },
  )

  ipcMain.handle('versions:fabricLoaders', async (_e, mc: string) => {
    try {
      const data = await fetchJson<Array<{ loader: { version: string; stable: boolean } }>>(
        `${hosts('official').fabricMeta}/versions/loader/${mc}`,
      )
      // 稳定版排前面，同时提供全部版本（含快照/测试版）供选择
      return data
        .map((d) => ({ version: d.loader.version, stable: !!d.loader.stable }))
        .sort((a, b) => Number(b.stable) - Number(a.stable) || b.version.localeCompare(a.version))
    } catch {
      return []
    }
  })

  ipcMain.handle('versions:quiltLoaders', async (_e, mc: string) => {
    try {
      return await fetchQuiltLoaders(mc)
    } catch (err) {
      log('warn', `获取 Quilt Loader 列表失败：${(err as Error).message}`)
      return []
    }
  })

  ipcMain.handle(
    'versions:installQuilt',
    async (
      _e,
      mc: string,
      loader: string | undefined,
      gameDir: string | undefined,
      source: 'official' | 'bmclapi',
      name?: string,
    ) => {
      return runDownloadTask('version', `安装 Quilt ${name?.trim() || mc}`, async (signal) => {
      let root = ''
      let targetId = ''
      let targetExisted = false
      try {
        root = gameDirOf(gameDir)
        targetId = (name || '').trim() || mc
        targetExisted = fs.existsSync(path.join(versionsDir(root), targetId))
        const invalid = validateVersionName(targetId)
        if (invalid) return { ok: false, message: invalid }
        if (targetId !== mc && fs.existsSync(path.join(versionsDir(root), targetId))) {
          return { ok: false, message: `已存在同名版本「${targetId}」，请修改版本名称` }
        }
        const id = await installQuilt(root, mc, loader, source, sendProgress, targetId, signal)
        return { ok: true, message: '安装完成', id }
      } catch (err) {
        if (root && targetId && !targetExisted) {
          fs.rmSync(path.join(versionsDir(root), targetId), { recursive: true, force: true })
        }
        const cancelled = cancelledResult(err)
        if (cancelled) return cancelled
        log('error', `Quilt 安装失败：${(err as Error).message}`)
        return { ok: false, message: `安装失败：${(err as Error).message}` }
      }
    })
    },
  )

  ipcMain.handle('versions:forgeVersions', async (_e, mc: string) => {
    try {
      return await fetchForgeVersions(mc)
    } catch (err) {
      log('warn', `获取 Forge 版本列表失败：${(err as Error).message}`)
      return []
    }
  })

  ipcMain.handle('versions:neoforgeVersions', async (_e, mc: string) => {
    try {
      return await fetchNeoForgeVersions(mc)
    } catch (err) {
      log('warn', `获取 NeoForge 版本列表失败：${(err as Error).message}`)
      return []
    }
  })

  ipcMain.handle(
    'versions:installForge',
    async (
      _e,
      mc: string,
      version: string | undefined,
      gameDir: string | undefined,
      source: 'official' | 'bmclapi',
      name?: string,
    ) => {
      return runDownloadTask('version', `安装 Forge ${name?.trim() || mc}`, async (signal) => {
      let root = ''
      let targetId = ''
      let targetExisted = false
      try {
        root = gameDirOf(gameDir)
        const loaderVersion = version?.trim() || (await fetchForgeVersions(mc))[0]
        if (!loaderVersion) return { ok: false, message: `未找到 Minecraft ${mc} 的 Forge 版本` }
        // 与 Fabric 一致：原版核心与加载器放在同一个独立版本目录，不覆盖原版版本
        targetId = (name || '').trim() || `${mc}-forge-${loaderVersion}`
        targetExisted = fs.existsSync(path.join(versionsDir(root), targetId))
        const invalid = validateVersionName(targetId)
        if (invalid) return { ok: false, message: invalid }
        if (fs.existsSync(path.join(versionsDir(root), targetId))) {
          return { ok: false, message: `已存在同名版本「${targetId}」，请修改版本名称` }
        }
        const javaPath = await resolveInstallerJava(mc)
        const id = await installForge({
          mc,
          version: loaderVersion,
          gameDir: root,
          javaPath,
          source,
          onProgress: sendProgress,
          targetId,
          signal,
        })
        return { ok: true, message: `Forge 安装完成：${id}`, id }
      } catch (err) {
        if (root && targetId && !targetExisted) {
          fs.rmSync(path.join(versionsDir(root), targetId), { recursive: true, force: true })
        }
        const cancelled = cancelledResult(err)
        if (cancelled) return cancelled
        log('error', `Forge 安装失败：${(err as Error).message}`)
        return { ok: false, message: `安装失败：${(err as Error).message}` }
      }
    })
    },
  )

  ipcMain.handle(
    'versions:installNeoForge',
    async (
      _e,
      mc: string,
      version: string | undefined,
      gameDir: string | undefined,
      source: 'official' | 'bmclapi',
      name?: string,
    ) => {
      return runDownloadTask('version', `安装 NeoForge ${name?.trim() || mc}`, async (signal) => {
      let root = ''
      let targetId = ''
      let targetExisted = false
      try {
        root = gameDirOf(gameDir)
        const loaderVersion = version?.trim() || (await fetchNeoForgeVersions(mc))[0]
        if (!loaderVersion) return { ok: false, message: `未找到 Minecraft ${mc} 的 NeoForge 版本` }
        // 与 Fabric 一致：原版核心与加载器放在同一个独立版本目录，不覆盖原版版本
        targetId = (name || '').trim() || `${mc}-neoforge-${loaderVersion}`
        targetExisted = fs.existsSync(path.join(versionsDir(root), targetId))
        const invalid = validateVersionName(targetId)
        if (invalid) return { ok: false, message: invalid }
        if (fs.existsSync(path.join(versionsDir(root), targetId))) {
          return { ok: false, message: `已存在同名版本「${targetId}」，请修改版本名称` }
        }
        const javaPath = await resolveInstallerJava(mc)
        const id = await installNeoForge({
          mc,
          version: loaderVersion,
          gameDir: root,
          javaPath,
          source,
          onProgress: sendProgress,
          targetId,
          signal,
        })
        return { ok: true, message: `NeoForge 安装完成：${id}`, id }
      } catch (err) {
        if (root && targetId && !targetExisted) {
          fs.rmSync(path.join(versionsDir(root), targetId), { recursive: true, force: true })
        }
        const cancelled = cancelledResult(err)
        if (cancelled) return cancelled
        log('error', `NeoForge 安装失败：${(err as Error).message}`)
        return { ok: false, message: `安装失败：${(err as Error).message}` }
      }
    })
    },
  )

  ipcMain.handle('java:detect', async (_e, custom?: string, deep?: boolean) => {
    const cfg = loadConfig()
    // 未显式指定时带上已保存的 Java 路径，保证重启后仍能被识别并显示
    const saved = cfg.javaPath
    const cached = cfg.javaDeepPaths || []
    const ignored = new Set((cfg.javaIgnoredPaths || []).map((p) => p.toLowerCase()))
    const list = (await detectJava(custom || saved || undefined, !!deep, cached)).filter(
      (j) => !ignored.has(j.path.toLowerCase()),
    )
    if (deep) {
      // 记住深度扫描找到的路径，下次启动直接复用，不再全盘扫描
      const merged = [...new Set([...cached, ...list.map((j) => j.path)])].filter(
        (p) => !ignored.has(p.toLowerCase()),
      )
      saveConfig({ javaDeepPaths: merged })
      log('info', `深度扫描完成，已缓存 ${merged.length} 个 Java 路径`)
    } else if (cached.length) {
      // 清理已被删除、卸载或手动移除的路径，避免缓存无限增长
      const alive = cached.filter((p) => fs.existsSync(p) && !ignored.has(p.toLowerCase()))
      if (alive.length !== cached.length) saveConfig({ javaDeepPaths: alive })
    }
    return list
  })
  ipcMain.handle('java:probe', async (_e, p: string) => probeJava(p))

  ipcMain.handle(
    'resources:search',
    async (
      _e,
      args: {
        type: ResourceType
        source?: ResourceSource
        query?: string
        gameVersion?: string
        loader?: string
        offset?: number
        limit?: number
      },
    ) => {
      try {
        const source = args.source === 'curseforge' ? 'curseforge' : 'modrinth'
        const englishQuery =
          args.type === 'mod' ? findEnglishModQuery(args.query || '', source) : ''
        const searchArgs = englishQuery ? { ...args, query: englishQuery } : args
        const result =
          source === 'curseforge' ? await cfSearch(searchArgs) : await searchResources(searchArgs)
        return args.type === 'mod'
          ? { ...result, hits: withChineseModNames(result.hits, source) }
          : result
      } catch (err) {
        log('error', `资源搜索失败：${(err as Error).message}`)
        throw err
      }
    },
  )

  ipcMain.handle(
    'resources:versions',
    async (_e, projectId: string, gameVersion?: string, loader?: string, source?: ResourceSource) => {
      try {
        return source === 'curseforge'
          ? await cfVersions(projectId, { gameVersion, loader })
          : await fetchResourceVersions(projectId, { gameVersion, loader })
      } catch (err) {
        log('error', `获取资源版本失败：${(err as Error).message}`)
        throw err
      }
    },
  )

  ipcMain.handle(
    'resources:detail',
    async (_e, projectId: string, source?: ResourceSource, type?: ResourceType) => {
      const src: ResourceSource = source === 'curseforge' ? 'curseforge' : 'modrinth'
      const detail =
        src === 'curseforge' ? await cfDetail(projectId, type || 'mod') : await fetchResourceDetail(projectId)
      if (detail.hit.projectType !== 'mod') return detail
      // 补上 MC 百科中文名，并优先用它的中文简介替代英文正文
      const withName = withChineseModNames([detail.hit], src)[0]
      const chineseName = withName.chineseName || chineseNameFor(withName.slug, src)
      const hit = chineseName ? { ...withName, chineseName } : withName
      try {
        const intro = await mcmodIntro({ title: hit.title, chineseName })
        if (!intro) return { ...detail, hit, bodySource: 'platform' }
        return {
          ...detail,
          hit,
          body: intro.body || detail.body,
          bodySource: 'mcmod',
          gallery: [...intro.gallery, ...detail.gallery].slice(0, 10),
          url: detail.url || intro.url,
        }
      } catch (err) {
        log('warn', `加载 MC 百科简介失败：${(err as Error).message}`)
        return { ...detail, hit, bodySource: 'platform' }
      }
    },
  )

  ipcMain.handle(
    'resources:changelog',
    async (_e, projectId: string, versionId: string, source?: ResourceSource) => {
      // Modrinth 的更新日志随版本列表返回，这里只服务 CurseForge
      if (source !== 'curseforge') return ''
      return cfChangelog(projectId, versionId)
    },
  )

  /** 收藏更新提醒：逐个获取最新版本，与收藏时记录的版本比对 */
  ipcMain.handle('resources:favoritesCheck', async () => {
    const favorites = loadConfig().favorites || []
    const results: FavoriteUpdate[] = []
    const runOne = async (fav: (typeof favorites)[number]): Promise<FavoriteUpdate> => {
      try {
        const list =
          fav.source === 'curseforge'
            ? await cfVersions(fav.projectId)
            : await fetchResourceVersions(fav.projectId)
        const latest = list[0]
        if (!latest) throw new Error('没有可用版本')
        return {
          projectId: fav.projectId,
          source: fav.source,
          latestVersionId: latest.id,
          latestVersionNumber: latest.versionNumber || latest.name,
          datePublished: latest.datePublished,
          hasUpdate: fav.knownVersionId ? fav.knownVersionId !== latest.id : true,
        }
      } catch (err) {
        return {
          projectId: fav.projectId,
          source: fav.source,
          latestVersionId: '',
          latestVersionNumber: '',
          datePublished: '',
          hasUpdate: false,
          error: (err as Error).message,
        }
      }
    }
    // 每批 4 个，避免一次性打满资源站接口
    for (let i = 0; i < favorites.length; i += 4) {
      results.push(...(await Promise.all(favorites.slice(i, i + 4).map(runOne))))
    }
    return results
  })

  ipcMain.handle('resources:verifyCfKey', async (_e, key: string) => {
    const result = await verifyCurseForgeApiKey(key)
    log(result.ok ? 'info' : 'warn', `CurseForge API Key 校验：${result.message}`)
    return result
  })

  ipcMain.handle('resources:dependencies', async (_e, args: ResourceInstallArgs) => {
    const cfg = loadConfig()
    const targetVersionId = args.targetVersionId || cfg.selectedVersion
    const local = scanVersions(gameDirOf()).find((item) => item.id === targetVersionId)
    const gameVersion = local?.coreVersion || local?.inheritsFrom || args.gameVersion || ''
    const detectedLoader = local?.loader === 'optifine' ? 'forge' : local?.loader || ''
    const loader = detectedLoader || args.loader || ''
    if (!targetVersionId || !gameVersion || !loader || loader === 'vanilla') {
      throw new Error('无法确定目标实例的游戏版本或 Mod 加载器')
    }
    return resolveModDependencies({
      projectId: args.projectId,
      versionId: args.versionId,
      source: args.source,
      gameVersion,
      loader,
      modsDir: resourcesTargetDir('mod', targetVersionId),
    })
  })

  ipcMain.handle('resources:install', async (_e, args: ResourceInstallArgs) => {
    const kind = args.type === 'modpack' ? 'modpack' : 'resource'
    return runDownloadTask(
      kind,
      `下载 ${args.title || args.projectId}`,
      (signal) => installResourceTask(args, signal),
      kind === 'resource' ? { kind: 'resource', args: { args } } : undefined,
    )
  })

  async function runModpackImport(
    filePath: string,
    gameDir: string | undefined,
    fallbackVersionId?: string,
  ) {
    return runDownloadTask('modpack', `导入整合包 ${path.basename(filePath)}`, async (signal) => {
    try {
      const cfg = loadConfig()
      const result = await importModpack({
        filePath,
        gameDir: gameDirOf(gameDir),
        fallbackVersionId: fallbackVersionId ?? cfg.selectedVersion,
        javaPath: cfg.javaPath || undefined,
        source: cfg.downloadSource,
        onProgress: sendProgress,
        signal,
      })
      if (result.ok && result.versionId) saveConfig({ selectedVersion: result.versionId })
      return { ok: result.ok, message: result.message, id: result.versionId }
    } catch (err) {
      const cancelled = cancelledResult(err)
      if (cancelled) return cancelled
      log('error', `整合包导入失败：${(err as Error).message}`)
      return { ok: false, message: `导入失败：${(err as Error).message}` }
    }
    })
  }

  ipcMain.handle('modpack:import', async (_e, gameDir: string | undefined, fallbackVersionId?: string) => {
    const picked = await dialog.showOpenDialog(mainWindow!, {
      title: '选择 Minecraft 整合包',
      filters: [{ name: 'Minecraft 整合包', extensions: ['mrpack', 'zip'] }],
      properties: ['openFile'],
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, message: '已取消导入' }
    return runModpackImport(picked.filePaths[0], gameDir, fallbackVersionId)
  })

  /** 拖入启动器窗口的整合包：直接识别文件并安装 */
  ipcMain.handle(
    'modpack:importFile',
    async (_e, filePath: string, gameDir?: string, fallbackVersionId?: string) => {
      if (!filePath || !fs.existsSync(filePath)) {
        return { ok: false, message: '找不到拖入的整合包文件' }
      }
      if (!/\.(mrpack|zip)$/i.test(filePath)) {
        return { ok: false, message: '仅支持拖入 .mrpack 或 .zip 整合包' }
      }
      log('info', `拖入整合包：${filePath}`)
      return runModpackImport(filePath, gameDir, fallbackVersionId)
    },
  )

  // ---- 启动前体检与修复 ----
  ipcMain.handle('health:check', (_e, versionId?: string) => {
    const id = versionId || loadConfig().selectedVersion
    return id ? checkHealth(healthArgs(id)) : null
  })
  ipcMain.handle('health:repair', async (_e, id: HealthCheckId, versionId?: string) => {
    const selected = versionId || loadConfig().selectedVersion
    if (!selected) return { ok: false, message: '请先选择游戏版本' }
    return runDownloadTask('repair', `修复 ${selected} 的 ${id} 环境`, async (signal) =>
      repairHealthItem(id, selected, signal),
    )
  })
  ipcMain.handle('health:repairAll', async (_e, versionId?: string) => {
    const selected = versionId || loadConfig().selectedVersion
    if (!selected) return { ok: false, message: '请先选择游戏版本' }
    return runDownloadTask('repair', `一键修复 ${selected}`, async (signal) => {
      const report = await checkHealth(healthArgs(selected))
      const items = report?.checks.filter((check) => check.status === 'error' && check.repairable) || []
      if (!items.length) return { ok: true, message: '没有可自动修复的错误项' }
      for (const check of items) {
        const result = await repairHealthItem(check.id, selected, signal)
        if (!result.ok) return result
      }
      return { ok: true, message: `已完成 ${items.length} 项修复，请复查体检结果` }
    })
  })

  ipcMain.handle('game:launch', async () => {
    const cfg = loadConfig()
    if (!cfg.selectedVersion) return { ok: false, message: '请先选择一个游戏版本。' }

    sendLaunchProgress({ stage: 'prepare', message: '正在执行启动前体检…', percent: 3 })
    const health = await checkHealth(healthArgs(cfg.selectedVersion))
    if (health && !health.ok) {
      const count = health.checks.filter((check) => check.status === 'error').length
      const message = `启动前体检发现 ${count} 项问题，请在主页的「启动体检」中修复后重试`
      sendLaunchProgress({ stage: 'error', message, percent: 100 })
      return { ok: false, message, health }
    }

    stopWindowWatch?.()
    stopWindowWatch = null
    manualKill = false
    sendLaunchProgress({ stage: 'account', message: '正在验证登录状态…', percent: 6 })

    let account: LaunchAccount
    try {
      account = await resolveLaunchAccount()
    } catch (err) {
      const message = friendlyAuthError(err).message
      sendLaunchProgress({ stage: 'error', message, percent: 100 })
      return { ok: false, message }
    }

    if (cfg.autoMemoryOptimize || effectiveLaunchSettings(cfg.selectedVersion).autoMemoryOptimize) {
      sendLaunchProgress({ stage: 'prepare', message: '正在优化内存…', percent: 12 })
      const optimized = await optimizeMemory()
      log('info', `启动前内存优化：${optimized.message}`)
    }
    collectGarbage()

    const effective = effectiveLaunchSettings(cfg.selectedVersion)
    sendLaunchProgress({ stage: 'prepare', message: '正在准备游戏环境…', percent: 18 })
    const javaPath = effective.javaPath
    const isolation = versionOwnDir(resolveGameDir(effective.gameDir), cfg.selectedVersion)
    log(
      'info',
      `版本设置：内存 ${effective.memoryMB} MB · 窗口 ${effective.width}×${effective.height}${
        effective.fullscreen ? '（全屏）' : ''
      } · 隔离 ${isolation ? '开启' : '关闭'}`,
    )
    const result = await launchGame({
      versionId: cfg.selectedVersion,
      account,
      javaPath,
      memoryMB: effective.memoryMB,
      gameDir: resolveGameDir(effective.gameDir),
      jvmArgs: effective.jvmArgs,
      extraGameArgs: effective.gameArgs,
      width: effective.width,
      height: effective.height,
      fullscreen: effective.fullscreen,
      versionIsolation: isolation,
      onStage: (message, percent) =>
        sendLaunchProgress({ stage: 'prepare', message, percent: percent ?? 30 }),
    })

    if (!result.ok) {
      sendLaunchProgress({ stage: 'error', message: result.message, percent: 100 })
      return result
    }
    // 体检通过时也把结果返回，供主页展示最近一次的检查结论
    if (health) result.health = health
    lastLaunchVersion = cfg.selectedVersion

    if (effective.keepLauncherOpen) {
      sendLaunchProgress({
        stage: 'window',
        message: '游戏已启动（已设置为保留启动器窗口）',
        percent: 100,
      })
      return result
    }

    // 不立即最小化：先轮询游戏窗口，出现后再最小化启动器
    sendLaunchProgress({
      stage: 'waiting',
      message: '游戏已启动，正在等待游戏窗口出现…',
      percent: 80,
    })
    stopWindowWatch = watchGameWindow({
      timeoutMs: 240000,
      isAlive: isGameRunning,
      onFound: (title) => {
        log('info', `已发现游戏窗口：${title}`)
        sendLaunchProgress({ stage: 'window', message: '游戏已启动', percent: 100 })
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize()
      },
      onTimeout: () => {
        log('warn', '等待游戏窗口超时，启动器保持打开')
        sendLaunchProgress({
          stage: 'window',
          message: '暂未发现游戏窗口，启动器将保持打开，可手动最小化。',
          percent: 100,
        })
      },
      onExit: () => {
        log('warn', '游戏在窗口出现前退出')
        sendLaunchProgress({
          stage: 'exit',
          message: '游戏进程已退出，请查看日志排查原因。',
          percent: 100,
        })
      },
    })
    return result
  })

  ipcMain.handle('game:kill', () => {
    manualKill = true
    stopWindowWatch?.()
    stopWindowWatch = null
    return killGame()
  })
  ipcMain.handle('game:running', () => isGameRunning())

  ipcMain.handle('game:openDir', async (_e, dir?: string) => {
    const target = dir || gameDirOf()
    ensureDir(target)
    await shell.openPath(target)
  })

  ipcMain.handle('sakura:status', () => getSakuraStatus())
  ipcMain.handle('sakura:setToken', (_e, token: string) => setSakuraToken(token))
  ipcMain.handle('sakura:start', async (_e, id: number) => {
    return runDownloadTask('sakura', `启动樱花隧道 ${id}`, async (signal) => {
    try {
      return await startSakuraTunnel(id, sendProgress, signal)
    } catch (err) {
      if (signal.aborted) return { ok: false, message: '已取消樱花穿透客户端下载' }
      log('error', `樱花穿透隧道启动失败：${(err as Error).message}`)
      return { ok: false, message: `隧道启动失败：${(err as Error).message}` }
    }
    })
  })
  ipcMain.handle('sakura:stop', (_e, id: number) => stopSakuraTunnel(id))

  ipcMain.handle('mods:list', async (_e, gameDir: string | undefined, versionId?: string) => {
    const root = gameDirOf(gameDir)
    return await scanMods(root, versionId, versionOwnDir(root, versionId))
  })
  ipcMain.handle('mods:toggle', (_e, filePath: string, enable: boolean) => toggleMod(undefined, filePath, enable))
  ipcMain.handle('mods:remove', (_e, filePath: string) => deleteMod(filePath))
  /** 检查目标实例 mods 目录里是否已有同名模组的其他版本 */
  ipcMain.handle('mods:conflicts', (_e, targetVersionId: string, fileName: string) => {
    if (!targetVersionId || !fileName) return []
    try {
      return findSameModFiles(resourcesTargetDir('mod', targetVersionId), fileName)
    } catch {
      return []
    }
  })
  ipcMain.handle('mods:checkUpdates', async (_e, gameDir: string | undefined, versionId?: string) => {
    const root = gameDirOf(gameDir)
    const list = await scanMods(root, versionId, versionOwnDir(root, versionId))
    return checkModUpdates(list)
  })
  ipcMain.handle('mods:update', async (_e, filePath: string, update: ModUpdate) => {
    return runDownloadTask(
      'mod-update',
      `更新 Mod ${update.fileName}`,
      (signal) => updateModTask(filePath, update, signal),
      { kind: 'mod-update', args: { filePath, update } },
    )
  })
  ipcMain.handle('mods:openDir', async () => {
    const dir = resourcesTargetDir('mod')
    await shell.openPath(dir)
  })
  /** Mod 环境总览：同名重复与缺失前置 */
  ipcMain.handle('mods:environment', async (_e, gameDir: string | undefined, versionId?: string) => {
    const root = gameDirOf(gameDir)
    const list = await scanMods(root, versionId, versionOwnDir(root, versionId))
    return modsEnvironment(list)
  })
  ipcMain.handle('mods:updatePolicies', () => listModUpdatePolicies())
  ipcMain.handle('mods:setUpdatePolicy', (_e, policy: Parameters<typeof setModUpdatePolicy>[0]) =>
    setModUpdatePolicy(policy),
  )
  ipcMain.handle('mods:clearUpdatePolicy', (_e, key: string) => clearModUpdatePolicy(key))
  ipcMain.handle('mods:clearAllUpdatePolicies', () => clearAllModUpdatePolicies())
  /** 安全模式：临时禁用全部 Mod，游戏退出后自动恢复 */
  ipcMain.handle('mods:enterSafeMode', async (_e, gameDir: string | undefined, versionId?: string) => {
    const root = gameDirOf(gameDir)
    const dir = resourcesTargetDir('mod', versionId)
    const count = enterSafeMode(dir)
    log('warn', `安全模式：已在 ${dir} 禁用 ${count} 个模组（${root}）`)
    return count
  })
  ipcMain.handle('mods:exitSafeMode', () => exitSafeMode())
  /** 拖入的 .jar 安装到当前实例 */
  ipcMain.handle(
    'mods:importFile',
    async (
      _e,
      filePath: string,
      _gameDir: string | undefined,
      versionId: string | undefined,
      replace: boolean,
    ) => importModFile(filePath, resourcesTargetDir('mod', versionId), replace),
  )
  /** 导出 Mod 列表为文本文件 */
  ipcMain.handle('mods:exportList', async (_e, gameDir: string | undefined, versionId?: string) => {
    const root = gameDirOf(gameDir)
    const list = await scanMods(root, versionId, versionOwnDir(root, versionId))
    const options = {
      title: '导出 Mod 列表',
      defaultPath: path.join(app.getPath('documents'), `mods-${versionId || 'list'}.txt`),
      filters: [{ name: '文本文件', extensions: ['txt'] }],
    }
    const target = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options)
    if (target.canceled || !target.filePath) return ''
    fs.writeFileSync(target.filePath, modListText(list, versionId || ''), 'utf8')
    return target.filePath
  })

  ipcMain.handle('system:optimizeMemory', async (): Promise<MemoryOptimizeResult> => {
    collectGarbage()
    const res = await optimizeMemory()
    collectGarbage()
    return res
  })

  ipcMain.handle('system:openExternal', async (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
  })

  // ---- 下载任务中心 ----
  ipcMain.handle('download:list', () => listDownloadTasks())
  ipcMain.handle('download:cancel', (_e, id?: string) => cancelDownloadTask(id))
  ipcMain.handle('download:pause', (_e, id: string) => pauseDownloadTask(id))
  ipcMain.handle('download:resume', (_e, id: string) => resumeDownloadTask(id))
  ipcMain.handle('download:retry', async (_e, id: string) => {
    const pending = retryDownloadTask(id)
    if (!pending) return { ok: false, message: '该任务当前不能重试' }
    try {
      return await pending
    } catch (err) {
      return { ok: false, message: (err as Error).message || '重试失败' }
    }
  })
  ipcMain.handle('download:pauseAll', () => pauseAllDownloadTasks())
  ipcMain.handle('download:resumeAll', () => resumeAllDownloadTasks())
  ipcMain.handle('download:cancelAll', () => cancelAllDownloadTasks())
  ipcMain.handle('download:clearFinished', () => clearFinishedDownloadTasks())

  /** 检查启动器更新（GitHub Releases，支持稳定 / 测试通道）；手动检查绕过缓存 */
  ipcMain.handle('launcher:checkUpdate', async () => {
    const res = await checkLauncherUpdate({ force: true })
    if (res.update) log('info', `启动器可更新至 ${res.update.version}`)
    else if (!res.ok) log('warn', `检查启动器更新失败：${res.message}`)
    return res
  })

  /** 下载更新包：进入下载队列，校验 SHA256 后等待退出时安装 */
  ipcMain.handle('launcher:downloadUpdate', async (_e, args: StageUpdateArgs) => {
    return runDownloadTask(
      'launcher-update',
      `更新启动器 ${args.version || ''}`.trim(),
      (signal) => stageLauncherUpdateTask(args, signal),
      { kind: 'launcher-update', args: { ...args } },
    )
  })

  /** 立即安装已下载的更新并重启 */
  ipcMain.handle('launcher:applyUpdate', () => applyPendingUpdate({ relaunch: true }))

  /** 回滚到上一版本并重启 */
  ipcMain.handle('launcher:rollbackUpdate', () => rollbackToPrevious())

  /** 更新状态：当前版本、待安装更新与可回滚版本 */
  ipcMain.handle('launcher:updateStatus', () => getUpdateStatus())

  /** 更新过程日志，供日志页做更新诊断 */
  ipcMain.handle('launcher:updateLog', () => readUpdateLog())

  /** 打开更新目录，便于查看更新包与手动替换 */
  ipcMain.handle('launcher:openUpdateDir', async () => {
    const err = await shell.openPath(updateDir())
    if (err) log('warn', `打开更新目录失败：${err}`)
  })

  /** 跳过某个版本，不再主动提示 */
  ipcMain.handle('launcher:skipVersion', (_e, version: string) => {
    const next = saveConfig({ skippedLauncherVersion: String(version || '') })
    log('info', next.skippedLauncherVersion ? `已跳过启动器版本 ${next.skippedLauncherVersion}` : '已取消跳过版本')
    return next.skippedLauncherVersion
  })

  ipcMain.handle('appearance:pickBackground', async () => {
    const options = {
      title: '选择启动器背景图片',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }],
      properties: ['openFile' as const],
    }
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    if (res.canceled || !res.filePaths[0]) return { ok: false, message: '已取消选择' }
    const src = res.filePaths[0]
    try {
      const stat = fs.statSync(src)
      if (stat.size > 25 * 1024 * 1024) return { ok: false, message: '图片不能超过 25 MB' }
      const ext = path.extname(src).toLowerCase() || '.png'
      const dir = ensureDir(path.join(app.getPath('userData'), 'appearance'))
      const dest = path.join(dir, `background${ext}`)
      fs.copyFileSync(src, dest)
      log('info', `设置启动器背景：${src}`)
      return { ok: true, path: dest, dataUrl: imageToDataUrl(dest) }
    } catch (err) {
      return { ok: false, message: `设置背景失败：${(err as Error).message}` }
    }
  })

  ipcMain.handle('appearance:getBackground', () => {
    const file = loadConfig().backgroundImage
    if (!file || !fs.existsSync(file)) return ''
    try {
      if (fs.statSync(file).size > 25 * 1024 * 1024) return ''
      return imageToDataUrl(file)
    } catch {
      return ''
    }
  })

  ipcMain.handle('accounts:list', () => accountState())

  ipcMain.handle('accounts:setCurrent', (_e, id: string) => {
    saveConfig({ currentAccountId: id })
    const acc = getAccount(id)
    if (acc) saveConfig({ playerName: acc.name })
    return accountState()
  })

  ipcMain.handle('accounts:remove', (_e, id: string) => {
    removeAccount(id)
    if (loadConfig().currentAccountId === id) {
      const rest = loadAccounts()
      saveConfig({ currentAccountId: rest[0]?.id || '' })
    }
    return accountState()
  })

  ipcMain.handle('auth:offline', (_e, name: string) => {
    const n = (name || '').trim()
    if (!n) throw new Error('请输入玩家名称')
    const acc: Account = {
      id: `offline-${n.toLowerCase()}`,
      type: 'offline',
      name: n,
      uuid: offlineUuid(n),
      accessToken: '0',
      expiresAt: 0,
    }
    upsertAccount(acc)
    saveConfig({ currentAccountId: acc.id, playerName: n })
    return accountState()
  })

  ipcMain.handle('auth:ms:deviceCode', async (_e, clientId: string) => {
    try {
      return await requestDeviceCode(clientId)
    } catch (err) {
      log('error', `获取设备代码失败：${(err as Error).message}`)
      throw friendlyAuthError(err)
    }
  })

  ipcMain.handle(
    'auth:ms:poll',
    async (_e, clientId: string, deviceCode: string, interval: number, expiresIn: number) => {
      try {
        const token = await pollDeviceCode(clientId, deviceCode, interval, expiresIn)
        const mc = await loginWithMicrosoft(token.accessToken)
        const acc: Account = {
          id: `ms-${mc.uuid}`,
          type: 'microsoft',
          name: mc.name,
          uuid: mc.uuid,
          accessToken: mc.accessToken,
          refreshToken: token.refreshToken,
          expiresAt: Date.now() + 20 * 3600 * 1000,
        }
        upsertAccount(acc)
        saveConfig({ currentAccountId: acc.id, playerName: mc.name })
        return accountState()
      } catch (err) {
        log('error', `微软设备码登录失败：${(err as Error).message}`)
        throw friendlyAuthError(err)
      }
    },
  )

  ipcMain.handle('auth:ms:webLogin', async (_e, clientId: string) => {
    try {
      const token = await webLogin(clientId)
      const mc = await loginWithMicrosoft(token.accessToken)
      const acc: Account = {
        id: `ms-${mc.uuid}`,
        type: 'microsoft',
        name: mc.name,
        uuid: mc.uuid,
        accessToken: mc.accessToken,
        refreshToken: token.refreshToken,
        expiresAt: Date.now() + 20 * 3600 * 1000,
      }
      upsertAccount(acc)
      saveConfig({ currentAccountId: acc.id, playerName: mc.name })
      log('info', `微软账号登录成功：${mc.name}（${mc.uuid}）`)
      return accountState()
    } catch (err) {
      log('error', `微软网页登录失败：${(err as Error).message}`)
      throw friendlyAuthError(err)
    }
  })

  ipcMain.handle(
    'auth:authlib:login',
    async (_e, server: string, username: string, password: string) => {
      const profile = await authlibLogin(server, username, password)
      const url = normalizeServer(server)
      const acc: Account = {
        id: `al-${url}-${profile.id}`,
        type: 'authlib',
        name: profile.name,
        uuid: profile.id,
        accessToken: profile.accessToken,
        clientToken: profile.clientToken,
        authlibUrl: url,
        authlibName: profile.serverName,
        expiresAt: 0,
      }
      upsertAccount(acc)
      saveConfig({ currentAccountId: acc.id, playerName: profile.name, authlibServer: url })
      return accountState()
    },
  )

  ipcMain.handle('skin:get', async (_e, accountId: string, force?: boolean) =>
    getSkin(accountId, !!force),
  )

  ipcMain.handle('skin:upload', async (_e, accountId: string, variant: 'classic' | 'slim') => {
    const offline = getAccount(accountId)?.type === 'offline'
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: offline ? '选择离线皮肤文件（PNG）' : '选择皮肤文件',
      filters: offline
        ? [{ name: 'PNG 皮肤', extensions: ['png'] }]
        : [{ name: '皮肤图片', extensions: ['png'] }],
      properties: ['openFile'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return offline
      ? uploadOfflineAvatar(accountId, result.filePaths[0], variant === 'slim' ? 'slim' : 'classic')
      : uploadSkin(accountId, result.filePaths[0], variant === 'slim' ? 'slim' : 'classic')
  })

  ipcMain.handle('skin:reset', async (_e, accountId: string) => resetSkin(accountId))
  ipcMain.handle('skin:setVariant', async (_e, accountId: string, variant: 'classic' | 'slim') =>
    setOfflineSkinVariant(accountId, variant === 'slim' ? 'slim' : 'classic'),
  )

  ipcMain.handle('cape:list', async (_e, accountId: string) => getCapes(accountId))
  ipcMain.handle('cape:activate', async (_e, accountId: string, capeId: string) =>
    activateCape(accountId, capeId),
  )
  ipcMain.handle('cape:hide', async (_e, accountId: string) => hideCape(accountId))

  // ---- Java 运行时下载 ----
  ipcMain.handle('java:download', async (_e, major: number) => {
    return runDownloadTask(
      'java',
      `下载 Java ${major}`,
      (signal) => downloadJavaTask(major, signal),
      { kind: 'java', args: { major } },
    )
  })

  // ---- 下载源测速 ----
  ipcMain.handle('system:testSource', async () => {
    const measure = async (source: 'official' | 'bmclapi') => {
      const started = Date.now()
      try {
        await fetchJson<unknown>(hosts(source).manifest, 0)
        return Date.now() - started
      } catch {
        return 999999
      }
    }
    const [officialMs, bmclapiMs] = await Promise.all([measure('official'), measure('bmclapi')])
    return {
      source: (bmclapiMs <= officialMs ? 'bmclapi' : 'official') as 'official' | 'bmclapi',
      officialMs,
      bmclapiMs,
    }
  })

  // ---- 完整实例备份与迁移 ----
  function restoreInstance(file: string, targetVersionId?: string) {
    const result = restoreInstanceBackup({ file, rootDir: gameDirOf(), targetVersionId })
    if (result.ok && result.versionId) {
      const id = result.versionId
      const cfg = loadConfig()
      saveConfig({
        selectedVersion: id,
        versionSettings: {
          ...cfg.versionSettings,
          [id]: { ...cfg.versionSettings[id], versionIsolation: true },
        },
      })
    }
    return { ...result, id: result.versionId }
  }

  ipcMain.handle('instances:backup', (_e, versionId?: string) => {
    const id = versionId || loadConfig().selectedVersion
    if (!id) return { ok: false, message: '请先选择要备份的游戏版本' }
    try {
      const args = healthArgs(id)
      const result = createInstanceBackup({
        rootDir: args.rootDir,
        instanceDir: args.instanceDir,
        versionId: id,
      })
      return { ok: true, message: `已备份完整实例「${id}」`, file: result.file }
    } catch (err) {
      return { ok: false, message: `实例备份失败：${(err as Error).message}` }
    }
  })
  ipcMain.handle('instances:list', () => listInstanceBackups())
  ipcMain.handle('instances:restore', (_e, file: string, targetVersionId?: string) =>
    restoreInstance(file, targetVersionId),
  )
  ipcMain.handle('instances:import', async (_e, targetVersionId?: string) => {
    const picked = await dialog.showOpenDialog(mainWindow!, {
      title: '导入 HyperZoLauncher 实例备份',
      filters: [{ name: '实例备份', extensions: ['zip'] }],
      properties: ['openFile'],
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, message: '已取消导入' }
    return restoreInstance(picked.filePaths[0], targetVersionId)
  })
  ipcMain.handle('instances:remove', (_e, file: string) => deleteInstanceBackup(file))
  ipcMain.handle('instances:openDir', async () => {
    await shell.openPath(instanceBackupRoot())
  })

  /** 用新整合包升级实例：升级前后都保留可回退的数据 */
  const runModpackUpgrade = async (filePath: string, versionId?: string) => {
    const id = versionId || loadConfig().selectedVersion
    if (!id) return { ok: false, message: '请先选择要升级的实例' }
    return runDownloadTask('modpack', `升级整合包 ${id}`, async (signal) => {
      try {
        const args = healthArgs(id)
        const cfg = loadConfig()
        const result = await upgradeModpack({
          filePath,
          rootDir: args.rootDir,
          versionId: id,
          instanceDir: args.instanceDir,
          javaPath: cfg.javaPath || undefined,
          source: cfg.downloadSource,
          onProgress: sendProgress,
          signal,
        })
        return { ok: result.ok, message: result.message, id: result.versionId }
      } catch (err) {
        const cancelled = cancelledResult(err)
        if (cancelled) return cancelled
        log('error', `整合包升级失败：${(err as Error).message}`)
        return { ok: false, message: `升级失败：${(err as Error).message}` }
      }
    })
  }

  ipcMain.handle('instances:upgrade', async (_e, versionId?: string) => {
    const picked = await dialog.showOpenDialog(mainWindow!, {
      title: '选择用于升级的新整合包',
      filters: [{ name: 'Minecraft 整合包', extensions: ['mrpack', 'zip'] }],
      properties: ['openFile'],
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, message: '已取消升级' }
    return runModpackUpgrade(picked.filePaths[0], versionId)
  })

  ipcMain.handle(
    'instances:upgradeFile',
    async (_e, filePath: string, versionId?: string) => {
      if (!filePath || !fs.existsSync(filePath)) {
        return { ok: false, message: '找不到整合包文件' }
      }
      if (!/\.(mrpack|zip)$/i.test(filePath)) {
        return { ok: false, message: '仅支持 .mrpack 或 .zip 整合包' }
      }
      return runModpackUpgrade(filePath, versionId)
    },
  )

  ipcMain.handle(
    'instances:exportPackage',
    async (_e, versionId?: string, includeSaves?: boolean) => {
      const id = versionId || loadConfig().selectedVersion
      if (!id) return { ok: false, message: '请先选择要导出的实例' }
      const args = healthArgs(id)
      const stamp = new Date().toISOString().slice(0, 10)
      const picked = await dialog.showSaveDialog(mainWindow!, {
        title: '导出实例包',
        defaultPath: path.join(args.rootDir, `${id}-实例包-${stamp}.zip`),
        filters: [{ name: '实例包', extensions: ['zip'] }],
      })
      if (picked.canceled || !picked.filePath) return { ok: false, message: '已取消导出' }
      try {
        const info = exportInstancePackage({
          rootDir: args.rootDir,
          versionId: id,
          instanceDir: args.instanceDir,
          file: picked.filePath,
          includeSaves: !!includeSaves,
        })
        return {
          ok: true,
          message: `已导出实例包（${formatSize(info.size)}${includeSaves ? '，含世界存档' : ''}）`,
          file: info.file,
        }
      } catch (err) {
        log('error', `导出实例包失败：${(err as Error).message}`)
        return { ok: false, message: `导出失败：${(err as Error).message}` }
      }
    },
  )

  ipcMain.handle('instances:importPackage', async (_e, targetVersionId?: string) => {
    const picked = await dialog.showOpenDialog(mainWindow!, {
      title: '导入实例包',
      filters: [{ name: '实例包', extensions: ['zip'] }],
      properties: ['openFile'],
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, message: '已取消导入' }
    try {
      const cfg = loadConfig()
      const rootDir = resolveGameDir(cfg.gameDir)
      const result = importInstancePackage({
        file: picked.filePaths[0],
        rootDir,
        targetVersionId,
      })
      if (result.ok && result.versionId) saveConfig({ selectedVersion: result.versionId })
      return result
    } catch (err) {
      log('error', `导入实例包失败：${(err as Error).message}`)
      return { ok: false, message: `导入失败：${(err as Error).message}` }
    }
  })

  // ---- 磁盘占用 ----
  ipcMain.handle('disk:usage', (_e, versionId?: string) => {
    const cfg = loadConfig()
    const rootDir = versionId ? healthArgs(versionId).rootDir : resolveGameDir(cfg.gameDir)
    return scanDiskUsage({ rootDir, versionId })
  })

  ipcMain.handle(
    'disk:clean',
    (_e, kinds: Array<'logs' | 'crashReports' | 'cache' | 'oldBackups'>, keepBackups?: number) => {
      const cfg = loadConfig()
      const rootDir = resolveGameDir(cfg.gameDir)
      const list = Array.isArray(kinds) ? kinds : []
      // 游戏运行时不清日志，避免写入中的文件被占用
      const allowed = isGameRunning() ? list.filter((kind) => kind !== 'logs') : list
      return cleanDisk({ rootDir, kinds: allowed, keepBackups })
    },
  )

  // ---- 分享码与云同步 ----
  ipcMain.handle(
    'share:generate',
    (_e, args: { versionId: string; kind: 'instance' | 'mods'; mcVersion?: string; loader?: string }) =>
      generateShareCode(args),
  )
  ipcMain.handle('share:import', (_e, code: string) => importShareCode(code))
  ipcMain.handle('share:lists', () => listSharedLists())
  ipcMain.handle('share:remove', (_e, id: string) => removeSharedList(id))
  ipcMain.handle('cloud:upload', () => uploadConfig())
  ipcMain.handle('cloud:download', () => downloadConfig())

  // ---- 存档管理 ----
  ipcMain.handle('saves:list', (_e, gameDir?: string, versionId?: string) => {
    const base = gameDir ? resolveGameDir(gameDir) : effectiveGameDirFor(versionId)
    return listSaves(path.join(base, 'saves'))
  })

  ipcMain.handle('saves:backup', (_e, saveId: string, gameDir?: string, versionId?: string) => {
    try {
      const base = gameDir ? resolveGameDir(gameDir) : effectiveGameDirFor(versionId)
      const info = backupSave(path.join(base, 'saves'), saveId)
      return { ok: true, message: `已备份存档「${saveId}」`, file: info.file }
    } catch (err) {
      return { ok: false, message: (err as Error).message }
    }
  })

  ipcMain.handle('saves:backups', () => listBackups())

  ipcMain.handle('saves:restore', (_e, file: string, gameDir?: string, versionId?: string) => {
    const base = gameDir ? resolveGameDir(gameDir) : effectiveGameDirFor(versionId)
    return restoreBackup(file, path.join(base, 'saves'))
  })

  ipcMain.handle('saves:removeBackup', (_e, file: string) => deleteBackup(file))

  ipcMain.handle('saves:openDir', async (_e, kind: 'game' | 'backup') => {
    const target = kind === 'backup' ? backupRoot() : path.join(effectiveGameDirFor(), 'saves')
    ensureDir(target)
    await shell.openPath(target)
  })

  /** 存档体检：损坏区块、异常体积与缺失备份 */
  ipcMain.handle('saves:health', (_e, gameDir?: string, versionId?: string) => {
    const base = gameDir ? resolveGameDir(gameDir) : effectiveGameDirFor(versionId)
    return checkSaveHealth(path.join(base, 'saves'), listBackups())
  })

  // ---- 崩溃诊断 ----
  ipcMain.handle('crash:diagnose', (_e, gameDir?: string, versionId?: string) => {
    const version = versionId || loadConfig().selectedVersion
    if (!version) return null
    const base = gameDir ? resolveGameDir(gameDir) : effectiveGameDirFor(version)
    return diagnose({ gameDir: base, versionId: version, exitCode: lastExitCode })
  })

  ipcMain.handle('crash:export', async (_e, report?: CrashReport | null, gameDir?: string) => {
    const version = report?.versionId || loadConfig().selectedVersion
    const base = gameDir ? resolveGameDir(gameDir) : effectiveGameDirFor(version)
    const javas = await detectJava()
    return exportBundle(report ?? undefined, {
      gameDir: base,
      config: loadConfig(),
      javas,
      versionId: version,
    })
  })

  ipcMain.handle('dialog:pickJava', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '选择 Java 可执行文件',
      properties: ['openFile'],
      filters: [{ name: 'Java', extensions: ['exe'] }],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  ipcMain.handle('dialog:pickDir', async () => {
    const result = await dialog.showOpenDialog(mainWindow!, {
      title: '选择文件夹',
      properties: ['openDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  ipcMain.handle('log:openFolder', async () => {
    ensureDir(LOG_DIR)
    await shell.openPath(LOG_DIR)
  })

  ipcMain.handle('win:isMaximized', () => mainWindow?.isMaximized() ?? false)
  ipcMain.on('win:minimize', () => mainWindow?.minimize())
  ipcMain.on('win:toggleMaximize', () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on('win:close', () => mainWindow?.close())
}

setLogSink((level, text) => {
  mainWindow?.webContents.send('launcher:log', { level, text, time: Date.now() })
})
setDownloadTaskSink((tasks) => {
  mainWindow?.webContents.send('download:tasks', tasks)
  // 下载完成时发系统通知；只针对本轮刚完成的任务，恢复的历史记录不提示
  for (const task of tasks) {
    if (task.status !== 'completed') continue
    const prev = lastTaskStatus.get(task.id)
    if (prev && prev !== 'completed') notify('下载完成', task.title)
  }
  lastTaskStatus = new Map(tasks.map((task) => [task.id, task.status]))
})
// 启动时恢复上次的任务记录：未完成的任务会标记为失败并提示重新发起
loadPersistedDownloadTasks()

app.on('before-quit', () => {
  isQuitting = true
  flushDownloadTaskHistory()
  // 退出前恢复安全模式禁用的模组，避免下次启动缺少 Mod
  exitSafeMode()
})

setGameExitHandler((code) => {
  // 安全模式只在本次运行生效，游戏退出后自动恢复全部 Mod
  const restored = exitSafeMode()
  if (restored > 0) log('info', `安全模式结束，已恢复 ${restored} 个模组`)
  lastExitCode = code
  if (manualKill) {
    manualKill = false
    return
  }
  mainWindow?.webContents.send('launcher:gameExit', code)
  // 异常退出时自动诊断，并把结论推送到界面
  if (code !== null && code !== 0 && lastLaunchVersion) {
    try {
      const report = diagnose({
        gameDir: effectiveGameDirFor(lastLaunchVersion),
        versionId: lastLaunchVersion,
        exitCode: code,
      })
      log('warn', `崩溃诊断：${report.findings.map((f) => f.title).join(' / ')}`)
      mainWindow?.webContents.send('launcher:crashReport', report)
    } catch (err) {
      log('warn', `崩溃诊断失败：${(err as Error).message}`)
    }
  }
})

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    registerIpc()
    // 应用用户配置的代理，后续下载与认证都走同一套网络设置
    void applyProxy(loadConfig())
    // 确保启动器所在目录存在 .minecraft，已存在则直接沿用
    log('info', `游戏目录：${defaultGameDir()}`)
    // 提前创建 tools 目录，用于存放樱花穿透等内置工具
    try {
      ensureDir(path.join(launcherRootDir(), 'tools'))
    } catch (err) {
      log('warn', `无法创建 tools 目录：${(err as Error).message}`)
    }
    createWindow()
    // 托盘常驻：关闭到托盘、启动游戏与查看任务都从托盘菜单进入
    createTray({
      show: showMainWindow,
      launch: () => sendTrayAction('launch'),
      tasks: () => sendTrayAction('tasks'),
      quit: () => {
        isQuitting = true
        app.quit()
      },
    })
    log('info', 'PlainCraft 启动器已就绪')

    // 清理上次更新遗留文件，并按配置的间隔定时检查更新
    initUpdateState()
    scheduleUpdateChecks()
    // 资源去重缓存放到启动后空闲时段清理，避免影响首屏
    setTimeout(() => trimResourceCache(), 8000)
    // 启动后静默检查启动器更新，发现新版本时通知界面并按需后台预下载
    setTimeout(() => void silentLauncherUpdateCheck(), 4000)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('will-quit', () => {
    stopWindowWatch?.()
    stopWindowWatch = null
    destroyTray()
    stopSkinServer()
    void stopAllSakura()
    if (updateCheckTimer) {
      clearInterval(updateCheckTimer)
      updateCheckTimer = null
    }
    // 已下载的更新在退出时直接替换文件，下次启动即为新版本
    const applied = installPendingUpdateOnQuit()
    if (applied.message) log(applied.ok ? 'info' : 'warn', `退出时安装更新：${applied.message}`)
  })
}
