import { app } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

export const APP_DIR = app.getPath('userData')
export const CONFIG_PATH = path.join(APP_DIR, 'config.json')
export const LOG_DIR = path.join(APP_DIR, 'logs')

export function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 启动器自身所在目录：便携版为 exe 所在目录，开发环境为项目根目录 */
export function launcherRootDir(): string {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR
  if (portableDir) return portableDir
  if (app.isPackaged) return path.dirname(app.getPath('exe'))
  return process.cwd()
}

/**
 * 默认游戏目录：优先沿用启动器所在目录下的 .minecraft，
 * 不存在时自动创建；目录不可写时退回系统用户目录。
 */
export function defaultGameDir(): string {
  const portableDir = path.join(launcherRootDir(), '.minecraft')
  try {
    return ensureDir(portableDir)
  } catch {
    return ensureDir(path.join(app.getPath('appData'), '.minecraft'))
  }
}

export function resolveGameDir(custom?: string): string {
  if (custom && custom.trim()) return custom.trim()
  return defaultGameDir()
}

export function versionsDir(gameDir: string) {
  return path.join(gameDir, 'versions')
}

/** 开启版本隔离时，该版本独立的游戏目录：versions/<版本名>/ */
export function isolatedGameDir(gameDir: string, versionId: string) {
  return path.join(versionsDir(gameDir), versionId)
}

export function librariesDir(gameDir: string) {
  return path.join(gameDir, 'libraries')
}

export function assetsDir(gameDir: string) {
  return path.join(gameDir, 'assets')
}

export function modsDir(gameDir: string) {
  return path.join(gameDir, 'mods')
}

export function totalMemoryMB(): number {
  return Math.floor(os.totalmem() / 1024 / 1024)
}

export function freeMemoryMB(): number {
  return Math.floor(os.freemem() / 1024 / 1024)
}

/** 按可用内存推荐一个安全的堆大小 */
export function recommendMemory(): number {
  const total = totalMemoryMB()
  const target = Math.floor((total * 0.4) / 512) * 512
  return Math.min(Math.max(target, 1024), 8192)
}
