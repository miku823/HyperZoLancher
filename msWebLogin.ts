import { BrowserWindow } from 'electron'
import http from 'node:http'
import crypto from 'node:crypto'
import { httpFetch } from '../http'

const AUTHORIZE_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize'
const TOKEN_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token'
const SCOPE = 'XboxLive.signin offline_access'
const UA = 'HyperZoLauncher/1.0'

/** 常见 Azure 配置错误 → 可操作的中文提示 */
const AAD_HINTS: Record<string, string> = {
  AADSTS50011: '重定向 URI 不匹配：请在 Azure 应用「身份验证」中为「移动和桌面应用程序」添加 http://localhost。',
  AADSTS50194: '该应用未配置为支持个人 Microsoft 账户：请在 Azure 应用「身份验证」中把受支持的账户类型改为包含「个人 Microsoft 账户」。',
  AADSTS9002332: '该应用不支持个人 Microsoft 账户登录，请调整应用的受支持账户类型。',
  AADSTS50020: '当前登录的是工作/学校账户，请改用购买过 Minecraft 的个人微软账户。',
  AADSTS700016: '找不到该应用：请检查 Azure Client ID 是否正确、应用是否已被删除。',
  AADSTS7000218: '该应用被配置为机密客户端：请在应用「身份验证」中启用「允许公共客户端流」。',
  AADSTS65001: '用户或管理员未同意使用该应用，请重新登录并在授权页点击「接受」。',
}

function aadMessage(desc: string, fallback: string): string {
  const code = (desc.match(/AADSTS\d+/) || [])[0]
  if (code && AAD_HINTS[code]) return AAD_HINTS[code]
  return desc || fallback
}

export interface WebLoginResult {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const DONE_HTML = (ok: boolean, msg: string) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>登录结果</title></head>
<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:'Microsoft YaHei',sans-serif;background:#f5f7fa">
<div style="text-align:center">
<div style="width:56px;height:56px;border-radius:16px;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;background:${ok ? '#0a84ff' : '#f31260'};color:#fff;font-size:26px">${ok ? '✓' : '!'}</div>
<h3 style="margin:0 0 6px;color:#1b2130">${ok ? '登录成功' : '登录失败'}</h3>
<p style="margin:0;color:#6b7280;font-size:13px">${msg}</p>
</div></body></html>`

/**
 * 打开微软官方登录页面，通过本地回环拿到授权码后换取令牌。
 * redirect_uri 使用 http://localhost:PORT（不含路径）：Azure 对 localhost 只忽略端口、
 * 要求路径一致，因此在门户中把「移动和桌面应用程序」的重定向 URI 填为 http://localhost 即可。
 */
export async function webLogin(clientIdArg: string, timeoutMs = 300000): Promise<WebLoginResult> {
  const clientId = (clientIdArg || '').trim()
  if (!clientId) {
    throw new Error('尚未配置微软 Client ID，请先到「设置 → 账号」中填写 Azure 应用 ID。')
  }

  const verifier = base64url(crypto.randomBytes(32))
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest())
  const state = base64url(crypto.randomBytes(16))

  const server = http.createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    // 不指定地址，Node 会监听双栈（IPv6 + IPv4），避免 localhost 被解析到 ::1 时连接失败
    server.listen(0, () => resolve())
  })
  const port = (server.address() as { port: number }).port
  const redirectUri = `http://localhost:${port}`

  const authUrl = new URL(AUTHORIZE_URL)
  authUrl.searchParams.set('client_id', clientId)
  authUrl.searchParams.set('response_type', 'code')
  authUrl.searchParams.set('redirect_uri', redirectUri)
  authUrl.searchParams.set('scope', SCOPE)
  authUrl.searchParams.set('code_challenge', challenge)
  authUrl.searchParams.set('code_challenge_method', 'S256')
  authUrl.searchParams.set('response_mode', 'query')
  authUrl.searchParams.set('prompt', 'select_account')
  authUrl.searchParams.set('state', state)

  const win = new BrowserWindow({
    width: 520,
    height: 680,
    title: 'Microsoft 账户登录',
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    parent: undefined,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // 使用非持久化分区：避免旧的缓存/会话损坏导致登录窗口一打开就失败
      partition: 'msauth',
    },
  })
  win.setMenuBarVisibility(false)
  let loadFailed = false

  const codePromise = new Promise<string>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => finish(() => reject(new Error('登录超时，请重试'))), timeoutMs)
    function finish(fn: () => void) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }

    server.on('request', (req, res) => {
      const u = new URL(req.url || '/', `http://localhost:${port}`)
      if (u.pathname !== '/' && u.pathname !== '/callback') {
        res.writeHead(404)
        res.end()
        return
      }
      // 校验 state，防止其他页面误触发回调
      if (u.searchParams.get('state') !== state) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('无效的登录回调（state 不匹配），请回到启动器重新登录。')
        return
      }
      const code = u.searchParams.get('code')
      const desc = u.searchParams.get('error_description') || u.searchParams.get('error')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(DONE_HTML(!!code, code ? '已获取授权，正在返回启动器…' : desc || '请关闭窗口重试'))
      if (code) finish(() => resolve(code))
      else finish(() => reject(new Error(aadMessage(desc || '', '授权失败'))))
    })

    win.on('closed', () => finish(() => reject(new Error('登录窗口已关闭'))))
    win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      loadFailed = true
      const msg = url.startsWith('http://localhost')
        ? `本地登录回调失败：${desc}（${code}），请检查防火墙或安全软件设置。`
        : `无法加载微软登录页面：${desc}（${code}），请检查网络或代理。`
      finish(() => reject(new Error(msg)))
      // 在窗口内显示错误原因，避免窗口瞬间消失让人误以为闪退
      if (!win.isDestroyed()) {
        void win.webContents
          .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(DONE_HTML(false, msg)))
          .catch(() => {})
      }
    })
  })

  try {
    await win.loadURL(authUrl.toString())
  } catch (err) {
    server.close()
    if (!loadFailed) {
      if (!win.isDestroyed()) win.close()
      throw new Error(`无法打开微软登录页面：${(err as Error).message}`)
    }
  }

  let code: string
  try {
    code = await codePromise
  } finally {
    server.close()
    if (!loadFailed && !win.isDestroyed()) win.close()
  }

  const res = await httpFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      scope: SCOPE,
    }).toString(),
  })
  const data: any = await res.json().catch(() => ({}))
  if (!res.ok || !data.access_token) {
    const desc = String(data.error_description || '')
    throw new Error(
      aadMessage(desc, `换取微软令牌失败（HTTP ${res.status}），请检查 Client ID 与重定向 URI 配置。`),
    )
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  }
}
