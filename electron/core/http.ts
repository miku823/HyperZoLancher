import { app, net } from 'electron'
import { log } from './log'

const UA = 'HyperZoLauncher/1.0'

/**
 * 微软 / Xbox / Minecraft 认证请求统一走 Chromium 网络栈：
 * 这样会自动遵循系统代理、系统证书与 DNS 设置，避免 Node fetch 绕过代理导致认证失败。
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
