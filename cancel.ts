/**
 * 下载任务取消令牌。
 * 主进程为每类任务维护一个 AbortController，界面点击「取消」时中断对应的
 * 下载 / 安装流程；下载函数收到中止信号后会删除未完成的半成品文件。
 */

export class CancelledError extends Error {
  constructor(message = '已取消') {
    super(message)
    this.name = 'CancelledError'
  }
}

interface JobState {
  controller: AbortController
  paused: boolean
  waiters: Set<() => void>
}

const controllers = new Map<string, JobState>()
const signalStates = new WeakMap<AbortSignal, JobState>()

function releaseWaiters(state: JobState): void {
  for (const resolve of state.waiters) resolve()
  state.waiters.clear()
}

/** 开始一个可取消任务，同名任务会被先中断 */
export function beginJob(key = 'download'): AbortSignal {
  const previous = controllers.get(key)
  if (previous) {
    releaseWaiters(previous)
    previous.controller.abort()
  }
  const state: JobState = {
    controller: new AbortController(),
    paused: false,
    waiters: new Set(),
  }
  controllers.set(key, state)
  signalStates.set(state.controller.signal, state)
  return state.controller.signal
}

/** 任务正常结束：只移除自己的令牌，避免误删新任务的令牌 */
export function endJob(key = 'download', signal?: AbortSignal): void {
  const state = controllers.get(key)
  if (!state) return
  if (signal && state.controller.signal !== signal) return
  releaseWaiters(state)
  controllers.delete(key)
}

/** 用户点击取消，返回是否确实有正在执行的任务被中断 */
export function cancelJob(key = 'download'): boolean {
  const state = controllers.get(key)
  if (!state) return false
  releaseWaiters(state)
  state.controller.abort()
  controllers.delete(key)
  return true
}

/** 暂停消费响应流；网络背压会阻止继续写入目标文件 */
export function pauseJob(key: string): boolean {
  const state = controllers.get(key)
  if (!state || state.controller.signal.aborted) return false
  state.paused = true
  return true
}

export function resumeJob(key: string): boolean {
  const state = controllers.get(key)
  if (!state || state.controller.signal.aborted) return false
  state.paused = false
  releaseWaiters(state)
  return true
}

export function isJobPaused(signal?: AbortSignal): boolean {
  return !!signal && !!signalStates.get(signal)?.paused
}

/** 在数据流边界协作等待，恢复前不会把后续字节写入磁盘 */
export async function waitIfPaused(signal?: AbortSignal): Promise<void> {
  throwIfCancelled(signal)
  const state = signal ? signalStates.get(signal) : undefined
  if (state?.paused) {
    await new Promise<void>((resolve) => {
      state.waiters.add(resolve)
      // 竞态：暂停/恢复可能发生在 Promise 创建之间
      if (!state.paused || state.controller.signal.aborted) {
        state.waiters.delete(resolve)
        resolve()
      }
    })
  }
  throwIfCancelled(signal)
}

export function isJobActive(key = 'download'): boolean {
  return controllers.has(key)
}

export function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CancelledError()
}

export function isCancelled(err: unknown): boolean {
  if (err instanceof CancelledError) return true
  const name = (err as Error)?.name
  return name === 'CancelledError' || name === 'AbortError'
}
