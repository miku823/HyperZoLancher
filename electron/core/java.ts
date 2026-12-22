import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { JavaInfo } from '../../src/shared/types'
import { launcherRootDir } from './paths'

const IS_WIN = process.platform === 'win32'
const JAVA_BIN = IS_WIN ? 'java.exe' : 'java'

function parseMajor(version: string): number {
  // 1.8.0_392 -> 8 ; 17.0.9 -> 17 ; 21 -> 21
  const parts = version.split(/[._\-+]/)
  if (parts[0] === '1' && parts.length > 1) return parseInt(parts[1], 10) || 0
  return parseInt(parts[0], 10) || 0
}

export function probeJava(javaPath: string, timeout = 10000): Promise<JavaInfo | null> {
  return new Promise((resolve) => {
    if (!javaPath || !fs.existsSync(javaPath)) return resolve(null)
    execFile(
      javaPath,
      ['-XshowSettings:properties', '-version'],
      { timeout, windowsHide: true, maxBuffer: 1024 * 1024 },
      (_err, stdout, stderr) => {
        const text = `${stdout || ''}\n${stderr || ''}`
        const m = text.match(/version "([^"]+)"/)
        if (!m) return resolve(null)
        const version = m[1]
        const vendor =
          (text.match(/java\.vendor = (.*)/) || [])[1]?.trim() ||
          (text.match(/OpenJDK/) ? 'OpenJDK' : 'Unknown')
        const arch = (text.match(/os\.arch = (.*)/) || [])[1]?.trim() || os.arch()
        resolve({ path: javaPath, version, major: parseMajor(version), vendor, arch })
      },
    )
  })
}

/** 各厂商 JDK 的常见安装根目录（含启动器自带运行时、便携版常见位置） */
function candidateRoots(): string[] {
  const roots: string[] = []
  const pf = process.env['ProgramFiles']
  const pf86 = process.env['ProgramFiles(x86)']
  const localApp = process.env['LOCALAPPDATA']
  const appData = process.env['APPDATA']
  const home = os.homedir()
  const programData = process.env['ProgramData']

  const vendors = [
    'Java',
    'Eclipse Adoptium',
    'Eclipse Foundation',
    'Microsoft',
    'Zulu',
    'BellSoft',
    'Amazon Corretto',
    'IBM',
    'Semeru',
    'RedHat',
    'GraalVM',
    'JetBrains',
    'Android',
    'AdoptOpenJDK',
    'OpenJDK',
    'Tencent',
    'Alibaba',
  ]
  if (pf) {
    for (const v of vendors) roots.push(path.join(pf, v))
    roots.push(path.join(pf, 'Common Files', 'Oracle', 'Java', 'javapath'))
    roots.push(path.join(pf, 'Common Files', 'Oracle', 'Java', 'javapath_target_*'))
    roots.push(path.join(pf, 'JetBrains', 'Toolbox', 'apps'))
  }
  if (pf86) {
    for (const v of ['Java', 'Zulu', 'BellSoft', 'Amazon Corretto']) roots.push(path.join(pf86, v))
  }
  if (localApp) {
    for (const v of vendors) roots.push(path.join(localApp, 'Programs', v))
    roots.push(path.join(localApp, 'JetBrains', 'Toolbox', 'apps'))
    // 微软商店版启动器（基岩/Java 版共用）下载的运行时
    roots.push(
      path.join(localApp, 'Packages', 'Microsoft.4297127D64EC6_8wekyb3d8bbwe', 'LocalCache', 'Local', 'runtime'),
    )
    roots.push(path.join(localApp, 'Packages', 'Microsoft.4297127D64EC6_8wekyb3d8bbwe', 'LocalCache', 'Roaming', '.minecraft', 'runtime'))
  }
  if (appData) {
    // 官方启动器自带运行时 + 便携启动器常见的 java 目录
    roots.push(path.join(appData, '.minecraft', 'runtime'))
    roots.push(path.join(appData, '.minecraft', 'java'))
    roots.push(path.join(appData, '.hmcl', 'java'))
    roots.push(path.join(appData, 'PlainLauncher', 'runtime'))
  }
  if (programData) {
    roots.push(path.join(programData, 'Oracle', 'Java', 'javapath'))
    roots.push(path.join(programData, 'chocolatey', 'lib'))
  }
  if (home) {
    roots.push(path.join(home, '.jdks'))
    roots.push(path.join(home, '.sdkman', 'candidates', 'java'))
    roots.push(path.join(home, '.gradle', 'jdks'))
    roots.push(path.join(home, 'scoop', 'apps'))
    roots.push(path.join(home, '.minecraft', 'runtime'))
    roots.push(path.join(home, 'Desktop'))
  }
  if (process.env['JAVA_HOME']) roots.push(process.env['JAVA_HOME'])
  // 启动器自己下载的 Java 运行时
  try {
    roots.push(path.join(launcherRootDir(), 'java'))
  } catch {
    /* 取不到启动器目录时忽略 */
  }
  return roots
}

/** 某个目录下查找 java 可执行文件（限制深度，只认 bin 目录下的） */
function findJavaExe(root: string, depth = 4): string[] {
  const found: string[] = []
  const direct = path.join(root, JAVA_BIN)
  if (fs.existsSync(direct)) found.push(direct)

  const walk = (dir: string, left: number) => {
    if (left < 0) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name === 'bin') {
          const exe = path.join(full, JAVA_BIN)
          if (fs.existsSync(exe)) found.push(exe)
          continue
        }
        walk(full, left - 1)
      }
    }
  }
  if (fs.existsSync(root) && fs.statSync(root).isDirectory()) walk(root, depth)
  return found
}

/** 从注册表读取 JDK / JRE 安装位置（Oracle、Adoptium、Microsoft、Zulu 等） */
function queryRegistry(): Promise<string[]> {
  return new Promise((resolve) => {
    if (!IS_WIN) return resolve([])
    const keys = [
      'HKLM\\SOFTWARE\\JavaSoft',
      'HKLM\\SOFTWARE\\WOW6432Node\\JavaSoft',
      'HKLM\\SOFTWARE\\Eclipse Adoptium',
      'HKLM\\SOFTWARE\\Eclipse Foundation',
      'HKLM\\SOFTWARE\\Microsoft\\JDK',
      'HKLM\\SOFTWARE\\Azul Systems',
      'HKLM\\SOFTWARE\\Amazon Corretto',
      'HKLM\\SOFTWARE\\BellSoft',
      'HKLM\\SOFTWARE\\Semeru',
      'HKCU\\SOFTWARE\\JavaSoft',
    ]
    const homes = new Set<string>()
    let pending = keys.length
    const done = () => {
      if (--pending === 0) resolve([...homes])
    }
    for (const key of keys) {
      execFile(
        'reg',
        ['query', key, '/s'],
        { windowsHide: true, timeout: 6000, maxBuffer: 4 * 1024 * 1024 },
        (_err, stdout) => {
          const text = String(stdout || '')
          for (const m of text.matchAll(/(?:JavaHome|Path|InstallDir|Home)\s+REG_[A-Z_]+\s+(.+)/g)) {
            const value = m[1].trim().replace(/\\+$/, '')
            if (/jdk|jre|java/i.test(value)) homes.add(value)
          }
          done()
        },
      )
    }
  })
}

function fixedDriveRoots(): string[] {
  if (!IS_WIN) return ['/']
  const drives: string[] = []
  for (let code = 67; code <= 90; code++) {
    const root = `${String.fromCharCode(code)}:\\`
    try {
      if (fs.existsSync(root)) drives.push(root)
    } catch {
      /* 无权限的盘符直接跳过 */
    }
  }
  return drives
}

/** 全盘深度扫描：查找任意位置的 java.exe（含便携版、绿色版） */
function deepScan(deadline: number): string[] {
  const found: string[] = []
  const budget = { visited: 0 }
  const skip = new Set([
    'windows',
    'winsxs',
    '$recycle.bin',
    'system volume information',
    'node_modules',
    '.git',
    '.cache',
    'temp',
    'tmp',
    'cache',
    'dist',
    'dist-electron',
    'recovery',
    'perflogs',
  ])
  const interesting =
    /(java|jdk|jre|jbr|jvm|runtime|openjdk|temurin|zulu|corretto|adoptium|liberica|semeru|graal|scoop|choco|environment|toolchain|minecraft|launcher|program|apps|tools|server|jdk)/i

  const walk = (dir: string, depth: number) => {
    if (depth < 0 || Date.now() > deadline || budget.visited > 60000) return
    budget.visited++
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const name = e.name.toLowerCase()
      if (name.startsWith('$') || skip.has(name)) continue
      const full = path.join(dir, e.name)
      if (name === 'bin') {
        const exe = path.join(full, JAVA_BIN)
        if (fs.existsSync(exe)) found.push(exe)
        continue
      }
      // 浅层目录全部展开，深层只进入名字与 Java 相关的目录
      if (depth >= 4 || interesting.test(name)) walk(full, depth - 1)
    }
  }

  for (const root of fixedDriveRoots()) walk(root, 8)
  return found
}

async function probeAll(paths: string[]): Promise<JavaInfo[]> {
  const queue = [...paths]
  const results: JavaInfo[] = []
  const worker = async () => {
    while (queue.length > 0) {
      const p = queue.shift()
      if (!p) continue
      const info = await probeJava(p, 8000)
      if (info) results.push(info)
    }
  }
  await Promise.all(new Array(Math.min(6, queue.length || 1)).fill(0).map(worker))
  return results
}

function normalizeKey(p: string): string {
  try {
    return fs.realpathSync.native(p).toLowerCase()
  } catch {
    return p.toLowerCase()
  }
}

/**
 * 检测系统中所有可用的 Java。
 * @param customPath 用户手动指定的 java.exe 或 JDK 根目录
 * @param deep 是否进行全盘深度扫描（较慢，用于发现便携版）
 * @param cachedPaths 上次深度扫描记录到的路径，文件仍存在时直接纳入检测
 */
export async function detectJava(
  customPath?: string,
  deep = false,
  cachedPaths: string[] = [],
): Promise<JavaInfo[]> {
  const paths = new Set<string>()

  const add = (p: string) => {
    if (!p) return
    const exe = p.toLowerCase().endsWith(JAVA_BIN) ? p : path.join(p, 'bin', JAVA_BIN)
    if (fs.existsSync(exe)) paths.add(exe)
  }

  if (customPath && customPath.trim()) add(customPath.trim())
  // 上次深度扫描找到的 Java：只校验文件是否还在，避免每次启动都全盘扫描
  for (const p of cachedPaths) {
    if (p && fs.existsSync(p)) paths.add(p)
  }
  if (process.env.JAVA_HOME) add(process.env.JAVA_HOME)

  for (const root of candidateRoots()) {
    for (const p of findJavaExe(root, 4)) paths.add(p)
  }

  // PATH 中只会直接检测该目录下的 java（不做递归，避免扫描系统目录）
  for (const entry of (process.env['PATH'] || '').split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g, '').trim()
    if (!dir) continue
    const exe = path.join(dir, JAVA_BIN)
    if (fs.existsSync(exe)) paths.add(exe)
  }

  for (const home of await queryRegistry()) add(home)

  if (deep) {
    // 给深度扫描 25 秒预算，避免无限等待
    for (const p of deepScan(Date.now() + 25000)) paths.add(p)
  }

  const results = await probeAll([...paths])

  // 按真实路径去重，同一 Java 只保留一份
  const uniq = new Map<string, JavaInfo>()
  for (const info of results) {
    const key = normalizeKey(info.path)
    const exist = uniq.get(key)
    if (!exist || exist.path.length > info.path.length) uniq.set(key, info)
  }

  return [...uniq.values()].sort((a, b) => b.major - a.major || a.path.localeCompare(b.path))
}

/** 根据 MC 版本要求挑选最合适的 Java */
export function pickJava(list: JavaInfo[], requiredMajor: number): JavaInfo | null {
  if (list.length === 0) return null
  const exact = list.filter((j) => j.major === requiredMajor)
  if (exact.length) return exact[0]
  const higher = list.filter((j) => j.major > requiredMajor)
  if (higher.length) return higher[higher.length - 1]
  return list[0]
}

export function requiredJavaMajor(mcVersion: string, jsonMajor?: number): number {
  if (jsonMajor) return jsonMajor
  const m = mcVersion.match(/^(\d+)\.(\d+)(?:\.(\d+))?/)
  if (!m) return 8
  const major = parseInt(m[1], 10)
  const minor = parseInt(m[2], 10)
  const patch = m[3] ? parseInt(m[3], 10) : 0
  if (major !== 1) return 8
  if (minor >= 21) return 21
  if (minor >= 20 && patch >= 5) return 21
  if (minor >= 18) return 17
  if (minor >= 17) return 17
  return 8
}
