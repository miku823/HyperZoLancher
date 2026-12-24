import fs from 'node:fs'
import path from 'node:path'
import { ensureDir, versionsDir } from './paths'
import { importModpack } from './modpack'
import { createInstanceBackup } from './instanceBackups'
import { log } from './log'
import type { DownloadProgress, ModpackUpgradeResult } from '../../src/shared/types'
import type { Source } from './download'

/**
 * 整合包版本升级：
 * 先在旧实例的旁边安装新整合包，再把旧实例中的世界、游戏设置与用户自行安装的模组
 * 合并过去，最后用新内容替换旧版本目录（版本名与版本设置保持不变）。
 * 升级前会自动生成完整实例备份，任何一步失败都不会留下半成品。
 */

export interface UpgradeModpackOptions {
  /** 新整合包文件 */
  filePath: string
  /** 游戏根目录（.minecraft） */
  rootDir: string
  /** 要升级的实例版本 ID */
  versionId: string
  /** 该实例实际使用的游戏目录 */
  instanceDir: string
  javaPath?: string
  source: Source
  onProgress: (p: DownloadProgress) => void
  signal?: AbortSignal
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

/** mods 目录中的模组文件名（含已禁用的 .jar.disabled） */
function listModFiles(dir: string): string[] {
  if (!isDirectory(dir)) return []
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.jar(\.disabled)?$/i.test(entry.name))
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

/** 递归复制：目标已存在的文件保留目标（新整合包内容优先） */
function copyMissing(srcDir: string, destDir: string, copied: { count: number }): void {
  if (!isDirectory(srcDir)) return
  ensureDir(destDir)
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const source = path.join(srcDir, entry.name)
    const target = path.join(destDir, entry.name)
    if (entry.isDirectory()) {
      copyMissing(source, target, copied)
      continue
    }
    if (fs.existsSync(target)) continue
    try {
      ensureDir(path.dirname(target))
      fs.copyFileSync(source, target)
      copied.count++
    } catch (err) {
      log('warn', `升级整合包时复制失败：${entry.name} (${(err as Error).message})`)
    }
  }
}

/** 覆盖复制：同名文件直接替换（用于世界存档等用户数据） */
function copyOverwrite(srcDir: string, destDir: string, copied: { count: number }): void {
  if (!isDirectory(srcDir)) return
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true })
  } catch {
    return
  }
  ensureDir(destDir)
  for (const entry of entries) {
    const source = path.join(srcDir, entry.name)
    const target = path.join(destDir, entry.name)
    if (entry.isDirectory()) {
      copyOverwrite(source, target, copied)
      continue
    }
    try {
      fs.copyFileSync(source, target)
      copied.count++
    } catch (err) {
      log('warn', `升级整合包时覆盖存档失败：${entry.name} (${(err as Error).message})`)
    }
  }
}

/** 版本目录改名后，把内部以旧 ID 命名的文件与 JSON 字段同步为新 ID */
function rebaseVersionId(dir: string, from: string, to: string): void {
  const versionJsonPath = path.join(dir, `${from}.json`)
  if (from !== to && fs.existsSync(versionJsonPath)) {
    const json = readJson(versionJsonPath)
    if (json) {
      json.id = to
      if (typeof json.jar === 'string' && json.jar.startsWith(`${from}.`)) {
        const nextJar = `${to}${json.jar.slice(from.length)}`
        try {
          fs.renameSync(path.join(dir, json.jar), path.join(dir, nextJar))
          json.jar = nextJar
        } catch {
          /* jar 不存在时只改字段 */
        }
      }
      try {
        fs.rmSync(versionJsonPath, { force: true })
      } catch {
        /* 忽略 */
      }
    }
    fs.writeFileSync(
      path.join(dir, `${to}.json`),
      JSON.stringify(json || { id: to }, null, 2),
      'utf-8',
    )
  }

  const sidecarPath = path.join(dir, '.loader.json')
  const sidecar = readJson(sidecarPath)
  const loaderJson = sidecar?.json
  if (sidecar && loaderJson && typeof loaderJson === 'object' && !Array.isArray(loaderJson)) {
    Object.assign(loaderJson, { id: to })
    try {
      fs.writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 2), 'utf-8')
    } catch {
      /* 忽略 */
    }
  }
}

function mergeManifest(dir: string, patch: Record<string, unknown>): void {
  const file = path.join(dir, 'modpack.json')
  const base = readJson(file) || {}
  fs.writeFileSync(file, JSON.stringify({ ...base, ...patch }, null, 2), 'utf-8')
}

/** 用新整合包升级指定实例 */
export async function upgradeModpack(opts: UpgradeModpackOptions): Promise<ModpackUpgradeResult> {
  const versionDir = path.join(versionsDir(opts.rootDir), opts.versionId)
  if (!isDirectory(versionDir)) return { ok: false, message: '要升级的实例不存在' }
  const manifest = readJson(path.join(versionDir, 'modpack.json'))
  if (!manifest) {
    return { ok: false, message: '该版本不是整合包实例，无法升级；请直接导入新整合包后再迁移存档。' }
  }

  // ---- 1. 升级前完整备份 ----
  let backupFile = ''
  try {
    opts.onProgress({ stage: 'modpack', message: '正在备份现有实例…', current: 0, total: 0 })
    backupFile = createInstanceBackup({
      rootDir: opts.rootDir,
      instanceDir: opts.instanceDir,
      versionId: opts.versionId,
    }).file
  } catch (err) {
    return { ok: false, message: `升级前备份失败，已中止：${(err as Error).message}` }
  }

  // ---- 2. 导入新整合包（生成新的临时版本） ----
  let imported
  try {
    imported = await importModpack({
      filePath: opts.filePath,
      gameDir: opts.rootDir,
      fallbackVersionId: opts.versionId,
      javaPath: opts.javaPath,
      source: opts.source,
      onProgress: opts.onProgress,
      signal: opts.signal,
    })
  } catch (err) {
    return { ok: false, message: `新整合包安装失败，原实例未改动：${(err as Error).message}`, backupFile }
  }
  if (!imported.ok || !imported.versionId) {
    // 导入失败时清理可能留下的半成品版本目录
    if (imported.versionId) {
      try {
        fs.rmSync(path.join(versionsDir(opts.rootDir), imported.versionId), {
          recursive: true,
          force: true,
        })
      } catch {
        /* 清理失败不影响原实例 */
      }
    }
    return { ok: false, message: imported.message, backupFile }
  }
  const newId = imported.versionId
  if (newId === opts.versionId) {
    return { ok: false, message: '新整合包与当前实例同名，已中止以避免覆盖', backupFile }
  }
  const newDir = path.join(versionsDir(opts.rootDir), newId)
  // 新整合包自带的模组清单：保留到升级后的实例，供下次升级继续区分用户模组
  const newPackManifest = readJson(path.join(newDir, 'modpack.json'))
  const newPackMods = Array.isArray(newPackManifest?.modFiles)
    ? (newPackManifest.modFiles as unknown[]).filter(
        (name): name is string => typeof name === 'string',
      )
    : []

  // ---- 3. 合并用户数据 ----
  const oldInstance = opts.instanceDir
  const copied = { count: 0 }

  // 用户自行安装的模组：旧实例中不属于旧整合包清单、且新整合包没有的文件
  const oldPackMods = new Set(
    (Array.isArray(manifest.modFiles) ? manifest.modFiles : [])
      .filter((name): name is string => typeof name === 'string')
      .map((name) => name.toLowerCase()),
  )
  const newMods = new Set(listModFiles(path.join(newDir, 'mods')).map((name) => name.toLowerCase()))
  const oldMods = listModFiles(path.join(oldInstance, 'mods'))
  const keptMods: string[] = []
  for (const name of oldMods) {
    const key = name.toLowerCase()
    if (newMods.has(key)) continue
    if (oldPackMods.has(key)) continue
    try {
      ensureDir(path.join(newDir, 'mods'))
      fs.copyFileSync(path.join(oldInstance, 'mods', name), path.join(newDir, 'mods', name))
      keptMods.push(name)
    } catch (err) {
      log('warn', `保留用户模组失败：${name} (${(err as Error).message})`)
    }
  }

  // 世界存档：以旧实例为准覆盖到新实例
  copyOverwrite(path.join(oldInstance, 'saves'), path.join(newDir, 'saves'), copied)
  // 游戏设置与服务器列表
  for (const file of ['options.txt', 'optionsof.txt', 'optionsshaders.txt', 'servers.dat']) {
    const source = path.join(oldInstance, file)
    if (!fs.existsSync(source)) continue
    try {
      fs.copyFileSync(source, path.join(newDir, file))
    } catch (err) {
      log('warn', `保留游戏设置失败：${file} (${(err as Error).message})`)
    }
  }
  // 用户自行添加的配置与资源包：新整合包自带的内容优先，只补新实例缺失的文件
  copyMissing(path.join(oldInstance, 'config'), path.join(newDir, 'config'), copied)
  copyMissing(path.join(oldInstance, 'resourcepacks'), path.join(newDir, 'resourcepacks'), copied)
  copyMissing(path.join(oldInstance, 'shaderpacks'), path.join(newDir, 'shaderpacks'), copied)

  // ---- 4. 替换旧实例目录 ----
  let previous = ''
  try {
    previous = `${newDir}-previous`
    fs.renameSync(versionDir, previous)
    try {
      fs.renameSync(newDir, versionDir)
    } catch (error) {
      fs.renameSync(previous, versionDir)
      previous = ''
      throw error
    }
    fs.rmSync(previous, { recursive: true, force: true })
    previous = ''
  } catch (err) {
    // 旧目录可能仍停留在临时位置，优先尝试还原
    if (previous && fs.existsSync(previous) && !fs.existsSync(versionDir)) {
      try {
        fs.renameSync(previous, versionDir)
      } catch {
        /* 还原失败时保留现场，用户可通过升级前备份恢复 */
      }
    }
    // 仅在原实例已就位时清理未使用的新目录，避免误删唯一数据
    if (fs.existsSync(versionDir) && fs.existsSync(newDir)) {
      try {
        fs.rmSync(newDir, { recursive: true, force: true })
      } catch {
        /* 清理失败不影响原实例 */
      }
    }
    return {
      ok: false,
      message: `新内容写入失败，已回滚到原实例：${(err as Error).message}`,
      backupFile,
    }
  }

  rebaseVersionId(versionDir, newId, opts.versionId)
  mergeManifest(versionDir, {
    name: imported.name || String(manifest.name || opts.versionId),
    upgradedAt: Date.now(),
    previousVersion: String(manifest.name || opts.versionId),
    mcVersion: imported.mcVersion,
    modFiles: newPackMods.length
      ? newPackMods.map((name) => name.toLowerCase())
      : listModFiles(path.join(versionDir, 'mods')).map((name) => name.toLowerCase()),
  })

  log(
    'info',
    `整合包升级完成：${opts.versionId} → ${imported.name || newId}，保留用户模组 ${keptMods.length} 个`,
  )

  return {
    ok: true,
    message: `已升级到「${imported.name || newId}」：保留 ${keptMods.length} 个自行安装的模组与世界存档${
      backupFile ? '，升级前备份已生成' : ''
    }`,
    versionId: opts.versionId,
    backupFile,
    keptMods: keptMods.length,
    packName: imported.name,
  }
}
