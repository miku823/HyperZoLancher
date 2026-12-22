import { useEffect, useState } from 'react'
import { Icon } from './icons'
import { Mask } from './Mask'
import { AccountAvatar } from './SkinAvatar'
import { useStore } from '../store/useStore'
import { DEFAULT_MICROSOFT_CLIENT_ID } from '../shared/defaults'
import type { DeviceCodeInfo } from '../shared/types'

function errText(e: unknown): string {
  const m = (e as Error)?.message || String(e)
  return m.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
}

const TYPE_LABEL: Record<string, string> = {
  offline: '离线',
  microsoft: '正版',
  authlib: '外置',
}

export type AccountTab = 'offline' | 'microsoft' | 'authlib' | 'skin'

export function AccountModal({
  onClose,
  initialTab = 'offline',
}: {
  onClose: () => void
  initialTab?: AccountTab
}) {
  const config = useStore((s) => s.config)
  const accounts = useStore((s) => s.accounts)
  const currentId = useStore((s) => s.currentAccountId)
  const applyAccountState = useStore((s) => s.applyAccountState)
  const setAccount = useStore((s) => s.setAccount)
  const removeAccount = useStore((s) => s.removeAccount)
  const saveConfig = useStore((s) => s.saveConfig)
  const toast = useStore((s) => s.toast)
  const loadSkin = useStore((s) => s.loadSkin)
  const setSkin = useStore((s) => s.setSkin)
  const skin = useStore((s) => (currentId ? s.skins[currentId] : undefined))

  const [tab, setTab] = useState<AccountTab>(initialTab)
  const [busy, setBusy] = useState(false)
  const [skinBusy, setSkinBusy] = useState(false)
  const [skinVariant, setSkinVariant] = useState<'classic' | 'slim'>('classic')

  const account = accounts.find((a) => a.id === currentId) || null

  const [offlineName, setOfflineName] = useState(config.playerName)

  const [device, setDevice] = useState<DeviceCodeInfo | null>(null)
  const [msStatus, setMsStatus] = useState('')
  const [msError, setMsError] = useState('')

  const [server, setServer] = useState(config.authlibServer)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  async function doOffline() {
    const n = offlineName.trim()
    if (!n) {
      toast('请输入玩家名称', 'error')
      return
    }
    setBusy(true)
    try {
      const state = await window.api.auth.offline(n)
      applyAccountState(state)
      toast(`已创建离线账号 ${n}`, 'success')
      onClose()
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function doMicrosoftWeb() {
    const id = config.microsoftClientId || DEFAULT_MICROSOFT_CLIENT_ID
    setBusy(true)
    setMsError('')
    setMsStatus('请在登录窗口中完成微软账户登录…')
    try {
      const state = await window.api.auth.msWebLogin(id)
      applyAccountState(state)
      toast('微软账号登录成功', 'success')
      onClose()
    } catch (e) {
      const msg = errText(e)
      setMsError(msg)
      toast(msg, 'error')
    } finally {
      setBusy(false)
      setMsStatus('')
    }
  }

  async function doMicrosoft() {
    const id = config.microsoftClientId || DEFAULT_MICROSOFT_CLIENT_ID
    setBusy(true)
    setMsError('')
    try {
      const info = await window.api.auth.msDeviceCode(id)
      setDevice(info)
      setMsStatus('等待你在浏览器中完成授权…')
      const state = await window.api.auth.msPoll(id, info.deviceCode, info.interval, info.expiresIn)
      applyAccountState(state)
      toast('微软账号登录成功', 'success')
      onClose()
    } catch (e) {
      const msg = errText(e)
      setMsStatus('')
      setDevice(null)
      setMsError(msg)
      toast(msg, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function doAuthlib() {
    setBusy(true)
    try {
      const state = await window.api.auth.authlibLogin(server.trim(), username.trim(), password)
      applyAccountState(state)
      toast('外置登录成功', 'success')
      onClose()
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (tab !== 'skin' || !account || account.type === 'offline') return
    void loadSkin(account.id, true)
  }, [tab, account, loadSkin])

  useEffect(() => {
    if (skin?.variant) setSkinVariant(skin.variant)
  }, [skin?.variant])

  async function doUploadSkin() {
    if (!account) return
    setSkinBusy(true)
    try {
      const info = await window.api.skin.upload(account.id, skinVariant)
      if (!info) return
      setSkin(info)
      toast('皮肤已更新，头像已同步', 'success')
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setSkinBusy(false)
    }
  }

  async function doResetSkin() {
    if (!account) return
    setSkinBusy(true)
    try {
      const info = await window.api.skin.reset(account.id)
      setSkin(info)
      toast('已恢复默认皮肤', 'success')
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setSkinBusy(false)
    }
  }

  return (
    <Mask onClose={onClose}>
      <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <Icon name="user" size={17} />
          <div className="modal-title">账号管理</div>
          <div style={{ flex: 1 }} />
          <button className="btn sm icon ghost" onClick={onClose}>
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {accounts.length > 0 && (
            <div className="list">
              {accounts.map((a) => (
                <div
                  key={a.id}
                  className={`row-card${a.id === currentId ? ' selected' : ''}`}
                  style={{ padding: '8px 12px', cursor: 'pointer' }}
                  onClick={() => setAccount(a.id)}
                >
                  <AccountAvatar accountId={a.id} name={a.name} size={32} radius={8} />
                  <div className="row-main">
                    <div className="row-name">
                      {a.name}
                      <span className={`tag${a.id === currentId ? ' primary' : ''}`}>
                        {TYPE_LABEL[a.type] || a.type}
                      </span>
                    </div>
                    <div className="row-meta">{a.authlibName || a.uuid.slice(0, 13)}</div>
                  </div>
                  <button
                    className="btn sm icon danger"
                    title="删除账号"
                    onClick={(e) => {
                      e.stopPropagation()
                      removeAccount(a.id)
                    }}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="tabs">
            <button className={`tab${tab === 'offline' ? ' active' : ''}`} onClick={() => setTab('offline')}>
              离线
            </button>
            <button
              className={`tab${tab === 'microsoft' ? ' active' : ''}`}
              onClick={() => setTab('microsoft')}
            >
              微软正版
            </button>
            <button className={`tab${tab === 'authlib' ? ' active' : ''}`} onClick={() => setTab('authlib')}>
              外置登录
            </button>
            <button className={`tab${tab === 'skin' ? ' active' : ''}`} onClick={() => setTab('skin')}>
              皮肤
            </button>
          </div>

          {tab === 'offline' && (
            <>
              <div className="field">
                <div className="field-label">玩家名称</div>
                <div className="field-body">
                  <input
                    className="input"
                    maxLength={16}
                    value={offlineName}
                    onChange={(e) => setOfflineName(e.target.value)}
                    placeholder="3-16 位字符"
                  />
                </div>
              </div>
              {account?.type === 'offline' && (
                <>
                  <div className="row" style={{ gap: 12, alignItems: 'center' }}>
                    <AccountAvatar accountId={account.id} name={account.name} size={52} radius={12} />
                    <div className="grow muted" style={{ fontSize: 11.5, lineHeight: 1.6 }}>
                      本地头像只保存在这台电脑上，不会上传到任何服务器。
                    </div>
                    <button className="btn sm" disabled={skinBusy} onClick={doUploadSkin}>
                      <Icon name="image" size={13} />
                      上传头像
                    </button>
                    {skin?.dataUrl && (
                      <button className="btn sm ghost" disabled={skinBusy} onClick={doResetSkin}>
                        恢复
                      </button>
                    )}
                  </div>
                </>
              )}
              <div className="field-desc" style={{ marginTop: 0 }}>
                离线账号仅用于单人或局域网联机，无法进入正版服务器。
              </div>
              <button className="btn primary" disabled={busy} onClick={doOffline}>
                <Icon name="check" size={14} />
                使用离线账号
              </button>
            </>
          )}

          {tab === 'microsoft' && (
            <>
              <div className="field-desc" style={{ marginTop: 0, lineHeight: 1.7 }}>
                已内置 Azure 应用 ID，点击下方按钮即可直接登录微软正版账号，授权完成后会自动返回启动器。
              </div>

              {msStatus && !device && (
                <div className="progress-box">
                  <Icon name="refresh" size={14} className="spin" />
                  <span className="mono muted" style={{ fontSize: 12 }}>
                    {msStatus}
                  </span>
                </div>
              )}

              {device && (
                <div className="progress-box" style={{ alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-2)' }}>
                    请在浏览器中打开下面的网址并输入代码：
                  </div>
                  <button className="btn sm" onClick={() => window.api.system.openExternal(device.verificationUri)}>
                    <Icon name="info" size={13} />
                    {device.verificationUri}
                  </button>
                  <div
                    style={{
                      fontSize: 26,
                      fontWeight: 700,
                      letterSpacing: 5,
                      fontFamily: 'var(--mono)',
                      color: 'var(--primary)',
                    }}
                  >
                    {device.userCode}
                  </div>
                  <div className="mono muted" style={{ fontSize: 11 }}>
                    {msStatus}
                  </div>
                </div>
              )}

              <button className="btn primary" disabled={busy} onClick={doMicrosoftWeb}>
                {busy ? (
                  <>
                    <Icon name="refresh" size={14} className="spin" />
                    等待授权…
                  </>
                ) : (
                  <>
                    <Icon name="power" size={14} />
                    打开微软登录页面
                  </>
                )}
              </button>
              <button className="btn sm ghost" disabled={busy} onClick={doMicrosoft}>
                <Icon name="info" size={13} />
                改用设备代码登录
              </button>

              {msError && (
                <div
                  className="progress-box"
                  style={{
                    borderColor: 'rgba(243,18,96,.4)',
                    color: '#c8102e',
                    fontSize: 12,
                    lineHeight: 1.6,
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all',
                  }}
                >
                  {msError}
                </div>
              )}
            </>
          )}

          {tab === 'authlib' && (
            <>
              <div className="field">
                <div className="field-label">站点地址</div>
                <div className="field-body">
                  <input
                    className="input"
                    value={server}
                    onChange={(e) => setServer(e.target.value)}
                    placeholder="https://littleskin.cn/api/yggdrasil"
                    disabled={busy}
                  />
                </div>
              </div>
              <div className="field">
                <div className="field-label">用户名</div>
                <div className="field-body">
                  <input
                    className="input"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="站点邮箱或用户名"
                    disabled={busy}
                  />
                </div>
              </div>
              <div className="field">
                <div className="field-label">密码</div>
                <div className="field-body">
                  <input
                    className="input"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') doAuthlib()
                    }}
                    placeholder="站点密码"
                    disabled={busy}
                  />
                </div>
              </div>
              <div className="field-desc" style={{ marginTop: 0 }}>
                支持 LittleSkin 等使用 authlib-injector 协议的皮肤站。登录后启动游戏会自动注入
                authlib-injector，进入对应站点的服务器。
              </div>
              <button className="btn primary" disabled={busy} onClick={doAuthlib}>
                {busy ? (
                  <>
                    <Icon name="refresh" size={14} className="spin" />
                    登录中…
                  </>
                ) : (
                  <>
                    <Icon name="power" size={14} />
                    登录
                  </>
                )}
              </button>
            </>
          )}

          {tab === 'skin' && (
            <>
              {!account ? (
                <div className="field-desc" style={{ marginTop: 0 }}>
                  还没有登录任何账号，请先在其它标签页登录。
                </div>
              ) : (
                <>
                  <div className="row" style={{ gap: 16, alignItems: 'center' }}>
                    <AccountAvatar accountId={account.id} name={account.name} size={112} radius={22} />
                    <div className="grow">
                      <div style={{ fontSize: 14, fontWeight: 600 }}>{account.name}</div>
                      <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                        {TYPE_LABEL[account.type] || account.type} ·{' '}
                        {skin?.dataUrl
                          ? skin.source === 'local'
                            ? '已设置本地头像'
                            : `已同步皮肤（${skin.variant === 'slim' ? '纤细' : '经典'}模型）`
                          : skin?.source === 'local'
                            ? '未设置本地头像'
                            : '暂无皮肤'}
                      </div>
                      <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                        {skin?.source === 'local' ? '头像仅保存在本机' : '头像取自皮肤头部，会随皮肤自动更新'}
                      </div>
                    </div>
                  </div>

                  {account.type === 'offline' ? (
                    <>
                      <div className="field-desc" style={{ marginTop: 0 }}>
                        离线账号的头像仅保存在本机，支持 PNG / JPG / WEBP 等常见图片格式。
                      </div>
                      <div className="row" style={{ gap: 8 }}>
                        <button className="btn primary" disabled={skinBusy} onClick={doUploadSkin}>
                          {skinBusy ? (
                            <>
                              <Icon name="refresh" size={14} className="spin" />
                              读取中…
                            </>
                          ) : (
                            <>
                              <Icon name="image" size={14} />
                              选择本地图片
                            </>
                          )}
                        </button>
                        <button className="btn" disabled={skinBusy || !skin?.dataUrl} onClick={doResetSkin}>
                          <Icon name="trash" size={13} />
                          恢复默认头像
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="field">
                        <div className="field-label">手臂模型</div>
                        <div className="field-body">
                          <select
                            className="input"
                            value={skinVariant}
                            disabled={skinBusy}
                            onChange={(e) => setSkinVariant(e.target.value as 'classic' | 'slim')}
                          >
                            <option value="classic">经典（4 像素手臂）</option>
                            <option value="slim">纤细（3 像素手臂）</option>
                          </select>
                        </div>
                      </div>
                      <div className="field-desc" style={{ marginTop: 0 }}>
                        支持 64×64 的 PNG 皮肤图片，上传后会立即同步到账号与启动器头像。
                      </div>
                      <div className="row" style={{ gap: 8 }}>
                        <button className="btn primary" disabled={skinBusy} onClick={doUploadSkin}>
                          {skinBusy ? (
                            <>
                              <Icon name="refresh" size={14} className="spin" />
                              同步中…
                            </>
                          ) : (
                            <>
                              <Icon name="image" size={14} />
                              选择图片上传
                            </>
                          )}
                        </button>
                        <button className="btn" disabled={skinBusy || !skin?.dataUrl} onClick={doResetSkin}>
                          <Icon name="trash" size={13} />
                          恢复默认皮肤
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </Mask>
  )
}
