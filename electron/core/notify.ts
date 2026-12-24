import { Notification } from 'electron'
import { loadConfig } from './config'
import { resolveAppIcon } from './tray'
import { log } from './log'

/**
 * 系统通知：下载完成、发现启动器更新等事件在后台提示用户。
 * 遵循设置中的「系统通知」开关，Windows 关闭通知时静默跳过。
 */
export function notify(title: string, body: string): void {
  try {
    if (!loadConfig().showNotifications) return
    if (!Notification.isSupported()) return
    new Notification({ title, body, icon: resolveAppIcon() }).show()
  } catch (err) {
    log('warn', `发送系统通知失败：${(err as Error).message}`)
  }
}
