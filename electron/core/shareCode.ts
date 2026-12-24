import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { APP_DIR, ensureDir, resolveGameDir, versionsDir } from './paths'
import { loadConfig } from './config'
import { log } from './log'
import type { SharedListPayload, SharedListRecord, SharedModEntry } from '../../src/shared/types'

/**
 * 分享码：把实例或 Mod 清单压缩成一段短文本，便于直接发给他人。
 * 格式为 HZL1: + Base64URL(deflateRaw(JSON))，只包含清单，不包含存档与账号信息。
 */

const PREFIX = 'HZL1:'
const MAX_CODE_LENGTH = 2 * 1024 * 1024

function sharedDir(): string {
  return ensureDir(path.join(APP_DIR, 'shared-lists'))
}

function readModsDir(dir: string): SharedModEntry[] {
  const entries: SharedModEntry[] = []
  let files: string[] = []
  try {
    files = fs.readdirSync(dir)
  } catch {
    return entries
  }
  for (const file of files) {
    const lower = file.toLowerCase()
    if (!lower.endsWith('.jar') && !lower.endsWith('.jar.disabled')) continue
    const disabled = lower.endsWith('.disabled')
    const name = disabled ? file.slice(0, -'.disabled'.length) : file
    entries.push(disabled ? { file: name, disabled: true } : { file: name })
  }
  return entries
}

/** 收集实例模组清单：实例目录优先，没有时回退到全局 mods */
function collectMods(gameDir: string, versionId: string): SharedModEntry[] {
  const seen = new Set<string>()
  const result: SharedModEntry[] = []
  const push = (entries: SharedModEntry[]) => {
    for (const entry of entries) {
      const key = entry.file.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      result.push(entry)
    }
  }
  push(readModsDir(path.join(versionsDir(gameDir), versionId, 'mods')))
  if (!result.length) push(readModsDir(path.join(gameDir, 'mods')))
  return result.sort((a, b) => a.file.localeCompare(b.file))
}

/** 生成分享码 */
export function generateShareCode(args: {
  versionId: string
  kind: 'instance' | 'mods'
  mcVersion?: string
  loader?: string
}): { ok: boolean; message: string; code?: string } {
  const versionId = String(args.versionId || '').trim()
  if (!versionId) return { ok: false, message: '请先选择一个实例' }
  const config = loadConfig()
  const mods = collectMods(resolveGameDir(config.gameDir), versionId)
  if (!mods.length) return { ok: false, message: '该实例下没有可分享的模组文件' }
  const payload: SharedListPayload = {
    kind: args.kind === 'mods' ? 'mods' : 'instance',
    versionId,
    mcVersion: String(args.mcVersion || ''),
    loader: String(args.loader || ''),
    mods,
    createdAt: Date.now(),
  }
  const compressed = zlib.deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 })
  return {
    ok: true,
    message: `已生成分享码（${mods.length} 个模组），可直接粘贴给他人`,
    code: `${PREFIX}${compressed.toString('base64url')}`,
  }
}

/** 解析分享码，校验结构与长度 */
export function decodeShareCode(codeInput: string): {
  ok: boolean
  message: string
  payload?: SharedListPayload
} {
  const code = String(codeInput || '').trim()
  if (!code) return { ok: false, message: '请粘贴分享码' }
  if (code.length > MAX_CODE_LENGTH) return { ok: false, message: '分享码过长，已拒绝解析' }
  if (!code.startsWith(PREFIX)) return { ok: false, message: '分享码格式不正确（应以 HZL1: 开头）' }
  try {
    const raw = zlib.inflateRawSync(Buffer.from(code.slice(PREFIX.length), 'base64url'))
    const data = JSON.parse(raw.toString('utf8')) as SharedListPayload
    if (!data || (data.kind !== 'instance' && data.kind !== 'mods') || !Array.isArray(data.mods)) {
      return { ok: false, message: '分享码内容不完整' }
    }
    const mods = data.mods
      .filter((item) => item && typeof item.file === 'string' && item.file.trim())
      .map((item) => ({ file: item.file.trim(), disabled: !!item.disabled }))
    if (!mods.length) return { ok: false, message: '分享码中没有模组条目' }
    return {
      ok: true,
      message: '分享码解析成功',
      payload: {
        kind: data.kind,
        versionId: String(data.versionId || ''),
        mcVersion: String(data.mcVersion || ''),
        loader: String(data.loader || ''),
        mods,
        createdAt: Number(data.createdAt) || Date.now(),
        note: typeof data.note === 'string' ? data.note : undefined,
      },
    }
  } catch {
    return { ok: false, message: '分享码已损坏，或不是本启动器生成的' }
  }
}

/** 导入为只读清单，保存到启动器数据目录 */
export function importShareCode(code: string): {
  ok: boolean
  message: string
  list?: SharedListRecord
} {
  const parsed = decodeShareCode(code)
  if (!parsed.ok || !parsed.payload) return { ok: false, message: parsed.message }
  const payload = parsed.payload
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const file = path.join(sharedDir(), `${id}.json`)
  try {
    fs.writeFileSync(file, JSON.stringify({ ...payload, id }, null, 2), 'utf8')
  } catch (err) {
    return { ok: false, message: `保存清单失败：${(err as Error).message}` }
  }
  log('info', `已导入只读清单：${payload.versionId}（${payload.mods.length} 个模组）`)
  return { ok: true, message: '已导入为只读清单', list: { ...payload, id, file } }
}

/** 列出已导入的只读清单，按导入时间倒序 */
export function listSharedLists(): SharedListRecord[] {
  const dir = sharedDir()
  let names: string[] = []
  try {
    names = fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.json'))
  } catch {
    return []
  }
  const result: SharedListRecord[] = []
  for (const name of names) {
    const file = path.join(dir, name)
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as SharedListRecord
      if (!raw || !Array.isArray(raw.mods)) continue
      result.push({
        kind: raw.kind === 'mods' ? 'mods' : 'instance',
        versionId: String(raw.versionId || ''),
        mcVersion: String(raw.mcVersion || ''),
        loader: String(raw.loader || ''),
        mods: raw.mods.filter((item) => item && typeof item.file === 'string'),
        createdAt: Number(raw.createdAt) || 0,
        note: raw.note,
        id: raw.id || name.replace(/\.json$/i, ''),
        file,
      })
    } catch {
      /* 跳过损坏的清单文件 */
    }
  }
  return result.sort((a, b) => b.createdAt - a.createdAt)
}

export function removeSharedList(id: string): boolean {
  const target = listSharedLists().find((item) => item.id === id)
  if (!target) return false
  try {
    fs.rmSync(target.file, { force: true })
    return true
  } catch {
    return false
  }
}
