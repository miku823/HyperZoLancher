import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { LauncherApi, LauncherDownloadArgs } from '../src/shared/api'
import type { DownloadProgress, LauncherConfig, LauncherUpdate, LogLine } from '../src/shared/types'

const api: LauncherApi = {
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    set: (patch: Partial<LauncherConfig>) => ipcRenderer.invoke('config:set', patch),
  },
  system: {
    info: () => ipcRenderer.invoke('system:info'),
    openExternal: (url: string) => ipcRenderer.invoke('system:openExternal', url),
    optimizeMemory: () => ipcRenderer.invoke('system:optimizeMemory'),
    testSource: () => ipcRenderer.invoke('system:testSource'),
    // Electron 32 起 File.path 已移除，拖入文件的真实路径需要由主进程侧工具解析
    filePath: (file: File) => webUtils.getPathForFile(file),
    onTrayAction: (cb) => {
      const handler = (_e: unknown, action: Parameters<typeof cb>[0]) => cb(action)
      ipcRenderer.on('launcher:trayAction', handler)
      return () => ipcRenderer.removeListener('launcher:trayAction', handler)
    },
  },
  appearance: {
    pickBackground: () => ipcRenderer.invoke('appearance:pickBackground'),
    getBackground: () => ipcRenderer.invoke('appearance:getBackground'),
  },
  accounts: {
    list: () => ipcRenderer.invoke('accounts:list'),
    setCurrent: (id: string) => ipcRenderer.invoke('accounts:setCurrent', id),
    remove: (id: string) => ipcRenderer.invoke('accounts:remove', id),
  },
  auth: {
    offline: (name: string) => ipcRenderer.invoke('auth:offline', name),
    msWebLogin: (clientId: string) => ipcRenderer.invoke('auth:ms:webLogin', clientId),
    msDeviceCode: (clientId: string) => ipcRenderer.invoke('auth:ms:deviceCode', clientId),
    msPoll: (clientId: string, deviceCode: string, interval: number, expiresIn: number) =>
      ipcRenderer.invoke('auth:ms:poll', clientId, deviceCode, interval, expiresIn),
    authlibLogin: (server: string, username: string, password: string) =>
      ipcRenderer.invoke('auth:authlib:login', server, username, password),
  },
  versions: {
    list: (gameDir) => ipcRenderer.invoke('versions:list', gameDir),
    remove: (gameDir, id) => ipcRenderer.invoke('versions:remove', gameDir, id),
    manifest: (source) => ipcRenderer.invoke('versions:manifest', source),
    install: (id, gameDir, source, name) =>
      ipcRenderer.invoke('versions:install', id, gameDir, source, name),
    installFabric: (mc, loader, gameDir, source, name) =>
      ipcRenderer.invoke('versions:installFabric', mc, loader, gameDir, source, name),
    installQuilt: (mc, loader, gameDir, source, name) =>
      ipcRenderer.invoke('versions:installQuilt', mc, loader, gameDir, source, name),
    fabricLoaders: (mc) => ipcRenderer.invoke('versions:fabricLoaders', mc),
    quiltLoaders: (mc) => ipcRenderer.invoke('versions:quiltLoaders', mc),
    forgeVersions: (mc) => ipcRenderer.invoke('versions:forgeVersions', mc),
    neoforgeVersions: (mc) => ipcRenderer.invoke('versions:neoforgeVersions', mc),
    installForge: (mc, version, gameDir, source, name) =>
      ipcRenderer.invoke('versions:installForge', mc, version, gameDir, source, name),
    installNeoForge: (mc, version, gameDir, source, name) =>
      ipcRenderer.invoke('versions:installNeoForge', mc, version, gameDir, source, name),
  },
  java: {
    detect: (custom, deep) => ipcRenderer.invoke('java:detect', custom, deep),
    probe: (p) => ipcRenderer.invoke('java:probe', p),
    download: (major: number) => ipcRenderer.invoke('java:download', major),
  },
  saves: {
    list: (gameDir, versionId) => ipcRenderer.invoke('saves:list', gameDir, versionId),
    backup: (saveId, gameDir, versionId) =>
      ipcRenderer.invoke('saves:backup', saveId, gameDir, versionId),
    backups: () => ipcRenderer.invoke('saves:backups'),
    restore: (file, gameDir, versionId) =>
      ipcRenderer.invoke('saves:restore', file, gameDir, versionId),
    removeBackup: (file) => ipcRenderer.invoke('saves:removeBackup', file),
    openDir: (kind) => ipcRenderer.invoke('saves:openDir', kind),
    health: (gameDir, versionId) => ipcRenderer.invoke('saves:health', gameDir, versionId),
  },
  instances: {
    backup: (versionId) => ipcRenderer.invoke('instances:backup', versionId),
    list: () => ipcRenderer.invoke('instances:list'),
    restore: (file, targetVersionId) => ipcRenderer.invoke('instances:restore', file, targetVersionId),
    import: (targetVersionId) => ipcRenderer.invoke('instances:import', targetVersionId),
    remove: (file) => ipcRenderer.invoke('instances:remove', file),
    openDir: () => ipcRenderer.invoke('instances:openDir'),
    upgrade: (versionId) => ipcRenderer.invoke('instances:upgrade', versionId),
    upgradeFile: (filePath, versionId) => ipcRenderer.invoke('instances:upgradeFile', filePath, versionId),
    exportPackage: (versionId, includeSaves) =>
      ipcRenderer.invoke('instances:exportPackage', versionId, includeSaves),
    importPackage: (targetVersionId) =>
      ipcRenderer.invoke('instances:importPackage', targetVersionId),
  },
  disk: {
    usage: (versionId) => ipcRenderer.invoke('disk:usage', versionId),
    clean: (kinds, keepBackups) => ipcRenderer.invoke('disk:clean', kinds, keepBackups),
  },
  share: {
    generate: (args) => ipcRenderer.invoke('share:generate', args),
    import: (code) => ipcRenderer.invoke('share:import', code),
    lists: () => ipcRenderer.invoke('share:lists'),
    remove: (id) => ipcRenderer.invoke('share:remove', id),
  },
  cloud: {
    upload: () => ipcRenderer.invoke('cloud:upload'),
    download: () => ipcRenderer.invoke('cloud:download'),
  },
  crash: {
    diagnose: (gameDir, versionId) => ipcRenderer.invoke('crash:diagnose', gameDir, versionId),
    exportBundle: (report, gameDir) => ipcRenderer.invoke('crash:export', report, gameDir),
    onCrashReport: (cb) => {
      const handler = (_e: unknown, report: Parameters<typeof cb>[0]) => cb(report)
      ipcRenderer.on('launcher:crashReport', handler)
      return () => ipcRenderer.removeListener('launcher:crashReport', handler)
    },
  },
  resources: {
    search: (args) => ipcRenderer.invoke('resources:search', args),
    versions: (projectId, gameVersion, loader, source) =>
      ipcRenderer.invoke('resources:versions', projectId, gameVersion, loader, source),
    install: (args) => ipcRenderer.invoke('resources:install', args),
    dependencies: (args) => ipcRenderer.invoke('resources:dependencies', args),
    verifyKey: (key) => ipcRenderer.invoke('resources:verifyCfKey', key),
    detail: (projectId, source, type) =>
      ipcRenderer.invoke('resources:detail', projectId, source, type),
    changelog: (projectId, versionId, source) =>
      ipcRenderer.invoke('resources:changelog', projectId, versionId, source),
    favoritesCheck: () => ipcRenderer.invoke('resources:favoritesCheck'),
  },
  modpack: {
    import: (gameDir, fallbackVersionId) =>
      ipcRenderer.invoke('modpack:import', gameDir, fallbackVersionId),
    importFile: (filePath: string, gameDir?: string, fallbackVersionId?: string) =>
      ipcRenderer.invoke('modpack:importFile', filePath, gameDir, fallbackVersionId),
  },
  skin: {
    get: (accountId: string, force?: boolean) => ipcRenderer.invoke('skin:get', accountId, force),
    upload: (accountId: string, variant: 'classic' | 'slim') =>
      ipcRenderer.invoke('skin:upload', accountId, variant),
    reset: (accountId: string) => ipcRenderer.invoke('skin:reset', accountId),
    setVariant: (accountId: string, variant: 'classic' | 'slim') =>
      ipcRenderer.invoke('skin:setVariant', accountId, variant),
  },
  cape: {
    list: (accountId: string) => ipcRenderer.invoke('cape:list', accountId),
    activate: (accountId: string, capeId: string) =>
      ipcRenderer.invoke('cape:activate', accountId, capeId),
    hide: (accountId: string) => ipcRenderer.invoke('cape:hide', accountId),
  },
  health: {
    check: (versionId) => ipcRenderer.invoke('health:check', versionId),
    repair: (id, versionId) => ipcRenderer.invoke('health:repair', id, versionId),
    repairAll: (versionId) => ipcRenderer.invoke('health:repairAll', versionId),
  },
  game: {
    launch: () => ipcRenderer.invoke('game:launch'),
    kill: () => ipcRenderer.invoke('game:kill'),
    running: () => ipcRenderer.invoke('game:running'),
    openDir: (dir) => ipcRenderer.invoke('game:openDir', dir),
    onLaunchProgress: (cb) => {
      const listener = (_e: unknown, p: Parameters<typeof cb>[0]) => cb(p)
      ipcRenderer.on('launcher:launchProgress', listener)
      return () => ipcRenderer.removeListener('launcher:launchProgress', listener)
    },
  },
  sakura: {
    status: () => ipcRenderer.invoke('sakura:status'),
    setToken: (token: string) => ipcRenderer.invoke('sakura:setToken', token),
    start: (id: number) => ipcRenderer.invoke('sakura:start', id),
    stop: (id: number) => ipcRenderer.invoke('sakura:stop', id),
  },
  mods: {
    list: (gameDir, versionId) => ipcRenderer.invoke('mods:list', gameDir, versionId),
    toggle: (filePath, enable) => ipcRenderer.invoke('mods:toggle', filePath, enable),
    remove: (filePath) => ipcRenderer.invoke('mods:remove', filePath),
    conflicts: (targetVersionId, fileName) =>
      ipcRenderer.invoke('mods:conflicts', targetVersionId, fileName),
    openDir: () => ipcRenderer.invoke('mods:openDir'),
    checkUpdates: (gameDir, versionId) => ipcRenderer.invoke('mods:checkUpdates', gameDir, versionId),
    update: (filePath, update) => ipcRenderer.invoke('mods:update', filePath, update),
    environment: (gameDir, versionId) => ipcRenderer.invoke('mods:environment', gameDir, versionId),
    updatePolicies: () => ipcRenderer.invoke('mods:updatePolicies'),
    setUpdatePolicy: (policy) => ipcRenderer.invoke('mods:setUpdatePolicy', policy),
    clearUpdatePolicy: (key) => ipcRenderer.invoke('mods:clearUpdatePolicy', key),
    clearAllUpdatePolicies: () => ipcRenderer.invoke('mods:clearAllUpdatePolicies'),
    enterSafeMode: (gameDir, versionId) => ipcRenderer.invoke('mods:enterSafeMode', gameDir, versionId),
    exitSafeMode: () => ipcRenderer.invoke('mods:exitSafeMode'),
    importFile: (filePath, gameDir, versionId, replace) =>
      ipcRenderer.invoke('mods:importFile', filePath, gameDir, versionId, replace),
    exportList: (gameDir, versionId) => ipcRenderer.invoke('mods:exportList', gameDir, versionId),
  },
  download: {
    list: () => ipcRenderer.invoke('download:list'),
    cancel: (id) => ipcRenderer.invoke('download:cancel', id),
    pause: (id) => ipcRenderer.invoke('download:pause', id),
    resume: (id) => ipcRenderer.invoke('download:resume', id),
    retry: (id) => ipcRenderer.invoke('download:retry', id),
    pauseAll: () => ipcRenderer.invoke('download:pauseAll'),
    resumeAll: () => ipcRenderer.invoke('download:resumeAll'),
    cancelAll: () => ipcRenderer.invoke('download:cancelAll'),
    clearFinished: () => ipcRenderer.invoke('download:clearFinished'),
    onChange: (cb) => {
      const listener = (_e: unknown, tasks: Parameters<typeof cb>[0]) => cb(tasks)
      ipcRenderer.on('download:tasks', listener)
      return () => ipcRenderer.removeListener('download:tasks', listener)
    },
  },
  launcher: {
    checkUpdate: () => ipcRenderer.invoke('launcher:checkUpdate'),
    downloadUpdate: (args: LauncherDownloadArgs) => ipcRenderer.invoke('launcher:downloadUpdate', args),
    applyUpdate: () => ipcRenderer.invoke('launcher:applyUpdate'),
    rollbackUpdate: () => ipcRenderer.invoke('launcher:rollbackUpdate'),
    updateStatus: () => ipcRenderer.invoke('launcher:updateStatus'),
    updateLog: () => ipcRenderer.invoke('launcher:updateLog'),
    openUpdateDir: () => ipcRenderer.invoke('launcher:openUpdateDir'),
    skipVersion: (version: string) => ipcRenderer.invoke('launcher:skipVersion', version),
    onUpdateAvailable: (cb: (update: LauncherUpdate) => void) => {
      const handler = (_e: unknown, update: LauncherUpdate) => cb(update)
      ipcRenderer.on('launcher:updateAvailable', handler)
      return () => ipcRenderer.removeListener('launcher:updateAvailable', handler)
    },
    onUpdateReady: (cb: (info: { version: string; message: string }) => void) => {
      const handler = (_e: unknown, info: { version: string; message: string }) => cb(info)
      ipcRenderer.on('launcher:updateReady', handler)
      return () => ipcRenderer.removeListener('launcher:updateReady', handler)
    },
  },
  dialog: {
    pickJava: () => ipcRenderer.invoke('dialog:pickJava'),
    pickDir: () => ipcRenderer.invoke('dialog:pickDir'),
  },
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    toggleMaximize: () => ipcRenderer.send('win:toggleMaximize'),
    close: () => ipcRenderer.send('win:close'),
    isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
  },
  log: {
    openFolder: () => ipcRenderer.invoke('log:openFolder'),
  },
  onLog: (cb: (line: LogLine) => void) => {
    const handler = (_e: unknown, line: LogLine) => cb(line)
    ipcRenderer.on('launcher:log', handler)
    return () => ipcRenderer.removeListener('launcher:log', handler)
  },
  onProgress: (cb: (p: DownloadProgress) => void) => {
    const handler = (_e: unknown, p: DownloadProgress) => cb(p)
    ipcRenderer.on('launcher:progress', handler)
    return () => ipcRenderer.removeListener('launcher:progress', handler)
  },
  onGameExit: (cb: (code: number | null) => void) => {
    const handler = (_e: unknown, code: number | null) => cb(code)
    ipcRenderer.on('launcher:gameExit', handler)
    return () => ipcRenderer.removeListener('launcher:gameExit', handler)
  },
}

contextBridge.exposeInMainWorld('api', api)
