import type { ReactElement, SVGProps } from 'react'

const P: Record<string, ReactElement> = {
  home: (
    <>
      <path d="M3 10.2 12 3l9 7.2" />
      <path d="M5.2 9.4V19a2 2 0 0 0 2 2h3.3v-5.4h3v5.4h3.3a2 2 0 0 0 2-2V9.4" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3 3 8l9 5 9-5-9-5Z" />
      <path d="m3 12.5 9 5 9-5" />
      <path d="m3 17 9 5 9-5" />
    </>
  ),
  puzzle: (
    <path d="M9.5 4.2a1.8 1.8 0 1 1 3.6 0v.9h2.6a1.2 1.2 0 0 1 1.2 1.2v2.6h.9a1.8 1.8 0 1 1 0 3.6h-.9v2.6a1.2 1.2 0 0 1-1.2 1.2h-2.6v.9a1.8 1.8 0 1 1-3.6 0v-.9H6.9a1.2 1.2 0 0 1-1.2-1.2v-2.6h-.9a1.8 1.8 0 1 1 0-3.6h.9V6.3a1.2 1.2 0 0 1 1.2-1.2h2.6v-.9Z" />
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6h.09A1.65 1.65 0 0 0 10.6 3.09V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </>
  ),
  download: (
    <>
      <path d="M12 3v12" />
      <path d="m7 10.5 5 5 5-5" />
      <path d="M4 20h16" />
    </>
  ),
  trash: (
    <>
      <path d="M4 6h16" />
      <path d="M9.5 6V4.2h5V6" />
      <path d="M6.2 6 7 20.2h10L17.8 6" />
      <path d="M10 10v6M14 10v6" />
    </>
  ),
  folder: (
    <path d="M3 7.2a2 2 0 0 1 2-2h3.9l2 2.2H19a2 2 0 0 1 2 2v8.4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7.2Z" />
  ),
  play: <path d="M7.5 4.8 19 12 7.5 19.2V4.8Z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: (
    <>
      <path d="M20.5 12a8.5 8.5 0 0 1-14.6 5.9L3.5 15.5" />
      <path d="M3.5 12a8.5 8.5 0 0 1 14.6-5.9l2.4 2.4" />
      <path d="M20.5 4v5h-5M3.5 20v-5h5" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.6-3.6" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 6.5" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  minus: <path d="M5 12h14" />,
  square: <path d="M5.5 5.5h13v13h-13z" />,
  restore: (
    <>
      <path d="M8.5 8.5h10v10h-10z" />
      <path d="M5.5 15V5.5H15" />
    </>
  ),
  chevronDown: <path d="m6 9.5 6 6 6-6" />,
  chevronRight: <path d="m9.5 6 6 6-6 6" />,
  chip: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
      <path d="M9.5 3v2M14.5 3v2M9.5 19v2M14.5 19v2M3 9.5h2M3 14.5h2M19 9.5h2M19 14.5h2" />
    </>
  ),
  memory: (
    <>
      <rect x="3.5" y="7" width="17" height="9" rx="1.6" />
      <path d="M7.5 16v3.5M12 16v3.5M16.5 16v3.5" />
      <path d="M7 10.5v2M11 10.5v2M15 10.5v2" />
    </>
  ),
  file: (
    <>
      <path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8l-5-5Z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6M9 16.5h4" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4.5 21 20H3L12 4.5Z" />
      <path d="M12 10v4.2M12 17.2h.01" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.8" />
      <path d="M4.8 20.2a7.2 7.2 0 0 1 14.4 0" />
    </>
  ),
  cube: (
    <>
      <path d="m12 3 8.2 4.6v9L12 21.2 3.8 16.6v-9L12 3Z" />
      <path d="m12 12.1 8.2-4.5M12 12.1 3.8 7.6M12 12.1v9.1" />
    </>
  ),
  java: (
    <>
      <path d="M6 8.5h10v5.8a5 5 0 0 1-10 0V8.5Z" />
      <path d="M16 10h1.6a2 2 0 0 1 0 4H16" />
      <path d="M9 3.2c0 1.2-1.2 1.4-1.2 2.4M12.4 3c0 1.3-1.2 1.5-1.2 2.5" />
    </>
  ),
  sparkles: (
    <>
      <path d="M12 3.5 13.6 8l4.4 1.6-4.4 1.6L12 15.7l-1.6-4.5L6 9.6 10.4 8 12 3.5Z" />
      <path d="M18 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" />
    </>
  ),
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.4" />
      <circle cx="9" cy="9.6" r="1.7" />
      <path d="m4.5 17.5 4.6-4.4 3.4 3.2 3-2.8 4 3.9" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.2M12 7.9h.01" />
    </>
  ),
  power: (
    <>
      <path d="M12 3.5v8" />
      <path d="M7.2 6.6a7.2 7.2 0 1 0 9.6 0" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.1 1.1" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.1-1.1" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.2 19 6v5.6c0 4.1-2.8 7.3-7 9.2-4.2-1.9-7-5.1-7-9.2V6l7-2.8Z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  pin: (
    <>
      <path d="M9.2 3.8h5.6l-.7 5 3 3v2H6.9v-2l3-3-.7-5Z" />
      <path d="M12 13.8V21" />
    </>
  ),
}

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: keyof typeof P | string
  size?: number
  strokeWidth?: number
  filled?: boolean
}

export function Icon({ name, size = 18, strokeWidth = 1.8, filled, style, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={filled ? 0 : strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0, ...style }}
      {...rest}
    >
      {P[name] ?? P.cube}
    </svg>
  )
}
