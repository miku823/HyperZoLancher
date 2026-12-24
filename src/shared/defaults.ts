import type { LauncherConfig } from './types'

/** 内置的 Azure 应用（客户端）ID，用于微软正版登录，可在设置中修改 */
export const DEFAULT_MICROSOFT_CLIENT_ID = 'c5f56217-9a47-43dc-87a9-30546a8077e3'
/** 启动器更新仓库，直接内置在源码中 */
export const LAUNCHER_UPDATE_REPO = 'miku823/HyperZoLancher'

export const DEFAULT_CONFIG: LauncherConfig = {
  playerName: 'Steve',
  selectedVersion: '',
  memoryMB: 4096,
  autoMemory: true,
  javaPath: '',
  jvmArgs: '',
  gameWidth: 1280,
  gameHeight: 720,
  fullscreen: false,
  downloadSource: 'bmclapi',
  themeColor: '#0a84ff',
  darkMode: false,
  themeMode: 'light',
  backgroundImage: '',
  backgroundOpacity: 40,
  backgroundBlur: 0,
  animations: true,
  autoMemoryOptimize: false,
  gameDir: '',
  versionJava: {},
  keepLauncherOpen: false,
  showGameLog: true,
  versionIsolation: false,
  currentAccountId: '',
  microsoftClientId: DEFAULT_MICROSOFT_CLIENT_ID,
  authlibServer: 'https://littleskin.cn/api/yggdrasil',
  curseforgeApiKey: '',
  sakuraToken: '',
  versionSettings: {},
  proxyMode: 'system',
  proxyUrl: '',
  javaDeepPaths: [],
  javaIgnoredPaths: [],
  autoCheckModUpdates: true,
  instanceOrder: [],
  downloadConcurrency: 3,
  favorites: [],
}
