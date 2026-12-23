import { useEffect, useState } from 'react'
import { Icon } from './icons'
import { useStore } from '../store/useStore'
import { downloadDetail, downloadPercent, formatBytes } from '../utils/format'
import type { DownloadTask, DownloadTaskKind, DownloadTaskStatus } from '../shared/types'

const STATUS: Record<DownloadTaskStatus, string> = {
  running: '下载中',
  paused: '已暂停',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const KIND: Record<DownloadTaskKind, string> = {
  version: '游戏版本',
  resource: '资源',
  modpack: '整合包',
  'mod-update': 'Mod 更新',
  java: 'Java',
  'launcher-update': '启动器更新',
  repair: '环境修复',
  sakura: '联机工具',
}

/** 任务完成后的展示时间，之后面板随任务一起隐藏 */
const FINISHED_VISIBLE_MS = 4000

/** 下载任务中心：存在进行中或失败任务时自动出现在左下角，没有任务时完全隐藏 */
export function DownloadCenter() {
  const toast = useStore((state) => state.toast)
  const [tasks, setTasks] = useState<DownloadTask[]>([])
  const [busy, setBusy] = useState('')
  const [minimized, setMinimized] = useState(false)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    void window.api.download.list().then(setTasks)
    return window.api.download.onChange(setTasks)
  }, [])

  const active = tasks.filter((task) => task.status === 'running' || task.status === 'paused')
  const failed = tasks.filter((task) => task.status === 'failed')
  const paused = tasks.filter((task) => task.status === 'paused')
  const recentlyFinished = tasks.some(
    (task) =>
      (task.status === 'completed' || task.status === 'cancelled') &&
      now - task.updatedAt < FINISHED_VISIBLE_MS,
  )
  const visible = active.length > 0 || failed.length > 0 || recentlyFinished

  // 完成后自动收起，需要定时刷新，避免面板一直留在界面上
  useEffect(() => {
    if (!visible) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [visible])

  async function action(id: string, run: () => Promise<unknown>) {
    setBusy(id)
    try {
      await run()
    } catch (err) {
      toast(`操作失败：${(err as Error).message}`, 'error')
    } finally {
      setBusy('')
    }
  }

  async function retry(task: DownloadTask) {
    await action(task.id, async () => {
      const result = await window.api.download.retry(task.id)
      toast(result.message, result.ok ? 'success' : 'error')
    })
  }

  if (!visible) return null

  const overallPercent =
    active.length > 0
      ? Math.round(
          active.reduce((sum, task) => sum + downloadPercent(task.progress), 0) / active.length,
        )
      : 0

  return (
    <div className={`download-center${minimized ? ' minimized' : ''}`}>
      <div className="download-center-head">
        <Icon name="download" size={14} />
        <span className="grow">下载任务</span>
        {minimized && (
          <span className="dc-summary">
            {active.length > 0 ? `${active.length} 项 · ${overallPercent}%` : ''}
            {failed.length > 0 ? `${active.length > 0 ? ' · ' : ''}${failed.length} 项失败` : ''}
          </span>
        )}
        {!minimized && active.some((task) => task.status === 'running') && (
          <button className="btn sm" title="暂停全部下载" onClick={() => void window.api.download.pauseAll()}>
            全部暂停
          </button>
        )}
        {!minimized && paused.length > 0 && (
          <button className="btn sm" title="继续全部下载" onClick={() => void window.api.download.resumeAll()}>
            全部继续
          </button>
        )}
        {!minimized && active.length > 0 && (
          <button
            className="btn sm danger"
            title="取消全部下载"
            onClick={() => {
              if (window.confirm('确定取消全部正在进行的下载吗？未完成文件会被清理。')) {
                void window.api.download.cancelAll()
              }
            }}
          >
            全部取消
          </button>
        )}
        {!minimized && failed.length > 0 && (
          <button
            className="btn sm"
            title="清除失败记录"
            onClick={() => void window.api.download.clearFinished()}
          >
            清除
          </button>
        )}
        <button
          className="dc-min"
          title={minimized ? '展开下载任务' : '最小化下载任务'}
          onClick={() => setMinimized((value) => !value)}
        >
          <Icon
            name="chevronDown"
            size={14}
            style={{ transform: minimized ? 'rotate(180deg)' : undefined }}
          />
        </button>
      </div>

      {!minimized && (
        <div className="download-center-list">
        {tasks.map((task) => {
          const progress = task.progress
          const pct = task.status === 'completed' ? 100 : downloadPercent(progress)
          const running = task.status === 'running'
          const pausedTask = task.status === 'paused'
          const failedTask = task.status === 'failed'
          return (
            <div className="download-center-item" key={task.id}>
              <div className="row" style={{ gap: 8 }}>
                <Icon
                  name={failedTask ? 'alert' : task.status === 'completed' ? 'check' : pausedTask ? 'play' : 'download'}
                  size={13}
                />
                <span className="grow dc-title" title={task.title}>
                  {task.title}
                </span>
                <span className={`dc-status ${task.status}`}>{STATUS[task.status]}</span>
              </div>
              <div className="progress" style={{ marginTop: 6, height: 6 }}>
                <div
                  className={`progress-fill${progress.total > 0 || progress.bytesTotal ? '' : ' indeterminate'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
              <div className="row dc-meta">
                <span className="grow dc-detail" title={task.error || progress.file || KIND[task.kind]}>
                  {task.error || progress.message || KIND[task.kind]}
                </span>
                <span>
                  {progress.speed ? `${formatBytes(progress.speed)}/s · ` : ''}
                  {downloadDetail(progress) || `${pct}%`}
                </span>
                {running && (
                  <button
                    className="dc-action"
                    disabled={busy === task.id}
                    onClick={() => void action(task.id, () => window.api.download.pause(task.id))}
                  >
                    暂停
                  </button>
                )}
                {pausedTask && (
                  <button
                    className="dc-action"
                    disabled={busy === task.id}
                    onClick={() => void action(task.id, () => window.api.download.resume(task.id))}
                  >
                    继续
                  </button>
                )}
                {(running || pausedTask) && (
                  <button className="dc-action" onClick={() => void window.api.download.cancel(task.id)}>
                    取消
                  </button>
                )}
                {(failedTask || task.status === 'cancelled') && (
                  <button className="dc-action" disabled={busy === task.id} onClick={() => void retry(task)}>
                    重试
                  </button>
                )}
              </div>
            </div>
          )
        })}
        </div>
      )}
    </div>
  )
}
