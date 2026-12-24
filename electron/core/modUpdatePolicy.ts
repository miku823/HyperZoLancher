import fs from 'node:fs'
import path from 'node:path'
import { APP_DIR, ensureDir } from './paths'
import type { ModUpdatePolicy } from '../../src/shared/types'

const POLICY_FILE = path.join(APP_DIR, 'mod-update-policy.json')

let cache: Record<string, ModUpdatePolicy> | null = null

function load(): Record<string, ModUpdatePolicy> {
  if (cache) return cache
  try {
    const raw = JSON.parse(fs.readFileSync(POLICY_FILE, 'utf8'))
    cache = raw && typeof raw === 'object' ? (raw as Record<string, ModUpdatePolicy>) : {}
  } catch {
    cache = {}
  }
  return cache
}

function persist(): void {
  try {
    ensureDir(APP_DIR)
    fs.writeFileSync(POLICY_FILE, JSON.stringify(cache || {}, null, 2), 'utf8')
  } catch {
    /* 写入失败不影响检测流程 */
  }
}

/** 读取全部更新策略，key 为模组文件名归一化后的键 */
export function loadModUpdatePolicies(): Record<string, ModUpdatePolicy> {
  return load()
}

export function listModUpdatePolicies(): ModUpdatePolicy[] {
  return Object.values(load()).sort((a, b) => b.updatedAt - a.updatedAt)
}

export function setModUpdatePolicy(
  policy: Omit<ModUpdatePolicy, 'updatedAt'>,
): ModUpdatePolicy[] {
  const all = load()
  all[policy.key] = { ...policy, updatedAt: Date.now() }
  persist()
  return listModUpdatePolicies()
}

export function clearModUpdatePolicy(key: string): ModUpdatePolicy[] {
  const all = load()
  if (all[key]) {
    delete all[key]
    persist()
  }
  return listModUpdatePolicies()
}

export function clearAllModUpdatePolicies(): ModUpdatePolicy[] {
  cache = {}
  persist()
  return listModUpdatePolicies()
}
