import type { LauncherConfig } from '../../src/shared/types'

/**
 * 配置数据结构迁移层：按 configVersion 逐级升级旧配置。
 * 只补充字段与修正历史写法，不删除用户已有设置，保证旧配置平滑升级。
 */

export const CONFIG_VERSION = 2

export function migrateConfig(raw: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = { ...raw }
  const version = Number(data.configVersion) || 1

  if (version < 2) {
    // 1 → 2：暗色开关收敛到主题模式，补齐系统集成与云同步字段
    if (!data.themeMode && data.darkMode === true) data.themeMode = 'dark'
    if (data.closeToTray === undefined) data.closeToTray = false
    if (data.showNotifications === undefined) data.showNotifications = true
    if (data.cloudSyncUrl === undefined) data.cloudSyncUrl = ''
    if (data.cloudSyncUser === undefined) data.cloudSyncUser = ''
    if (data.cloudSyncPassword === undefined) data.cloudSyncPassword = ''
    if (data.cloudSyncLastAt === undefined) data.cloudSyncLastAt = 0
    if (data.overlayEnabled === undefined) data.overlayEnabled = true
  }

  data.configVersion = CONFIG_VERSION
  return data
}

/** 判断配置是否来自更旧的版本，供启动日志使用 */
export function isLegacyConfig(raw: Record<string, unknown>): boolean {
  return (Number(raw.configVersion) || 1) < CONFIG_VERSION
}

/** 仅用于类型提示：迁移层返回的对象仍按 LauncherConfig 合并 */
export type MigratedConfig = Partial<LauncherConfig>
