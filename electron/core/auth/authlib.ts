import fs from 'node:fs'
import path from 'node:path'
import { APP_DIR, ensureDir } from '../paths'
import { downloadFile, fetchJson } from '../download'
import { formatUuid } from './microsoft'
import type { AuthlibProfile } from '../../../src/shared/types'

const LATEST_URLS = [
  'https://authlib-injector.yushi.moe/artifact/latest.json',
  'https://bmclapi2.bangbang93.com/mirrors/authlib-injector/artifact/latest.json',
]

const AGENT = { name: 'Minecraft', version: 1 }
const UA = 'HyperZoLauncher/1.0'

export function normalizeServer(url: string): string {
  let s = (url || '').trim().replace(/\/+$/, '')
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`
  return s
}

export function authlibJarPath(): string {
  return path.join(APP_DIR, 'authlib-injector.jar')
}

/** 确保本地存在 authlib-injector.jar，没有则下载 */
export async function ensureAuthlibJar(): Promise<string> {
  const jarPath = authlibJarPath()
  try {
    if (fs.existsSync(jarPath) && fs.statSync(jarPath).size > 50 * 1024) return jarPath
  } catch {
    /* 忽略 */
  }
  ensureDir(APP_DIR)
  let lastErr: unknown
  for (const url of LATEST_URLS) {
    try {
      const meta = await fetchJson<{ download_url: string }>(url, 1)
      if (!meta?.download_url) throw new Error('缺少下载地址')
      await downloadFile(meta.download_url, jarPath, 2)
      return jarPath
    } catch (err) {
      lastErr = err
    }
  }
  throw new Error(`下载 authlib-injector 失败：${(lastErr as Error)?.message ?? '未知错误'}`)
}

export async function fetchServerName(server: string): Promise<string> {
  try {
    const data = await fetchJson<any>(server, 1)
    return (
      data?.meta?.serverName ||
      data?.meta?.implementationName ||
      new URL(server).hostname
    )
  } catch {
    return '外置登录站点'
  }
}

export async function authlibLogin(
  serverInput: string,
  username: string,
  password: string,
): Promise<AuthlibProfile> {
  const server = normalizeServer(serverInput)
  if (!server) throw new Error('请填写外置登录站点地址')
  if (!username.trim()) throw new Error('请填写用户名')
  if (!password) throw new Error('请填写密码')

  let res: Response
  try {
    res = await fetch(`${server}/authserver/authenticate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({
        username: username.trim(),
        password,
        agent: AGENT,
        requestUser: false,
        clientToken: crypto.randomUUID().replace(/-/g, ''),
      }),
    })
  } catch {
    throw new Error(`无法连接站点：${server}`)
  }

  const data: any = await res.json().catch(() => ({}))

  if (!res.ok) {
    if (res.status === 403) throw new Error('用户名或密码错误')
    if (res.status === 404) throw new Error('该地址不是有效的 authlib-injector 站点')
    throw new Error(data?.errorMessage || data?.message || `登录失败（HTTP ${res.status}）`)
  }

  const profile = data.selectedProfile || data.availableProfiles?.[0]
  if (!profile?.id) {
    throw new Error('该账号尚未创建游戏角色，请先在皮肤站创建角色。')
  }

  const serverName = await fetchServerName(server)
  return {
    name: profile.name,
    id: formatUuid(profile.id),
    accessToken: data.accessToken,
    clientToken: data.clientToken || '',
    serverName,
  }
}
