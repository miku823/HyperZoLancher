import { useEffect } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** 同时打开的弹窗数量，全部关闭后才解除滚动锁定 */
let openCount = 0

function syncScrollLock() {
  const root = document.documentElement
  if (openCount > 0) root.classList.add('modal-open')
  else root.classList.remove('modal-open')
}

/**
 * 弹窗外壳：通过 Portal 渲染到 body，
 * 避免被页面滚动容器（.page）裁切，同时锁定底层滚动。
 */
export function Mask({
  onClose,
  style,
  className,
  children,
}: {
  onClose?: () => void
  style?: CSSProperties
  className?: string
  children: ReactNode
}) {
  useEffect(() => {
    openCount++
    syncScrollLock()
    return () => {
      openCount = Math.max(0, openCount - 1)
      syncScrollLock()
    }
  }, [])

  return createPortal(
    <div className={`mask${className ? ` ${className}` : ''}`} style={style} onClick={onClose}>
      {children}
    </div>,
    document.body,
  )
}
