import type { DeviceCodeInfo } from '../../../src/shared/types'
import { httpFetch } from '../http'

const DEVICE_CODE_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode'
const TOKEN_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token'
const SCOPE = 'XboxLive.signin offline_access'

/** Xbox 认证常见错误码 → 中文提示 */
const XERR: Record<string, string> = {
  '2148916227': '该微软账户已被封禁，无法登录。',
  '2148916233': '该微软账户没有 Xbox 账户，请先到 xbox.com 创建角色。',
  '2148916235': 'Xbox Live 在你所在的国家或地区不可用。',
  '2148916236': '该账户需要完成年龄验证。',
  '2148916237': '该账户受家长控制限制。',
  '2148916238': '未成年账户需要家长授权后才能登录。',
}

function requireClientId(clientId: string) {
  if (!clientId || !clientId.trim()) {
    throw new Error('尚未配置微软 Client ID，请先到「设置 → 账号」中填写 Azure 应用 ID。')
  }
}

export async function requestDeviceCode(clientId: string): Promise<DeviceCodeInfo> {
  requireClientId(clientId)
  const res = await httpFetch(DEVICE_CODE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId.trim(), scope: SCOPE }).toString(),
  })
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.error_description || `获取设备码失败（HTTP ${res.status}）`)
  }
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: data.expires_in ?? 900,
    interval: data.interval ?? 5,
    message: data.message || '',
  }
}

interface TokenResult {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

/** 轮询设备码授权结果，直到用户完成授权或超时 */
export async function pollDeviceCode(
  clientId: string,
  deviceCode: string,
  intervalSec: number,
  expiresInSec: number,
): Promise<TokenResult> {
  requireClientId(clientId)
  const deadline = Date.now() + expiresInSec * 1000
  let interval = Math.max(2, intervalSec || 5)

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval * 1000))
    const res = await httpFetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        client_id: clientId.trim(),
        device_code: deviceCode,
      }).toString(),
    })
    const data: any = await res.json().catch(() => ({}))

    if (res.ok) {
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
      }
    }
    if (data.error === 'authorization_pending') continue
    if (data.error === 'slow_down') {
      interval += 3
      continue
    }
    if (data.error === 'expired_token') throw new Error('授权已超时，请重新发起登录。')
    if (data.error === 'authorization_declined') throw new Error('已取消授权。')
    throw new Error(data.error_description || '微软授权失败')
  }
  throw new Error('授权已超时，请重新发起登录。')
}

export async function refreshMicrosoftToken(clientId: string, refreshToken: string): Promise<TokenResult> {
  requireClientId(clientId)
  const id = clientId.trim()

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: id,
    refresh_token: refreshToken,
    scope: SCOPE,
  }).toString()

  const res = await httpFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  const data: any = await res.json().catch(() => ({}))
  if (res.ok && data.access_token) {
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || refreshToken,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    }
  }

  // 兼容性回退：与 PCL2 相同，部分 Live 类型应用只能在 login.live.com 刷新
  const legacy = await httpFetch('https://login.live.com/oauth20_token.srf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: id,
      refresh_token: refreshToken,
      scope: SCOPE,
    }).toString(),
  })
  const legacyData: any = await legacy.json().catch(() => ({}))
  if (!legacy.ok || !legacyData.access_token) {
    throw new Error(data.error_description || '刷新微软登录状态失败，请重新登录。')
  }
  return {
    accessToken: legacyData.access_token,
    refreshToken: legacyData.refresh_token || refreshToken,
    expiresAt: Date.now() + (legacyData.expires_in ?? 3600) * 1000,
  }
}

async function xblAuthenticate(msToken: string): Promise<{ token: string; uhs: string }> {
  const res = await httpFetch('https://user.auth.xboxlive.com/user/authenticate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      Properties: {
        AuthMethod: 'RPS',
        SiteName: 'user.auth.xboxlive.com',
        RpsTicket: `d=${msToken}`,
      },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
    }),
  })
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = data?.errorMessage || data?.error || data?.XErr || ''
    throw new Error(
      `Xbox Live 认证失败（HTTP ${res.status}）${detail ? `：${detail}` : ''}。请确认使用的是个人微软账户，且该账户已开通 Xbox 档案。`,
    )
  }
  const uhs = data.DisplayClaims?.xui?.[0]?.uhs
  if (!data.Token || !uhs) throw new Error('Xbox Live 返回数据异常，请稍后重试。')
  return { token: data.Token, uhs }
}

async function xstsAuthorize(xblToken: string): Promise<{ token: string; uhs: string }> {
  const res = await httpFetch('https://xsts.auth.xboxlive.com/xsts/authorize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      Properties: { SandboxId: 'RETAIL', UserTokens: [xblToken] },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT',
    }),
  })
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok) {
    const hint = data.XErr ? XERR[String(data.XErr)] : ''
    throw new Error(hint || `XSTS 授权失败（${data.XErr ?? res.status}）`)
  }
  const uhs = data.DisplayClaims?.xui?.[0]?.uhs
  if (!data.Token || !uhs) throw new Error('XSTS 返回数据异常，请稍后重试。')
  return { token: data.Token, uhs }
}

/** 完整的微软 → Xbox Live → Minecraft 认证链 */
export async function loginWithMicrosoft(msAccessToken: string): Promise<{
  accessToken: string
  uuid: string
  name: string
}> {
  const xbl = await xblAuthenticate(msAccessToken)
  const xsts = await xstsAuthorize(xbl.token)

  const res = await httpFetch('https://api.minecraftservices.com/authentication/login_with_xbox', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ identityToken: `XBL3.0 x=${xsts.uhs};${xsts.token}` }),
  })
  const auth: any = await res.json().catch(() => ({}))
  if (!res.ok || !auth.access_token) {
    const detail = auth.errorMessage || auth.error || auth.path || ''
    throw new Error(
      `Minecraft 服务认证失败（HTTP ${res.status}）${detail ? `：${detail}` : ''}。请确认该微软账户已购买 Minecraft Java 版，且网络可访问 api.minecraftservices.com。`,
    )
  }

  const profileRes = await httpFetch('https://api.minecraftservices.com/minecraft/profile', {
    headers: { Authorization: `Bearer ${auth.access_token}` },
  })
  if (profileRes.status === 404) {
    throw new Error('该账户尚未拥有 Minecraft: Java Edition，请先购买。')
  }
  const profile: any = await profileRes.json().catch(() => ({}))
  if (!profileRes.ok || !profile.id) throw new Error('获取 Minecraft 档案失败。')

  // 与 PCL2 一致：检查账号是否真的拥有 Java 版（Game Pass 等 entitlement 也算）
  try {
    const ent = await httpFetch('https://api.minecraftservices.com/entitlements/mcstore', {
      headers: { Authorization: `Bearer ${auth.access_token}` },
    })
    if (ent.ok) {
      const entJson: any = await ent.json().catch(() => ({}))
      if (Array.isArray(entJson.items) && entJson.items.length === 0) {
        throw new Error('该账户尚未拥有 Minecraft: Java Edition，请先购买。')
      }
    }
  } catch (err) {
    if ((err as Error).message?.includes('尚未拥有')) throw err
  }

  return {
    accessToken: auth.access_token,
    uuid: formatUuid(profile.id),
    name: profile.name,
  }
}

export function formatUuid(raw: string): string {
  const s = raw.replace(/-/g, '')
  if (s.length !== 32) return raw
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}
