import { app } from 'electron'
import { loadConfig, saveConfig } from './config'
import { resolveGameDir } from './paths'
import { scanVersions } from './versions'
import { log } from './log'
import type { LauncherConfig } from '../../src/shared/types'

/**
 * 配置云同步：把外观、启动、下载、更新等白名单设置与实例清单
 * 上传到 WebDAV 文件地址或自建 HTTP 接口，也可从云端拉取并应用。
 * 不包含账号令牌、API Key、云同步密码与本机绝对路径。
 */

const SYNC_FIELDS: Array<keyof LauncherConfig> = [
  'themeColor',
  'darkMode',
  'themeMode',
  'backgroundOpacity',
  'backgroundBlur',
  'animations',
  'memoryMB',
  'autoMemory',
  'jvmArgs',
  'gameWidth',
  'gameHeight',
  'fullscreen',
  'downloadSource',
  'downloadConcurrency',
  'keepLauncherOpen',
  'closeToTray',
  'showNotifications',
  'showGameLog',
  'autoCheckModUpdates',
  'updateChannel',
  'autoDownloadUpdates',
  'updateCheckInterval',
  'updateMirror',
  'instanceOrder',
  'favorites',
  'versionIsolation',
]

function pickSettings(config: LauncherConfig): Partial<LauncherConfig> {
  const patch: Record<string, unknown> = {}
  for (const key of SYNC_FIELDS) patch[key] = config[key]
  return patch as Partial<LauncherConfig>
}

function authHeaders(config: LauncherConfig): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' }
  if (config.cloudSyncUser) {
    const token = Buffer.from(`${config.cloudSyncUser}:${config.cloudSyncPassword}`, 'utf8').toString('base64')
    headers.Authorization = `Basic ${token}`
  }
  return headers
}

async function request(url: string, init: RequestInit, timeout = 20000): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

function errorText(err: unknown): string {
  const error = err as Error
  if (error?.name === 'AbortError') return '请求超时'
  return error?.message || String(err)
}

/** 上传配置快照与实例清单 */
export async function uploadConfig(): Promise<{ ok: boolean; message: string }> {
  const config = loadConfig()
  const url = config.cloudSyncUrl.trim()
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, message: '请先在设置中填写云同步地址（http 或 https）' }
  }
  const instances = scanVersions(resolveGameDir(config.gameDir)).map((version) => ({
    id: version.id,
    mcVersion: version.coreVersion || version.id,
    loader: version.loader,
  }))
  const body = JSON.stringify({
    app: 'HyperZoLauncher',
    version: app.getVersion(),
    exportedAt: Date.now(),
    settings: pickSettings(config),
    instances,
  })
  try {
    let response = await request(url, { method: 'PUT', headers: authHeaders(config), body })
    // 部分自建接口只接受 POST，405 / 501 时回退
    if (response.status === 405 || response.status === 501) {
      response = await request(url, { method: 'POST', headers: authHeaders(config), body })
    }
    if (!response.ok) return { ok: false, message: `上传失败：HTTP ${response.status}` }
    saveConfig({ cloudSyncLastAt: Date.now() })
    log('info', `云同步已上传：${url}`)
    return { ok: true, message: `配置已上传（${instances.length} 个实例）` }
  } catch (err) {
    const message = errorText(err)
    log('warn', `云同步上传失败：${message}`)
    return { ok: false, message: `上传失败：${message}` }
  }
}

/** 下载云端配置并应用到白名单字段 */
export async function downloadConfig(): Promise<{
  ok: boolean
  message: string
  applied?: number
}> {
  const config = loadConfig()
  const url = config.cloudSyncUrl.trim()
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, message: '请先在设置中填写云同步地址（http 或 https）' }
  }
  try {
    const response = await request(url, { method: 'GET', headers: authHeaders(config) })
    if (!response.ok) return { ok: false, message: `下载失败：HTTP ${response.status}` }
    const data = JSON.parse(await response.text()) as { settings?: Record<string, unknown> }
    if (!data || typeof data !== 'object' || !data.settings) {
      return { ok: false, message: '云端数据格式不正确，未做任何修改' }
    }
    const patch: Record<string, unknown> = {}
    for (const key of SYNC_FIELDS) {
      if (key in data.settings) patch[key] = data.settings[key]
    }
    const applied = Object.keys(patch).length
    if (!applied) return { ok: false, message: '云端没有可应用的设置' }
    patch.cloudSyncLastAt = Date.now()
    saveConfig(patch as Partial<LauncherConfig>)
    log('info', `云同步已应用 ${applied} 项设置`)
    return { ok: true, message: `已应用 ${applied} 项设置`, applied }
  } catch (err) {
    const message = errorText(err)
    log('warn', `云同步下载失败：${message}`)
    return { ok: false, message: `下载失败：${message}` }
  }
}
