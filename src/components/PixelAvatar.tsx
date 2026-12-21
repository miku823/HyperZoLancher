import { useMemo } from 'react'

const PALETTES = [
  ['#2b2018', '#5e4430', '#a87f52'],
  ['#22303f', '#3a5872', '#6d9bbb'],
  ['#33263d', '#523a63', '#9470ad'],
  ['#28351f', '#435c36', '#7da167'],
  ['#3a2424', '#653b3b', '#b07373'],
  ['#223636', '#38605f', '#6bb0ae'],
  ['#3b3320', '#655a33', '#b3a066'],
  ['#2f2130', '#5a3a52', '#a86c92'],
]

function hashStr(str: string): number {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function mulberry32(seed: number) {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Props {
  name: string
  size?: number
  radius?: number
}

/** 根据玩家名生成一个左右对称的像素头像 */
export function PixelAvatar({ name, size = 64, radius = 14 }: Props) {
  const rects = useMemo(() => {
    const palette = PALETTES[hashStr(name || 'steve') % PALETTES.length]
    const rand = mulberry32(hashStr(name || 'steve'))
    const out: Array<{ x: number; y: number; c: string; k: string }> = []
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 4; x++) {
        const r = rand()
        const color = r > 0.62 ? palette[2] : r > 0.32 ? palette[1] : palette[0]
        out.push({ x, y, c: color, k: `l${x}${y}` })
        out.push({ x: 7 - x, y, c: color, k: `r${x}${y}` })
      }
    }
    return out
  }, [name])

  return (
    <svg
      className="avatar"
      width={size}
      height={size}
      viewBox="0 0 8 8"
      style={{ borderRadius: radius }}
      shapeRendering="crispEdges"
    >
      <rect width="8" height="8" fill="#1a1a1a" />
      {rects.map((r) => (
        <rect key={r.k} x={r.x} y={r.y} width={1} height={1} fill={r.c} />
      ))}
    </svg>
  )
}
