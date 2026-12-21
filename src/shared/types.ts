export type VersionType = 'release' | 'snapshot' | 'old_beta' | 'old_alpha' | 'custom'

export type LoaderType = 'vanilla' | 'forge' | 'neoforge' | 'fabric' | 'quilt' | 'optifine' | 'unknown'

export interface LocalVersion {
  id: string
  type: VersionType
  releaseTime: string
  javaVersion?: number
  loader: LoaderType
  /** 实际磁盘上的版本文件夹路径 */
  dir: string
  /** 是否有客户端 jar */
  hasJar: boolean
  /** 继承的父版本 ID（Forge / Fabric 等） */
  inheritsFrom?: string
  size: number
}

export interface JavaInfo {
  path: string
  version: string
  major: number
  vendor: string
  arch: string
}

export interface LauncherConfig {
  playerName: string
  selectedVersion: string
  /** 内存上限（MB） */
  memoryMB: number
  autoMemory: boolean
  javaPath: string
  /** 自定义 JVM 参数（空格分隔） */
  jvmArgs: string
  gameWidth: number
  gameHeight: number
  fullscreen: boolean
  downloadSource: 'official' | 'bmclapi'
  themeColor: string
  /** 旧字段：是否深色（保留兼容，实际由 themeMode 决定） */
  darkMode: boolean
  /** 主题模式：浅色 / 深色 / 跟随系统 */
  themeMode: 'light' | 'dark' | 'system'
  /** 自定义背景图片绝对路径，空字符串表示无背景 */
  backgroundImage: string
  /** 背景不透明度 0-100 */
  backgroundOpacity: number
  /** 背景模糊半径 0-30 */
  backgroundBlur: number
  /** 是否启用界面动效 */
  animations: boolean
  /** 启动游戏时自动执行内存优化 */
  autoMemoryOptimize: boolean
  /** 自定义游戏目录，空表示使用默认 */
  gameDir: string
  /** 选中版本使用的 Java，key 为版本 ID */
  versionJava: Record<string, string>
  /** 隐藏启动后不关闭启动器 */
  keepLauncherOpen: boolean
  showGameLog: boolean
  /** 版本隔离：每个版本使用独立的游戏目录（mods/存档/配置互不影响） */
  versionIsolation: boolean
  /** 当前登录的账号 ID */
  currentAccountId: string
  /** 微软登录 Azure 应用 Client ID */
  microsoftClientId: string
  /** 外置登录站点地址 */
  authlibServer: string
  /** CurseForge API Key（无 Key 时使用公共镜像，可能受限） */
  curseforgeApiKey: string
}

export type AccountType = 'offline' | 'microsoft' | 'authlib'

export interface Account {
  id: string
  type: AccountType
  name: string
  uuid: string
  accessToken: string
  refreshToken?: string
  clientToken?: string
  /** 外置登录：站点 API 根地址 */
  authlibUrl?: string
  /** 外置登录：站点显示名 */
  authlibName?: string
  /** 令牌过期时间戳（毫秒），0 表示不过期 */
  expiresAt: number
}

export interface DeviceCodeInfo {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
  message: string
}

/** 账号皮肤信息 */
export interface SkinInfo {
  accountId: string
  /** 皮肤 PNG 的 data URL；null 表示该账号没有皮肤或无法获取 */
  dataUrl: string | null
  /** 远程皮肤地址 */
  skinUrl?: string
  /** 披风地址 */
  capeUrl?: string
  /** 手臂模型 */
  variant: 'classic' | 'slim'
  /** 皮肤贴图尺寸，用于裁剪头部（HD 皮肤为 128） */
  texWidth?: number
  texHeight?: number
  /** 皮肤来源，local 表示离线账号上传的本地头像 */
  source: 'mojang' | 'authlib' | 'local' | 'none'
  fetchedAt: number
}

export interface AuthlibProfile {
  name: string
  id: string
  accessToken: string
  clientToken: string
  serverName: string
}

export type DownloadStage =
  | 'prepare'
  | 'manifest'
  | 'client'
  | 'libraries'
  | 'assets'
  | 'natives'
  | 'installer'
  | 'resource'
  | 'modpack'
  | 'finish'
  | 'error'

export interface DownloadProgress {
  stage: DownloadStage
  message: string
  current: number
  total: number
  /** 当前下载的文件名 */
  file?: string
  /** 字节速率 */
  speed?: number
  /** 当前文件已下载字节数（大文件下载时提供） */
  bytesDone?: number
  /** 当前文件总字节数（服务端未提供时为 0） */
  bytesTotal?: number
}

export interface RemoteVersion {
  id: string
  type: VersionType
  releaseTime: string
  url: string
}

export interface ModFile {
  fileName: string
  path: string
  size: number
  enabled: boolean
  displayName: string
  loader?: string
  version?: string
}

export type LogLevel = 'info' | 'warn' | 'error' | 'game'

export interface LogLine {
  level: LogLevel
  text: string
  time: number
}

export interface LaunchResult {
  ok: boolean
  message: string
  pid?: number
}

export interface SystemInfo {
  totalMemoryMB: number
  freeMemoryMB: number
  os: string
  arch: string
  cpu: string
  gameDir: string
}

/** 可下载资源类型（对应 Modrinth 的 project_type） */
export type ResourceType = 'mod' | 'shader' | 'resourcepack' | 'modpack'

/** 资源来源站点 */
export type ResourceSource = 'modrinth' | 'curseforge'

export type LaunchStage =
  | 'account'
  | 'prepare'
  | 'spawn'
  | 'waiting'
  | 'window'
  | 'exit'
  | 'error'

/** 游戏启动的实时进度 */
export interface LaunchProgress {
  stage: LaunchStage
  message: string
  /** 0-100 */
  percent: number
}

/** 内存优化结果 */
export interface MemoryOptimizeResult {
  ok: boolean
  message: string
  /** 估算释放的可用内存（MB） */
  freedMB: number
}

export interface ResourceHit {
  id: string
  slug: string
  title: string
  description: string
  iconUrl?: string
  author?: string
  downloads: number
  follows: number
  categories: string[]
  versions: string[]
  projectType: ResourceType
}

export interface ResourceFile {
  url: string
  filename: string
  size: number
  primary: boolean
}

export interface ResourceVersion {
  id: string
  name: string
  versionNumber: string
  gameVersions: string[]
  loaders: string[]
  files: ResourceFile[]
  datePublished: string
  downloads: number
}

export interface ResourceSearchResult {
  hits: ResourceHit[]
  total: number
}

export interface ModpackImportResult {
  ok: boolean
  message: string
  versionId?: string
  name?: string
  /** 整合包依赖的加载器信息，便于界面展示 */
  loader?: string
  mcVersion?: string
}
