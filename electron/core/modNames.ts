import wikiEntriesRaw from './WikiEntries.txt?raw'
import type { ResourceHit, ResourceSource } from '../../src/shared/types'

// 中文名数据源：MC 百科条目文本 WikiEntries.txt

interface WikiEntry {
  chineseName: string
  slugs: Partial<Record<ResourceSource, string>>
}

/** 内置的 MC 百科中文名数据库，按平台 slug 建立索引 */
const entries: WikiEntry[] = []
const nameMaps: Record<ResourceSource, Map<string, string>> = {
  modrinth: new Map(),
  curseforge: new Map(),
}

function capitalizeSlug(slug: string): string {
  return slug
    .replace(/-/g, ' ')
    .replace(/(^|\s)\S/g, (char) => char.toUpperCase())
}

function parseWikiEntries(raw: string) {
  const lines = raw.split(/\r?\n/)
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  lines.pop() // 最后一个非空行是浏览量编码，不参与中文名解析
  for (const line of lines) {
    if (!line.trim()) continue
    for (const entryData of line.split('¨')) {
      const parts = entryData.split('|')
      const slugData = parts[0]?.trim()
      if (!slugData) continue
      const slugs: WikiEntry['slugs'] = {}
      if (slugData.startsWith('@')) {
        slugs.modrinth = slugData.replace(/@/g, '')
      } else if (slugData.endsWith('@')) {
        const slug = slugData.slice(0, -1)
        slugs.curseforge = slug
        slugs.modrinth = slug
      } else if (slugData.includes('@')) {
        const [curseforge, modrinth] = slugData.split('@')
        if (curseforge) slugs.curseforge = curseforge
        if (modrinth) slugs.modrinth = modrinth
      } else {
        slugs.curseforge = slugData
      }

      let chineseName = parts.length >= 2 ? parts[parts.length - 1].trim() : ''
      if (chineseName.includes('*')) {
        const firstSlug = slugs.curseforge || slugs.modrinth || ''
        chineseName = chineseName.replace(/\*/g, ` (${capitalizeSlug(firstSlug)})`)
      }
      const entry = { chineseName, slugs }
      entries.push(entry)
      for (const source of ['modrinth', 'curseforge'] as ResourceSource[]) {
        const slug = slugs[source]
        if (slug && chineseName) nameMaps[source].set(slug.toLowerCase(), chineseName)
      }
    }
  }
}

parseWikiEntries(wikiEntriesRaw)

/** 为资源搜索结果附加 MC 百科中文名 */
export function withChineseModNames(hits: ResourceHit[], source: ResourceSource): ResourceHit[] {
  const map = nameMaps[source]
  return hits.map((hit) => {
    if (hit.projectType !== 'mod') return hit
    const chineseName = map.get(hit.slug.toLowerCase())
    return chineseName ? { ...hit, chineseName } : hit
  })
}

/** 按平台 slug 查询 MC 百科中文名，供详情页拼装中文简介使用 */
export function chineseNameFor(slug: string, source: ResourceSource): string {
  if (!slug) return ''
  return nameMaps[source].get(slug.toLowerCase()) || ''
}

/** 中文搜索思路：从 MC 百科中文名找到对应平台 slug，再转为英文搜索词 */
export function findEnglishModQuery(query: string, source: ResourceSource): string {
  const q = query.trim().toLowerCase()
  if (!q || !/[\u4e00-\u9fff]/.test(q)) return ''
  let best: { score: number; slug: string } | null = null
  for (const entry of entries) {
    const slug = entry.slugs[source]
    if (!slug || !entry.chineseName) continue
    const title = entry.chineseName.split(' (')[0].toLowerCase()
    const aliases = title.split('/').map((v) => v.trim()).filter(Boolean)
    let score = 0
    if (aliases.some((alias) => alias === q)) score = 10000
    else if (aliases.some((alias) => alias.includes(q))) score = 6000
    else if (entry.chineseName.toLowerCase().includes(q)) score = 4000
    if (score > (best?.score || 0)) best = { score, slug }
  }
  return best?.slug.replace(/[-/]/g, ' ') || ''
}
