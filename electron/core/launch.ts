import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import {
  APP_DIR,
  assetsDir,
  ensureDir,
  isolatedGameDir,
  librariesDir,
  resolveGameDir,
  versionsDir,
} from './paths'
import { findClientJar, mavenToPath, resolveVersionJson, type RawVersionJson } from './versions'
import { checkRules, resolveArgs } from './rules'
import { log } from './log'
import { detectJava, probeJava, requiredJavaMajor } from './java'
import type { LaunchResult } from '../../src/shared/types'

/** 短路径缓存：同一路径在一次启动中只解析一次 */
const shortPathCache = new Map<string, string>()

/**
 * 转换为 Windows 8.3 短路径：
 * JVM 参数里的中文与空格容易在其他编码下失真，短路径是纯 ASCII，可避免 classpath、
 * natives、gameDir 在 Forge 的 ignoreList 与参数解析中失配。非 Windows 或卷未启用
 * 8.3 名称时原样返回。
 */
function toShortPath(p: string): string {
  if (process.platform !== 'win32' || !p || /^[\x00-\x7F]*$/.test(p)) return p
  const cached = shortPathCache.get(p)
  if (cached) return cached
  let result = p
  try {
    const out = execFileSync('cmd', ['/d', '/c', `for %I in ("${p}") do @echo %~sI`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    })
    const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || ''
    if (line && !/[^\x00-\x7F]/.test(line)) result = line
  } catch {
    /* 卷未启用 8.3 名称时保持原路径 */
  }
  shortPathCache.set(p, result)
  return result
}

export interface LaunchAccount {
  name: string
  uuid: string
  accessToken: string
  userType: 'msa' | 'mojang' | 'legacy'
  /** 外置登录站点地址，存在时注入 authlib-injector */
  authlibUrl?: string
  /** authlib-injector.jar 本地路径 */
  authlibJar?: string
  /** 离线皮肤本地服务地址，存在时注入 authlib-injector 读取本机皮肤 */
  skinServerUrl?: string
  /** 用于离线皮肤注入的 authlib-injector.jar 路径 */
  skinJar?: string
}

export interface LaunchOptions {
  versionId: string
  account: LaunchAccount
  javaPath?: string
  memoryMB: number
  gameDir?: string
  jvmArgs?: string
  width: number
  height: number
  fullscreen: boolean
  /** 版本隔离：游戏目录切换到 versions/<版本名>/ */
  versionIsolation?: boolean
  /** 版本独立设置中的额外游戏参数（空格分隔） */
  extraGameArgs?: string
  /** 启动阶段回调，用于向界面报告实时进度 */
  onStage?: (message: string, percent?: number) => void
}

export function offlineUuid(name: string): string {
  const hex = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest('hex')
  const chars = hex.split('')
  chars[12] = '3'
  chars[16] = ((parseInt(chars[16], 16) & 0x3) | 0x8).toString(16)
  const s = chars.join('')
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}

/** 依赖去重键：同 group:artifact 的同一 classifier 视为同一库 */
function libKey(name: string): string {
  const [group, artifact, , classifier] = name.split(':')
  return `${group}:${artifact}:${classifier || ''}`.toLowerCase()
}

interface BuildResult {
  javaArgs: string[]
  mainClass: string
  gameArgs: string[]
  classpath: string
  nativesDir: string
  /** 启动前缺失的依赖库，供界面提示 */
  missingLibraries: string[]
}

export function buildLaunchCommand(
  json: RawVersionJson,
  opts: {
    versionId: string
    account: LaunchAccount
    /** .minecraft 根目录：库、资源、版本都从这里读 */
    rootDir: string
    /** 实际游戏目录（版本隔离时是 versions/<版本名>） */
    gameDir: string
    memoryMB: number
    jvmArgs?: string
    width: number
    height: number
    fullscreen: boolean
  },
): BuildResult {
  const { versionId, gameDir, rootDir, account } = opts
  const libRoot = librariesDir(rootDir)
  const nativesDir = ensureDir(path.join(versionsDir(rootDir), versionId, 'natives'))
  const assetRoot = assetsDir(rootDir)

  // ---- classpath ----
  const cpEntries: string[] = []
  const missing: string[] = []
  // 同一 group:artifact(:classifier) 只保留后出现的版本：
  // 合并加载器时父版本库在前、加载器库在后，避免同一依赖的两个版本同时进 classpath
  const selected = new Map<string, string>()
  for (const lib of json.libraries || []) {
    if (!checkRules(lib.rules)) continue
    if (lib.natives) continue
    const artifact = lib.downloads?.artifact
    const candidates: string[] = []
    if (artifact?.path) candidates.push(path.join(libRoot, artifact.path.replace(/\//g, path.sep)))
    if (lib.name) {
      candidates.push(path.join(libRoot, mavenToPath(lib.name).replace(/\//g, path.sep)))
      // Forge 的 universal 等带 classifier 的坐标，安装器目录里通常不带 classifier 后缀
      const parts = lib.name.split(':')
      if (parts.length >= 4) {
        candidates.push(path.join(libRoot, mavenToPath(parts.slice(0, 3).join(':')).replace(/\//g, path.sep)))
      }
    }
    const full = candidates.find((item) => fs.existsSync(item))
    if (!full) {
      missing.push(lib.name || artifact?.path || '未知依赖')
      continue
    }
    const key = lib.name ? libKey(lib.name) : full.toLowerCase()
    if (selected.has(key)) selected.delete(key)
    selected.set(key, full)
  }
  cpEntries.push(...selected.values())
  if (missing.length) {
    log('warn', `缺少 ${missing.length} 个依赖库，可能导致启动失败：${missing.slice(0, 5).join(', ')}…`)
  }
  const clientJar = findClientJar(rootDir, versionId)
  // 中文路径会让 JVM 参数与 -DignoreList 的编码不一致，Forge 会因此加载不到重映射后的游戏类；
  // 客户端 jar 复制一份到纯 ASCII 的运行时目录，保证 classpath 与 ignoreList 中的名字一致
  let launchVersionName = versionId
  if (clientJar) {
    if (/[^\x00-\x7F]/.test(clientJar)) {
      const runtimeDir = ensureDir(path.join(APP_DIR, 'runtime'))
      const name = `client-${crypto
        .createHash('sha1')
        .update(clientJar.toLowerCase())
        .digest('hex')
        .slice(0, 12)}.jar`
      const target = path.join(runtimeDir, name)
      if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(clientJar).size) {
        fs.copyFileSync(clientJar, target)
      }
      cpEntries.push(target)
      launchVersionName = name.slice(0, -4)
    } else {
      cpEntries.push(clientJar)
    }
  } else log('warn', '未找到客户端 jar，启动可能失败')

  const classpath = cpEntries.map(toShortPath).join(path.delimiter)
  const assetIndex = json.assetIndex?.id || json.assets || 'legacy'

  const vars: Record<string, string> = {
    auth_player_name: account.name,
    version_name: launchVersionName,
    game_directory: toShortPath(gameDir),
    assets_root: toShortPath(assetRoot),
    game_assets: toShortPath(path.join(assetRoot, 'virtual', 'legacy')),
    assets_index_name: assetIndex,
    auth_uuid: account.uuid,
    auth_access_token: account.accessToken || '0',
    auth_session: account.accessToken ? `token:${account.accessToken}` : '-',
    user_type: account.userType,
    version_type: json.type || 'release',
    natives_directory: toShortPath(nativesDir),
    launcher_name: 'HyperZoLauncher',
    launcher_version: '1.0.0',
    classpath,
    classpath_separator: path.delimiter,
    library_directory: toShortPath(libRoot),
    resolution_width: String(opts.width),
    resolution_height: String(opts.height),
    user_properties: '{}',
    auth_xuid: '0',
    clientid: '0',
    auth_player_uuid: account.uuid,
  }

  const applyVars = (s: string) =>
    s.replace(/\$\{([^}]+)\}/g, (whole, key: string) => (key in vars ? vars[key] : whole))

  // ---- JVM 参数 ----
  const features = {
    is_demo_user: false,
    has_custom_resolution: opts.width > 0 && opts.height > 0,
    has_quick_plays_support: false,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: false,
    is_quick_play_realms: false,
  }

  const userJvm = (opts.jvmArgs || '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean)

  const javaArgs: string[] = []
  if (opts.memoryMB > 0) {
    javaArgs.push(`-Xmx${opts.memoryMB}M`)
  }
  javaArgs.push('-Dfile.encoding=UTF-8')
  javaArgs.push(...userJvm.filter((a) => !/^-Xm[xns]/.test(a) && !a.startsWith('-Dfile.encoding')))

  // 外置登录：注入 authlib-injector
  if (account.authlibUrl && account.authlibJar && fs.existsSync(account.authlibJar)) {
    javaArgs.push(`-javaagent:${account.authlibJar}=${account.authlibUrl}`)
  }

  // 离线皮肤：注入本地皮肤服务，让游戏读取本机保存的皮肤
  if (account.skinServerUrl && account.skinJar && fs.existsSync(account.skinJar)) {
    javaArgs.push(`-javaagent:${account.skinJar}=${account.skinServerUrl}`)
    javaArgs.push('-Dauthlibinjector.side=client')
    javaArgs.push('-Dauthlibinjector.noShowServerName')
  }

  let jvmFromJson: string[] = []
  if (json.arguments?.jvm) {
    jvmFromJson = resolveArgs(json.arguments.jvm, features).map(applyVars)
  }
  // 确保最终带上 -Djava.library.path 与 -cp
  const joined = jvmFromJson.join(' ')
  if (!joined.includes('-Djava.library.path')) {
    javaArgs.push(`-Djava.library.path=${nativesDir}`)
  }
  javaArgs.push(...jvmFromJson)
  if (!/-cp|-classpath/.test(joined)) {
    javaArgs.push('-cp', classpath)
  }

  // ---- 游戏参数 ----
  let gameArgs: string[] = []
  if (json.arguments?.game) {
    gameArgs = resolveArgs(json.arguments.game, features).map(applyVars)
  } else if (json.minecraftArguments) {
    gameArgs = json.minecraftArguments.split(/\s+/).filter(Boolean).map(applyVars)
  } else {
    gameArgs = [
      '--username',
      account.name,
      '--version',
      versionId,
      '--gameDir',
      gameDir,
      '--assetsDir',
      assetRoot,
      '--assetIndex',
      assetIndex,
      '--uuid',
      vars.auth_uuid,
      '--accessToken',
      '0',
      '--userType',
      'legacy',
      '--versionType',
      json.type || 'release',
    ].map(applyVars)
  }

  if (opts.fullscreen && !gameArgs.includes('--fullscreen')) {
    gameArgs.push('--fullscreen')
  }

  const mainClass = json.mainClass || 'net.minecraft.client.main.Main'
  // Forge / NeoForge 的启动目标由版本信息提供，缺失时给出可操作的提示
  if (/modlauncher|BootstrapLauncher/i.test(mainClass) && !gameArgs.includes('--launchTarget')) {
    log('warn', '加载器版本信息缺少 --launchTarget 参数，可能需要在版本页重新安装加载器')
  }
  return { javaArgs, mainClass, gameArgs, classpath, nativesDir, missingLibraries: missing }
}

let runningProcess: ChildProcess | null = null
let exitHandler: ((code: number | null) => void) | null = null

export function setGameExitHandler(fn: (code: number | null) => void) {
  exitHandler = fn
}

export function isGameRunning() {
  return !!runningProcess && runningProcess.exitCode === null
}

export function killGame() {
  if (runningProcess && runningProcess.exitCode === null) {
    runningProcess.kill()
    runningProcess = null
    log('warn', '已终止游戏进程')
  }
}

/**
 * 首次进入某个游戏目录前写入默认选项：
 * 简体中文 + 关闭复述功能，避免每个新版本都要重新初始化设置。
 */
export function ensureDefaultGameOptions(gameDir: string): void {
  const p = path.join(gameDir, 'options.txt')
  const defaults: Record<string, string> = { lang: 'zh_cn', narrator: '0' }
  try {
    if (!fs.existsSync(p)) {
      const text = Object.entries(defaults).map(([k, v]) => `${k}:${v}`).join('\n')
      fs.writeFileSync(p, `${text}\n`, 'utf-8')
      return
    }
    const lines = fs.readFileSync(p, 'utf-8').split(/\r?\n/)
    const keys = new Set(lines.map((line) => line.split(':')[0]))
    const missing = Object.entries(defaults).filter(([k]) => !keys.has(k))
    if (missing.length) {
      const text = missing.map(([k, v]) => `${k}:${v}`).join('\n')
      const body = fs.readFileSync(p, 'utf-8').replace(/\s+$/, '')
      fs.writeFileSync(p, `${body ? `${body}\n` : ''}${text}\n`, 'utf-8')
    }
  } catch {
    /* 写入失败时交给游戏自行生成 */
  }
}

export async function launchGame(opts: LaunchOptions): Promise<LaunchResult> {
  const rootDir = resolveGameDir(opts.gameDir)
  const gameDir = opts.versionIsolation
    ? isolatedGameDir(rootDir, opts.versionId)
    : rootDir
  ensureDir(gameDir)
  ensureDefaultGameOptions(gameDir)

  const resolved = resolveVersionJson(rootDir, opts.versionId)
  if (!resolved) {
    return { ok: false, message: `未找到版本 ${opts.versionId}，请先在版本管理中安装。` }
  }
  const json = resolved.json
  opts.onStage?.('已读取版本信息，正在检查 Java 环境…', 30)

  // ---- Java ----
  const required = requiredJavaMajor(opts.versionId, json.javaVersion?.majorVersion)
  let javaPath = opts.javaPath || ''
  if (!javaPath) {
    const detected = await probeJava(path.join(process.env.JAVA_HOME || '', 'bin', 'java.exe'))
    javaPath = detected?.path || ''
  }
  if (!javaPath || !fs.existsSync(javaPath)) {
    return { ok: false, message: '未找到可用的 Java，请在设置中指定 Java 路径。' }
  }
  let info = await probeJava(javaPath)
  if (!info) {
    return { ok: false, message: `无法执行 Java：${javaPath}` }
  }
  if (info.major < required) {
    return {
      ok: false,
      message: `该版本需要 Java ${required} 或更高，当前为 Java ${info.major}。请在设置中切换 Java。`,
    }
  }
  // Forge / NeoForge 对 Java 大版本有上限：过高会在早期加载阶段长时间卡住
  const declaredJava = json.javaVersion?.majorVersion
  if (declaredJava && info.major > declaredJava) {
    const fallback = (await detectJava()).find((item) => item.major === declaredJava)
    if (fallback) {
      log('warn', `Java ${info.major} 高于该版本期望的 Java ${declaredJava}，已自动切换到 ${fallback.path}`)
      opts.onStage?.(`已切换到 Java ${declaredJava}（Java ${info.major} 可能导致加载卡住）`, 42)
      javaPath = fallback.path
      info = fallback
    } else {
      const message = `当前 Java ${info.major} 高于该版本期望的 Java ${declaredJava}，Forge 整合包可能卡在加载界面，建议在设置中切换到 Java ${declaredJava}`
      log('warn', message)
      opts.onStage?.(message, 42)
    }
  }

  log('info', `准备启动 ${opts.versionId}`)
  log('info', `Java: ${info.version} (${info.vendor}) @ ${javaPath}`)
  log('info', `游戏目录: ${gameDir}`)
  log('info', `账号: ${opts.account.name} (${opts.account.userType}${opts.account.authlibUrl ? ' / 外置登录' : ''})`)
  opts.onStage?.('Java 环境正常，正在构建启动参数…', 50)

  const built = buildLaunchCommand(json, {
    versionId: opts.versionId,
    account: opts.account,
    rootDir,
    gameDir,
    memoryMB: opts.memoryMB,
    jvmArgs: opts.jvmArgs,
    width: opts.width,
    height: opts.height,
    fullscreen: opts.fullscreen,
  })

  if (built.missingLibraries.length) {
    opts.onStage?.(`缺少 ${built.missingLibraries.length} 个依赖库，游戏可能无法启动，请在版本页修复`, 58)
    log('warn', `启动前缺少依赖库：${built.missingLibraries.slice(0, 5).join(', ')}`)
  }

  const args = [...built.javaArgs, built.mainClass, ...built.gameArgs]
  // 版本独立设置中的自定义游戏参数
  const extra = (opts.extraGameArgs || '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (extra.length) args.push(...extra)
  log('info', `JVM 参数: ${built.javaArgs.join(' ')}`)
  log('info', `主类: ${built.mainClass}`)
  log('info', `游戏参数: ${built.gameArgs.join(' ')}`)

  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      opts.onStage?.('正在启动 Java 游戏进程…', 65)
      child = spawn(javaPath, args, {
        cwd: gameDir,
        windowsHide: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      resolve({ ok: false, message: `启动失败：${(err as Error).message}` })
      return
    }
    runningProcess = child
    opts.onStage?.('游戏进程已启动，正在等待游戏窗口…', 75)

    const handleChunk = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) log('game', line)
      }
    }
    child.stdout?.on('data', handleChunk)
    child.stderr?.on('data', handleChunk)

    child.on('error', (err) => {
      log('error', `进程错误：${err.message}`)
      resolve({ ok: false, message: `无法启动 Java 进程：${err.message}` })
    })

    child.on('spawn', () => {
      resolve({ ok: true, message: '启动成功', pid: child.pid })
    })

    child.on('exit', (code) => {
      log(code === 0 ? 'info' : 'error', `游戏进程已退出，退出码 ${code}`)
      if (runningProcess === child) runningProcess = null
      exitHandler?.(code)
    })
  })
}
