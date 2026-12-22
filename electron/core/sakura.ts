import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { launcherRootDir, ensureDir } from './paths'
import { loadConfig, saveConfig } from './config'
import { downloadFile } from './download'
import { log } from './log'
import type { DownloadProgress, SakuraStatus, SakuraTunnel } from '../../src/shared/types'

const API_BASE = 'https://api.natfrp.com/v4'
/** 樱花穿透客户端存放目录：启动器所在目录下的 tools/sakura */
function toolDir(): string {
  return path.join(launcherRootDir(), 'tools', 'sakura')
}
function frpcPath(): string {
  return path.join(toolDir(), 'frpc.exe')
}

interface ApiUser {
  name?: string
  ban?: { title?: string; reason?: string }
}

interface ApiTunnel {
  id: number
  name?: string
  type?: string
  node?: number
  status?: number
  status_reason?: string | null
  online?: boolean
  local_ip?: string
  local_port?: number
  remote?: string | number
}

interface ApiNode {
  name?: string
  host?: string
}

interface ClientDownload {
  url?: string
  hash?: string
  size?: number
}

const processes = new Map<number, ChildProcess>()

/** 樱花 API：Bearer 认证，错误消息只保留服务端说明，不记录访问密钥 */
async function apiRequest<T>(pathName: string, token?: string): Promise<T> {
  const headers: Record<string, string> = { 'User-Agent': 'HyperZoLauncher/1.0' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${API_BASE}${pathName}`, {
    headers,
    signal: AbortSignal.timeout(15000),
  })
  const text = await res.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    if (!res.ok) throw new Error(`樱花穿透 API 返回 HTTP ${res.status}`)
    throw new Error('樱花穿透 API 返回了无法解析的数据')
  }
  if (!res.ok) throw new Error(data?.msg || data?.message || `樱花穿透 API 返回 HTTP ${res.status}`)
  return data as T
}

function clientReady(): boolean {
  return fs.existsSync(frpcPath())
}

function running(id: number): boolean {
  const child = processes.get(id)
  return !!child && child.exitCode === null && !child.signalCode
}

/** 获取账号、节点和隧道，并合成好友可使用的远程连接地址 */
export async function getSakuraStatus(): Promise<SakuraStatus> {
  const token = loadConfig().sakuraToken.trim()
  if (!token) return { configured: false, username: '', clientReady: clientReady(), tunnels: [] }
  const [user, tunnels, nodes] = await Promise.all([
    apiRequest<ApiUser>('/user/info', token),
    apiRequest<ApiTunnel[]>('/tunnels', token),
    apiRequest<Record<string, ApiNode>>('/nodes', token),
  ])
  if (user.ban) throw new Error(user.ban.reason || user.ban.title || '樱花账号当前不可用')

  const mapped: SakuraTunnel[] = tunnels.map((tunnel) => {
    const node = nodes[String(tunnel.node)] || {}
    const remote = String(tunnel.remote ?? '')
    const remoteIsPort = /^\d+$/.test(remote)
    const isRunning = running(tunnel.id)
    return {
      id: tunnel.id,
      name: tunnel.name || `隧道 ${tunnel.id}`,
      protocol: tunnel.type || 'tcp',
      localHost: tunnel.local_ip || '127.0.0.1',
      localPort: Number(tunnel.local_port) || 0,
      remoteHost: remoteIsPort ? node.host || '' : remote,
      remotePort: remoteIsPort ? Number(remote) : 0,
      node: node.name || (tunnel.node ? `节点 ${tunnel.node}` : '未知节点'),
      running: isRunning,
      status:
        tunnel.status === 2
          ? `已封禁${tunnel.status_reason ? `：${tunnel.status_reason}` : ''}`
          : isRunning
            ? '本地运行中'
            : tunnel.online
              ? '服务端在线'
              : '已停止',
    }
  })
  mapped.sort((a, b) => Number(b.running) - Number(a.running) || a.id - b.id)
  return {
    configured: true,
    username: user.name || '樱花账号',
    clientReady: clientReady(),
    tunnels: mapped,
  }
}

/** 绑定前调用官方用户信息接口验证密钥；更换或清除密钥时停止旧隧道 */
export async function setSakuraToken(token: string) {
  const value = token.trim()
  if (!value) {
    await stopAllSakura()
    saveConfig({ sakuraToken: '' })
    return { ok: true, message: '已解除樱花穿透账号绑定' }
  }
  try {
    const user = await apiRequest<ApiUser>('/user/info', value)
    if (user.ban) throw new Error(user.ban.reason || user.ban.title || '账号当前不可用')
    if (loadConfig().sakuraToken !== value) await stopAllSakura()
    saveConfig({ sakuraToken: value })
    return { ok: true, message: `已绑定樱花账号 ${user.name || ''}`.trim() }
  } catch (err) {
    return { ok: false, message: `访问密钥验证失败：${(err as Error).message}` }
  }
}

/** 从官方接口获取当前平台的 frpc 下载地址并校验文件 */
async function ensureFrpc(
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (clientReady()) return
  ensureDir(toolDir())
  const info = await apiRequest<{
    frpc?: { archs?: Record<string, ClientDownload> }
  }>('/system/clients?download=true')
  const arch =
    process.arch === 'x64' ? 'windows_amd64' : process.arch === 'arm64' ? 'windows_arm64' : 'windows_386'
  const download = info.frpc?.archs?.[arch]
  if (!download?.url) throw new Error(`官方客户端列表中没有 ${arch} 版本`)

  const tempPath = `${frpcPath()}.download`
  try {
    await downloadFile(
      download.url,
      tempPath,
      3,
      300000,
      undefined,
      (done, total, speed) =>
        onProgress({
          stage: 'resource',
          message: '下载樱花穿透客户端…',
          current: 0,
          total: 1,
          file: 'frpc.exe',
          bytesDone: done,
          bytesTotal: total || download.size || 0,
          speed,
        }),
      signal,
    )
    const content = await fs.promises.readFile(tempPath)
    if (download.size && content.length !== download.size) {
      throw new Error(`客户端大小校验失败（期望 ${download.size}，实际 ${content.length}）`)
    }
    const hash = (download.hash || '').toLowerCase()
    const algorithm = hash.length === 32 ? 'md5' : hash.length === 40 ? 'sha1' : hash.length === 64 ? 'sha256' : ''
    if (algorithm) {
      const actual = crypto.createHash(algorithm).update(content).digest('hex')
      if (actual !== hash) throw new Error('樱花穿透客户端哈希校验失败')
    }
    await fs.promises.rename(tempPath, frpcPath())
    onProgress({ stage: 'finish', message: '樱花穿透客户端已就绪', current: 1, total: 1, file: 'frpc.exe' })
  } catch (err) {
    try {
      fs.rmSync(tempPath, { force: true })
    } catch {
      /* 忽略临时文件清理失败 */
    }
    throw err
  }
}

function safeLog(token: string, text: string): string {
  return text.split(token).join('******').trim()
}

/** 启动单个 SakuraFrp 隧道；只保存子进程，不把密钥写入命令日志 */
export async function startSakuraTunnel(
  id: number,
  onProgress: (p: DownloadProgress) => void,
  signal?: AbortSignal,
) {
  const token = loadConfig().sakuraToken.trim()
  if (!token) return { ok: false, message: '请先绑定樱花穿透访问密钥' }
  if (running(id)) return { ok: true, message: `隧道 #${id} 已在运行` }
  await ensureFrpc(onProgress, signal)
  if (signal?.aborted) return { ok: false, message: '已取消客户端下载' }

  ensureDir(toolDir())
  const child = spawn(frpcPath(), ['-f', `${token}:${id}`], {
    cwd: toolDir(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  processes.set(id, child)
  let recentOutput = ''
  const onOutput = (chunk: Buffer) => {
    const text = safeLog(token, chunk.toString('utf-8'))
    if (!text) return
    recentOutput = `${recentOutput}\n${text}`.slice(-3000)
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) log('info', `[樱花穿透 #${id}] ${line.trim()}`)
    }
  }
  child.stdout?.on('data', onOutput)
  child.stderr?.on('data', onOutput)
  child.on('error', (err) => {
    processes.delete(id)
    log('error', `樱花穿透客户端运行失败：${err.message}`)
  })
  child.on('exit', (code) => {
    processes.delete(id)
    log('info', `樱花穿透隧道 #${id} 已退出（代码 ${code ?? '未知'}）`)
  })

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 1500)
      child.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(recentOutput || `客户端在启动时退出（代码 ${code ?? '未知'}）`))
      })
    })
  } catch (err) {
    processes.delete(id)
    if (running(id)) child.kill()
    return { ok: false, message: `隧道启动失败：${(err as Error).message}` }
  }
  return { ok: true, message: `隧道 #${id} 已启动` }
}

/** 停止本地 frpc 子进程；樱花没有公开的单隧道 REST 停止接口 */
export async function stopSakuraTunnel(id: number) {
  const child = processes.get(id)
  if (!child || child.exitCode !== null || child.signalCode) {
    processes.delete(id)
    return { ok: true, message: `隧道 #${id} 已停止` }
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* 进程可能已退出 */
      }
      resolve()
    }, 2500)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    try {
      child.kill()
    } catch {
      clearTimeout(timer)
      resolve()
    }
  })
  processes.delete(id)
  return { ok: true, message: `隧道 #${id} 已停止` }
}

/** 启动器退出或更换账号时关闭所有由本模块启动的隧道 */
export async function stopAllSakura(): Promise<void> {
  const ids = Array.from(processes.keys())
  await Promise.all(ids.map((id) => stopSakuraTunnel(id)))
}
