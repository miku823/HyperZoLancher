import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import AdmZip from 'adm-zip'
import { modsDir, resolveGameDir, ensureDir } from './paths'
import { downloadFile } from './download'
import { netFetch } from './http'
import { isCancelled } from './cancel'
import type { DownloadProgress, ModFile, ModUpdate } from '../../src/shared/types'

interface ModMeta {
  name?: string
  version?: string
  loader?: string
}

/**
 * 去掉扩展名、括号说明与版本号，得到用于判断「同名模组」的键。
 * 例如 fabric-api-0.92.0+1.20.1.jar 与 fabric-api-0.91.0+1.20.1.jar 都得到 fabricapi。
 */
export function modFileKey(name: string): string {
  const base = name.toLowerCase().replace(/\.jar(\.disabled)?$/, '')
  const key = base
    .replace(/[[(][^\])]*[\])]/g, ' ')
    .split(/[-_\s]+/)
    .filter((token) => token && !/\d/.test(token))
    .join('')
  return key || base.replace(/[^a-z0-9]+/g, '')
}

/** 在 mods 目录中查找与待安装文件同名（通常版本不同）的模组文件 */
export function findSameModFiles(modsDirPath: string, incomingFile: string): string[] {
  const key = modFileKey(incomingFile)
  if (!key) return []
  try {
    return fs
      .readdirSync(modsDirPath, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.jar(\.disabled)?$/i.test(entry.name))
      .filter((entry) => entry.name.toLowerCase() !== incomingFile.toLowerCase())
      .filter((entry) => modFileKey(entry.name) === key)
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

function readMeta(jarPath: string): ModMeta {
  try {
    const zip = new AdmZip(jarPath)
    const read = (entry: string) => {
      const e = zip.getEntry(entry)
      return e ? e.getData().toString('utf8') : null
    }

    const fabric = read('fabric.mod.json')
    if (fabric) {
      const j = JSON.parse(fabric)
      return { name: j.name || j.id, version: j.version, loader: 'fabric' }
    }
    const quilt = read('quilt.mod.json')
    if (quilt) {
      const j = JSON.parse(quilt)
      return { name: j.quilt_loader?.metadata?.name, version: j.quilt_loader?.version, loader: 'quilt' }
    }
    const toml = read('META-INF/mods.toml') || read('META-INF/neoforge.mods.toml')
    if (toml) {
      const name = toml.match(/displayName\s*=\s*"([^"]+)"/)?.[1]
      const version = toml.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1]
      const loader = /neoforge/i.test(toml) ? 'neoforge' : 'forge'
      return { name, version, loader }
    }
    const mcmod = read('mcmod.info')
    if (mcmod) {
      try {
        const arr = JSON.parse(mcmod.replace(/^\uFEFF/, ''))
        const first = Array.isArray(arr) ? arr[0] : arr.modList?.[0]
        if (first) return { name: first.name, version: first.version, loader: 'forge' }
      } catch {
        /* 非标准格式忽略 */
      }
    }
  } catch {
    /* 损坏的 jar 直接忽略元数据 */
  }
  return {}
}

function prettyName(fileName: string): string {
  return fileName
    .replace(/\.jar(\.disabled)?$/i, '')
    .replace(/[-_](v?\d[\w.\-+]*)$/i, '')
    .replace(/[-_]/g, ' ')
}

export function scanMods(gameDirInput?: string, versionId?: string, isolated = false): ModFile[] {
  const gameDir = resolveGameDir(gameDirInput)
  const versionMods = versionId ? path.join(gameDir, 'versions', versionId, 'mods') : ''
  const dirs: string[] = []
  if (versionMods) dirs.push(versionMods)
  if (!isolated) dirs.push(modsDir(gameDir))

  const seen = new Set<string>()
  const result: ModFile[] = []

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.isFile()) continue
      if (!/\.jar(\.disabled)?$/i.test(e.name)) continue
      const full = path.join(dir, e.name)
      if (seen.has(full)) continue
      seen.add(full)
      const enabled = !e.name.toLowerCase().endsWith('.disabled')
      const meta = enabled ? readMeta(full) : {}
      let size = 0
      try {
        size = fs.statSync(full).size
      } catch {
        /* ignore */
      }
      result.push({
        fileName: e.name,
        path: full,
        size,
        enabled,
        displayName: meta.name || prettyName(e.name),
        loader: meta.loader,
        version: meta.version,
      })
    }
  }
  result.sort((a, b) => a.displayName.localeCompare(b.displayName))
  return result
}

export function toggleMod(gameDirInput: string | undefined, filePath: string, enable: boolean): boolean {
  if (!fs.existsSync(filePath)) return false
  const target = enable
    ? filePath.replace(/\.disabled$/i, '')
    : filePath.toLowerCase().endsWith('.disabled')
      ? filePath
      : `${filePath}.disabled`
  if (target === filePath) return true
  try {
    fs.renameSync(filePath, target)
    return true
  } catch {
    return false
  }
}

export function deleteMod(filePath: string): boolean {
  try {
    fs.rmSync(filePath, { force: true })
    return true
  } catch {
    return false
  }
}

const MODRINTH_API = 'https://api.modrinth.com/v2'
const MODRINTH_UA = 'HyperZoLauncher/1.0.2 (Minecraft Launcher; mod update checker)'

interface RawUpdateVersion {
  id: string
  project_id: string
  version_number: string
  version_type: string
  game_versions: string[]
  loaders: string[]
  date_published: string
  files: Array<{ url: string; filename: string; primary: boolean }>
}

/** 请求 Modrinth，404 视为未收录返回 null */
async function modrinth<T>(url: string): Promise<T | null> {
  const res = await netFetch(url, {
    headers: { 'User-Agent': MODRINTH_UA, Accept: 'application/json' },
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Modrinth 请求失败：HTTP ${res.status}`)
  return (await res.json()) as T
}

function fileSha1(filePath: string): string {
  return crypto.createHash('sha1').update(fs.readFileSync(filePath)).digest('hex')
}

/** 用文件 SHA1 在 Modrinth 反查所属项目，再筛选同一游戏版本 / 加载器下的最新文件 */
async function findModUpdate(mod: ModFile): Promise<ModUpdate | null> {
  const hash = fileSha1(mod.path)
  const matched = await modrinth<RawUpdateVersion>(
    `${MODRINTH_API}/version_file/${hash}?algorithm=sha1`,
  )
  if (!matched) return null
  const all = await modrinth<RawUpdateVersion[]>(
    `${MODRINTH_API}/project/${encodeURIComponent(matched.project_id)}/version`,
  )
  if (!all || !all.length) return null
  const newer = all.filter(
    (v) =>
      v.id !== matched.id &&
      Date.parse(v.date_published) > Date.parse(matched.date_published) &&
      v.game_versions.some((g) => matched.game_versions.includes(g)) &&
      (!matched.loaders.length || v.loaders.some((l) => matched.loaders.includes(l))),
  )
  // 当前装的是正式版时只提示正式版更新，避免把测试版推给用户
  const pool = matched.version_type === 'release' ? newer.filter((v) => v.version_type === 'release') : newer
  if (!pool.length) return null
  pool.sort((a, b) => Date.parse(b.date_published) - Date.parse(a.date_published))
  const latest = pool[0]
  const file = latest.files.find((f) => f.primary) || latest.files[0]
  if (!file) return null
  return {
    projectId: matched.project_id,
    versionId: latest.id,
    versionNumber: latest.version_number,
    currentVersionNumber: matched.version_number,
    gameVersions: latest.game_versions || [],
    loaders: latest.loaders || [],
    fileName: file.filename,
    url: file.url,
  }
}

/** 批量检测模组更新（并发 4，单个失败不影响其它），返回 文件路径 → 更新信息 */
export async function checkModUpdates(mods: ModFile[]): Promise<Record<string, ModUpdate>> {
  const result: Record<string, ModUpdate> = {}
  const queue = mods.slice()
  let errors = 0

  const worker = async () => {
    for (;;) {
      const mod = queue.shift()
      if (!mod) return
      try {
        const update = await findModUpdate(mod)
        if (update) result[mod.path] = update
      } catch {
        errors++
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
  if (!mods.length) return result
  if (errors === mods.length && !Object.keys(result).length) {
    throw new Error('无法连接 Modrinth，请检查网络后重试')
  }
  return result
}

/** 下载新版本替换旧文件，保留原有的启用 / 禁用状态 */
export async function updateMod(
  filePath: string,
  update: ModUpdate,
  onProgress?: (p: DownloadProgress) => void,
  signal?: AbortSignal,
): Promise<'ok' | 'failed' | 'cancelled'> {
  const dir = path.dirname(filePath)
  const disabled = /\.disabled$/i.test(filePath)
  const safeName = update.fileName.replace(/[\\/:*?"<>|]/g, '_')
  const target = path.join(dir, disabled ? `${safeName}.disabled` : safeName)
  const tmp = `${target}.downloading`
  try {
    onProgress?.({
      stage: 'resource',
      message: `正在更新 ${safeName}…`,
      current: 0,
      total: 1,
      file: safeName,
    })
    await downloadFile(
      update.url,
      tmp,
      3,
      300000,
      undefined,
      (done, total, speed) => {
        onProgress?.({
          stage: 'resource',
          message: `正在更新 ${safeName}…`,
          current: total > 0 ? done : 0,
          total: total > 0 ? total : 1,
          file: safeName,
          speed,
          bytesDone: done,
          bytesTotal: total,
        })
      },
      signal,
    )
    // 文件名变化时删除旧文件，同名时直接覆盖
    if (path.resolve(target) !== path.resolve(filePath)) fs.rmSync(filePath, { force: true })
    fs.renameSync(tmp, target)
    onProgress?.({
      stage: 'finish',
      message: `已更新 ${safeName}`,
      current: 1,
      total: 1,
      file: safeName,
    })
    return 'ok'
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* 临时文件清理失败可忽略 */
    }
    if (isCancelled(err)) {
      onProgress?.({
        stage: 'cancelled',
        message: `已取消更新 ${safeName}`,
        current: 1,
        total: 1,
        file: safeName,
      })
      return 'cancelled'
    }
    onProgress?.({
      stage: 'error',
      message: `更新 ${safeName} 失败`,
      current: 1,
      total: 1,
      file: safeName,
    })
    return 'failed'
  }
}

export function ensureModsDir(gameDirInput?: string, versionId?: string, isolated = false): string {
  const gameDir = resolveGameDir(gameDirInput)
  if (isolated && versionId) return ensureDir(path.join(gameDir, 'versions', versionId, 'mods'))
  return ensureDir(modsDir(gameDir))
}
