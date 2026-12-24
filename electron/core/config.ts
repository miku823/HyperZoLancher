import fs from 'node:fs'
import { CONFIG_PATH, ensureDir, APP_DIR, recommendMemory } from './paths'
import { DEFAULT_CONFIG } from '../../src/shared/defaults'
import type { LauncherConfig } from '../../src/shared/types'

export const defaultConfig = { ...DEFAULT_CONFIG }

let cached: LauncherConfig | null = null

export function loadConfig(): LauncherConfig {
  if (cached) return cached
  ensureDir(APP_DIR)
  let config = { ...defaultConfig }
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'))
      // 旧版本只有 darkMode 开关，迁移到主题模式
      if (raw && typeof raw === 'object' && !('themeMode' in raw) && raw.darkMode) {
        raw.themeMode = 'dark'
      }
      config = { ...config, ...raw }
    }
  } catch (err) {
    console.error('读取配置失败，使用默认配置', err)
  }
  // 保持 darkMode 与主题模式同步，供旧逻辑读取
  config.darkMode = config.themeMode === 'dark'
  // 微软登录统一使用内置的 Azure 应用 ID（设置页不再提供输入入口）
  config.microsoftClientId = defaultConfig.microsoftClientId
  if (config.autoMemory) config.memoryMB = recommendMemory()
  cached = config
  return config
}

export function saveConfig(patch: Partial<LauncherConfig>): LauncherConfig {
  const next = { ...loadConfig(), ...patch }
  cached = next
  try {
    ensureDir(APP_DIR)
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf-8')
  } catch (err) {
    console.error('保存配置失败', err)
  }
  return next
}

export function clearConfigCache() {
  cached = null
}
