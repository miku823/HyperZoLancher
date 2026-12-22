import { useMemo, useState } from 'react'
import { Icon } from '../components/icons'
import { AccountAvatar } from '../components/SkinAvatar'
import { AccountModal, type AccountTab } from '../components/AccountModal'
import { useStore } from '../store/useStore'
import { LOADER_LABEL } from '../utils/format'

export function Home() {
  const config = useStore((s) => s.config)
  const versions = useStore((s) => s.versions)
  const javas = useStore((s) => s.javas)
  const system = useStore((s) => s.system)
  const launching = useStore((s) => s.launching)
  const gameRunning = useStore((s) => s.gameRunning)
  const launchProgress = useStore((s) => s.launchProgress)
  const launch = useStore((s) => s.launch)
  const killGame = useStore((s) => s.killGame)
  const saveConfig = useStore((s) => s.saveConfig)
  const refreshVersions = useStore((s) => s.refreshVersions)
  const setPage = useStore((s) => s.setPage)
  const accounts = useStore((s) => s.accounts)
  const currentAccountId = useStore((s) => s.currentAccountId)
  const [accountOpen, setAccountOpen] = useState(false)
  const [killConfirm, setKillConfirm] = useState(false)
  const [accountTab, setAccountTab] = useState<AccountTab>('offline')

  const account = accounts.find((a) => a.id === currentAccountId) || null
  const playerName = account?.name || config.playerName || 'Player'

  const accountLabel = account
    ? account.type === 'microsoft'
      ? '微软正版账号'
      : account.type === 'authlib'
        ? `外置登录 · ${account.authlibName || '皮肤站'}`
        : '离线登录'
    : '离线登录'

  const version = useMemo(
    () => versions.find((v) => v.id === config.selectedVersion),
    [versions, config.selectedVersion],
  )

  const activeJava = useMemo(() => {
    const custom = config.versionJava[config.selectedVersion] || config.javaPath
    if (custom) return javas.find((j) => j.path === custom) || null
    if (version?.javaVersion) return javas.find((j) => j.major === version.javaVersion) || javas[0] || null
    return javas[0] || null
  }, [javas, config.versionJava, config.javaPath, config.selectedVersion, version])

  const totalGB = system ? (system.totalMemoryMB / 1024).toFixed(0) : '—'

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="page-title">启动游戏</div>
          <div className="page-subtitle">
            {version ? '一切就绪，准备进入方块世界' : '还没有安装任何游戏版本'}
          </div>
        </div>
        <div className="page-header-actions">
          <select
            className="input"
            style={{ width: 196 }}
            value={config.selectedVersion}
            onChange={(e) => saveConfig({ selectedVersion: e.target.value })}
          >
            {versions.length === 0 && <option value="">暂无可用版本</option>}
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.id}
                {v.coreVersion && v.coreVersion !== v.id ? `（${v.coreVersion}）` : ''}
              </option>
            ))}
          </select>
          <button className="btn icon" title="刷新版本列表" onClick={() => refreshVersions()}>
            <Icon name="refresh" size={15} />
          </button>
        </div>
      </div>

      <div className="hero">
        <div className="hero-top">
          <AccountAvatar accountId={account?.id} name={playerName} size={66} />
          <div>
            <div className="hero-name">{playerName}</div>
            <div className="hero-sub">
              <Icon name={account?.type === 'microsoft' ? 'check' : 'user'} size={13} />
              {accountLabel}
              <span style={{ opacity: 0.45 }}>·</span>
              {version
                ? version.coreVersion && version.coreVersion !== version.id
                  ? `${version.id}（核心 ${version.coreVersion}）`
                  : version.id
                : '未选择版本'}
            </div>
          </div>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignSelf: 'flex-start' }}>
            <button
              className="hero-edit"
              style={{ marginLeft: 0 }}
              onClick={() => {
                setAccountTab('skin')
                setAccountOpen(true)
              }}
            >
              皮肤
            </button>
            <button
              className="hero-edit"
              style={{ marginLeft: 0 }}
              onClick={() => {
                setAccountTab('offline')
                setAccountOpen(true)
              }}
            >
              切换账号
            </button>
          </div>
        </div>

        <div className="hero-stats">
          <div className="hero-stat">
            <span>游戏版本</span>
            <b>{version ? version.coreVersion || '未识别' : '—'}</b>
          </div>
          <div className="hero-stat">
            <span>加载器</span>
            <b>{version ? LOADER_LABEL[version.loader] : '—'}</b>
          </div>
          <div className="hero-stat">
            <span>分配内存</span>
            <b>{config.autoMemory ? '自动' : `${config.memoryMB} MB`}</b>
          </div>
          <div className="hero-stat">
            <span>Java</span>
            <b>{activeJava ? `Java ${activeJava.major}` : '未检测'}</b>
          </div>
        </div>
      </div>

      <button
        className="btn-launch"
        disabled={!version || launching}
        onClick={() => launch()}
      >
        {launching ? (
          <>
            <Icon name="refresh" size={19} className="spin" />
            正在启动…
          </>
        ) : gameRunning ? (
          <>
            <Icon name="power" size={19} strokeWidth={2.2} />
            游戏运行中
          </>
        ) : (
          <>
            <Icon name="play" size={19} filled />
            启动游戏
          </>
        )}
      </button>

      {gameRunning && (
        <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
          {killConfirm ? (
            <>
              <button
                className="btn danger"
                onClick={() => {
                  setKillConfirm(false)
                  killGame()
                }}
              >
                <Icon name="power" size={14} />
                确认结束游戏
              </button>
              <button className="btn" onClick={() => setKillConfirm(false)}>
                取消
              </button>
            </>
          ) : (
            <button className="btn" onClick={() => setKillConfirm(true)}>
              <Icon name="power" size={14} />
              结束游戏
            </button>
          )}
        </div>
      )}

      {launchProgress && (
        <div className="launch-progress">
          <div className="row" style={{ gap: 8, marginBottom: 8 }}>
            <Icon
              name={
                launchProgress.stage === 'error' || launchProgress.stage === 'exit'
                  ? 'x'
                  : launchProgress.stage === 'window'
                    ? 'check'
                    : 'refresh'
              }
              size={15}
              className={
                launchProgress.stage === 'error' ||
                launchProgress.stage === 'exit' ||
                launchProgress.stage === 'window'
                  ? ''
                  : 'spin'
              }
            />
            <span className="grow" style={{ fontSize: 12.5 }}>
              {launchProgress.message}
            </span>
            <span className="muted" style={{ fontSize: 12 }}>
              {launchProgress.percent}%
            </span>
          </div>
          <div className="progress">
            <div
              className="progress-fill"
              style={{ width: `${Math.min(100, Math.max(0, launchProgress.percent))}%` }}
            />
          </div>
        </div>
      )}

      <div className="quick-row">
        <button className="quick-card" onClick={() => window.api.game.openDir()}>
          <div className="qc-icon">
            <Icon name="folder" size={15} />
          </div>
          <div className="grow">
            <div className="qc-title">游戏目录</div>
            <div className="qc-desc">{system?.gameDir || '未设置'}</div>
          </div>
        </button>

        <button className="quick-card" onClick={() => setPage('settings')}>
          <div className="qc-icon">
            <Icon name="memory" size={15} />
          </div>
          <div className="grow">
            <div className="qc-title">内存分配</div>
            <div className="qc-desc">
              {config.autoMemory ? '自动分配' : `${config.memoryMB} MB`} · 共 {totalGB} GB
            </div>
          </div>
        </button>

        <button className="quick-card" onClick={() => setPage('logs')}>
          <div className="qc-icon">
            <Icon name="file" size={15} />
          </div>
          <div className="grow">
            <div className="qc-title">运行日志</div>
            <div className="qc-desc">查看启动输出与错误</div>
          </div>
        </button>

        <button
          className="quick-card"
          onClick={() => window.api.system.openExternal('https://zh.minecraft.wiki/')}
        >
          <div className="qc-icon">
            <Icon name="info" size={15} />
          </div>
          <div className="grow">
            <div className="qc-title">MC 中文 Wiki</div>
            <div className="qc-desc">查询方块与游戏机制</div>
          </div>
        </button>
      </div>

      {accountOpen && <AccountModal initialTab={accountTab} onClose={() => setAccountOpen(false)} />}
    </div>
  )
}
