import { useEffect, useState } from 'react'
import { Icon } from './icons'
import { Mask } from './Mask'
import { useStore } from '../store/useStore'
import { downloadDetail, downloadPercent, formatBytes } from '../utils/format'
import type { DownloadTask, DownloadTaskKind, DownloadTaskStatus } from '../shared/types'

const STATUS: Record<DownloadTaskStatus, string> = {
  queued: '排队中',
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

/** 下载任务：主页常驻卡片，点击后全屏查看任务与进度 */
export function DownloadCenter() {
  const toast = useStore((state) => state.toast)
  const [tasks, setTasks] = useState<DownloadTask[]>([])
  const [busy, setBusy] = useState('')
  const [open, setOpen] = useState(false)

  useEffect(() => {
    void window.api.download.list().then(setTasks)
    return window.api.download.onChange(setTasks)
  }, [])

  // 托盘菜单「查看任务」在本页挂载时直接展开任务列表
  useEffect(() => {
    const open = () => setOpen(true)
    window.addEventListener('launcher:openTasks', open)
    return () => window.removeEventListener('launcher:openTasks', open)
  }, [])

  const active = tasks.filter((task) => task.status === 'running' || task.status === 'paused')
  const queued = tasks.filter((task) => task.status === 'queued')
  const failed = tasks.filter((task) => task.status === 'failed')
  const paused = tasks.filter((task) => task.status === 'paused')
  const completed = tasks.filter((task) => task.status === 'completed')
  const overallPercent =
    active.length > 0
      ? Math.round(
          active.reduce((sum, task) => sum + downloadPercent(task.progress), 0) / active.length,
        )
      : 0

  const summary =
    tasks.length === 0
      ? '暂无下载任务'
      : active.length > 0
        ? `${active.length} 项进行中 · ${overallPercent}%${queued.length ? ` · ${queued.length} 项排队` : ''}`
        : queued.length > 0
          ? `${queued.length} 项排队等待`
          : failed.length > 0
          ? `${failed.length} 项失败`
          : `${completed.length} 项已完成`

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

  return (
    <>
      <button
        className="home-card download-card"
        title="查看下载任务"
        onClick={() => setOpen(true)}
      >
        <div className="tile-icon">
          <Icon name="download" size={19} />
        </div>
        <div className="box-text">
          <div className="box-title">下载任务</div>
          <div className="box-desc">{summary}</div>
        </div>
        {active.length > 0 && (
          <div className="download-card-bar">
            <div style={{ width: `${overallPercent}%` }} />
          </div>
        )}
      </button>

      {open && (
        <Mask onClose={() => setOpen(false)}>
          <div className="download-view" onClick={(event) => event.stopPropagation()}>
            <div className="download-view-head">
              <span className="tile-icon">
                <Icon name="download" size={18} />
              </span>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="box-title">下载任务</div>
                <div className="box-desc">{summary}</div>
              </div>
              {active.some((task) => task.status === 'running') && (
                <button
                  className="btn sm"
                  title="暂停全部下载"
                  onClick={() => void window.api.download.pauseAll()}
                >
                  全部暂停
                </button>
              )}
              {paused.length > 0 && (
                <button
                  className="btn sm"
                  title="继续全部下载"
                  onClick={() => void window.api.download.resumeAll()}
                >
                  全部继续
                </button>
              )}
              {(active.length > 0 || queued.length > 0) && (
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
              {(failed.length > 0 || completed.length > 0) && (
                <button
                  className="btn sm"
                  title="清除已结束记录"
                  onClick={() => void window.api.download.clearFinished()}
                >
                  清除记录
                </button>
              )}
              <button
                className="btn icon"
                title="关闭"
                onClick={() => setOpen(false)}
              >
                <Icon name="x" size={15} />
              </button>
            </div>

            <div className="download-view-list">
              {tasks.length === 0 ? (
                <div className="download-view-empty">
                  <Icon name="download" size={26} />
                  <div className="box-title">暂无下载任务</div>
                  <div className="box-desc">
                    安装游戏版本、下载 Mod 或导入整合包时，进度会显示在这里。
                  </div>
                </div>
              ) : (
                tasks.map((task) => {
                  const progress = task.progress
                  const pct = task.status === 'completed' ? 100 : downloadPercent(progress)
                  const running = task.status === 'running'
                  const pausedTask = task.status === 'paused'
                  const failedTask = task.status === 'failed'
                  return (
                    <div className="download-item" key={task.id}>
                      <div className="row" style={{ gap: 8 }}>
                        <Icon
                          name={
                            failedTask
                              ? 'alert'
                              : task.status === 'completed'
                                ? 'check'
                                : pausedTask
                                  ? 'play'
                                  : 'download'
                          }
                          size={14}
                        />
                        <span className="grow dc-title" title={task.title}>
                          {task.title}
                        </span>
                        <span className={`dc-status ${task.status}`}>
                          {failedTask && task.restored
                            ? task.restore
                              ? '待续传'
                              : '已中断'
                            : STATUS[task.status]}
                        </span>
                      </div>
                      <div className="progress" style={{ marginTop: 7, height: 6 }}>
                        <div
                          className={`progress-fill${progress.total > 0 || progress.bytesTotal ? '' : ' indeterminate'}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="row dc-meta">
                        <span
                          className="grow dc-detail"
                          title={task.error || progress.file || KIND[task.kind]}
                        >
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
                            onClick={() =>
                              void action(task.id, () => window.api.download.pause(task.id))
                            }
                          >
                            暂停
                          </button>
                        )}
                        {pausedTask && (
                          <button
                            className="dc-action"
                            disabled={busy === task.id}
                            onClick={() =>
                              void action(task.id, () => window.api.download.resume(task.id))
                            }
                          >
                            继续
                          </button>
                        )}
                        {(running || pausedTask || task.status === 'queued') && (
                          <button
                            className="dc-action"
                            onClick={() => void window.api.download.cancel(task.id)}
                          >
                            取消
                          </button>
                        )}
                        {(failedTask || task.status === 'cancelled') &&
                          (!task.restored || task.restore) && (
                            <button
                              className="dc-action"
                              disabled={busy === task.id}
                              title={
                                task.restored
                                  ? '从已下载的分片继续，无需从头下载'
                                  : undefined
                              }
                              onClick={() => void retry(task)}
                            >
                              {task.restored ? '继续下载' : '重试'}
                            </button>
                          )}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </Mask>
      )}
    </>
  )
}
