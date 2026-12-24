import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/icons'
import { AccountAvatar } from '../components/SkinAvatar'
import { useStore } from '../store/useStore'
import { DEFAULT_MICROSOFT_CLIENT_ID } from '../shared/defaults'
import type { CapeInfo, DeviceCodeInfo } from '../shared/types'

function errText(e: unknown): string {
  const m = (e as Error)?.message || String(e)
  return m.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '')
}

const TYPE_LABEL: Record<string, string> = {
  offline: '离线',
  microsoft: '正版',
  authlib: '外置',
}

type Tab = 'offline' | 'microsoft' | 'authlib'

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'offline', label: '离线账号' },
  { key: 'microsoft', label: '微软正版' },
  { key: 'authlib', label: '外置登录' },
]

/** 各标签页底部说明，用于收束版式并减少留白 */
const NOTES: Record<Tab, string> = {
  offline: '离线账号只在本机生效，皮肤与手臂模型仅保存在本机；进入正版服务器请使用「微软正版」或「外置登录」。',
  microsoft: '登录凭据只保存在本机，皮肤与披风会同步到 Mojang 官方账号资料，令牌过期时会自动尝试刷新。',
  authlib: '外置登录会自动注入 authlib-injector，皮肤同步到对应皮肤站；站点地址需填写完整的 Yggdrasil 接口地址。',
}

export function Account() {
  const config = useStore((s) => s.config)
  const accounts = useStore((s) => s.accounts)
  const currentId = useStore((s) => s.currentAccountId)
  const applyAccountState = useStore((s) => s.applyAccountState)
  const setAccount = useStore((s) => s.setAccount)
  const removeAccount = useStore((s) => s.removeAccount)
  const toast = useStore((s) => s.toast)
  const loadSkin = useStore((s) => s.loadSkin)
  const setSkin = useStore((s) => s.setSkin)
  const skin = useStore((s) => (currentId ? s.skins[currentId] : undefined))

  const [tab, setTab] = useState<Tab>('offline')
  const [busy, setBusy] = useState(false)
  const [skinBusy, setSkinBusy] = useState(false)
  const [skinVariant, setSkinVariant] = useState<'classic' | 'slim'>('classic')
  const [capes, setCapes] = useState<CapeInfo[]>([])
  const [capeLoading, setCapeLoading] = useState(false)
  const [capeBusy, setCapeBusy] = useState(false)
  const [capeError, setCapeError] = useState('')
  const capeRequest = useRef(0)

  const account = accounts.find((a) => a.id === currentId) || null
  const activeCape = capes.find((cape) => cape.state === 'ACTIVE')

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
      setPassword('')
    } catch (e) {
      toast(errText(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (account) setTab(account.type)
  }, [account?.id, account?.type])

  useEffect(() => {
    if (!account || account.type !== tab) return
    void loadSkin(account.id, account.type !== 'offline')
  }, [tab, account?.id, account?.type, loadSkin])

  useEffect(() => {
    if (skin?.variant) setSkinVariant(skin.variant)
  }, [skin?.variant])

  async function loadCapes(accountId: string) {
    const request = ++capeRequest.current
    setCapeLoading(true)
    setCapeError('')
    try {
      const list = await window.api.cape.list(accountId)
      if (request !== capeRequest.current) return
      setCapes(list)
    } catch (e) {
      if (request !== capeRequest.current) return
      setCapes([])
      setCapeError(errText(e))
    } finally {
      if (request === capeRequest.current) setCapeLoading(false)
    }
  }

  useEffect(() => {
    setCapes([])
    setCapeError('')
    setCapeBusy(false)
    if (tab === 'microsoft' && account?.type === 'microsoft') {
      void loadCapes(account.id)
    } else {
      setCapeLoading(false)
    }
    return () => {
      capeRequest.current += 1
    }
  }, [tab, account?.id, account?.type])

  async function doChangeCape(capeId?: string) {
    if (!account || account.type !== 'microsoft' || capeBusy) return
    const accountId = account.id
    const request = capeRequest.current
    setCapeBusy(true)
    setCapeError('')
    try {
      const list = capeId
        ? await window.api.cape.activate(accountId, capeId)
        : await window.api.cape.hide(accountId)
      if (request !== capeRequest.current) return
      setCapes(list)
      toast(capeId ? '披风已切换' : '已隐藏当前披风', 'success')
    } catch (e) {
      if (request !== capeRequest.current) return
      const msg = errText(e)
      setCapeError(msg)
      toast(msg, 'error')
    } finally {
      if (request === capeRequest.current) setCapeBusy(false)
    }
  }

  async function doChangeSkinVariant(variant: 'classic' | 'slim') {
    setSkinVariant(variant)
    if (!account || account.type !== 'offline' || !skin?.dataUrl) return
    setSkinBusy(true)
    try {
      const info = await window.api.skin.setVariant(account.id, variant)
      setSkin(info)
      toast('离线皮肤手臂模型已更新', 'success')
    } catch (e) {
      setSkinVariant(skin.variant)
      toast(errText(e), 'error')
    } finally {
      setSkinBusy(false)
    }
  }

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
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">账号与皮肤</div>
          <div className="page-subtitle">管理登录账号与皮肤，切换当前使用的账号</div>
        </div>
        <div className="page-header-actions">
          <span className="muted" style={{ fontSize: 11.5 }}>
            共 {accounts.length} 个账号
          </span>
        </div>
      </div>

      <div className="account-layout">
        <div className="card account-side">
          <div className="card-title">
            <Icon name="user" size={14} />
            我的账号
          </div>
          <div className="account-side-hint">点击列表即可切换当前账号并打开对应设置，删除前请先切换到其它账号。</div>
          {accounts.length === 0 ? (
            <div className="field-desc" style={{ marginTop: 0 }}>
              还没有账号，可在右侧创建离线账号或登录正版账号。
            </div>
          ) : (
            <div className="account-list">
              {accounts.map((a) => (
                <div
                  key={a.id}
                  className={`account-item${a.id === currentId ? ' active' : ''}`}
                  onClick={() => {
                    setTab(a.type)
                    void setAccount(a.id)
                  }}
                >
                  <AccountAvatar accountId={a.id} name={a.name} size={34} radius={9} />
                  <div className="account-item-main">
                    <div className="account-item-name">
                      <span className="account-item-text">{a.name}</span>
                      <span className={`tag${a.id === currentId ? ' primary' : ''}`}>
                        {TYPE_LABEL[a.type] || a.type}
                      </span>
                    </div>
                    <div className="account-item-meta">{a.authlibName || a.uuid.slice(0, 13)}</div>
                  </div>
                  {a.id === currentId && <Icon name="check" size={14} className="account-item-check" />}
                  <button
                    className="btn sm icon ghost account-item-del"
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
        </div>

        <div className="card account-main">
          <div className="tabs">
            {TABS.map((t) => (
              <button
                key={t.key}
                className={`tab${tab === t.key ? ' active' : ''}`}
                onClick={() => setTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="account-body">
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
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') doOffline()
                      }}
                      placeholder="3-16 位字符"
                    />
                  </div>
                </div>
                <div className="field-desc" style={{ marginTop: 0 }}>
                  离线账号仅用于单人或局域网联机，无法进入正版服务器；同一名称会复用已有账号。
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
                  点击下方按钮即可直接登录微软正版账号，授权完成后会自动返回启动器。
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
                    <button
                      className="btn sm"
                      onClick={() => window.api.system.openExternal(device.verificationUri)}
                    >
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

                <div className="row" style={{ gap: 8 }}>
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
                  <button className="btn" disabled={busy} onClick={doMicrosoft}>
                    <Icon name="info" size={13} />
                    改用设备代码登录
                  </button>
                </div>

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

            {account && account.type === tab && (
              <div className="account-appearance">
                <div className="account-appearance-title">
                  <Icon name="image" size={14} />
                  当前账号与外观
                </div>
                <div className="row" style={{ gap: 16, alignItems: 'center' }}>
                      <AccountAvatar accountId={account.id} name={account.name} size={112} radius={22} />
                      <div className="grow">
                        <div style={{ fontSize: 14, fontWeight: 600 }}>{account.name}</div>
                        <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                          {TYPE_LABEL[account.type] || account.type} ·{' '}
                          {skin?.dataUrl
                            ? skin.source === 'local'
                              ? `已设置本地皮肤（${skin.variant === 'slim' ? '纤细' : '经典'}模型）`
                              : `已同步皮肤（${skin.variant === 'slim' ? '纤细' : '经典'}模型）`
                            : skin?.source === 'local'
                              ? '未设置本地皮肤'
                              : '暂无皮肤'}
                        </div>
                        <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                          {skin?.source === 'local'
                            ? '皮肤与头像仅保存在本机'
                            : '头像取自皮肤头部，会随皮肤自动更新'}
                        </div>
                      </div>
                    </div>

                    <div className="field">
                      <div className="field-label">手臂模型</div>
                      <div className="field-body">
                        <select
                          className="input"
                          value={skinVariant}
                          disabled={skinBusy}
                          onChange={(e) => doChangeSkinVariant(e.target.value as 'classic' | 'slim')}
                        >
                          <option value="classic">经典（4 像素手臂）</option>
                          <option value="slim">纤细（3 像素手臂）</option>
                        </select>
                      </div>
                    </div>

                    {account.type === 'offline' ? (
                      <>
                        <div className="field-desc" style={{ marginTop: 0 }}>
                          选择 64×64 的 PNG 皮肤图片，皮肤、头像与手臂模型仅保存在本机。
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
                                选择本地皮肤
                              </>
                            )}
                          </button>
                          <button
                            className="btn"
                            disabled={skinBusy || !skin?.dataUrl}
                            onClick={doResetSkin}
                          >
                            <Icon name="trash" size={13} />
                            恢复默认皮肤
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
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
                          <button
                            className="btn"
                            disabled={skinBusy || !skin?.dataUrl}
                            onClick={doResetSkin}
                          >
                            <Icon name="trash" size={13} />
                            恢复默认皮肤
                          </button>
                        </div>

                        {account.type === 'microsoft' && (
                          <div className="cape-section">
                            <div className="cape-heading">
                              <div className="grow">
                                <div className="cape-title">正版披风</div>
                                <div className="cape-subtitle">
                                  {activeCape
                                    ? `当前使用：${activeCape.alias}`
                                    : '当前未显示披风，可选择账号已拥有的披风'}
                                </div>
                              </div>
                              <button
                                className="btn sm icon"
                                title="刷新披风列表"
                                disabled={capeLoading || capeBusy}
                                onClick={() => loadCapes(account.id)}
                              >
                                <Icon name="refresh" size={13} className={capeLoading ? 'spin' : ''} />
                              </button>
                            </div>

                            {capeError && (
                              <div className="cape-message error">
                                <Icon name="alert" size={14} />
                                <span className="grow">{capeError}</span>
                                <button
                                  className="btn sm"
                                  disabled={capeLoading || capeBusy}
                                  onClick={() => loadCapes(account.id)}
                                >
                                  重试
                                </button>
                              </div>
                            )}

                            {capeLoading ? (
                              <div className="cape-message">
                                <Icon name="refresh" size={14} className="spin" />
                                正在读取正版披风…
                              </div>
                            ) : capes.length === 0 && !capeError ? (
                              <div className="cape-message">
                                <Icon name="info" size={14} />
                                这个正版账号还没有可切换的披风。
                              </div>
                            ) : null}

                            {!capeLoading && capes.length > 0 && (
                              <>
                                <div className="cape-list">
                                  {capes.map((cape) => {
                                    const active = cape.state === 'ACTIVE'
                                    return (
                                      <button
                                        key={cape.id}
                                        className={`cape-item${active ? ' active' : ''}`}
                                        disabled={capeBusy || active}
                                        title={active ? '当前使用的披风' : `启用${cape.alias}`}
                                        onClick={() => doChangeCape(cape.id)}
                                      >
                                        <span className="cape-preview">
                                          <img src={cape.url} alt={`${cape.alias}披风预览`} draggable={false} />
                                        </span>
                                        <span className="cape-item-main">
                                          <span className="cape-item-name">{cape.alias}</span>
                                          <span className="cape-item-state">
                                            {active ? '当前使用' : capeBusy ? '正在同步…' : '点击启用'}
                                          </span>
                                        </span>
                                        {active && <Icon name="check" size={14} className="account-item-check" />}
                                      </button>
                                    )
                                  })}
                                </div>
                                {activeCape && (
                                  <div className="row">
                                    <button className="btn sm" disabled={capeBusy} onClick={() => doChangeCape()}>
                                      {capeBusy ? (
                                        <Icon name="refresh" size={13} className="spin" />
                                      ) : (
                                        <Icon name="x" size={13} />
                                      )}
                                      {capeBusy ? '正在同步…' : '隐藏当前披风'}
                                    </button>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </>
                    )}
              </div>
            )}

            <div className="account-note">
              <Icon name="info" size={13} />
              <span>{NOTES[tab]}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
