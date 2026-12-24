import fs from 'node:fs'
import path from 'node:path'
import { APP_DIR, ensureDir } from './paths'
import { loadConfig } from './config'
import { getAccount, upsertAccount } from './accounts'
import { loginWithMicrosoft, refreshMicrosoftToken } from './auth/microsoft'
import type { Account, CapeInfo, SkinInfo } from '../../src/shared/types'

const UA = 'HyperZoLauncher/1.0'
const MOJANG_PROFILE_URL = 'https://api.minecraftservices.com/minecraft/profile'
const MOJANG_SKIN_URL = `${MOJANG_PROFILE_URL}/skins`
const MOJANG_CAPE_URL = `${MOJANG_PROFILE_URL}/capes/active`

const cacheDir = () => ensureDir(path.join(APP_DIR, 'skin-cache'))
const localDir = () => ensureDir(path.join(APP_DIR, 'offline-avatars'))

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  bmp: 'image/bmp',
  gif: 'image/gif',
}

/** 离线账号本地头像文件列表 */
function localAvatarFiles(uuid: string): string[] {
  const base = uuidKey(uuid)
  try {
    return fs
      .readdirSync(localDir())
      .filter((f) => f.startsWith(`${base}.`))
      .map((f) => path.join(localDir(), f))
  } catch {
    return []
  }
}

function localFileVariant(file: string): 'classic' | 'slim' {
  return path.basename(file).toLowerCase().includes('.slim.') ? 'slim' : 'classic'
}

/** 离线账号本地皮肤文件，供本地皮肤服务在游戏内使用 */
export function offlineSkinFile(uuid: string): { file: string; variant: 'classic' | 'slim' } | null {
  const files = localAvatarFiles(uuid)
  const png = files.find((f) => f.toLowerCase().endsWith('.png'))
  if (!png) return null
  return { file: png, variant: localFileVariant(png) }
}

function readLocalAvatar(uuid: string): SkinInfo | null {
  const files = localAvatarFiles(uuid)
  if (!files.length) return null
  const file = files[0]
  const ext = path.extname(file).slice(1).toLowerCase()
  try {
    return {
      accountId: '',
      dataUrl: `data:${IMAGE_MIME[ext] || 'image/png'};base64,${fs.readFileSync(file).toString('base64')}`,
      variant: localFileVariant(file),
      source: 'local',
      fetchedAt: fs.statSync(file).mtimeMs,
    }
  } catch {
    return null
  }
}

function clearLocalAvatar(uuid: string) {
  for (const f of localAvatarFiles(uuid)) {
    try {
      fs.unlinkSync(f)
    } catch {
      /* 忽略 */
    }
  }
}

/** 上传本地图片作为离线账号皮肤（仅保存在本机） */
export async function uploadOfflineAvatar(
  accountId: string,
  filePath: string,
  variant: 'classic' | 'slim',
): Promise<SkinInfo> {
  const acc = getAccount(accountId)
  if (!acc) throw new Error('账号不存在，请先创建离线账号。')
  if (acc.type !== 'offline') throw new Error('该账号不是离线账号，请使用在线皮肤上传。')

  const ext = path.extname(filePath).slice(1).toLowerCase()
  // 离线皮肤会直接交给游戏使用，只接受游戏支持的 PNG 皮肤图
  if (ext !== 'png') throw new Error('离线皮肤请选择 PNG 格式（64×64）的皮肤图片。')
  const buf = fs.readFileSync(filePath)
  if (buf.length > 4 * 1024 * 1024) throw new Error('皮肤图片过大，请选择 4MB 以内的 PNG 图片。')
  if (buf.length < 8 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error('皮肤文件不是有效的 PNG 图片。')
  }

  clearLocalAvatar(acc.uuid)
  fs.writeFileSync(path.join(localDir(), `${uuidKey(acc.uuid)}.${variant}.${ext}`), buf)
  return getSkin(accountId, true)
}

/** 修改已有离线皮肤的手臂模型，无需重新选择图片 */
export async function setOfflineSkinVariant(
  accountId: string,
  variant: 'classic' | 'slim',
): Promise<SkinInfo> {
  const acc = getAccount(accountId)
  if (!acc) throw new Error('账号不存在，请先创建离线账号。')
  if (acc.type !== 'offline') throw new Error('只有离线账号支持直接修改本地皮肤模型。')
  const file = localAvatarFiles(acc.uuid)[0]
  if (!file) return emptySkin(accountId, variant)
  const ext = path.extname(file).slice(1).toLowerCase()
  const target = path.join(localDir(), `${uuidKey(acc.uuid)}.${variant}.${ext}`)
  if (file !== target) fs.renameSync(file, target)
  return getSkin(accountId, true)
}

function uuidKey(uuid: string): string {
  return (uuid || '').replace(/-/g, '').toLowerCase()
}

/** 从 PNG 头部读取贴图尺寸 */
function pngSize(buf: Buffer): { w: number; h: number } | null {
  if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') return null
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
}

function emptySkin(accountId: string, variant: 'classic' | 'slim' = 'classic'): SkinInfo {
  return { accountId, dataUrl: null, variant, source: 'none', fetchedAt: Date.now() }
}

interface TextureInfo {
  skinUrl?: string
  capeUrl?: string
  variant: 'classic' | 'slim'
}

/** 解析 profile 响应里 base64 编码的 textures 属性 */
function parseTextures(json: any): TextureInfo {
  const prop = (json?.properties || []).find((p: any) => p?.name === 'textures')
  if (!prop?.value) return { variant: 'classic' }
  try {
    const tex = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf-8'))
    const skin = tex?.textures?.SKIN
    return {
      skinUrl: skin?.url,
      capeUrl: tex?.textures?.CAPE?.url,
      variant: skin?.metadata?.model === 'slim' ? 'slim' : 'classic',
    }
  } catch {
    return { variant: 'classic' }
  }
}

async function lookupTextures(acc: Account): Promise<TextureInfo> {
  const key = uuidKey(acc.uuid)
  if (acc.type === 'microsoft') {
    const res = await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${key}`, {
      headers: { 'User-Agent': UA },
    })
    if (!res.ok) return { variant: 'classic' }
    return parseTextures(await res.json().catch(() => null))
  }
  if (acc.type === 'authlib' && acc.authlibUrl) {
    const res = await fetch(`${acc.authlibUrl}/sessionserver/session/minecraft/profile/${key}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
    })
    if (!res.ok) return { variant: 'classic' }
    return parseTextures(await res.json().catch(() => null))
  }
  return { variant: 'classic' }
}

function readCache(uuid: string): SkinInfo | null {
  const key = uuidKey(uuid)
  const png = path.join(cacheDir(), `${key}.png`)
  const meta = path.join(cacheDir(), `${key}.json`)
  try {
    if (!fs.existsSync(png) || !fs.existsSync(meta)) return null
    const m = JSON.parse(fs.readFileSync(meta, 'utf-8'))
    const dataUrl = `data:image/png;base64,${fs.readFileSync(png).toString('base64')}`
    return {
      accountId: '',
      dataUrl,
      skinUrl: m.skinUrl,
      capeUrl: m.capeUrl,
      variant: m.variant === 'slim' ? 'slim' : 'classic',
      texWidth: m.texWidth,
      texHeight: m.texHeight,
      source: m.source === 'authlib' ? 'authlib' : 'mojang',
      fetchedAt: m.fetchedAt || 0,
    }
  } catch {
    return null
  }
}

function clearCache(uuid: string) {
  const key = uuidKey(uuid)
  for (const ext of ['png', 'json']) {
    const f = path.join(cacheDir(), `${key}.${ext}`)
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f)
    } catch {
      /* 忽略 */
    }
  }
}

/** 获取账号皮肤（带本地磁盘缓存） */
export async function getSkin(accountId: string, force = false): Promise<SkinInfo> {
  const acc = getAccount(accountId)
  if (!acc) return emptySkin(accountId)
  if (acc.type === 'offline') {
    const local = readLocalAvatar(acc.uuid)
    return local ? { ...local, accountId } : emptySkin(accountId)
  }

  if (!force) {
    const cached = readCache(acc.uuid)
    if (cached) return { ...cached, accountId }
  }

  try {
    const tex = await lookupTextures(acc)
    if (!tex.skinUrl) {
      clearCache(acc.uuid)
      return emptySkin(accountId, tex.variant)
    }
    const res = await fetch(tex.skinUrl, { headers: { 'User-Agent': UA } })
    if (!res.ok) throw new Error(`下载皮肤失败（HTTP ${res.status}）`)
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 64) throw new Error('皮肤文件无效')

    const key = uuidKey(acc.uuid)
    const size = pngSize(buf)
    fs.writeFileSync(path.join(cacheDir(), `${key}.png`), buf)
    fs.writeFileSync(
      path.join(cacheDir(), `${key}.json`),
      JSON.stringify({
        skinUrl: tex.skinUrl,
        capeUrl: tex.capeUrl,
        variant: tex.variant,
        texWidth: size?.w,
        texHeight: size?.h,
        source: acc.type === 'microsoft' ? 'mojang' : 'authlib',
        fetchedAt: Date.now(),
      }),
      'utf-8',
    )

    return {
      accountId,
      dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
      skinUrl: tex.skinUrl,
      capeUrl: tex.capeUrl,
      variant: tex.variant,
      texWidth: size?.w,
      texHeight: size?.h,
      source: acc.type === 'microsoft' ? 'mojang' : 'authlib',
      fetchedAt: Date.now(),
    }
  } catch {
    return emptySkin(accountId)
  }
}

/** 确保微软账号持有可用的 Minecraft 访问令牌（过期时静默刷新） */
async function ensureMcToken(acc: Account): Promise<string> {
  if (acc.accessToken && acc.expiresAt > Date.now() + 60000) return acc.accessToken
  const clientId = (loadConfig().microsoftClientId || '').trim()
  if (!clientId || !acc.refreshToken) {
    throw new Error('登录状态已过期，请重新登录微软账号。')
  }
  const token = await refreshMicrosoftToken(clientId, acc.refreshToken)
  const mc = await loginWithMicrosoft(token.accessToken)
  upsertAccount({
    ...acc,
    accessToken: mc.accessToken,
    refreshToken: token.refreshToken,
    expiresAt: Date.now() + 20 * 3600 * 1000,
  })
  return mc.accessToken
}

function validatePng(buf: Buffer) {
  if (buf.length < 8 || buf[0] !== 0x89 || buf.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error('请选择 PNG 格式的皮肤文件。')
  }
  if (buf.length > 2 * 1024 * 1024) {
    throw new Error('皮肤文件过大，请选择 64×64 的皮肤图片。')
  }
}

async function errorText(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  try {
    const j = JSON.parse(text)
    return j.errorMessage || j.message || j.error || `HTTP ${res.status}`
  } catch {
    return text ? text.slice(0, 160) : `HTTP ${res.status}`
  }
}

async function toBlob(buf: Buffer): Promise<Blob> {
  return new Blob([new Uint8Array(buf)], { type: 'image/png' })
}

/** 皮肤站站点根地址（去掉 /api/yggdrasil 后缀） */
function siteRoot(authlibUrl: string): string {
  return authlibUrl.replace(/\/+$/, '').replace(/\/api\/yggdrasil$/i, '')
}

/** 上传皮肤，成功后返回最新皮肤信息 */
export async function uploadSkin(
  accountId: string,
  filePath: string,
  variant: 'classic' | 'slim',
): Promise<SkinInfo> {
  const acc = getAccount(accountId)
  if (!acc) throw new Error('账号不存在，请重新登录。')
  if (acc.type === 'offline') throw new Error('离线账号不支持更换皮肤，请使用正版或外置登录。')

  const buf = fs.readFileSync(filePath)
  validatePng(buf)

  if (acc.type === 'microsoft') {
    const token = await ensureMcToken(acc)
    const form = new FormData()
    form.append('variant', variant)
    form.append('file', await toBlob(buf), 'skin.png')
    const res = await fetch(MOJANG_SKIN_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': UA },
      body: form,
    })
    if (!res.ok) throw new Error(`上传皮肤失败：${await errorText(res)}`)
  } else {
    if (!acc.authlibUrl) throw new Error('该账号缺少外置登录站点信息，请重新登录。')
    const form = new FormData()
    form.append('model', variant === 'slim' ? 'slim' : '')
    form.append('file', await toBlob(buf), 'skin.png')
    const res = await fetch(`${siteRoot(acc.authlibUrl)}/api/skins/${encodeURIComponent(acc.name)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${acc.accessToken}`,
        Accept: 'application/json',
        'User-Agent': UA,
      },
      body: form,
    })
    if (!res.ok) throw new Error(`上传皮肤失败：${await errorText(res)}`)
  }

  clearCache(acc.uuid)
  return getSkin(accountId, true)
}

/** 恢复为默认皮肤 */
export async function resetSkin(accountId: string): Promise<SkinInfo> {
  const acc = getAccount(accountId)
  if (!acc) throw new Error('账号不存在，请重新登录。')
  if (acc.type === 'offline') {
    clearLocalAvatar(acc.uuid)
    return getSkin(accountId, true)
  }

  if (acc.type === 'microsoft') {
    const token = await ensureMcToken(acc)
    const res = await fetch(`${MOJANG_SKIN_URL}/active`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': UA },
    })
    if (!res.ok) throw new Error(`恢复默认皮肤失败：${await errorText(res)}`)
  } else {
    if (!acc.authlibUrl) throw new Error('该账号缺少外置登录站点信息，请重新登录。')
    const res = await fetch(`${siteRoot(acc.authlibUrl)}/api/skins/${encodeURIComponent(acc.name)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${acc.accessToken}`,
        Accept: 'application/json',
        'User-Agent': UA,
      },
    })
    if (!res.ok) throw new Error(`恢复默认皮肤失败：${await errorText(res)}`)
  }

  clearCache(acc.uuid)
  return getSkin(accountId, true)
}

function requireMicrosoftAccount(accountId: string): Account {
  const acc = getAccount(accountId)
  if (!acc) throw new Error('账号不存在，请重新登录。')
  if (acc.type !== 'microsoft') throw new Error('只有微软正版账号支持更改官方披风。')
  return acc
}

async function fetchCapes(acc: Account): Promise<CapeInfo[]> {
  const token = await ensureMcToken(acc)
  const res = await fetch(MOJANG_PROFILE_URL, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA },
  })
  if (!res.ok) throw new Error(`获取披风列表失败：${await errorText(res)}`)
  const profile: any = await res.json().catch(() => null)
  const list = Array.isArray(profile?.capes) ? profile.capes : []
  return list
    .filter((cape: any) => typeof cape?.id === 'string' && typeof cape?.url === 'string')
    .map((cape: any) => ({
      id: cape.id,
      state: cape.state === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE',
      url: cape.url,
      alias: typeof cape.alias === 'string' && cape.alias ? cape.alias : '未命名披风',
    }))
}

/** 获取正版账号已拥有的披风及当前启用状态 */
export async function getCapes(accountId: string): Promise<CapeInfo[]> {
  return fetchCapes(requireMicrosoftAccount(accountId))
}

/** 启用账号已拥有的指定披风，并返回官方最新状态 */
export async function activateCape(accountId: string, capeId: string): Promise<CapeInfo[]> {
  const acc = requireMicrosoftAccount(accountId)
  if (!capeId) throw new Error('请选择要启用的披风。')
  const token = await ensureMcToken(acc)
  const res = await fetch(MOJANG_CAPE_URL, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': UA,
    },
    body: JSON.stringify({ capeId }),
  })
  if (!res.ok) throw new Error(`切换披风失败：${await errorText(res)}`)
  clearCache(acc.uuid)
  return getCapes(accountId)
}

/** 隐藏当前披风，并返回官方最新状态 */
export async function hideCape(accountId: string): Promise<CapeInfo[]> {
  const acc = requireMicrosoftAccount(accountId)
  const token = await ensureMcToken(acc)
  const res = await fetch(MOJANG_CAPE_URL, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA },
  })
  if (!res.ok) throw new Error(`隐藏披风失败：${await errorText(res)}`)
  clearCache(acc.uuid)
  return getCapes(accountId)
}
