import fs from 'node:fs'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { modsDir, resolveGameDir, ensureDir } from './paths'
import type { ModFile } from '../../src/shared/types'

interface ModMeta {
  name?: string
  version?: string
  loader?: string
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

export function ensureModsDir(gameDirInput?: string, versionId?: string, isolated = false): string {
  const gameDir = resolveGameDir(gameDirInput)
  if (isolated && versionId) return ensureDir(path.join(gameDir, 'versions', versionId, 'mods'))
  return ensureDir(modsDir(gameDir))
}
