import type {
  Account,
  JavaInfo,
  LaunchResult,
  LaunchProgress,
  LauncherConfig,
  LauncherUpdate,
  LauncherUpdateStatus,
  MemoryOptimizeResult,
  LocalVersion,
  ModEnvOverview,
  ModFile,
  ModUpdate,
  ModUpdatePolicy,
  RemoteVersion,
  SystemInfo,
  DownloadProgress,
  DeviceCodeInfo,
  LogLine,
  SkinInfo,
  CapeInfo,
  ResourceSearchResult,
  ResourceSource,
  ResourceVersion,
  ResourceType,
  SakuraStatus,
  SaveEntry,
  SaveBackup,
  CrashReport,
  ModDependency,
  DownloadTask,
  FavoriteUpdate,
  ResourceDetail,
  InstanceBackup,
  HealthReport,
  HealthCheckId,
  ModpackUpgradeResult,
  SaveHealthReport,
  DiskUsageReport,
  DiskCleanKind,
  DiskCleanResult,
  SharedListRecord,
} from './types'

export type Source = 'official' | 'bmclapi'

export interface ResourceSearchArgs {
  type: ResourceType
  source?: ResourceSource
  query?: string
  gameVersion?: string
  loader?: string
  offset?: number
  limit?: number
}

export interface ResourceInstallArgs {
  /** 下载任务中心显示名称 */
  title?: string
  projectId: string
  versionId?: string
  type: ResourceType
  source?: ResourceSource
  gameVersion?: string
  loader?: string
  /** 模组安装目标版本（该版本的 mods 目录） */
  targetVersionId?: string
  /** 已由用户统一确认的必需前置，先于主模组安装 */
  dependencies?: ResourceInstallArgs[]
  /** 用新下载的文件替换 mods 目录中的同名模组（删除旧版本文件） */
  replace?: boolean
}

export interface AccountState {
  accounts: Account[]
  currentId: string
}

export interface OpResult {
  ok: boolean
  message: string
  id?: string
}

/** 检查启动器更新的结果 */
export interface UpdateCheckResult {
  ok: boolean
  message: string
  update?: LauncherUpdate
}

/** 下载启动器更新包的参数 */
export interface LauncherDownloadArgs {
  assetUrl: string
  assetName?: string
  /** 发布方提供的 SHA256，下载后校验 */
  sha256?: string
  version?: string
  notes?: string
}

/** 托盘菜单动作：启动游戏或打开下载任务中心 */
export type TrayAction = 'launch' | 'tasks'

export interface LauncherApi {
  config: {
    get(): Promise<LauncherConfig>
    set(patch: Partial<LauncherConfig>): Promise<LauncherConfig>
  }
  system: {
    info(): Promise<SystemInfo>
    openExternal(url: string): Promise<void>
    /** 立即执行一次内存优化 */
    optimizeMemory(): Promise<MemoryOptimizeResult>
    /** 测速并返回更快的下载源 */
    testSource(): Promise<{ source: Source; officialMs: number; bmclapiMs: number }>
    /** 拖入文件的真实磁盘路径（Electron 32+ 需通过 webUtils 获取） */
    filePath(file: File): string
    /** 托盘菜单动作：启动游戏或打开下载任务 */
    onTrayAction(cb: (action: TrayAction) => void): () => void
  }
  appearance: {
    /** 选择并复制背景图片，返回新路径与预览图 */
    pickBackground(): Promise<{ ok: boolean; path?: string; dataUrl?: string; message?: string }>
    /** 读取当前背景图片的 data URL（空字符串表示无背景） */
    getBackground(): Promise<string>
  }
  accounts: {
    list(): Promise<AccountState>
    setCurrent(id: string): Promise<AccountState>
    remove(id: string): Promise<AccountState>
  }
  auth: {
    offline(name: string): Promise<AccountState>
    msWebLogin(clientId: string): Promise<AccountState>
    msDeviceCode(clientId: string): Promise<DeviceCodeInfo>
    msPoll(
      clientId: string,
      deviceCode: string,
      interval: number,
      expiresIn: number,
    ): Promise<AccountState>
    authlibLogin(server: string, username: string, password: string): Promise<AccountState>
  }
  versions: {
    list(gameDir?: string): Promise<LocalVersion[]>
    remove(gameDir: string | undefined, id: string): Promise<boolean>
    manifest(source: Source): Promise<RemoteVersion[]>
    install(id: string, gameDir: string | undefined, source: Source, name?: string): Promise<OpResult>
    installFabric(
      mcVersion: string,
      loaderVersion: string | undefined,
      gameDir: string | undefined,
      source: Source,
      name?: string,
    ): Promise<OpResult>
    fabricLoaders(mcVersion: string): Promise<Array<{ version: string; stable: boolean }>>
    installQuilt(
      mcVersion: string,
      loaderVersion: string | undefined,
      gameDir: string | undefined,
      source: Source,
      name?: string,
    ): Promise<OpResult>
    quiltLoaders(mcVersion: string): Promise<Array<{ version: string; stable: boolean }>>
    forgeVersions(mcVersion: string): Promise<string[]>
    neoforgeVersions(mcVersion: string): Promise<string[]>
    installForge(
      mcVersion: string,
      version: string | undefined,
      gameDir: string | undefined,
      source: Source,
      name?: string,
    ): Promise<OpResult>
    installNeoForge(
      mcVersion: string,
      version: string | undefined,
      gameDir: string | undefined,
      source: Source,
      name?: string,
    ): Promise<OpResult>
  }
  java: {
    detect(custom?: string, deep?: boolean): Promise<JavaInfo[]>
    probe(path: string): Promise<JavaInfo | null>
    /** 下载并解压指定大版本的 JDK，返回其 java 路径 */
    download(major: number): Promise<{ ok: boolean; message: string; path?: string }>
  }
  saves: {
    list(gameDir?: string, versionId?: string): Promise<SaveEntry[]>
    backup(
      saveId: string,
      gameDir?: string,
      versionId?: string,
    ): Promise<{ ok: boolean; message: string; file?: string }>
    backups(): Promise<SaveBackup[]>
    restore(
      file: string,
      gameDir?: string,
      versionId?: string,
    ): Promise<{ ok: boolean; message: string }>
    removeBackup(file: string): Promise<boolean>
    openDir(kind: 'game' | 'backup'): Promise<void>
    /** 存档体检：损坏区块、异常体积与缺失备份 */
    health(gameDir?: string, versionId?: string): Promise<SaveHealthReport>
  }
  crash: {
    /** 诊断最近一次启动（或指定版本）的异常退出 */
    diagnose(gameDir?: string, versionId?: string): Promise<CrashReport | null>
    /** 导出诊断包（启动器日志 + 更新日志 + 游戏日志 + 崩溃报告 + 配置脱敏与实例清单） */
    exportBundle(
      report: CrashReport | null,
      gameDir?: string,
    ): Promise<{ ok: boolean; message: string; file?: string }>
    /** 游戏异常退出后自动推送的诊断结果 */
    onCrashReport(cb: (report: CrashReport) => void): () => void
  }
  resources: {
    search(args: ResourceSearchArgs): Promise<ResourceSearchResult>
    versions(
      projectId: string,
      gameVersion?: string,
      loader?: string,
      source?: ResourceSource,
    ): Promise<ResourceVersion[]>
    install(args: ResourceInstallArgs): Promise<OpResult>
    /** 递归解析当前 Mod 的必需前置，并选择适配目标实例的文件 */
    dependencies(args: ResourceInstallArgs): Promise<ModDependency[]>
    /** 校验 CurseForge API Key 是否有效 */
    verifyKey(key: string): Promise<OpResult>
    /** 资源详情：简介正文、截图与外部链接 */
    detail(projectId: string, source?: ResourceSource, type?: ResourceType): Promise<ResourceDetail>
    /** CurseForge 单版本更新日志；Modrinth 的日志随版本列表返回 */
    changelog(projectId: string, versionId: string, source?: ResourceSource): Promise<string>
    /** 检查收藏资源是否有新版本 */
    favoritesCheck(): Promise<FavoriteUpdate[]>
  }
  modpack: {
    /** 弹出文件选择框并导入整合包（.mrpack / .zip） */
    import(gameDir: string | undefined, fallbackVersionId?: string): Promise<OpResult>
    /** 直接导入拖入窗口的整合包文件 */
    importFile(
      filePath: string,
      gameDir?: string,
      fallbackVersionId?: string,
    ): Promise<OpResult>
  }
  skin: {
    get(accountId: string, force?: boolean): Promise<SkinInfo>
    upload(accountId: string, variant: 'classic' | 'slim'): Promise<SkinInfo | null>
    reset(accountId: string): Promise<SkinInfo>
    setVariant(accountId: string, variant: 'classic' | 'slim'): Promise<SkinInfo>
  }
  cape: {
    list(accountId: string): Promise<CapeInfo[]>
    activate(accountId: string, capeId: string): Promise<CapeInfo[]>
    hide(accountId: string): Promise<CapeInfo[]>
  }
  game: {
    launch(): Promise<LaunchResult>
    kill(): Promise<void>
    running(): Promise<boolean>
    openDir(dir?: string): Promise<void>
    /** 订阅游戏启动进度，返回取消订阅函数 */
    onLaunchProgress(cb: (p: LaunchProgress) => void): () => void
  }
  sakura: {
    /** 刷新樱花穿透账号、客户端与隧道状态 */
    status(): Promise<SakuraStatus>
    /** 绑定或清空访问密钥，绑定时会验证密钥 */
    setToken(token: string): Promise<OpResult>
    start(id: number): Promise<OpResult>
    stop(id: number): Promise<OpResult>
  }
  mods: {
    list(gameDir: string | undefined, versionId?: string): Promise<ModFile[]>
    toggle(filePath: string, enable: boolean): Promise<boolean>
    remove(filePath: string): Promise<boolean>
    /** 检查目标实例 mods 目录中同名模组的其他版本文件 */
    conflicts(targetVersionId: string, fileName: string): Promise<string[]>
    openDir(): Promise<void>
    /** 检测可更新模组，返回 文件路径 → 更新信息 的映射 */
    checkUpdates(gameDir: string | undefined, versionId?: string): Promise<Record<string, ModUpdate>>
    /** 更新单个模组到指定版本，cancelled 表示用户取消了下载 */
    update(filePath: string, update: ModUpdate): Promise<{ ok: boolean; cancelled: boolean }>
    /** Mod 环境总览：同名重复与缺失前置 */
    environment(gameDir: string | undefined, versionId?: string): Promise<ModEnvOverview>
    /** 读取全部 Mod 更新策略 */
    updatePolicies(): Promise<ModUpdatePolicy[]>
    setUpdatePolicy(
      policy: Omit<ModUpdatePolicy, 'updatedAt'>,
    ): Promise<ModUpdatePolicy[]>
    clearUpdatePolicy(key: string): Promise<ModUpdatePolicy[]>
    clearAllUpdatePolicies(): Promise<ModUpdatePolicy[]>
    /** 安全模式：禁用全部 Mod，返回禁用数量 */
    enterSafeMode(gameDir: string | undefined, versionId?: string): Promise<number>
    exitSafeMode(): Promise<number>
    /** 拖入的 .jar 安装到当前实例；replace 为真时删除同名旧版本 */
    importFile(
      filePath: string,
      gameDir: string | undefined,
      versionId: string | undefined,
      replace: boolean,
    ): Promise<{ ok: boolean; message: string; conflicts?: string[] }>
    /** 导出 Mod 列表文本，返回保存路径（取消时为空字符串） */
    exportList(gameDir: string | undefined, versionId?: string): Promise<string>
  }
  instances: {
    backup(versionId?: string): Promise<{ ok: boolean; message: string; file?: string }>
    list(): Promise<InstanceBackup[]>
    restore(file: string, targetVersionId?: string): Promise<OpResult>
    import(targetVersionId?: string): Promise<OpResult>
    remove(file: string): Promise<boolean>
    openDir(): Promise<void>
    /** 选择新整合包并升级指定实例，保留存档、设置与用户自行安装的模组 */
    upgrade(versionId?: string): Promise<ModpackUpgradeResult>
    /** 直接使用拖入或指定的整合包升级实例 */
    upgradeFile(filePath: string, versionId?: string): Promise<ModpackUpgradeResult>
    /** 导出标准化实例包（zip），可选包含世界存档 */
    exportPackage(
      versionId?: string,
      includeSaves?: boolean,
    ): Promise<{ ok: boolean; message: string; file?: string }>
    /** 导入标准化实例包 */
    importPackage(targetVersionId?: string): Promise<OpResult>
  }
  disk: {
    /** 统计游戏目录与实例的磁盘占用，以及可清理项大小 */
    usage(versionId?: string): Promise<DiskUsageReport>
    /** 清理日志、崩溃报告、缓存与超过保留数量的旧备份 */
    clean(kinds: DiskCleanKind[], keepBackups?: number): Promise<DiskCleanResult>
  }
  /** 分享码：生成实例 / Mod 清单，并导入为只读清单 */
  share: {
    generate(args: {
      versionId: string
      kind: 'instance' | 'mods'
      mcVersion?: string
      loader?: string
    }): Promise<{ ok: boolean; message: string; code?: string }>
    /** 解析分享码并保存为只读清单 */
    import(code: string): Promise<{ ok: boolean; message: string; list?: SharedListRecord }>
    lists(): Promise<SharedListRecord[]>
    remove(id: string): Promise<boolean>
  }
  /** 配置云同步：WebDAV 文件地址或自建 HTTP 接口 */
  cloud: {
    upload(): Promise<{ ok: boolean; message: string }>
    download(): Promise<{ ok: boolean; message: string; applied?: number }>
  }
  health: {
    check(versionId?: string): Promise<HealthReport | null>
    repair(id: HealthCheckId, versionId?: string): Promise<OpResult>
    repairAll(versionId?: string): Promise<OpResult>
  }
  /** 下载任务中心：真实控制主进程中的下载与文件写入 */
  download: {
    list(): Promise<DownloadTask[]>
    cancel(id?: string): Promise<boolean>
    pause(id: string): Promise<boolean>
    resume(id: string): Promise<boolean>
    retry(id: string): Promise<OpResult>
    pauseAll(): Promise<number>
    resumeAll(): Promise<number>
    cancelAll(): Promise<number>
    clearFinished(): Promise<number>
    onChange(cb: (tasks: DownloadTask[]) => void): () => void
  }
  launcher: {
    /** 检查 GitHub Releases 是否有新版本（支持稳定 / 测试通道） */
    checkUpdate(): Promise<UpdateCheckResult>
    /** 下载更新包，校验 SHA256 后等待安装（进入下载队列） */
    downloadUpdate(args: LauncherDownloadArgs): Promise<OpResult>
    /** 立即安装已下载的更新并重启 */
    applyUpdate(): Promise<OpResult>
    /** 回滚到上一版本并重启 */
    rollbackUpdate(): Promise<OpResult>
    /** 更新状态：当前版本、待安装更新与可回滚版本 */
    updateStatus(): Promise<LauncherUpdateStatus>
    /** 更新过程日志（update.log） */
    updateLog(): Promise<string>
    /** 打开更新包与更新日志所在目录 */
    openUpdateDir(): Promise<void>
    /** 跳过指定版本，不再主动提示；传空字符串取消跳过 */
    skipVersion(version: string): Promise<string>
    /** 启动时检测到新版本的通知 */
    onUpdateAvailable(cb: (update: LauncherUpdate) => void): () => void
    /** 新版本已下载完成，将在退出启动器时自动安装 */
    onUpdateReady(cb: (info: { version: string; message: string }) => void): () => void
  }
  dialog: {
    pickJava(): Promise<string | null>
    pickDir(): Promise<string | null>
  }
  win: {
    minimize(): void
    toggleMaximize(): void
    close(): void
    isMaximized(): Promise<boolean>
  }
  log: {
    openFolder(): Promise<void>
  }
  onLog(cb: (line: LogLine) => void): () => void
  onProgress(cb: (p: DownloadProgress) => void): () => void
  onGameExit(cb: (code: number | null) => void): () => void
}
