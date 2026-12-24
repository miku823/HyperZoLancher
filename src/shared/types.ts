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
  /**
   * Minecraft 官方发布版本号，不是版本文件夹名称。
   * 自定义命名时优先比较版本 jar 与本地原版、Mojang 官方客户端的 SHA1，
   * 安装记录与继承关系作为回退；无法识别时为空字符串。
   */
  coreVersion?: string
}

export interface JavaInfo {
  path: string
  version: string
  major: number
  vendor: string
  arch: string
}

/** 单个版本的独立设置：只覆盖填写过的项，其余沿用全局设置 */
export interface VersionSettings {
  /** 内存上限（MB），未设置时沿用全局 */
  memoryMB?: number
  /** 该版本使用的 Java，空字符串表示跟随全局 */
  javaPath?: string
  /** 该版本额外的 JVM 参数，会与全局参数合并 */
  jvmArgs?: string
  /** 该版本额外的游戏参数（附加在启动参数末尾） */
  gameArgs?: string
  gameWidth?: number
  gameHeight?: number
  fullscreen?: boolean
  /** 启动后是否保留启动器窗口 */
  keepLauncherOpen?: boolean
  /** 该版本是否使用独立游戏目录 */
  versionIsolation?: boolean
  /** 启动前是否自动优化内存 */
  autoMemoryOptimize?: boolean
  /** 该版本独立的游戏目录，空字符串表示跟随全局 */
  gameDir?: string
  /** 版本备注，显示在版本列表 */
  note?: string
  /** 版本图标（emoji），为空时使用默认图标 */
  icon?: string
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
  /** 点击关闭按钮时隐藏到系统托盘，而不是退出 */
  closeToTray: boolean
  /** 下载完成、发现更新等事件弹出系统通知 */
  showNotifications: boolean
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
  /** 樱花穿透访问密钥，仅本机保存 */
  sakuraToken: string
  /** 各版本的独立设置，key 为版本 ID */
  versionSettings: Record<string, VersionSettings>
  /** 网络代理模式：跟随系统 / 自定义 / 直连 */
  proxyMode: ProxyMode
  /** 自定义代理地址，例如 http://127.0.0.1:7890 */
  proxyUrl: string
  /** 深度扫描记录到的 Java 路径，下次启动直接复用，无需再次全盘扫描 */
  javaDeepPaths: string[]
  /** 用户从列表移除的 Java 路径，自动检测时不再显示 */
  javaIgnoredPaths: string[]
  /** 进入模组页时是否自动检测更新 */
  autoCheckModUpdates: boolean
  /** 版本列表的自定义排序，版本 ID 按数组顺序靠前 */
  instanceOrder: string[]
  /** 同时执行的下载任务上限，超出后排队 */
  downloadConcurrency: number
  /** 收藏的资源（模组、整合包等） */
  favorites: ResourceFavorite[]
  /** 启动器更新通道：稳定版只取正式发布，测试版包含预发布 */
  updateChannel: 'stable' | 'beta'
  /** 除启动时检查外的定时检查间隔（小时），0 表示只在启动时检查 */
  updateCheckInterval: number
  /** 自定义 GitHub 加速前缀，空字符串使用内置镜像 */
  updateMirror: string
  /** 用户跳过（不再提示）的版本号 */
  skippedLauncherVersion: string
  /** 发现新版本后自动在后台下载，退出启动器时自动安装 */
  autoDownloadUpdates: boolean
  /** 云同步地址：WebDAV 文件地址或自建 HTTP 接口，空字符串表示未配置 */
  cloudSyncUrl: string
  /** 云同步用户名（Basic 认证，可留空） */
  cloudSyncUser: string
  /** 云同步密码（Basic 认证，可留空） */
  cloudSyncPassword: string
  /** 上次云同步成功时间 */
  cloudSyncLastAt: number
  /** 覆盖层实验：下载任务中心与提示使用统一浮层层级 */
  overlayEnabled: boolean
  /** 配置结构版本，由迁移层维护 */
  configVersion?: number
}

/** 收藏的资源条目 */
export interface ResourceFavorite {
  source: ResourceSource
  projectId: string
  title: string
  type: ResourceType
  iconUrl?: string
  addedAt: number
  /** 收藏或标记已读时记录的最新版本，用于更新提醒 */
  knownVersionId?: string
  knownVersionNumber?: string
}

/** 收藏资源的更新提醒结果 */
export interface FavoriteUpdate {
  projectId: string
  source: ResourceSource
  latestVersionId: string
  latestVersionNumber: string
  datePublished: string
  /** 与记录的版本不同，视为有更新 */
  hasUpdate: boolean
  error?: string
}

/** 资源详情：正文、截图与外部链接 */
export interface ResourceDetail {
  hit: ResourceHit
  /** 纯文本简介（Markdown / HTML 已转为纯文本，避免注入） */
  body: string
  gallery: Array<{ url: string; title?: string }>
  url?: string
  /** 简介来源：mcmod 表示中文简介来自 MC 百科，platform 为资源站原文 */
  bodySource?: 'mcmod' | 'platform'
}

export type ProxyMode = 'system' | 'custom' | 'off'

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

/** 正版账号已拥有的披风 */
export interface CapeInfo {
  id: string
  state: 'ACTIVE' | 'INACTIVE'
  url: string
  alias: string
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
  | 'update'
  | 'finish'
  | 'cancelled'
  | 'error'

export interface DownloadProgress {
  /** 对应的下载任务 ID，便于浮窗与任务中心联动 */
  taskId?: string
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

/** 模组可更新的目标版本（由 Modrinth 文件哈希反查得到） */
export interface ModUpdate {
  projectId: string
  versionId: string
  /** 可更新到的版本号 */
  versionNumber: string
  /** 当前安装的版本号 */
  currentVersionNumber: string
  gameVersions: string[]
  loaders: string[]
  fileName: string
  url: string
  /** 更新来源，CurseForge 的下载需要附带 API Key */
  source?: ResourceSource
}

export interface ModFile {
  fileName: string
  path: string
  size: number
  enabled: boolean
  displayName: string
  /** 文件名归一化后的同名判断键，用于匹配更新策略 */
  key?: string
  loader?: string
  version?: string
  /** 存在该字段代表检测到可用更新 */
  update?: ModUpdate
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
  /** 启动前体检未通过时返回完整报告 */
  health?: HealthReport
}

export interface SystemInfo {
  totalMemoryMB: number
  freeMemoryMB: number
  os: string
  arch: string
  cpu: string
  gameDir: string
  /** 启动器自身版本号，例如 1.0.9 */
  appVersion: string
}

/** 从 GitHub Releases 检测到的启动器更新 */
export interface LauncherUpdate {
  /** 最新版本号（去掉前缀 v），例如 1.0.4 */
  version: string
  /** 当前启动器版本 */
  current: string
  /** 发布标题 */
  name: string
  /** 发布说明（Markdown 原文，界面只展示纯文本摘要） */
  notes: string
  /** 发布页面地址 */
  htmlUrl: string
  /** 便携版安装包下载地址（可能为空） */
  assetUrl?: string
  assetName?: string
  publishedAt: string
  /** 测试通道中的预发布版本 */
  prerelease?: boolean
  /** 发布方提供的安装包 SHA256（十六进制），为空表示未提供 */
  sha256?: string
  /** 安装包大小（字节） */
  assetSize?: number
  /** 该版本已被用户跳过，不再主动提示 */
  skipped?: boolean
  /** 汇总的发布条目数量（从当前版本之后的全部发布） */
  releaseCount?: number
}

/** 已下载、等待退出时安装的更新 */
export interface PendingLauncherUpdate {
  version: string
  /** 更新包本地路径 */
  file: string
  size: number
  downloadedAt: number
}

/** 启动器更新状态：当前版本、待安装更新与可回滚的上一版本 */
export interface LauncherUpdateStatus {
  current: string
  channel: 'stable' | 'beta'
  /** 更新包与更新日志所在目录 */
  updateDir: string
  logPath: string
  pending?: PendingLauncherUpdate
  /** 可回滚的上一版本（由上次成功更新保留） */
  backup?: { version: string; path: string; installedAt: number }
  /** 上次更新失败原因 */
  lastError?: string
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

export interface SakuraTunnel {
  id: number
  name: string
  protocol: string
  localHost: string
  localPort: number
  remoteHost: string
  remotePort: number
  node: string
  running: boolean
  status: string
}

export interface SakuraStatus {
  configured: boolean
  username: string
  clientReady: boolean
  tunnels: SakuraTunnel[]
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
  /** MC 百科中文译名，展示时作为英文原名前的前缀 */
  chineseName?: string
}

export interface ResourceFile {
  url: string
  filename: string
  size: number
  primary: boolean
}

export interface ResourceDependencyRef {
  projectId: string
  versionId?: string
  type: 'required' | 'optional' | 'incompatible' | 'embedded'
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
  dependencies?: ResourceDependencyRef[]
  /** 该版本的更新日志（Modrinth 直接提供，CurseForge 按需单独获取） */
  changelog?: string
}

/** 安装模组前解析出的前置依赖及兼容文件 */
export interface ModDependency {
  projectId: string
  source: ResourceSource
  title: string
  required: boolean
  version: ResourceVersion | null
  /** 目标实例中已存在同名文件，无需重复下载 */
  installed: boolean
  error?: string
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

/** 单个存档（世界） */
export interface SaveEntry {
  /** 存档文件夹名，作为唯一标识 */
  id: string
  /** 世界显示名称，读不到时回退为文件夹名 */
  name: string
  path: string
  /** 总字节数 */
  size: number
  /** 最近修改时间戳 */
  lastPlayed: number
  /** 存档最近一次保存时的游戏版本 */
  versionName?: string
}

/** 存档备份文件 */
export interface SaveBackup {
  /** 备份文件绝对路径 */
  file: string
  /** 备份对应的存档名 */
  name: string
  size: number
  time: number
}

/** 崩溃诊断结论 */
export interface CrashFinding {
  level: 'error' | 'warn' | 'info'
  title: string
  detail: string
  suggestion: string
}

/** 一次异常退出的诊断结果 */
export interface CrashReport {
  time: number
  exitCode: number | null
  versionId: string
  findings: CrashFinding[]
  /** 游戏日志尾部内容 */
  logTail: string
  /** 崩溃报告文件（若能找到） */
  crashFile?: string
  /** 游戏日志文件路径 */
  logFile?: string
}

export type DownloadTaskStatus = 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
export type DownloadTaskKind =
  | 'version'
  | 'resource'
  | 'modpack'
  | 'mod-update'
  | 'java'
  | 'launcher-update'
  | 'repair'
  | 'sakura'

/** 可重放的任务描述，用于重启后继续未完成的下载 */
export interface DownloadTaskRestore {
  kind: DownloadTaskKind
  args: Record<string, unknown>
}

/** 主进程内保留下载任务；失败任务在本次启动器运行期间可重试 */
export interface DownloadTask {
  id: string
  kind: DownloadTaskKind
  title: string
  status: DownloadTaskStatus
  progress: DownloadProgress
  createdAt: number
  updatedAt: number
  error?: string
  message?: string
  /** 由上次运行恢复的记录 */
  restored?: boolean
  /** 有该字段时，重启后可通过「继续下载」重新执行 */
  restore?: DownloadTaskRestore
}

/** Mod 更新策略：按 mods 文件名键记录，忽略单次版本或永久锁定 */
export interface ModUpdatePolicy {
  /** mods 文件名归一化后的键 */
  key: string
  fileName: string
  mode: 'ignore' | 'lock'
  /** 忽略时记录的候选版本，出现更新的版本会重新提示 */
  versionId?: string
  versionNumber?: string
  /** 检测时识别到的 Modrinth 项目 ID */
  projectId?: string
  updatedAt: number
}

/** Mod 环境总览 */
export interface ModEnvOverview {
  duplicates: Array<{ name: string; files: string[] }>
  missingDeps: Array<{ mod: string; requires: string[] }>
}

export interface InstanceBackup {
  file: string
  name: string
  versionId: string
  coreVersion: string
  size: number
  time: number
}

/** 整合包升级结果 */
export interface ModpackUpgradeResult {
  ok: boolean
  message: string
  versionId?: string
  /** 升级前自动生成的完整实例备份 */
  backupFile?: string
  /** 从旧实例保留的自行安装模组数量 */
  keptMods?: number
  /** 新整合包名称 */
  packName?: string
}

/** 存档体检发现的单条问题 */
export interface SaveIssue {
  level: 'error' | 'warn' | 'info'
  title: string
  detail: string
  /** 修复建议 */
  suggestion: string
}

/** 单个存档的体检结果 */
export interface SaveHealthEntry {
  id: string
  name: string
  path: string
  size: number
  lastPlayed: number
  versionName?: string
  /** 该存档的整体状态 */
  status: 'ok' | 'warn' | 'error'
  issues: SaveIssue[]
  /** 是否存在对应备份 */
  hasBackup: boolean
}

/** 存档体检报告 */
export interface SaveHealthReport {
  time: number
  /** 没有 error 级问题 */
  ok: boolean
  entries: SaveHealthEntry[]
  totalSize: number
  errorCount: number
  warnCount: number
}

/** 导出的实例包信息 */
export interface InstancePackageInfo {
  file: string
  name: string
  versionId: string
  mcVersion?: string
  loader?: string
  size: number
  time: number
}

/** 分享清单中的单个模组条目 */
export interface SharedModEntry {
  /** 模组文件名，例如 sodium-fabric-0.5.8.jar */
  file: string
  /** 是否处于禁用状态（原文件带 .disabled 后缀） */
  disabled?: boolean
}

/** 可分享的只读清单：实例清单或 Mod 清单 */
export interface SharedListPayload {
  kind: 'instance' | 'mods'
  versionId: string
  mcVersion: string
  loader: string
  mods: SharedModEntry[]
  createdAt: number
  note?: string
}

/** 已导入的只读清单记录 */
export interface SharedListRecord extends SharedListPayload {
  id: string
  file: string
}

/** 单个实例的磁盘占用 */
export interface InstanceDiskUsage {
  versionId: string
  total: number
  mods: number
  saves: number
  logs: number
}

/** 磁盘占用分项 */
export interface DiskUsagePart {
  key: string
  label: string
  size: number
}

export type DiskCleanKind = 'logs' | 'crashReports' | 'cache' | 'oldBackups'

/** 磁盘占用报告 */
export interface DiskUsageReport {
  time: number
  gameDir: string
  total: number
  parts: DiskUsagePart[]
  instances: InstanceDiskUsage[]
  /** 可清理项及其大小 */
  cleanable: Record<DiskCleanKind, number>
}

/** 清理结果 */
export interface DiskCleanResult {
  ok: boolean
  message: string
  /** 释放的字节数 */
  freed: number
  /** 各清理项释放的字节数 */
  detail: Array<{ kind: DiskCleanKind; freed: number }>
}

export type HealthCheckId = 'java' | 'version' | 'mods' | 'memory' | 'disk'
export interface HealthCheck {
  id: HealthCheckId
  title: string
  status: 'ok' | 'warn' | 'error'
  message: string
  detail: string
  /** 是否存在可自动执行的修复动作 */
  repairable: boolean
}

export interface HealthReport {
  versionId: string
  time: number
  /** 没有 error 级问题时允许启动 */
  ok: boolean
  checks: HealthCheck[]
}
