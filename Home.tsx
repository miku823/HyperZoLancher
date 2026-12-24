import { useMemo, useState } from 'react'
import { Icon } from '../components/icons'
import { AccountAvatar } from '../components/SkinAvatar'
import { FeatureDrawer } from '../components/FeatureDrawer'
import { DownloadCenter } from '../components/DownloadCenter'
import { HealthPanel } from '../components/HealthPanel'
import { VersionPicker } from '../components/VersionPicker'
import { useStore } from '../store/useStore'

export function Home() {
  const config = useStore((s) => s.config)
  const versions = useStore((s) => s.versions)
  const javas = useStore((s) => s.javas)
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
  const [killConfirm, setKillConfirm] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)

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

  /** 运行中再次点击改为「确认结束」，避免误触 */
  function onLaunchClick() {
    if (!version || launching) return
    if (!gameRunning) {
      launch()
      return
    }
    if (killConfirm) {
      setKillConfirm(false)
      killGame()
    } else {
      setKillConfirm(true)
    }
  }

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
          <button className="btn icon" title="刷新版本列表" onClick={() => refreshVersions()}>
            <Icon name="refresh" size={15} />
          </button>
        </div>
      </div>

      <div className="home-layout">
        {/* 左栏：游戏启动，高度撑满到底部 */}
        <div className="home-card launch-card">
          <div className="launch-mark">
            <Icon name={gameRunning ? 'power' : 'play'} size={22} filled={!gameRunning} />
          </div>
          <div className="launch-title">游戏启动</div>
          {/* 当前版本：与启动按钮同款的主色遮罩块 */}
          <div className="version-current">
            <div className="version-current-name">
              {config.selectedVersion || '未选择版本'}
            </div>
            <div className="version-tags">
              <span className="version-tag">
                <Icon name="cube" size={12} />
                {version ? version.coreVersion || version.id : '核心未知'}
              </span>
              <span className="version-tag">
                <Icon name="java" size={12} />
                {activeJava ? `Java ${activeJava.major}` : 'Java 未检测'}
              </span>
            </div>
          </div>
          <button
            className="version-pick"
            onClick={() => setPickerOpen(true)}
            disabled={launching}
            title="打开版本选择列表"
          >
            <Icon name="layers" size={15} />
            版本选择
          </button>
          <button
            className="btn primary launch-run"
            disabled={!version || launching}
            onClick={onLaunchClick}
          >
            {launching ? (
              <>
                <Icon name="refresh" size={15} className="spin" />
                启动中
              </>
            ) : gameRunning ? (
              <>
                <Icon name="power" size={15} />
                {killConfirm ? '确认结束' : '结束游戏'}
              </>
            ) : (
              <>
                <Icon name="play" size={15} filled />
                启动游戏
              </>
            )}
          </button>
        </div>

        {/* 右栏：启动进度在上，账号与功能等大并排贴底 */}
        <div className="home-side">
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
                  {Math.round(launchProgress.percent)}%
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

          <div className="home-health-row">
            <HealthPanel />
            <DownloadCenter />
          </div>

          <div className="home-side-bottom">
            <button className="home-card logs-card" data-tone="violet" onClick={() => setPage('logs')} title="查看启动输出与错误">
              <div className="tile-icon">
                <Icon name="file" size={19} />
              </div>
              <div className="box-text">
                <div className="box-title">日志</div>
                <div className="box-desc">启动输出与错误</div>
              </div>
            </button>

            <button className="home-card account-card" onClick={() => setPage('account')} title="切换当前账号">
              <AccountAvatar accountId={account?.id} name={playerName} size={40} radius={12} />
              <div className="box-text">
                <div className="box-title">账号</div>
                <div className="box-desc">{playerName}</div>
                <div className="box-desc">{accountLabel}</div>
              </div>
            </button>

            <button
              className="home-card feature-card"
              data-tone="slate"
              onClick={() => setDrawerOpen(true)}
              title="版本、模组、资源等更多功能"
            >
              <div className="tile-icon">
                <Icon name="sparkles" size={19} />
              </div>
              <div className="box-text">
                <div className="box-title">功能</div>
                <div className="box-desc">版本、模组与资源</div>
              </div>
            </button>
          </div>
        </div>
      </div>

      {pickerOpen && <VersionPicker onClose={() => setPickerOpen(false)} />}
      {drawerOpen && <FeatureDrawer onClose={() => setDrawerOpen(false)} />}
    </div>
  )
}
