import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { beginJob, cancelJob, endJob, isCancelled, pauseJob, resumeJob } from './cancel'
import type {
  DownloadProgress,
  DownloadTask,
  DownloadTaskKind,
} from '../../src/shared/types'

export interface DownloadTaskResult {
  ok: boolean
  message: string
  id?: string
  path?: string
  cancelled?: boolean
  [key: string]: unknown
}

type Worker<T extends DownloadTaskResult> = (signal: AbortSignal) => Promise<T>

interface InternalTask {
  task: DownloadTask
  worker: Worker<DownloadTaskResult>
  running: boolean
}

const tasks = new Map<string, InternalTask>()
const context = new AsyncLocalStorage<InternalTask>()
let sink: ((tasks: DownloadTask[]) => void) | null = null

function snapshot(): DownloadTask[] {
  return [...tasks.values()]
    .map((item) => ({
      ...item.task,
      progress: { ...item.task.progress },
    }))
    .sort((a, b) => b.createdAt - a.createdAt)
}

function emit(): void {
  sink?.(snapshot())
}

export function setDownloadTaskSink(next: ((tasks: DownloadTask[]) => void) | null): void {
  sink = next
}

export function listDownloadTasks(): DownloadTask[] {
  return snapshot()
}

/** sendProgress 在任务上下文中调用时，同步更新任务中心与旧版全局浮窗 */
export function attachDownloadProgress(progress: DownloadProgress): DownloadProgress {
  const current = context.getStore()
  if (!current) return progress
  current.task.progress = { ...progress, taskId: current.task.id }
  current.task.updatedAt = Date.now()
  emit()
  return current.task.progress
}

async function execute<T extends DownloadTaskResult>(item: InternalTask): Promise<T> {
  const { task } = item
  item.running = true
  task.status = 'running'
  task.error = undefined
  task.message = undefined
  task.updatedAt = Date.now()
  task.progress = {
    taskId: task.id,
    stage: 'prepare',
    message: '准备下载…',
    current: 0,
    total: 0,
  }
  const signal = beginJob(task.id)
  emit()
  try {
    const result = await context.run(item, () => item.worker(signal)) as T
    task.message = result.message
    if (result.ok) {
      task.status = 'completed'
      task.progress = {
        ...task.progress,
        stage: 'finish',
        message: result.message || '下载完成',
        speed: 0,
      }
    } else {
      const cancelled = result.cancelled || signal.aborted || result.message.includes('取消')
      task.status = cancelled ? 'cancelled' : 'failed'
      if (!cancelled) task.error = result.message || '下载失败'
      task.progress = {
        ...task.progress,
        stage: cancelled ? 'cancelled' : 'error',
        message: result.message,
        speed: 0,
      }
    }
    return result
  } catch (err) {
    const cancelled = signal.aborted || isCancelled(err)
    const message = cancelled ? '已取消下载' : (err as Error).message || '下载失败'
    task.status = cancelled ? 'cancelled' : 'failed'
    task.error = cancelled ? undefined : message
    task.message = message
    task.progress = {
      ...task.progress,
      stage: cancelled ? 'cancelled' : 'error',
      message,
      speed: 0,
    }
    throw err
  } finally {
    endJob(task.id, signal)
    item.running = false
    task.updatedAt = Date.now()
    emit()
  }
}

export function runDownloadTask<T extends DownloadTaskResult>(
  kind: DownloadTaskKind,
  title: string,
  worker: Worker<T>,
): Promise<T> {
  const now = Date.now()
  const item: InternalTask = {
    task: {
      id: randomUUID(),
      kind,
      title,
      status: 'running',
      progress: { stage: 'prepare', message: '准备下载…', current: 0, total: 0 },
      createdAt: now,
      updatedAt: now,
    },
    worker: worker as Worker<DownloadTaskResult>,
    running: false,
  }
  tasks.set(item.task.id, item)
  return execute(item)
}

export function pauseDownloadTask(id: string): boolean {
  const item = tasks.get(id)
  if (!item?.running || item.task.status !== 'running' || !pauseJob(id)) return false
  item.task.status = 'paused'
  item.task.updatedAt = Date.now()
  item.task.progress = { ...item.task.progress, message: '已暂停', speed: 0 }
  emit()
  return true
}

export function resumeDownloadTask(id: string): boolean {
  const item = tasks.get(id)
  if (!item?.running || item.task.status !== 'paused' || !resumeJob(id)) return false
  item.task.status = 'running'
  item.task.updatedAt = Date.now()
  item.task.progress = { ...item.task.progress, message: '正在继续下载…' }
  emit()
  return true
}

export function cancelDownloadTask(id?: string): boolean {
  const item = id
    ? tasks.get(id)
    : [...tasks.values()].reverse().find((entry) => entry.running)
  if (!item?.running) return false
  const cancelled = cancelJob(item.task.id)
  if (cancelled) {
    item.task.status = 'cancelled'
    item.task.message = '正在取消下载…'
    item.task.updatedAt = Date.now()
    emit()
  }
  return cancelled
}

export function retryDownloadTask(id: string): Promise<DownloadTaskResult> | null {
  const item = tasks.get(id)
  if (!item || item.running || (item.task.status !== 'failed' && item.task.status !== 'cancelled')) {
    return null
  }
  return execute(item)
}

export function pauseAllDownloadTasks(): number {
  let count = 0
  for (const item of tasks.values()) {
    if (item.task.status === 'running' && pauseDownloadTask(item.task.id)) count++
  }
  return count
}

export function resumeAllDownloadTasks(): number {
  let count = 0
  for (const item of tasks.values()) {
    if (item.task.status === 'paused' && resumeDownloadTask(item.task.id)) count++
  }
  return count
}

export function cancelAllDownloadTasks(): number {
  let count = 0
  for (const item of tasks.values()) {
    if (item.running && cancelDownloadTask(item.task.id)) count++
  }
  return count
}

export function clearFinishedDownloadTasks(): number {
  let count = 0
  for (const [id, item] of tasks) {
    if (item.running) continue
    tasks.delete(id)
    count++
  }
  if (count) emit()
  return count
}
