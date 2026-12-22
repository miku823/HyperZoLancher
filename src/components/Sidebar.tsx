import { Icon } from './icons'
import { useStore, type PageKey } from '../store/useStore'

const NAV: Array<{ key: PageKey; label: string; icon: string }> = [
  { key: 'home', label: '启动', icon: 'home' },
  { key: 'account', label: '账号', icon: 'user' },
  { key: 'versions', label: '版本', icon: 'layers' },
  { key: 'mods', label: '模组', icon: 'puzzle' },
  { key: 'resources', label: '资源', icon: 'sparkles' },
  { key: 'saves', label: '存档', icon: 'cube' },
  { key: 'multiplayer', label: '联机', icon: 'link' },
  { key: 'settings', label: '设置', icon: 'settings' },
]

export function Sidebar() {
  const page = useStore((s) => s.page)
  const setPage = useStore((s) => s.setPage)
  const gameRunning = useStore((s) => s.gameRunning)

  return (
    <div className="sidebar">
      {NAV.map((item) => (
        <button
          key={item.key}
          className={`nav-item${page === item.key ? ' active' : ''}`}
          onClick={() => setPage(item.key)}
          title={item.label}
        >
          <Icon name={item.icon} size={20} strokeWidth={1.9} />
          <span>{item.label}</span>
          {item.key === 'home' && gameRunning && <i className="nav-badge">•</i>}
        </button>
      ))}

      <div className="nav-spacer" />

      <button
        className={`nav-item${page === 'logs' ? ' active' : ''}`}
        onClick={() => setPage('logs')}
        title="运行日志"
      >
        <Icon name="file" size={20} strokeWidth={1.9} />
        <span>日志</span>
      </button>
    </div>
  )
}
