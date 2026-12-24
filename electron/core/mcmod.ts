import { httpFetch } from './http'
import { log } from './log'

/**
 * MC 百科（mcmod.cn）中文简介抓取。
 * 平台接口只有英文简介，这里按名称检索条目并提取「概述」正文与截图。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const SEARCH_URL = 'https://search.mcmod.cn/s'
const CLASS_URL = 'https://www.mcmod.cn/class'

export interface McmodIntro {
  body: string
  gallery: Array<{ url: string; title?: string }>
  url: string
}

interface CacheItem {
  at: number
  value: McmodIntro | null
}

const cache = new Map<string, CacheItem>()
const CACHE_TTL = 6 * 60 * 60 * 1000
/** 两次请求的最小间隔，避免给百科站点造成压力 */
const MIN_INTERVAL = 1200
let lastRequestAt = 0

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function throttle() {
  const wait = MIN_INTERVAL - (Date.now() - lastRequestAt)
  if (wait > 0) await sleep(wait)
  lastRequestAt = Date.now()
}

async function getHtml(url: string): Promise<string> {
  await throttle()
  const res = await httpFetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) throw new Error(`MC 百科请求失败：HTTP ${res.status}`)
  return await res.text()
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCharCode(Number(code)))
}

/** 把百科正文 HTML 转成纯文本，保留段落与列表结构 */
function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<img[^>]*>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• ')
      .replace(/<\/(p|div|li|h[1-6]|tr|table)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\u00a0/g, ' ')
    .trim()
}

/** 从正文块中收集截图地址（百科用 data-src 懒加载） */
function collectImages(block: string): Array<{ url: string; title?: string }> {
  const urls = new Set<string>()
  for (const m of block.matchAll(/<img[^>]+>/gi)) {
    const tag = m[0]
    const src = tag.match(/data-src="([^"]+)"/i)?.[1] || tag.match(/src="(https?:[^"]+)"/i)?.[1]
    if (!src || !/^https?:/i.test(src)) continue
    if (/loading-colourful|loadfail|\.gif$/i.test(src)) continue
    urls.add(src)
  }
  return [...urls].slice(0, 6).map((url) => ({ url }))
}

/** 取得「概述」页签的 HTML 片段：正文所在的 li 到下一个页签之前 */
function introBlock(html: string): string {
  const start = html.search(/<li[^>]*class="[^"]*\btext-area\b[^"]*\bcommon-text\b[^"]*"/i)
  if (start < 0) return ''
  const rest = html.slice(start)
  const next = rest.search(/<li[^>]*data-id="2"/i)
  return next > 0 ? rest.slice(0, next) : rest.slice(0, 60000)
}

/** 提取「概述」正文 */
function extractIntro(block: string): string {
  if (!block) return ''
  const text = htmlToText(block)
    // 去掉图标字体残留的私有区字符、开头的列表符号与「概述」小标题
    .replace(/[\ue000-\uf8ff]/g, '')
    .replace(/^[•\s]+/u, '')
    .replace(/^概述\s*/u, '')
    .trim()
  return text.length > 1500 ? `${text.slice(0, 1500)}…` : text
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[\s\-_·:：()（）[\]【】]/g, '')
}

/** 在条目页里确认标题确实对应目标资源，避免匹配错 Mod */
function matches(html: string, keywords: string[]): boolean {
  const title = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || ''
  const plain = normalize(decodeEntities(title))
  return keywords.some((k) => {
    const key = normalize(k)
    return key.length >= 2 && plain.includes(key)
  })
}

/**
 * 按资源名称查询 MC 百科中文简介。
 * 先按中文名检索，失败再用英文标题；找不到条目时返回 null，不影响详情页其它内容。
 */
export async function mcmodIntro(opts: {
  title: string
  chineseName?: string
}): Promise<McmodIntro | null> {
  const englishTitle = (opts.title || '').trim()
  const chineseTitle = (opts.chineseName || '').split(' (')[0].trim()
  const keywords = [chineseTitle, englishTitle].filter(Boolean)
  if (!keywords.length) return null

  const cacheKey = normalize(keywords.join('|'))
  const cached = cache.get(cacheKey)
  if (cached && Date.now() - cached.at < CACHE_TTL) return cached.value

  let result: McmodIntro | null = null
  try {
    // 依次尝试中文名与英文名检索，取第一个标题匹配的条目
    for (const keyword of keywords) {
      const id = await searchClassId(keyword)
      if (!id) continue
      const url = `${CLASS_URL}/${id}.html`
      const html = await getHtml(url)
      if (!matches(html, keywords)) continue
      const block = introBlock(html)
      const body = extractIntro(block)
      if (!body) continue
      result = { body, gallery: collectImages(block), url }
      break
    }
  } catch (err) {
    log('warn', `获取 MC 百科简介失败：${(err as Error).message}`)
  }

  cache.set(cacheKey, { at: Date.now(), value: result })
  return result
}

/** 关键词搜索条目 ID，取结果中第一个模组条目 */
async function searchClassId(keyword: string): Promise<string | null> {
  const url = `${SEARCH_URL}?key=${encodeURIComponent(keyword)}&site=0&filter=0`
  const html = await getHtml(url)
  // 只在搜索结果列表内查找，避免匹配到侧栏推荐条目
  const start = html.indexOf('search-result-list')
  const scope = start >= 0 ? html.slice(start) : html
  const match = scope.match(/href="https?:\/\/www\.mcmod\.cn\/class\/(\d+)\.html"/)
  return match?.[1] || null
}
