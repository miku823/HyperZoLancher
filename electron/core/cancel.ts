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

const controllers = new Map<string, AbortController>()

/** 开始一个可取消任务，同名任务会被先中断 */
export function beginJob(key = 'download'): AbortSignal {
  controllers.get(key)?.abort()
  const controller = new AbortController()
  controllers.set(key, controller)
  return controller.signal
}

/** 任务正常结束：只移除自己的令牌，避免误删新任务的令牌 */
export function endJob(key = 'download', signal?: AbortSignal): void {
  const controller = controllers.get(key)
  if (!controller) return
  if (signal && controller.signal !== signal) return
  controllers.delete(key)
}

/** 用户点击取消，返回是否确实有正在执行的任务被中断 */
export function cancelJob(key = 'download'): boolean {
  const controller = controllers.get(key)
  if (!controller) return false
  controller.abort()
  controllers.delete(key)
  return true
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
