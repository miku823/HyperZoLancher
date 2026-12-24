import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { beginJob, cancelJob, endJob, isCancelled, pauseJob, resumeJob } from './cancel'
import { APP_DIR, ensureDir } from './paths'
import { loadConfig } from './config'
import type {
  DownloadProgress,
  DownloadTask,
  DownloadTaskKind,
  DownloadTaskRestore,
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
  resolve?: (result: DownloadTaskResult) => void
  reject?: (err: unknown) => void
}

/** 下载队列：超出并发上限的任务排队等待 */
const queue: InternalTask[] = []
let activeCount = 0

function concurrencyLimit(): number {
  const n = Number(loadConfig().downloadConcurrency)
  return Number.isFinite(n) && n > 0 ? Math.min(8, Math.floor(n)) : 3
}

function pump(): void {
  while (activeCount < concurrencyLimit() && queue.length) {
    const item = queue.shift()!
    // 排队期间被取消的任务直接结束，不占用并发额度
    if (item.task.status === 'cancelled') {
      item.resolve?.({ ok: false, message: '已取消下载', cancelled: true })
      continue
    }
    activeCount++
    execute(item)
      .then(item.resolve, item.reject)
      .finally(() => {
        activeCount--
        pump()
      })
  }
}

/** 进入下载队列，返回任务最终结果 */
function schedule(item: InternalTask): Promise<DownloadTaskResult> {
  const promise = new Promise<DownloadTaskResult>((resolve, reject) => {
    item.resolve = resolve
    item.reject = reject
  })
  queue.push(item)
  pump()
  return promise
}

const tasks = new Map<string, InternalTask>()
const context = new AsyncLocalStorage<InternalTask>()
let sink: ((tasks: DownloadTask[]) => void) | null = null

/** 重启后重放任务所需的能力，由主进程注册（任务详情存于任务记录中） */
type TaskRestorer = (task: DownloadTask, signal: AbortSignal) => Promise<DownloadTaskResult>
let restorer: TaskRestorer | null = null

export function setDownloadTaskRestorer(fn: TaskRestorer | null): void {
  restorer = fn
}

/** 任务历史文件：重启后仍能看到上次的任务记录 */
const HISTORY_FILE = path.join(APP_DIR, 'download-tasks.json')
let persistTimer: ReturnType<typeof setTimeout> | null = null

function writeHistory(): void {
  if (persistTimer) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    flushDownloadTaskHistory()
  }, 600)
  // 不阻止进程退出
  ;(persistTimer as unknown as { unref?: () => void }).unref?.()
}

/** 立即写入任务历史（退出前调用） */
export function flushDownloadTaskHistory(): void {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  try {
    ensureDir(APP_DIR)
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(snapshot().slice(0, 60), null, 2), 'utf8')
  } catch {
    /* 写入失败不影响下载 */
  }
}

/** 启动时载入上次的任务记录；中断的任务标记为失败并提示重新发起 */
export function loadPersistedDownloadTasks(): void {
  let records: DownloadTask[] = []
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'))
    if (Array.isArray(parsed)) records = parsed as DownloadTask[]
  } catch {
    return
  }
  for (const record of records) {
    if (!record?.id || tasks.has(record.id)) continue
    const interrupted =
      record.status === 'running' || record.status === 'paused' || record.status === 'queued'
    // 有重放描述符的任务可以在重启后继续下载，其余只能重新发起
    const resumable = interrupted && !!record.restore
    const task: DownloadTask = {
      ...record,
      status: interrupted ? 'failed' : record.status,
      restored: true,
      error: interrupted && !resumable ? '启动器关闭导致任务中断' : record.error,
      message: interrupted
        ? resumable
          ? '上次运行未完成，可继续下载'
          : '上次运行未完成，请在对应页面重新发起'
        : record.message,
      progress: {
        ...record.progress,
        speed: 0,
        stage: interrupted ? 'error' : record.progress?.stage,
      },
    }
    tasks.set(task.id, {
      task,
      worker: async (signal) => {
        if (!resumable || !restorer) return { ok: false, message: '该任务无法继续，请重新发起' }
        return await restorer(task, signal)
      },
      running: false,
    })
  }
  emit()
}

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
  writeHistory()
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
  restore?: DownloadTaskRestore,
): Promise<T> {
  const now = Date.now()
  const item: InternalTask = {
    task: {
      id: randomUUID(),
      kind,
      title,
      status: 'queued',
      progress: { stage: 'prepare', message: '排队等待下载…', current: 0, total: 0 },
      createdAt: now,
      updatedAt: now,
      ...(restore ? { restore } : {}),
    },
    worker: worker as Worker<DownloadTaskResult>,
    running: false,
  }
  tasks.set(item.task.id, item)
  emit()
  return schedule(item) as Promise<T>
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
  if (!item?.running) {
    // 排队中的任务尚未占用并发，可直接标记取消
    if (item && item.task.status === 'queued') {
      item.task.status = 'cancelled'
      item.task.message = '已取消下载'
      item.task.updatedAt = Date.now()
      item.task.progress = { ...item.task.progress, stage: 'cancelled', message: '已取消下载' }
      emit()
      return true
    }
    return false
  }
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
  // 上次运行恢复的记录只有在带有重放描述符时才能继续
  if (item.task.restored && !item.task.restore) return null
  item.task.status = 'queued'
  item.task.message = '排队等待下载…'
  emit()
  return schedule(item)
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
    if ((item.running || item.task.status === 'queued') && cancelDownloadTask(item.task.id)) count++
  }
  return count
}

export function clearFinishedDownloadTasks(): number {
  let count = 0
  for (const [id, item] of tasks) {
    if (item.running || item.task.status === 'queued') continue
    tasks.delete(id)
    count++
  }
  if (count) emit()
  return count
}
