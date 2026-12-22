import fs from 'node:fs'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { ensureDir, launcherRootDir } from './paths'
import { downloadFile } from './download'
import { probeJava } from './java'
import { log } from './log'
import type { DownloadProgress } from '../../src/shared/types'

/**
 * Java 运行时下载：
 * 部分电脑上没有任何可用的 JDK，或者版本过低，导致游戏无法启动。
 * 这里按游戏要求从 Adoptium（Temurin）下载对应大版本的 JDK，解压到启动器目录下。
 */

const IS_WIN = process.platform === 'win32'
const JAVA_BIN = IS_WIN ? 'java.exe' : 'java'

/** 启动器自带的 Java 存放目录 */
export function javaRoot(): string {
  return path.join(launcherRootDir(), 'java')
}

/** 在启动器自带的 Java 目录中查找指定大版本的 java 可执行文件 */
export function findLocalJava(major: number): string | null {
  const root = javaRoot()
  if (!fs.existsSync(root)) return null
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const exe = path.join(root, entry.name, 'bin', JAVA_BIN)
    if (!fs.existsSync(exe)) continue
    const matched = entry.name.match(/(\d+)/)
    if (matched && parseInt(matched[1], 10) === major) return exe
  }
  return null
}

function adoptiumUrl(major: number): string {
  const arch = process.arch === 'ia32' ? 'x86' : process.arch === 'arm64' ? 'aarch64' : 'x64'
  const osKey = IS_WIN ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux'
  return `https://api.adoptium.net/v3/binary/latest/${major}/ga/${osKey}/${arch}/jdk/hotspot/normal/eclipse?project=jdk`
}

/** 下载并解压指定大版本的 JDK，返回 java 可执行文件路径 */
export async function downloadJavaRuntime(
  major: number,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string; path?: string }> {
  const existing = findLocalJava(major)
  if (existing) return { ok: true, message: `已存在 Java ${major}`, path: existing }

  const root = ensureDir(javaRoot())
  const zipPath = path.join(root, `temurin-${major}.zip`)
  try {
    onProgress({ stage: 'prepare', message: `正在下载 Java ${major}…`, current: 0, total: 1 })
    await downloadFile(
      adoptiumUrl(major),
      zipPath,
      3,
      900000,
      undefined,
      (done, total, speed) => {
        onProgress({
          stage: 'client',
          message: `正在下载 Java ${major}…`,
          current: 0,
          total: 1,
          bytesDone: done,
          bytesTotal: total,
          speed,
          file: `Temurin JDK ${major}`,
        })
      },
      signal,
    )

    onProgress({ stage: 'installer', message: '正在解压 Java…', current: 0, total: 1 })
    const tmp = ensureDir(path.join(root, `.unzip-${Date.now()}`))
    try {
      new AdmZip(zipPath).extractAllTo(tmp, true)
      const top = fs.readdirSync(tmp, { withFileTypes: true }).find((d) => d.isDirectory())
      if (!top) throw new Error('压缩包结构异常')
      const dest = path.join(root, top.name)
      if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true })
      fs.renameSync(path.join(tmp, top.name), dest)
      const exe = path.join(dest, 'bin', JAVA_BIN)
      if (!fs.existsSync(exe)) throw new Error('解压后未找到 java 可执行文件')
      const info = await probeJava(exe)
      log('info', `已安装 Java ${major}：${info?.version || ''} @ ${exe}`)
      onProgress({ stage: 'finish', message: `Java ${major} 安装完成`, current: 1, total: 1 })
      return { ok: true, message: `Java ${major} 安装完成`, path: exe }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
      fs.rmSync(zipPath, { force: true })
    }
  } catch (err) {
    onProgress({ stage: 'error', message: `Java ${major} 下载失败`, current: 1, total: 1 })
    return { ok: false, message: `Java ${major} 下载失败：${(err as Error).message}` }
  }
}
