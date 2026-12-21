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

/** 默认的 .minecraft 目录 */
export function defaultGameDir(): string {
  return path.join(app.getPath('appData'), '.minecraft')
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
