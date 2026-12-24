import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { app } from 'electron'
import { APP_DIR, ensureDir, versionsDir } from './paths'
import { getLogFile, log } from './log'
import { readUpdateLog } from './update'
import type { CrashFinding, CrashReport, LauncherConfig } from '../../src/shared/types'

/**
 * 崩溃诊断：
 * 游戏异常退出后读取日志与 crash-reports，按常见原因给出中文结论与处理建议，
 * 并支持导出诊断包，避免用户只能整段复制日志。
 */

interface Rule {
  /** 命中特征 */
  pattern: RegExp
  title: string
  suggestion: string
  level: 'error' | 'warn'
}

const RULES: Rule[] = [
  {
    pattern: /UnsupportedClassVersionError|class file version \d+\.\d+ is not supported/i,
    title: 'Java 版本过低',
    level: 'error',
    suggestion: '在设置中切换到更高版本的 Java，或直接使用「下载 Java」自动安装对应版本。',
  },
  {
    pattern: /OutOfMemoryError|Java heap space|GC overhead limit exceeded/i,
    title: '内存不足',
    level: 'error',
    suggestion: '在设置中调大内存上限（建议 4096 MB 以上），并关闭其它占用内存的程序。',
  },
  {
    pattern: /java\.lang\.ClassNotFoundException: net\.fabricmc|fabric-loader.*not found|requires fabric/i,
    title: '缺少 Fabric API 或前置模组',
    level: 'error',
    suggestion: '到资源中心安装对应的 Fabric API；其它模组的前置依赖通常在模组页面有说明。',
  },
  {
    pattern: /Missing or unsupported mandatory dependencies|Incompatible mod set|ModResolutionException|incompatible mods/i,
    title: '模组依赖冲突',
    level: 'error',
    suggestion: '在「模组」页临时禁用最近安装的模组逐个排查，或安装日志中提示的依赖版本。',
  },
  {
    pattern: /NoSuchMethodError|NoClassDefFoundError|AbstractMethodError/i,
    title: '模组与游戏版本不匹配',
    level: 'error',
    suggestion: '确认所有模组都支持当前游戏版本与加载器版本，删除或更新不兼容的模组。',
  },
  {
    pattern: /Pixel format not accelerated|Failed to create (GL|window|context)|GLFW error|OpenGL/i,
    title: '显卡驱动或图形环境异常',
    level: 'warn',
    suggestion: '更新显卡驱动；笔记本可尝试在显卡控制面板中指定使用独立显卡启动 Java。',
  },
  {
    pattern: /Address already in use|Failed to bind to port|Perhaps a server is already running/i,
    title: '端口被占用',
    level: 'warn',
    suggestion: '关闭其它正在运行的 Minecraft 实例，或重启电脑后重试。',
  },
  {
    pattern: /Bad signature public key|authlib-injector.*ERROR|Unable to parse metadata/i,
    title: '登录注入失败',
    level: 'error',
    suggestion: '关闭游戏后在启动器中重新启动一次；若持续出现，请导出诊断包反馈。',
  },
  {
    pattern: /Failed to download|Couldn't download|Unable to access|FileNotFoundException.*libraries/i,
    title: '游戏文件缺失或下载不完整',
    level: 'error',
    suggestion: '在「版本」页重新安装该版本，或切换到其它下载源后重试。',
  },
]

function tail(file: string, maxLines = 200, maxBytes = 96 * 1024): string {
  try {
    const stat = fs.statSync(file)
    const start = Math.max(0, stat.size - maxBytes)
    const fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(stat.size - start)
    fs.readSync(fd, buf, 0, buf.length, start)
    fs.closeSync(fd)
    const lines = buf.toString('utf8').split(/\r?\n/)
    return lines.slice(Math.max(0, lines.length - maxLines)).join('\n')
  } catch {
    return ''
  }
}

function newestCrashReport(gameDir: string): string | undefined {
  const dir = path.join(gameDir, 'crash-reports')
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.txt'))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    if (!files.length) return undefined
    return path.join(dir, files[0].f)
  } catch {
    return undefined
  }
}

/** 分析一次异常退出，返回诊断结论 */
export function diagnose(opts: {
  gameDir: string
  versionId: string
  exitCode: number | null
}): CrashReport {
  const logFile = path.join(opts.gameDir, 'logs', 'latest.log')
  const gameLog = fs.existsSync(logFile) ? tail(logFile) : ''
  const crashFile = newestCrashReport(opts.gameDir)
  const crashText = crashFile ? tail(crashFile, 200) : ''
  const haystack = `${gameLog}\n${crashText}`

  const findings: CrashFinding[] = []
  for (const rule of RULES) {
    if (!rule.pattern.test(haystack)) continue
    const matchedLine =
      haystack
        .split(/\r?\n/)
        .filter((line) => rule.pattern.test(line))
        .slice(-1)[0] || ''
    findings.push({
      level: rule.level,
      title: rule.title,
      detail: matchedLine.trim().slice(0, 220),
      suggestion: rule.suggestion,
    })
  }

  if (findings.length === 0) {
    findings.push({
      level: 'info',
      title: '未匹配到已知的常见原因',
      detail: `游戏以退出码 ${opts.exitCode ?? '未知'} 结束，日志中没有明显的错误特征。`,
      suggestion: '可导出诊断包后反馈；也可先在启动器中重新启动一次确认是否偶发。',
    })
  }

  return {
    time: Date.now(),
    exitCode: opts.exitCode,
    versionId: opts.versionId,
    findings,
    logTail: gameLog.split(/\r?\n/).slice(-80).join('\n'),
    crashFile,
    logFile: fs.existsSync(logFile) ? logFile : undefined,
  }
}

/** 列出目录下的文件名，读不到时返回空数组 */
function listFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => fs.statSync(path.join(dir, f)).isFile())
      .sort()
  } catch {
    return []
  }
}

/** 配置脱敏：只保留排查所需字段，密钥与授权信息不出包 */
function redactConfig(config: LauncherConfig): string {
  const safe: Record<string, unknown> = {
    ...config,
    curseforgeApiKey: config.curseforgeApiKey ? '已填写（已隐藏）' : '',
    sakuraToken: config.sakuraToken ? '已填写（已隐藏）' : '',
    proxyUrl: config.proxyUrl ? '已填写（已隐藏）' : '',
    currentAccountId: config.currentAccountId ? '已设置（已隐藏）' : '',
  }
  return JSON.stringify(safe, null, 2)
}

/** 导出诊断包：启动器日志 + 更新日志 + 游戏日志 + 崩溃报告 + 配置脱敏与实例清单 */
export function exportBundle(
  report: CrashReport | undefined,
  ctx: {
    gameDir: string
    config: LauncherConfig
    javas: Array<{ version: string; major: number; vendor: string; path: string }>
    /** 当前选中的实例，缺省用配置里的 selectedVersion */
    versionId?: string
  },
): { ok: boolean; message: string; file?: string } {
  try {
    const dir = ensureDir(path.join(APP_DIR, 'diagnostics'))
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const name = `diagnostic-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
      d.getHours(),
    )}${pad(d.getMinutes())}${pad(d.getSeconds())}.zip`
    const file = path.join(dir, name)
    const zip = new AdmZip()
    const versionId = ctx.versionId || report?.versionId || ctx.config.selectedVersion

    const launcherLog = getLogFile()
    if (fs.existsSync(launcherLog)) zip.addLocalFile(launcherLog, '', 'launcher.log')
    const updateLog = readUpdateLog(400)
    if (updateLog.trim()) zip.addFile('update.log', Buffer.from(updateLog, 'utf-8'))

    const gameLog = path.join(ctx.gameDir, 'logs', 'latest.log')
    if (fs.existsSync(gameLog)) zip.addLocalFile(gameLog, '', 'game-latest.log')
    else if (report?.logFile && fs.existsSync(report.logFile)) {
      zip.addLocalFile(report.logFile, '', 'game-latest.log')
    }
    const crashFile = report?.crashFile
    if (crashFile && fs.existsSync(crashFile)) zip.addLocalFile(crashFile, '', 'crash-report.txt')

    const system = [
      `启动器版本: ${app.getVersion()}`,
      `诊断时间: ${d.toLocaleString('zh-CN')}`,
      `系统: ${os.type()} ${os.release()} (${process.arch})`,
      `CPU: ${os.cpus()[0]?.model || '未知'} × ${os.cpus().length}`,
      `内存: ${Math.round(os.totalmem() / 1024 / 1024)} MB（可用 ${Math.round(os.freemem() / 1024 / 1024)} MB）`,
      `游戏目录: ${ctx.gameDir}`,
      `所选版本: ${versionId || '（未选择）'}`,
      `内存上限: ${ctx.config.memoryMB} MB`,
      `版本隔离: ${ctx.config.versionIsolation ? '开启' : '关闭'}`,
      `下载源: ${ctx.config.downloadSource}`,
      `代理: ${ctx.config.proxyMode}${ctx.config.proxyUrl ? ' (已隐藏)' : ''}`,
      '已检测到 Java:',
      ...ctx.javas.map((j) => `  - Java ${j.major} ${j.vendor} ${j.version} @ ${j.path}`),
    ].join('\n')
    zip.addFile('system.txt', Buffer.from(system, 'utf-8'))
    zip.addFile('config.json', Buffer.from(redactConfig(ctx.config), 'utf-8'))

    // 实例与模组清单：便于判断是否缺少前置或版本不匹配
    const versionRoot = versionsDir(ctx.gameDir)
    const instances = fs.existsSync(versionRoot)
      ? fs
          .readdirSync(versionRoot)
          .filter((f) => fs.statSync(path.join(versionRoot, f)).isDirectory())
          .sort()
      : []
    const mods: string[] = []
    for (const dir of [path.join(ctx.gameDir, 'mods'), ...instances.map((id) => path.join(versionRoot, id, 'mods'))]) {
      const files = listFiles(dir)
      if (!files.length) continue
      mods.push(`# ${dir}（${files.length} 个文件）`, ...files)
    }
    zip.addFile(
      'instances.txt',
      Buffer.from(
        [
          `实例目录: ${versionRoot}`,
          `实例数量: ${instances.length}`,
          ...instances.map((id) => `- ${id}`),
        ].join('\n'),
        'utf-8',
      ),
    )
    zip.addFile(
      'mods.txt',
      Buffer.from(mods.length ? mods.join('\n') : '未找到任何模组文件。', 'utf-8'),
    )

    if (report) {
      const summary = [
        `诊断时间: ${new Date(report.time).toLocaleString('zh-CN')}`,
        `版本: ${report.versionId}`,
        `退出码: ${report.exitCode ?? '未知'}`,
        '',
        '结论:',
        ...report.findings.map(
          (f) => `- [${f.level}] ${f.title}\n  证据: ${f.detail || '（无）'}\n  建议: ${f.suggestion}`,
        ),
      ].join('\n')
      zip.addFile('summary.txt', Buffer.from(summary, 'utf-8'))
    }

    zip.writeZip(file)
    log('info', `已导出诊断包：${file}`)
    return { ok: true, message: '诊断包已导出', file }
  } catch (err) {
    return { ok: false, message: `导出失败：${(err as Error).message}` }
  }
}
