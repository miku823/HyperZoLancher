import { app, net, session } from 'electron'
import { log } from './log'
import type { LauncherConfig } from '../../src/shared/types'

const UA = 'HyperZoLauncher/1.0'

/** 把用户配置的代理应用到 Chromium 网络栈，下载与认证都会走同一套设置 */
export async function applyProxy(cfg: Pick<LauncherConfig, 'proxyMode' | 'proxyUrl'>) {
  if (!app.isReady()) return
  try {
    const ses = session.defaultSession
    if (cfg.proxyMode === 'custom' && cfg.proxyUrl.trim()) {
      await ses.setProxy({ proxyRules: normalizeProxy(cfg.proxyUrl) })
      log('info', `已启用自定义代理：${normalizeProxy(cfg.proxyUrl)}`)
      return
    }
    if (cfg.proxyMode === 'off') {
      await ses.setProxy({ mode: 'direct' })
      return
    }
    await ses.setProxy({ mode: 'system' })
  } catch (err) {
    log('warn', `应用代理设置失败：${(err as Error).message}`)
  }
}

/** 允许用户只填 127.0.0.1:7890，Chromium 需要 host:port 或 socks5://host:port */
function normalizeProxy(raw: string): string {
  const text = raw.trim().replace(/\/+$/, '')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text
  try {
    const url = new URL(text)
    const host = `${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`
    if (/^socks/i.test(url.protocol)) return `socks5://${host}`
    return host
  } catch {
    return text
  }
}

/**
 * 走 Chromium 网络栈的 fetch：遵循启动器的代理设置。
 * 与 httpFetch 的区别是不设默认超时，供大文件下载使用。
 */
export async function netFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {})
  if (!headers.has('User-Agent')) headers.set('User-Agent', UA)
  const opts: RequestInit = { ...init, headers }
  if (app.isReady()) {
    try {
      return await net.fetch(url, opts)
    } catch (err) {
      log('warn', `Chromium 请求失败，回退直连：${url}（${(err as Error).message}）`)
    }
  }
  return fetch(url, opts)
}

/**
 * 微软 / Xbox / Minecraft 认证请求统一走 Chromium 网络栈：
 * 这样会自动遵循代理、系统证书与 DNS 设置，避免 Node fetch 绕过代理导致认证失败。
 * 若 Chromium 请求异常则回退到 Node fetch。
 */
export async function httpFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers || {})
  if (!headers.has('User-Agent')) headers.set('User-Agent', UA)
  const opts: RequestInit = {
    ...init,
    headers,
    signal: init.signal ?? AbortSignal.timeout(30000),
  }

  if (app.isReady()) {
    try {
      return await net.fetch(url, opts)
    } catch (err) {
      log('warn', `Chromium 网络请求失败，回退直连：${url}（${(err as Error).message}）`)
    }
  }
  return fetch(url, opts)
}

/** 把底层的网络错误转换成用户能看懂的中文提示 */
export function friendlyAuthError(err: unknown): Error {
  const msg = (err as Error)?.message || String(err)
  if (/fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|TLS|certificate|network/i.test(msg)) {
    return new Error(
      '无法连接微软 / Xbox / Minecraft 服务，请检查网络连接，或开启系统代理（VPN）后重试。',
    )
  }
  return err instanceof Error ? err : new Error(msg)
}
