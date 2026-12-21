import type { DownloadProgress, LoaderType, VersionType } from '../shared/types'

export const TYPE_LABEL: Record<VersionType, string> = {
  release: '正式版',
  snapshot: '快照',
  old_beta: '远古 Beta',
  old_alpha: '远古 Alpha',
  custom: '自定义',
}

export const LOADER_LABEL: Record<LoaderType, string> = {
  vanilla: '原版',
  forge: 'Forge',
  neoforge: 'NeoForge',
  fabric: 'Fabric',
  quilt: 'Quilt',
  optifine: 'OptiFine',
  unknown: '未知',
}

export const LOADER_SHORT: Record<LoaderType, string> = {
  vanilla: 'MC',
  forge: 'FG',
  neoforge: 'NF',
  fabric: 'FB',
  quilt: 'QT',
  optifine: 'OF',
  unknown: '?',
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = bytes
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

export function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '未知'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 下载进度百分比：优先按字节数计算 */
export function downloadPercent(p: DownloadProgress): number {
  if (p.bytesTotal && p.bytesTotal > 0) {
    return Math.min(100, Math.round(((p.bytesDone || 0) / p.bytesTotal) * 100))
  }
  if (p.total > 0) return Math.min(100, Math.round((p.current / p.total) * 100))
  return 0
}

/** 下载进度的可读明细（字节数或文件数） */
export function downloadDetail(p: DownloadProgress): string {
  if (p.bytesTotal && p.bytesTotal > 0) {
    return `${formatBytes(p.bytesDone || 0)} / ${formatBytes(p.bytesTotal)}`
  }
  if (p.total > 0) return `${p.current} / ${p.total}`
  return ''
}

export function formatTime(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
    d.getSeconds(),
  ).padStart(2, '0')}`
}
