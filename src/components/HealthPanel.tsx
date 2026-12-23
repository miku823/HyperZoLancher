import { useCallback, useEffect, useState } from 'react'
import { Icon } from './icons'
import { useStore } from '../store/useStore'
import type { HealthReport } from '../shared/types'

/** 主页右侧的启动体检：左侧列出检查条目，右侧提供重新检测与启动修复 */
export function HealthPanel() {
  const config = useStore((s) => s.config)
  const toast = useStore((s) => s.toast)
  const saveConfig = useStore((s) => s.saveConfig)
  const refreshJava = useStore((s) => s.refreshJava)
  const refreshVersions = useStore((s) => s.refreshVersions)
  const healthTick = useStore((s) => s.healthTick)
  const [report, setReport] = useState<HealthReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [repairing, setRepairing] = useState(false)

  const versionId = config.selectedVersion

  const runCheck = useCallback(async () => {
    if (!versionId) {
      setReport(null)
      return
    }
    setLoading(true)
    try {
      setReport(await window.api.health.check(versionId))
    } catch (err) {
      toast(`体检失败：${(err as Error).message}`, 'error')
    } finally {
      setLoading(false)
    }
    // healthTick 变化时说明启动被体检拦截，需要重新检查
  }, [versionId, toast, healthTick])

  useEffect(() => {
    void runCheck()
  }, [runCheck])

  async function repairAll() {
    setRepairing(true)
    try {
      const result = await window.api.health.repairAll(versionId || undefined)
      toast(result.message, result.ok ? 'success' : 'error')
      await saveConfig({})
      await Promise.all([refreshJava(), refreshVersions()])
      await runCheck()
    } catch (err) {
      toast(`启动修复失败：${(err as Error).message}`, 'error')
    } finally {
      setRepairing(false)
    }
  }

  const errors = report?.checks.filter((check) => check.status === 'error') || []
  const repairable = errors.filter((check) => check.repairable)

  const summary = !versionId
    ? '请先选择游戏版本'
    : loading && !report
      ? '正在检查 Java、游戏文件与 Mod…'
      : !report
        ? '尚未检查'
        : report.ok
          ? '环境正常，可以启动'
          : `发现 ${errors.length} 项需要处理的问题`

  return (
    <div className="home-card health-panel">
      <div className="row health-panel-head">
        <span className="tile-icon">
          <Icon name="check" size={18} />
        </span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="box-title">启动体检</div>
          <div className="box-desc" title={summary}>
            {summary}
          </div>
        </div>
      </div>

      <div className="health-panel-body">
        <div className="health-rows">
          {report ? (
            report.checks.map((check) => (
              <div className="health-row" key={check.id}>
                <span className={`health-dot ${check.status}`}>
                  <Icon
                    name={check.status === 'ok' ? 'check' : check.status === 'warn' ? 'info' : 'alert'}
                    size={11}
                  />
                </span>
                <div className="health-row-text">
                  <div className="health-row-title">{check.title}</div>
                  <div className="health-row-desc" title={check.detail || check.message}>
                    {check.message}
                  </div>
                </div>
              </div>
            ))
          ) : (
            <div className="health-row">
              <span className="health-dot warn">
                <Icon
                  name={loading ? 'refresh' : 'info'}
                  size={11}
                  className={loading ? 'spin' : undefined}
                />
              </span>
              <div className="health-row-text">
                <div className="health-row-title">{loading ? '正在体检' : '尚未体检'}</div>
                <div className="health-row-desc">
                  {versionId ? '点击右侧「重新检测」开始检查' : '请先选择游戏版本'}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="health-actions">
          <button
            className="btn sm"
            title="重新检查 Java、游戏文件与 Mod 环境"
            disabled={loading || repairing || !versionId}
            onClick={() => void runCheck()}
          >
            <Icon name="refresh" size={12} className={loading ? 'spin' : undefined} />
            重新检测
          </button>
          <button
            className="btn primary sm"
            title={repairable.length > 0 ? `修复 ${repairable.length} 个可处理的问题` : '当前没有可自动修复的问题'}
            disabled={repairable.length === 0 || repairing || !versionId}
            onClick={() => void repairAll()}
          >
            <Icon name={repairing ? 'refresh' : 'check'} size={12} className={repairing ? 'spin' : undefined} />
            启动修复
          </button>
        </div>
      </div>
    </div>
  )
}
