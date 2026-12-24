import fs from 'node:fs'
import { fetchResourceProject, fetchResourceVersion, fetchResourceVersions } from './modrinth'
import { cfProject, cfVersion, cfVersions } from './curseforge'
import { modFileKey } from './mods'
import type {
  ModDependency,
  ResourceDependencyRef,
  ResourceSource,
  ResourceVersion,
} from '../../src/shared/types'

const MAX_DEPENDENCIES = 32
const MAX_DEPTH = 6

interface ProjectInfo {
  id: string
  title: string
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function existingFileNames(modsDir: string): Set<string> {
  try {
    return new Set(
      fs
        .readdirSync(modsDir, { withFileTypes: true })
        // 禁用的副本不会被游戏加载，不能算作前置已满足
        .filter((entry) => entry.isFile() && /\.jar$/i.test(entry.name))
        .map((entry) => entry.name.toLowerCase()),
    )
  } catch {
    return new Set()
  }
}

/** 精确同名，或 mods 里已有同名模组的其他版本，都视为前置已满足 */
function isInstalled(version: ResourceVersion, files: Set<string>): boolean {
  const file = version.files.find((f) => f.primary) || version.files[0]
  if (!file) return false
  const name = file.filename.toLowerCase()
  if (files.has(name)) return true
  const key = modFileKey(file.filename)
  if (!key) return false
  for (const existing of files) {
    if (modFileKey(existing) === key) return true
  }
  return false
}

/** 递归解析 Mod 的必需前置，并选择适配目标游戏版本与加载器的文件 */
export async function resolveModDependencies(args: {
  projectId: string
  versionId?: string
  source?: 'modrinth' | 'curseforge'
  gameVersion: string
  loader: string
  modsDir: string
}): Promise<ModDependency[]> {
  const source: ResourceSource = args.source || 'modrinth'
  const filter = { gameVersion: args.gameVersion, loader: args.loader }
  const getProject = (projectId: string): Promise<ProjectInfo> =>
    source === 'curseforge' ? cfProject(projectId) : fetchResourceProject(projectId)
  const getVersions = (projectId: string): Promise<ResourceVersion[]> =>
    source === 'curseforge' ? cfVersions(projectId, filter) : fetchResourceVersions(projectId, filter)
  const getVersion = async (
    projectId: string,
    versionId: string,
  ): Promise<{ projectId: string; version: ResourceVersion }> => {
    if (source === 'curseforge') return { projectId, version: await cfVersion(projectId, versionId) }
    return fetchResourceVersion(versionId)
  }

  const rootIds = new Set([args.projectId])
  let rootVersion: ResourceVersion | undefined
  if (args.versionId) {
    const root = await getVersion(args.projectId, args.versionId)
    rootVersion = root.version
    if (root.projectId) rootIds.add(root.projectId)
  } else {
    rootVersion = (await getVersions(args.projectId))[0]
  }
  if (!rootVersion) throw new Error('没有找到适配当前游戏版本和加载器的 Mod 版本')

  const result: ModDependency[] = []
  const visited = new Set(rootIds)
  const existingFiles = existingFileNames(args.modsDir)

  const failedDependency = (projectId: string, err: unknown): ModDependency => ({
    projectId,
    source,
    title: projectId,
    required: true,
    version: null,
    installed: false,
    error: errorMessage(err),
  })

  const visit = async (ref: ResourceDependencyRef, depth: number): Promise<void> => {
    if (result.length >= MAX_DEPENDENCIES) return
    let projectId = ref.projectId
    if (!projectId && ref.versionId && source === 'modrinth') {
      try {
        projectId = (await fetchResourceVersion(ref.versionId)).projectId
      } catch (err) {
        result.push(failedDependency(ref.versionId, err))
        return
      }
    }
    if (!projectId) {
      if (ref.versionId) {
        result.push(failedDependency(ref.versionId, new Error('依赖信息缺少项目 ID')))
      }
      return
    }
    if (rootIds.has(projectId) || visited.has(projectId)) return
    visited.add(projectId)

    const item: ModDependency = {
      projectId,
      source,
      title: projectId,
      required: true,
      version: null,
      installed: false,
    }
    try {
      const project = await getProject(projectId)
      item.title = project.title
      if (project.id && project.id !== projectId) {
        if (rootIds.has(project.id) || visited.has(project.id)) return
        visited.add(project.id)
      }

      const versions = await getVersions(projectId)
      const version = (ref.versionId ? versions.find((v) => v.id === ref.versionId) : undefined) || versions[0]
      if (!version) throw new Error('没有找到适配当前游戏版本和加载器的版本')
      item.version = version
      item.installed = isInstalled(version, existingFiles)
      // mods 文件夹里已有的前置不再列出，但它自己的前置仍需继续检查
      if (!item.installed) result.push(item)
      if (depth < MAX_DEPTH) await walk(version, depth + 1)
    } catch (err) {
      item.version = null
      item.installed = false
      item.error = errorMessage(err)
      result.push(item)
    }
  }

  const walk = async (version: ResourceVersion, depth: number): Promise<void> => {
    for (const ref of version.dependencies || []) {
      if (result.length >= MAX_DEPENDENCIES) return
      if (ref.type === 'required') await visit(ref, depth)
    }
  }

  await walk(rootVersion, 1)
  return result
}
