import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import AdmZip from 'adm-zip'
import { shell } from 'electron'
import { modsDir, resolveGameDir, ensureDir } from './paths'
import { downloadFile } from './download'
import { netFetch } from './http'
import { isCancelled } from './cancel'
import type {
  DownloadProgress,
  ModEnvOverview,
  ModFile,
  ModUpdate,
  ModUpdatePolicy,
} from '../../src/shared/types'
import { loadModUpdatePolicies } from './modUpdatePolicy'
import { cfCheckModUpdate, cfDownloadHeaders } from './curseforge'

interface ModMeta {
  name?: string
  version?: string
  loader?: string
  /** Mod ID，用于判断前置是否已安装 */
  id?: string
  /** 必需前置 ID 列表（仅 Fabric / Quilt 声明较可靠） */
  depends?: string[]
}

/** 让出事件循环，避免批量读取 Jar 时阻塞主进程导致界面无响应 */
const yieldTick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** 按文件大小与修改时间缓存解析结果，重复扫描时不再解压未变化的 Jar */
const metaCache = new Map<string, { size: number; mtimeMs: number; meta: ModMeta }>()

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

async function readMeta(jarPath: string, size: number, mtimeMs: number): Promise<ModMeta> {
  const cached = metaCache.get(jarPath)
  if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached.meta

  let meta: ModMeta = {}
  try {
    const zip = new AdmZip(await fs.promises.readFile(jarPath))
    const read = (entry: string) => {
      const e = zip.getEntry(entry)
      return e ? e.getData().toString('utf8') : null
    }

    const fabric = read('fabric.mod.json')
    if (fabric) {
      const j = JSON.parse(fabric)
      meta = {
        name: j.name || j.id,
        version: j.version,
        loader: 'fabric',
        id: j.id,
        depends: Object.keys(j.depends || {}),
      }
    } else {
      const quilt = read('quilt.mod.json')
      if (quilt) {
        const j = JSON.parse(quilt)
        meta = {
          name: j.quilt_loader?.metadata?.name,
          version: j.quilt_loader?.version,
          loader: 'quilt',
          id: j.quilt_loader?.id,
          depends: Object.keys(j.quilt_loader?.depends || {}),
        }
      } else {
        const toml = read('META-INF/mods.toml') || read('META-INF/neoforge.mods.toml')
        if (toml) {
          meta = {
            name: toml.match(/displayName\s*=\s*"([^"]+)"/)?.[1],
            version: toml.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1],
            loader: /neoforge/i.test(toml) ? 'neoforge' : 'forge',
            id: toml.match(/^\s*modId\s*=\s*"([^"]+)"/m)?.[1],
          }
        } else {
          const mcmod = read('mcmod.info')
          if (mcmod) {
            try {
              const arr = JSON.parse(mcmod.replace(/^\uFEFF/, ''))
              const first = Array.isArray(arr) ? arr[0] : arr.modList?.[0]
              if (first) {
                meta = {
                  name: first.name,
                  version: first.version,
                  loader: 'forge',
                  id: first.modid,
                }
              }
            } catch {
              /* 非标准格式忽略 */
            }
          }
        }
      }
    }
  } catch {
    /* 损坏的 jar 直接忽略元数据 */
  }
  metaCache.set(jarPath, { size, mtimeMs, meta })
  return meta
}

function prettyName(fileName: string): string {
  return fileName
    .replace(/\.jar(\.disabled)?$/i, '')
    .replace(/[-_](v?\d[\w.\-+]*)$/i, '')
    .replace(/[-_]/g, ' ')
}

export async function scanMods(
  gameDirInput?: string,
  versionId?: string,
  isolated = false,
): Promise<ModFile[]> {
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
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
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
      let size = 0
      let mtimeMs = 0
      try {
        const stat = await fs.promises.stat(full)
        size = stat.size
        mtimeMs = stat.mtimeMs
      } catch {
        /* ignore */
      }
      const meta = enabled && size > 0 ? await readMeta(full, size, mtimeMs) : {}
      result.push({
        fileName: e.name,
        path: full,
        size,
        enabled,
        displayName: meta.name || prettyName(e.name),
        key: modFileKey(e.name),
        loader: meta.loader,
        version: meta.version,
      })
      // 每个文件后让出事件循环，保持界面与其它请求的响应
      await yieldTick()
    }
  }
  result.sort((a, b) => a.displayName.localeCompare(b.displayName))
  return result
}

/** 读取单个 Mod 的元数据（含 Mod ID 与必需前置） */
export async function readModMeta(filePath: string): Promise<ModMeta> {
  try {
    const stat = await fs.promises.stat(filePath)
    return await readMeta(filePath, stat.size, stat.mtimeMs)
  } catch {
    return {}
  }
}

/** 加载器自身与 Fabric API 模块名，不参与「缺失前置」判断 */
const BUILTIN_DEPENDS = new Set([
  'minecraft',
  'java',
  'fabricloader',
  'fabric-loader',
  'fabric',
  'quilt_loader',
  'quilt',
  'forge',
  'neoforge',
])

function isBuiltinDepend(id: string): boolean {
  const key = id.toLowerCase()
  if (BUILTIN_DEPENDS.has(key)) return true
  // Fabric API 的子模块由 fabric-api 提供，避免误报
  if (key === 'fabric-api' || key === 'fabric-language-kotlin') return false
  return /^(fabric|quilt)-/.test(key)
}

/** Mod 环境总览：同名重复、未安装的必需前置（仅能可靠解析的加载器） */
export async function modsEnvironment(mods: ModFile[]): Promise<ModEnvOverview> {
  const groups = new Map<string, string[]>()
  const metas: Array<{ mod: ModFile; meta: ModMeta }> = []
  for (const mod of mods) {
    const key = modFileKey(mod.fileName)
    const group = groups.get(key) || []
    group.push(mod.fileName)
    groups.set(key, group)
    metas.push({ mod, meta: await readModMeta(mod.path) })
    await yieldTick()
  }
  // 禁用的文件不提供前置能力
  const provided = new Set<string>()
  for (const { mod, meta } of metas) {
    if (!mod.enabled || !meta.id) continue
    provided.add(meta.id.toLowerCase())
  }
  const missingDeps: Array<{ mod: string; requires: string[] }> = []
  for (const { mod, meta } of metas) {
    if (!mod.enabled || !meta.depends?.length) continue
    const requires = meta.depends.filter(
      (id) => id && !isBuiltinDepend(id) && !provided.has(id.toLowerCase()),
    )
    if (requires.length) missingDeps.push({ mod: mod.fileName, requires })
  }
  return {
    duplicates: [...groups.entries()]
      .filter(([, files]) => files.length > 1)
      .map(([, files]) => ({ name: files[0], files })),
    missingDeps,
  }
}

/** 安全模式：本次运行期间禁用的文件，游戏退出后自动恢复 */
let safeModeFiles: string[] = []

export function safeModeActive(): boolean {
  return safeModeFiles.length > 0
}

/** 禁用指定目录下所有启用的 Mod，返回禁用数量 */
export function enterSafeMode(modsDirPath: string): number {
  exitSafeMode()
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(modsDirPath, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/\.jar$/i.test(entry.name)) continue
    const source = path.join(modsDirPath, entry.name)
    const target = `${source}.disabled`
    try {
      fs.renameSync(source, target)
      safeModeFiles.push(target)
    } catch {
      /* 单个文件失败不影响其它 */
    }
  }
  return safeModeFiles.length
}

/** 恢复安全模式禁用的文件，返回恢复数量 */
export function exitSafeMode(): number {
  let count = 0
  for (const file of safeModeFiles) {
    try {
      const target = file.replace(/\.disabled$/i, '')
      if (fs.existsSync(file)) {
        fs.renameSync(file, target)
        count++
      }
    } catch {
      /* ignore */
    }
  }
  safeModeFiles = []
  return count
}

/** 把外部 .jar 复制到 mods 目录；replace 为真时删除同名模组的旧版本 */
export async function importModFile(
  sourcePath: string,
  modsDirPath: string,
  replace: boolean,
): Promise<{ ok: boolean; message: string; conflicts?: string[] }> {
  const name = path.basename(sourcePath)
  if (!/\.jar$/i.test(name)) return { ok: false, message: '只支持拖入 .jar 格式的模组文件' }
  const dir = ensureDir(modsDirPath)
  const conflicts = findSameModFiles(dir, name)
  if (conflicts.length && !replace) {
    return { ok: false, message: `检测到同名模组：${conflicts.join('、')}`, conflicts }
  }
  if (replace) {
    for (const file of conflicts) {
      try {
        fs.rmSync(path.join(dir, file), { force: true })
      } catch {
        /* ignore */
      }
    }
  }
  await fs.promises.copyFile(sourcePath, path.join(dir, name))
  return { ok: true, message: `已安装 ${name}` }
}

/** 生成可分享的 Mod 列表文本 */
export function modListText(mods: ModFile[], versionId: string): string {
  const lines = [
    `# HyperZoLauncher Mod 列表`,
    ``,
    `- 实例：${versionId || '未选择'}`,
    `- 数量：${mods.length}（启用 ${mods.filter((m) => m.enabled).length}）`,
    `- 导出时间：${new Date().toLocaleString('zh-CN')}`,
    ``,
    '| 状态 | 名称 | 版本 | 加载器 | 文件名 |',
    '| --- | --- | --- | --- | --- |',
  ]
  for (const mod of mods) {
    lines.push(
      `| ${mod.enabled ? '启用' : '禁用'} | ${mod.displayName} | ${mod.version || '-'} | ${mod.loader || '-'} | ${mod.fileName} |`,
    )
  }
  return lines.join('\r\n')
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

export async function deleteMod(filePath: string): Promise<boolean> {
  try {
    // 删除到系统回收站，误删后可以手动恢复
    await shell.trashItem(filePath)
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

/** 用流式计算 SHA1，避免一次性读入整个 Jar 阻塞主进程 */
async function fileSha1(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha1')
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve())
  })
  return hash.digest('hex')
}

/** 用文件 SHA1 在 Modrinth 反查所属项目，再筛选同一游戏版本 / 加载器下的最新文件 */
async function findModUpdate(mod: ModFile): Promise<ModUpdate | null> {
  const hash = await fileSha1(mod.path)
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
    source: 'modrinth',
  }
}

/** 批量检测模组更新（并发 4，单个失败不影响其它），返回 文件路径 → 更新信息 */
export async function checkModUpdates(mods: ModFile[]): Promise<Record<string, ModUpdate>> {
  const result: Record<string, ModUpdate> = {}
  const queue = mods.slice()
  const policies = loadModUpdatePolicies()
  let errors = 0

  const worker = async () => {
    for (;;) {
      const mod = queue.shift()
      if (!mod) return
      const policy = policies[modFileKey(mod.fileName)]
      // 已锁定更新的 Mod 不再参与检测
      if (policy?.mode === 'lock') continue
      try {
        // 先走 Modrinth；未收录的 Mod 再用 Jar 指纹到 CurseForge 反查
        let update: ModUpdate | null = null
        let failed = false
        try {
          update = await findModUpdate(mod)
        } catch {
          failed = true
        }
        if (!update) {
          try {
            update = await cfCheckModUpdate(mod.path)
            failed = false
          } catch {
            if (failed) errors++
          }
        }
        if (!update) continue
        // 已忽略该候选版本时跳过；出现更新的版本仍会提示
        if (policy?.mode === 'ignore' && policy.versionId === update.versionId) continue
        result[mod.path] = update
      } catch {
        errors++
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
  if (!mods.length) return result
  if (errors === mods.length && !Object.keys(result).length) {
    throw new Error('无法连接 Modrinth / CurseForge，请检查网络后重试')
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
      update.source === 'curseforge' ? cfDownloadHeaders() : undefined,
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
