import { Icon } from './icons'

export function TitleBar() {
  return (
    <div className="titlebar" onDoubleClick={() => window.api.win.toggleMaximize()}>
      <div className="titlebar-logo">
        <Icon name="cube" size={13} strokeWidth={2.6} />
      </div>
      <div className="titlebar-title">HyperZoLauncher</div>
      <div className="titlebar-spacer" />
      <div className="win-controls">
        <button className="win-btn" title="最小化" onClick={() => window.api.win.minimize()}>
          <Icon name="minus" size={14} />
        </button>
        <button className="win-btn" title="最大化" onClick={() => window.api.win.toggleMaximize()}>
          <Icon name="square" size={12} />
        </button>
        <button className="win-btn close" title="关闭" onClick={() => window.api.win.close()}>
          <Icon name="x" size={14} />
        </button>
      </div>
    </div>
  )
}
