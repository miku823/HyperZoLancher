# HyperZoLauncher

一个简洁的 Minecraft 启动器，基于 Electron + React + TypeScript 构建。
支持原版与主流模组加载器安装、正版 / 离线 / 外置登录、Modrinth 与 CurseForge 资源下载、整合包导入以及实时下载与启动进度显示。

- 版本：1.6.0
- 平台：Windows（仅提供便携版）
- 数据独立：便携版所有配置、账号、游戏文件都与 exe 放在同一目录，复制整个文件夹即可迁移

---

## 功能特性

### 账号

- 离线登录：自定义玩家名
- 微软正版登录：网页 OAuth2 + PKCE 授权，支持设备码作为备用方式
- Authlib 外置登录：兼容 LittleSkin 等 Yggdrasil 服务端
- 皮肤：微软账号自动拉取正版皮肤；离线账号上传 PNG 皮肤后，启动时通过本地皮肤服务 + authlib-injector 注入，游戏内同样生效
- 头像显示为皮肤头部的正面形象，而非完整贴图

### 版本管理

- 原版游戏下载：官方源 / BMCLAPI 镜像可选，安装前可自定义版本名称并检测重名
- 版本列表按正式版、快照版、远古版（Beta / Alpha）、愚人节版四类分组，标签显示各类数量，支持按版本号搜索
- 模组加载器：
  - Fabric：可选择 Loader 核心版本
  - Quilt：可选择 Loader 核心版本，安装流程与 Fabric 一致（同样支持可选下载 Fabric API）
  - Forge：可选择核心版本，通过官方安装器安装
  - NeoForge：可选择核心版本，通过官方安装器安装
  - 安装前可自定义版本名称（与游戏核心同规则校验与重名检测）
  - 各加载器安装页的 Minecraft 版本选择与原版下载一致：正式版 / 快照版 / 远古版 / 愚人节版分类标签 + 版本列表，点击即可选择
  - 加载器安装后会合并到对应游戏核心目录（`versions/<版本>`），与核心共用同一文件夹，启动器根据主类与依赖库自动识别加载器
  - 加载器信息会额外记录在版本目录的 `.loader.json`，核心被重新安装覆盖后仍能自动恢复，不会丢失
  - 合并完成后自动执行一次后台自检（校验主类、依赖库与客户端 jar，不启动游戏）
  - Fabric 安装页可选全部 Loader 版本（含测试版），并可选择同时下载 Fabric API 到该版本的 `mods` 目录
- 版本隔离：开启后每个版本使用独立的 `mods`、`saves`、`config` 等目录
- 版本独立设置：每个版本可单独指定内存上限、Java、JVM 参数、附加游戏参数、游戏目录、窗口大小、全屏、启动后保留窗口、版本隔离与启动前内存优化；未填写的项继续沿用全局设置，可一键恢复为全局设置
- 版本删除、打开版本目录、缺失主文件提示
- 非标准版本名识别：按多级元数据依次读取安装记录 / `clientVersion`、HMCL `patches`、FML 参数、继承版本、客户端下载地址、加载器依赖、`jar` 字段及 jar 内嵌 `version.json`，再结合本地核心与官方客户端 SHA1 比对，给出 Minecraft 官方版本号

### 资源下载

- 资源站切换：Modrinth / CurseForge
- 资源详情：简介正文、截图、版本历史与逐版本更新日志，详情内可直接安装；模组简介优先采用 MC 百科中文「概述」与配图，无条目时回退资源站原文
- 收藏夹：收藏模组 / 整合包等资源，一键检查收藏是否有新版本并标记已读
- 资源类型：模组、光影、材质包、整合包
- 支持按 Minecraft 版本与加载器筛选，搜索栏可一键重置关键词、游戏版本与加载器等全部筛选条件
- 模组名称采用内置的 MC 百科中文名数据库，以「中文名 · 英文原名」展示，中文名位于英文名前
- 模组搜索支持模糊字符比对：连续字符、非连续顺序字符与少量拼写错误均可匹配；平台无结果时自动扩大关键词召回后再筛选
- 中文搜索会先从 MC 百科索引查找对应 Modrinth / CurseForge slug，再转换为英文关键词查询
- 安装 Mod 前递归解析 Modrinth / CurseForge 必需前置，按目标实例的核心版本与加载器选择兼容文件，统一确认后随主 Mod 一起安装；已启用同名文件自动跳过，无法解决的依赖会明确列出
- 模组下载时只列出与所选文件兼容的已安装版本，由用户手动确认要写入的 `mods` 文件夹
- 游戏版本筛选采用「大版本 → 小版本」二级下拉，选择大版本后小版本列表自动更新
- 整合包导入：
  - `.mrpack`（Modrinth）
  - 通用 zip 整合包
  - CurseForge `manifest.json` 整合包

### 实例与存档备份

- 世界列表显示名称、大小、最近保存时间与存档版本，支持单独备份、恢复和删除；恢复前自动保留原有存档
- 完整实例备份包含 Mod、配置、存档、光影、材质包、游戏选项与版本核心文件，ZIP 可用于迁移和分享
- 支持导入实例备份并自定义版本名称；恢复同名版本前自动生成“恢复前”安全备份，恢复后启用版本隔离，避免影响其他实例
- 整合包升级：用新整合包直接升级已有实例，保留世界、游戏设置与自行安装的模组，升级前自动完整备份
- 存档体检：检查 `level.dat` 可读性、区块索引越界与文件体积异常，并提示缺少备份的世界
- 实例标准化导入导出：标准格式 zip（`instance.json` 清单 + `version/` + `game/`），可选择是否包含世界存档
- 磁盘占用：按实例与目录分项统计，一键清理游戏日志、崩溃报告、启动器缓存与旧备份（每组保留最近 3 个）

### 联机（樱花穿透）

- 新增独立「联机」页面，绑定樱花穿透访问密钥后即可读取账号与隧道列表
- 使用官方 `api.natfrp.com/v4` 接口，展示隧道节点、本地映射、在线状态和远程连接地址，一键复制地址
- 首次启动隧道时自动从官方接口下载当前 Windows 平台的 frpc 到启动器目录下的 `tools\sakura`（启动器启动时会自动创建 `tools` 文件夹），并校验文件大小与哈希
- 可直接启动 / 停止本地隧道；访问密钥不会写入日志，退出启动器或更换账号时自动关闭相关进程

### 模组管理

- 四类筛选：全部 / 已启用 / 未启用 / 可更新，标签栏与标题实时统计数量
- 启用 / 禁用只修改文件后缀（`.disabled`），不会删除文件
- 更新检测：优先按 jar 文件的 SHA1 在 Modrinth 反查所属项目，未收录时再用 Jar 指纹在 CurseForge 反查，提示同一游戏版本与加载器下的新版本；当前为正式版时只提示正式版更新
- 由用户自行决定是否更新：单个模组点「更新」，或在「可更新」中一键「全部更新」，更新后保留原有启用 / 禁用状态

### 启动与运行

- 全量 Java 检测：扫描系统环境变量、注册表、常见安装目录以及便携版 JDK
- 新版本首次启动自动写入默认选项：简体中文、关闭复述功能，无需手动初始化
- 按版本自动匹配 Java 版本（Java 8 / 17 / 21 等）
- 实时启动进度：下载与启动各阶段可见，游戏窗口出现后启动器才最小化
- 游戏运行中可在启动器内直接结束游戏
- 实时下载进度：百分比、速度、已下载 / 总字节数，切换页面后仍然可见
- 启动前自动体检 Java、客户端 jar、主类、依赖库与 Mod 文件；错误项阻止启动，主页右侧的「启动体检」也可手动检查并一键修复
- Java 修复会下载匹配运行时并写入版本设置；版本修复会下载并校验缺失文件；Mod 修复只禁用明确损坏或加载器不匹配的文件
- 下载任务常驻主页「启动体检」右侧的卡片，显示进行中数量与整体进度；点击卡片可全屏查看全部任务（版本、资源、整合包、Mod 更新、Java、启动器更新与环境修复），支持真实暂停 / 继续、取消、失败重试及批量管理
- 下载队列：默认最多 3 个任务同时下载，超出后排队等待并显示「排队中」，并发上限可在下载设置中调整（1–8）
- 暂停通过响应流背压停止文件写入，继续后恢复当前下载；取消会中断请求并清理未完成的半成品文件与目录
- 启动器版本更新：通过设置中的 GitHub 仓库检查 Releases 新版本，支持稳定 / 测试通道、定时检查与跳过指定版本
- 更新包校验 SHA256 后直接替换当前 exe（旧文件保留为 `.old` 备份），不调用后台脚本，桌面快捷方式保持不变；替换失败自动还原，成功后可回滚到上一版本
- 开启后台预下载后，发现新版本会在下载队列中自动下载，退出启动器时自动安装，也可立即安装并重启
- 内存优化：EmptyWorkingSet + GC 回收，可选择在游戏启动时自动执行

### 外观

- 主题模式：浅色 / 深色 / 跟随系统
- 自定义主题色
- 自定义背景图片，支持不透明度与模糊调节
- 界面动效开关：统一页面、弹窗、列表、Toast 与下载任务中心的分段过渡帧，并支持系统「减少动态效果」
- 背景图模式下控件保留足够底色，保证卡片与输入框内文字清晰

---

## 技术栈

| 分类 | 技术 |
| --- | --- |
| 桌面框架 | Electron 33 |
| 构建工具 | Vite 6 + vite-plugin-electron |
| 界面 | React 18 + TypeScript 5.7 |
| 状态管理 | Zustand 5 |
| 压缩处理 | adm-zip |
| 打包 | electron-builder 25（portable） |

---

## 目录结构

```
plain-launcher/
├─ electron/                 # 主进程
│  ├─ main.ts                # 应用入口、窗口与 IPC 注册
│  ├─ preload.ts             # 预加载脚本，暴露 window.api
│  ├─ env.ts                 # 便携版数据目录设置
│  └─ core/
│     ├─ accounts.ts         # 账号管理
│     ├─ auth/               # 微软 / Authlib 登录
│     │  ├─ microsoft.ts
│     │  ├─ msWebLogin.ts
│     │  └─ authlib.ts
│     ├─ config.ts           # 配置读写
│     ├─ versions.ts         # 版本列表、安装、删除
│     ├─ download.ts         # 带进度、暂停与取消的下载器
│     ├─ downloadTasks.ts    # 下载任务状态、重试与批量控制
│     ├─ dependencies.ts     # Mod 必需前置递归解析
│     ├─ instanceBackups.ts  # 完整实例备份与安全恢复
│     ├─ modpackUpgrade.ts   # 整合包升级（保留存档、设置与用户模组）
│     ├─ instancePackage.ts  # 实例包标准化导入导出
│     ├─ saveHealth.ts       # 存档区块与备份体检
│     ├─ diskUsage.ts        # 磁盘占用统计与清理
│     ├─ health.ts           # 启动前体检与文件修复
│     ├─ loaders.ts          # Fabric / Forge / NeoForge 安装
│     ├─ launch.ts           # 启动参数与进程管理
│     ├─ java.ts             # Java 检测与版本匹配
│     ├─ rules.ts            # 版本规则与依赖库解析
│     ├─ mods.ts             # 模组文件解析
│     ├─ modrinth.ts         # Modrinth API
│     ├─ curseforge.ts       # CurseForge API
│     ├─ modpack.ts          # 整合包导入
│     ├─ skin.ts             # 皮肤与头像
│     ├─ skinServer.ts       # 离线皮肤本地 Yggdrasil 服务
│     ├─ memory.ts           # 内存优化
│     ├─ gameWindow.ts       # 游戏窗口状态
│     ├─ http.ts             # 网络请求
│     ├─ log.ts              # 日志
│     └─ paths.ts            # 路径工具
├─ src/                      # 渲染进程
│  ├─ pages/                 # 首页 / 版本 / 资源 / 存档 / 设置等
│  ├─ components/            # 标题栏、侧边栏、账号弹窗、头像等
│  ├─ store/useStore.ts      # Zustand 状态
│  ├─ shared/                # 类型定义、IPC 封装、默认配置
│  ├─ utils/format.ts        # 格式化工具
│  └─ styles/                # 全局样式
├─ build/                    # 应用图标
├─ index.html
├─ package.json
├─ tsconfig.json
└─ vite.config.ts
```

---

## 开发

环境要求：Node.js 18+、Windows。

```bash
npm install
npm run dev
```

`npm run dev` 会同时启动 Vite 开发服务器与 Electron 主进程，修改渲染层代码支持热更新。

仅做类型检查：

```bash
npx tsc --noEmit
```

生产构建（生成 `dist/` 与 `dist-electron/`）：

```bash
npm run build
```

---

## 打包

项目只输出便携版：

```bash
npm run dist
```

产物路径：`release/HyperZoLauncher 1.1.0.exe`

如果 electron-builder 下载二进制文件较慢，可以先设置镜像与缓存目录再执行打包：

```powershell
$env:ELECTRON_BUILDER_CACHE = "$PWD\.eb-cache"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
node node_modules\electron-builder\cli.js --win portable --publish never
```

---

## 数据目录

便携版检测到 `PORTABLE_EXECUTABLE_DIR` 后，会把用户数据目录指向 exe 同级的 `HyperZoLauncher-Data`：

```
HyperZoLauncher 1.1.0.exe
HyperZoLauncher-Data/
├─ config.json          # 启动器配置
├─ accounts.json        # 账号信息
├─ logs/                # 运行日志
└─ ...
```

游戏文件默认存放于启动器所在目录下的 `.minecraft`：启动时自动检测，已存在则直接沿用，不存在则自动创建；若该目录不可写（例如放在受保护的系统目录），会自动退回系统用户目录下的 `.minecraft`。可在设置中自定义游戏目录。

---

## 配置说明

### 微软正版登录

启动器内置了一个 Azure 应用（客户端）ID，开箱即可登录。若要使用自己的应用：

1. 在 [Azure 门户](https://portal.azure.com/) 注册应用，账户类型选择支持个人 Microsoft 账号
2. 平台选择「移动和桌面应用程序」，启用公共客户端流
3. 重定向 URI 填写 `http://localhost`（启动器回调使用动态端口，无需填写端口与路径）
4. 将「应用程序(客户端) ID」填入设置页的微软登录配置

若登录失败，界面会提示具体的 AADSTS 错误码及中文说明。

### CurseForge

CurseForge 的搜索与下载接口需要 API Key。获取方式：

1. 访问 [CurseForge 开发者控制台](https://console.curseforge.com/) 申请 API Key
2. 在设置页填入 Key 并保存，程序会校验有效性
3. 未填写 Key 时自动使用社区 MCIM 公共代理（`mod.mcimirror.top`），不可用时回退 `api.curse.tools`

### 下载源

原版游戏下载支持「官方源」与「BMCLAPI 镜像」，默认使用 BMCLAPI，国内网络更稳定。

### 启动器更新

设置页「启动器信息与更新」使用源码内置的 `LAUNCHER_UPDATE_REPO` 常量，当前仓库为 `miku823/HyperZoLancher`，读取该仓库 GitHub Releases 的发布列表：

- 更新通道：稳定版只取正式发布，测试版包含预发布；检查频率可选仅启动时 / 每 12 小时 / 每天 / 每 3 天
- 支持跳过指定版本，跳过期间不主动提示；检查结果会汇总当前版本之后所有发布的说明，跨多个版本也能一次看清改动
- 下载完成后按发布附件提供的 SHA256 校验更新包，校验不一致时删除文件并提示重新下载
- 替换方式不再依赖 PowerShell 脚本：启动器把当前 exe 重命名为 `.old` 备份，新文件先写入同目录 `.incoming` 并校验大小，再原子改名到原路径；失败时立即还原，桌面快捷方式始终指向原路径
- 开启后台预下载后，检查到新版本即在下载队列中自动下载，退出启动器时自动安装；也可在设置页立即安装并重启
- 更新成功后保留上一版本备份，可在设置页回滚；回滚会复制备份回原路径并重启
- GitHub 直连失败或超时后自动切换 `gh-proxy.com` 镜像，也可在设置中填写自定义加速前缀，更新检查与更新包下载均支持回退，不关闭 HTTPS 证书校验
- 更新包、更新记录与 `update.log` 保存在启动器所在目录的 `update` 文件夹（该目录不可写时退回系统临时目录）；日志页「启动器更新」区块可查看更新记录，失败时给出手动下载入口与目录路径
- 发布时请把便携版产物（`HyperZoLauncher x.y.z.exe`）上传为 Release 附件，标签使用版本号（如 `1.1.0`、`v1.1.0` 或 `HyperZoLancher-v1.1.0`）；测试通道的版本请标记为 pre-release

---

## 已知限制

- Quilt 加载器使用官方 meta，暂未接入国内镜像
- CurseForge 整合包仅实现基础解压与 `manifest.json` 解析，复杂覆盖文件可能不完整
- 未签名可执行文件，部分杀毒软件可能误报，添加信任即可
- 仅提供 Windows 便携版，未构建安装包与其它平台版本

---

## 免责声明

本项目仅用于学习与技术交流，与 Mojang Studios、Microsoft、CurseForge、Modrinth 均无关联。
游戏本体、模组、材质、光影等资源版权归各自作者所有，请勿将本工具用于任何商业用途。
