import { useEffect, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import type { SakuraStatus, SakuraTunnel } from '../shared/types'

const EMPTY_STATUS: SakuraStatus = {
  configured: false,
  username: '',
  clientReady: false,
  tunnels: [],
}

export function Multiplayer() {
  const toast = useStore((s) => s.toast)
  const [token, setToken] = useState('')
  const [status, setStatus] = useState<SakuraStatus>(EMPTY_STATUS)
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState<'token' | number | null>(null)

  async function refresh() {
    setLoading(true)
    try {
      setStatus(await window.api.sakura.status())
    } catch (err) {
      toast(`获取联机状态失败：${(err as Error).message}`, 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  async function bindToken(clear = false) {
    const value = clear ? '' : token.trim()
    if (!clear && !value) {
      toast('请输入樱花穿透访问密钥', 'error')
      return
    }
    setWorking('token')
    try {
      const res = await window.api.sakura.setToken(value)
      toast(res.message, res.ok ? 'success' : 'error')
      if (res.ok) {
        setToken('')
        await refresh()
      }
    } catch (err) {
      toast(`密钥绑定失败：${(err as Error).message}`, 'error')
    } finally {
      setWorking(null)
    }
  }

  async function toggleTunnel(tunnel: SakuraTunnel) {
    setWorking(tunnel.id)
    try {
      const res = tunnel.running
        ? await window.api.sakura.stop(tunnel.id)
        : await window.api.sakura.start(tunnel.id)
      toast(res.message, res.ok ? 'success' : 'error')
      await refresh()
    } catch (err) {
      toast(`隧道操作失败：${(err as Error).message}`, 'error')
    } finally {
      setWorking(null)
    }
  }

  function addressOf(tunnel: SakuraTunnel): string {
    if (!tunnel.remoteHost) return ''
    return tunnel.remotePort ? `${tunnel.remoteHost}:${tunnel.remotePort}` : tunnel.remoteHost
  }

  async function copyAddress(tunnel: SakuraTunnel) {
    const address = addressOf(tunnel)
    if (!address) return
    try {
      await navigator.clipboard.writeText(address)
      toast('连接地址已复制', 'success')
    } catch {
      toast('复制失败，请手动选择地址复制', 'error')
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">联机</div>
          <div className="page-subtitle">
            内置樱花穿透 · {status.configured ? `已绑定 ${status.username || '樱花账号'}` : '尚未绑定账号'}
          </div>
        </div>
        <div className="page-header-actions">
          <button
            className="btn"
            onClick={() => window.api.system.openExternal('https://www.natfrp.com/')}
          >
            <Icon name="link" size={14} />
            樱花穿透官网
          </button>
          <button className="btn icon" title="刷新" disabled={loading} onClick={() => refresh()}>
            <Icon name="refresh" size={15} className={loading ? 'spin' : ''} />
          </button>
        </div>
      </div>

      <div className="card card-pad">
        <div className="card-title">
          <Icon name="user" size={15} />
          樱花穿透账号
          {status.clientReady && <span className="tag green">客户端已就绪</span>}
        </div>
        <div className="field">
          <div className="field-label">访问密钥</div>
          <div className="field-body">
            <input
              className="input"
              type="password"
              value={token}
              placeholder="输入樱花穿透访问密钥"
              autoComplete="off"
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void bindToken()
              }}
            />
            <button className="btn primary" disabled={working !== null} onClick={() => bindToken()}>
              {working === 'token' ? <Icon name="refresh" size={14} className="spin" /> : <Icon name="check" size={14} />}
              绑定
            </button>
            {status.configured && (
              <button className="btn" disabled={working !== null} onClick={() => bindToken(true)}>
                解绑
              </button>
            )}
          </div>
        </div>
        <div className="field-desc">
          密钥仅保存在本机，并只用于请求樱花穿透官方服务，不会发送到其他服务。首次启动隧道时会自动下载樱花穿透客户端。
        </div>
      </div>

      <div className="card card-pad">
        <div className="card-title">
          <Icon name="info" size={15} />
          联机步骤
        </div>
        <div className="field-desc">
          1. 在樱花穿透官网创建 TCP 隧道，本地地址填写 127.0.0.1，端口填写游戏「对局域网开放」显示的端口。
          <br />
          2. 回到本页启动隧道，把远程连接地址发给好友；好友在「多人游戏 → 直接连接」中输入该地址。
        </div>
      </div>

      {loading ? (
        <div className="empty">
          <Icon name="refresh" size={22} className="spin" />
          <div className="empty-desc">正在获取樱花穿透隧道…</div>
        </div>
      ) : !status.configured ? (
        <div className="empty">
          <div className="empty-icon">
            <Icon name="link" size={24} />
          </div>
          <div className="empty-title">先绑定樱花穿透账号</div>
          <div className="empty-desc">绑定后即可在启动器中管理你的联机隧道。</div>
        </div>
      ) : status.tunnels.length === 0 ? (
        <div className="empty">
          <div className="empty-icon">
            <Icon name="cube" size={24} />
          </div>
          <div className="empty-title">还没有可用隧道</div>
          <div className="empty-desc">请先在樱花穿透官网创建 TCP 隧道，然后点击右上角刷新。</div>
        </div>
      ) : (
        <div className="list">
          {status.tunnels.map((tunnel) => {
            const address = addressOf(tunnel)
            return (
              <div className="row-card" key={tunnel.id}>
                <div className={`loader-badge ${tunnel.running ? 'fabric' : 'vanilla'}`}>
                  <Icon name="link" size={17} />
                </div>
                <div className="row-main">
                  <div className="row-name">
                    {tunnel.name || `隧道 ${tunnel.id}`}
                    <span className="tag">{tunnel.protocol.toUpperCase()}</span>
                    <span className={`tag ${tunnel.running ? 'green' : ''}`}>
                      {tunnel.running ? '运行中' : tunnel.status || '已停止'}
                    </span>
                  </div>
                  <div className="row-meta">
                    <span>#{tunnel.id}</span>
                    <span>·</span>
                    <span>{tunnel.node || '未知节点'}</span>
                    <span>·</span>
                    <span>
                      本地 {tunnel.localHost || '127.0.0.1'}:{tunnel.localPort}
                    </span>
                  </div>
                  {address && (
                    <div className="mono" style={{ fontSize: 12, marginTop: 4 }}>
                      {address}
                    </div>
                  )}
                </div>
                <div className="row-actions" style={{ opacity: 1 }}>
                  <button
                    className="btn sm icon"
                    title="复制连接地址"
                    disabled={!address}
                    onClick={() => copyAddress(tunnel)}
                  >
                    <Icon name="file" size={14} />
                  </button>
                  <button
                    className={`btn sm ${tunnel.running ? 'danger' : 'primary'}`}
                    disabled={working !== null}
                    onClick={() => toggleTunnel(tunnel)}
                  >
                    {working === tunnel.id ? (
                      <Icon name="refresh" size={13} className="spin" />
                    ) : (
                      <Icon name={tunnel.running ? 'square' : 'play'} size={13} />
                    )}
                    {tunnel.running ? '停止' : '启动'}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
