import { useState } from 'react'
import { Icon } from './icons'
import { useStore } from '../store/useStore'

/** 体检的五项固定条目；未体检时不显示圆圈，只保留占位对齐 */
const CHECKS: Array<{ id: string; title: string }> = [
  { id: 'java', title: 'Java 运行时' },
  { id: 'version', title: '游戏版本' },
  { id: 'mods', title: 'Mod 文件' },
  { id: 'memory', title: '内存' },
  { id: 'disk', title: '磁盘空间' },
]

/** 主页右侧的启动体检：左侧列出检查条目，右侧提供重新检测与启动修复 */
export function HealthPanel() {
  const config = useStore((s) => s.config)
  const toast = useStore((s) => s.toast)
  const saveConfig = useStore((s) => s.saveConfig)
  const refreshJava = useStore((s) => s.refreshJava)
  const refreshVersions = useStore((s) => s.refreshVersions)
  const healthReport = useStore((s) => s.healthReport)
  const healthVersionId = useStore((s) => s.healthVersionId)
  const setHealth = useStore((s) => s.setHealth)
  const [loading, setLoading] = useState(false)
  const [repairing, setRepairing] = useState(false)

  const versionId = config.selectedVersion
  // 只在启动游戏时自动体检，这里展示最近一次结果
  const report = healthVersionId === versionId ? healthReport : null

  async function runCheck() {
    if (!versionId) {
      setHealth(null, '')
      return
    }
    setLoading(true)
    try {
      setHealth(await window.api.health.check(versionId), versionId)
    } catch (err) {
      toast(`体检失败：${(err as Error).message}`, 'error')
    } finally {
      setLoading(false)
    }
  }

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
      ? '正在检查 Java、游戏文件、Mod、内存与磁盘…'
      : !report
        ? '启动游戏时会自动检查'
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
          {CHECKS.map((item) => {
            const check = report?.checks.find((entry) => entry.id === item.id)
            return (
              <div className="health-row" key={item.id}>
                <span className={check ? `health-dot ${check.status}` : 'health-dot'}>
                  {check && (
                    <Icon
                      name={
                        check.status === 'ok' ? 'check' : check.status === 'warn' ? 'info' : 'alert'
                      }
                      size={9}
                    />
                  )}
                </span>
                <div className="health-row-text">
                  <div className="health-row-title">{check?.title || item.title}</div>
                  <div
                    className="health-row-desc"
                    title={check ? check.detail || check.message : undefined}
                  >
                    {check ? check.message : ''}
                  </div>
                </div>
              </div>
            )
          })}
        </div>

        <div className="health-actions">
          <button
            className="btn sm"
            title="重新检查 Java、游戏文件、Mod、内存与磁盘"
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
