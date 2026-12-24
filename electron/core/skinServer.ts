import fs from 'node:fs'
import http from 'node:http'
import crypto from 'node:crypto'
import { app } from 'electron'
import { log } from './log'

/**
 * 离线账号本地皮肤服务。
 * 游戏本身只会从 Mojang 会话服务器读取皮肤，离线账号因此始终是默认皮肤。
 * 这里在 127.0.0.1 上实现一套最小可用的 Yggdrasil 接口，
 * 配合 authlib-injector 注入后，游戏就能读到本机保存的离线皮肤。
 */

interface SkinEntry {
  /** 无连字符 UUID，作为会话接口的 id */
  key: string
  name: string
  file: string
  variant: 'classic' | 'slim'
  token: string
}

const entries = new Map<string, SkinEntry>()
let server: http.Server | null = null
let baseUrl = ''
let privateKey = ''
let publicKeyPem = ''

function uuidKey(uuid: string): string {
  return (uuid || '').replace(/-/g, '').toLowerCase()
}

function ensureKeyPair() {
  if (privateKey) return
  // Mojang 的 textures 属性使用 SHA1withRSA，1024 位即可满足校验
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
  privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  // authlib-injector 只接受 PEM 格式公钥（缺少 BEGIN/END 头会直接报 Bad signature public key）
  publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
}

function sign(value: string): string {
  return crypto.createSign('sha1').update(Buffer.from(value, 'utf8')).sign(privateKey, 'base64')
}

/** 生成带签名的 textures 属性，游戏会按 metadata 中的签名公钥校验 */
function texturesProperty(entry: SkinEntry) {
  const skin: Record<string, unknown> = {
    url: `${baseUrl}/textures/${entry.key}.png`,
  }
  if (entry.variant === 'slim') skin.metadata = { model: 'slim' }
  const payload = {
    timestamp: Date.now(),
    profileId: entry.key,
    profileName: entry.name,
    textures: { SKIN: skin },
  }
  const value = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
  return { name: 'textures', value, signature: sign(value) }
}

function profileOf(entry: SkinEntry) {
  return { id: entry.key, name: entry.name, properties: [texturesProperty(entry)] }
}

/** 认证接口只在部分启动方式下被调用，返回本机虚拟令牌即可 */
function authPayload(entry: SkinEntry) {
  return {
    accessToken: entry.token,
    clientToken: entry.token,
    availableProfiles: [{ id: entry.key, name: entry.name }],
    selectedProfile: { id: entry.key, name: entry.name },
  }
}

function readBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 64 * 1024) req.destroy()
    })
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        resolve({})
      }
    })
  })
}

function send(res: http.ServerResponse, status: number, data?: unknown) {
  if (data === undefined) {
    res.writeHead(status)
    res.end()
    return
  }
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function findEntry(idOrName: string): SkinEntry | undefined {
  const key = uuidKey(idOrName)
  return (
    entries.get(key) ||
    Array.from(entries.values()).find((e) => e.name.toLowerCase() === String(idOrName).toLowerCase())
  )
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url || '/', baseUrl || 'http://127.0.0.1')
  const pathname = url.pathname.replace(/\/+$/, '') || '/'

  // 站点元数据：游戏籍此获得皮肤域名白名单与签名公钥
  if (req.method === 'GET' && pathname === '/') {
    send(res, 200, {
      meta: {
        serverName: 'HyperZoLauncher',
        implementationName: 'HyperZoLauncher',
        implementationVersion: app.getVersion(),
      },
      skinDomains: ['127.0.0.1', 'localhost'],
      signaturePublickey: publicKeyPem,
    })
    return
  }

  const profileMatch = pathname.match(/\/sessionserver\/session\/minecraft\/profile\/([^/]+)$/)
  if (req.method === 'GET' && profileMatch) {
    const entry = entries.get(uuidKey(profileMatch[1]))
    // 未登记的账号返回 204，让游戏自然回退到默认皮肤
    if (!entry) send(res, 204)
    else send(res, 200, profileOf(entry))
    return
  }

  const textureMatch = pathname.match(/\/textures\/([^/]+)\.png$/)
  if (req.method === 'GET' && textureMatch) {
    const entry = entries.get(uuidKey(textureMatch[1]))
    if (!entry || !fs.existsSync(entry.file)) {
      send(res, 404)
      return
    }
    const buf = fs.readFileSync(entry.file)
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': buf.length })
    res.end(buf)
    return
  }

  if (req.method === 'POST' && pathname.endsWith('/authserver/authenticate')) {
    const body = await readBody(req)
    const entry = findEntry(String(body?.username || ''))
    if (!entry) send(res, 403, { error: 'ForbiddenOperationException', errorMessage: '未登记的离线账号' })
    else send(res, 200, authPayload(entry))
    return
  }

  if (req.method === 'POST' && pathname.endsWith('/authserver/refresh')) {
    const body = await readBody(req)
    const entry = Array.from(entries.values()).find((e) => e.token === body?.accessToken)
    if (!entry) send(res, 403, { error: 'ForbiddenOperationException', errorMessage: '令牌无效' })
    else send(res, 200, authPayload(entry))
    return
  }

  if (req.method === 'POST' && /\/authserver\/(validate|invalidate|signout)$/.test(pathname)) {
    // 离线账号不做真实校验，直接放行
    send(res, pathname.endsWith('/validate') ? 204 : 200)
    return
  }

  send(res, 404)
}

/** 启动本地皮肤服务（已启动时直接返回地址） */
export function ensureSkinServer(): Promise<string> {
  if (server && baseUrl) return Promise.resolve(baseUrl)
  ensureKeyPair()
  return new Promise((resolve, reject) => {
    const instance = http.createServer((req, res) => {
      handle(req, res).catch(() => {
        try {
          send(res, 500)
        } catch {
          /* 连接可能已关闭 */
        }
      })
    })
    instance.once('error', reject)
    instance.listen(0, '127.0.0.1', () => {
      const address = instance.address()
      if (!address || typeof address === 'string') {
        instance.close()
        reject(new Error('无法获取本地皮肤服务端口'))
        return
      }
      server = instance
      baseUrl = `http://127.0.0.1:${address.port}`
      log('info', `离线皮肤服务已启动：${baseUrl}`)
      resolve(baseUrl)
    })
  })
}

/** 登记某个离线账号要使用的皮肤文件 */
export function registerOfflineSkin(
  uuid: string,
  name: string,
  file: string,
  variant: 'classic' | 'slim' = 'classic',
) {
  const key = uuidKey(uuid)
  entries.set(key, {
    key,
    name,
    file,
    variant,
    token: crypto.createHash('md5').update(`hyperzo-skin:${key}`).digest('hex'),
  })
}

/** 皮肤已更换或账号下线时撤销登记 */
export function unregisterOfflineSkin(uuid: string) {
  entries.delete(uuidKey(uuid))
}

export function stopSkinServer() {
  if (!server) return
  try {
    server.close()
  } catch {
    /* 忽略关闭异常 */
  }
  server = null
  baseUrl = ''
}
