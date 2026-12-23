import { useCallback, useEffect, useState } from 'react'
import { Icon } from './icons'
import { useStore } from '../store/useStore'
import type { HealthCheckId, HealthReport } from '../shared/types'

/** 主页右侧的启动体检：紧凑展示检查结果，并可直接发起修复 */
export function HealthPanel() {
  const config = useStore((s) => s.config)
  const toast = useStore((s) => s.toast)
  const saveConfig = useStore((s) => s.saveConfig)
  const refreshJava = useStore((s) => s.refreshJava)
  const refreshVersions = useStore((s) => s.refreshVersions)
  const healthTick = useStore((s) => s.healthTick)
  const [report, setReport] = useState<HealthReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState('')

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

  async function afterRepair(result: { ok: boolean; message: string }) {
    toast(result.message, result.ok ? 'success' : 'error')
    await saveConfig({})
    await Promise.all([refreshJava(), refreshVersions()])
    await runCheck()
  }

  async function repair(id: HealthCheckId) {
    setBusy(id)
    try {
      await afterRepair(await window.api.health.repair(id, versionId || undefined))
    } catch (err) {
      toast(`修复失败：${(err as Error).message}`, 'error')
    } finally {
      setBusy('')
    }
  }

  async function repairAll() {
    setBusy('all')
    try {
      await afterRepair(await window.api.health.repairAll(versionId || undefined))
    } catch (err) {
      toast(`一键修复失败：${(err as Error).message}`, 'error')
    } finally {
      setBusy('')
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
          <div className="box-desc" title={summary}>{summary}</div>
        </div>
        <button
          className="btn sm icon ghost"
          title="重新体检"
          disabled={loading || !!busy || !versionId}
          onClick={() => void runCheck()}
        >
          <Icon name="refresh" size={13} className={loading ? 'spin' : undefined} />
        </button>
      </div>

      {report && (
        <div className="health-rows">
          {report.checks.map((check) => (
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
              {check.status === 'error' && check.repairable && (
                <button className="btn sm" disabled={!!busy} onClick={() => void repair(check.id)}>
                  {busy === check.id ? (
                    <Icon name="refresh" size={12} className="spin" />
                  ) : (
                    '修复'
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {repairable.length > 0 && (
        <button className="btn primary health-fix-all" disabled={!!busy} onClick={() => void repairAll()}>
          <Icon
            name={busy === 'all' ? 'refresh' : 'check'}
            size={13}
            className={busy === 'all' ? 'spin' : undefined}
          />
          一键修复 {repairable.length} 项
        </button>
      )}
    </div>
  )
}
