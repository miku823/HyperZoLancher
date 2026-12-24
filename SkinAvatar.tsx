import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore'
import { PixelAvatar } from './PixelAvatar'

interface AvatarProps {
  accountId?: string
  name: string
  size?: number
  radius?: number
}

/** 账号头像：优先显示皮肤头部正面，离线本地图片作为头像显示 */
export function AccountAvatar({ accountId, name, size = 64, radius = 14 }: AvatarProps) {
  const skin = useStore((s) => (accountId ? s.skins[accountId] : undefined))
  const loadSkin = useStore((s) => s.loadSkin)

  useEffect(() => {
    if (accountId && !skin) void loadSkin(accountId)
  }, [accountId, skin, loadSkin])

  if (accountId && skin?.dataUrl) {
    if (skin.source === 'local') {
      return <LocalAvatar dataUrl={skin.dataUrl} name={name} size={size} radius={radius} />
    }
    return (
      <SkinHead
        dataUrl={skin.dataUrl}
        size={size}
        radius={radius}
        texW={skin.texWidth}
        texH={skin.texHeight}
      />
    )
  }
  return <PixelAvatar name={name} size={size} radius={radius} />
}

/** 本地头像：如果图片本身是皮肤贴图（64×64 / 64×32 / 128×128），裁出头部正面 */
function LocalAvatar({
  dataUrl,
  name,
  size,
  radius,
}: {
  dataUrl: string
  name: string
  size: number
  radius: number
}) {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)

  useEffect(() => {
    let alive = true
    const img = new Image()
    img.onload = () => {
      if (alive) setDims({ w: img.naturalWidth, h: img.naturalHeight })
    }
    img.src = dataUrl
    return () => {
      alive = false
    }
  }, [dataUrl])

  const isSkin =
    !!dims &&
    ((dims.w === 64 && (dims.h === 64 || dims.h === 32)) ||
      (dims.w === 128 && dims.h === 128))

  if (isSkin) {
    return <SkinHead dataUrl={dataUrl} size={size} radius={radius} texW={dims!.w} texH={dims!.h} />
  }

  return (
    <img
      className="avatar"
      src={dataUrl}
      alt={name}
      width={size}
      height={size}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        objectFit: 'cover',
        flex: `0 0 ${size}px`,
      }}
    />
  )
}

/** 从皮肤贴图中裁出头部正面（含帽子层） */
export function SkinHead({
  dataUrl,
  size = 64,
  radius = 14,
  texW = 64,
  texH = 64,
}: {
  dataUrl: string
  size?: number
  radius?: number
  texW?: number
  texH?: number
}) {
  const factor = (texW || 64) / 64
  const scale = size / (8 * factor) // 每个贴图像素对应的屏幕像素

  const bubble = (tx: number, ty: number) => ({
    position: 'absolute' as const,
    inset: 0,
    backgroundImage: `url(${dataUrl})`,
    backgroundSize: `${texW * scale}px ${texH * scale}px`,
    backgroundPosition: `-${tx * factor * scale}px -${ty * factor * scale}px`,
    backgroundRepeat: 'no-repeat',
    imageRendering: 'pixelated' as const,
  })

  return (
    <div
      className="avatar"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        overflow: 'hidden',
        position: 'relative',
        background: '#1a1a1a',
        flex: `0 0 ${size}px`,
      }}
    >
      <div style={bubble(8, 8)} />
      <div style={bubble(40, 8)} />
    </div>
  )
}
