import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { formatTime } from '../utils/format'

export function Logs() {
  const logs = useStore((s) => s.logs)
  const clearLogs = useStore((s) => s.clearLogs)
  const [autoScroll, setAutoScroll] = useState(true)
  const [onlyImportant, setOnlyImportant] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  const visible = onlyImportant ? logs.filter((l) => l.level !== 'game') : logs

  useEffect(() => {
    if (autoScroll && boxRef.current) {
      boxRef.current.scrollTop = boxRef.current.scrollHeight
    }
  }, [visible.length, autoScroll])

  return (
    <div className="page" style={{ overflow: 'hidden' }}>
      <div className="page-header">
        <div>
          <div className="page-title">运行日志</div>
          <div className="page-subtitle">共 {logs.length} 条记录</div>
        </div>
        <div className="page-header-actions">
          <button
            className={`btn sm${onlyImportant ? ' primary' : ''}`}
            onClick={() => setOnlyImportant((v) => !v)}
          >
            {onlyImportant ? '仅启动器日志' : '全部日志'}
          </button>
          <button className={`btn sm${autoScroll ? ' primary' : ''}`} onClick={() => setAutoScroll((v) => !v)}>
            自动滚动
          </button>
          <button className="btn sm" onClick={() => window.api.log.openFolder()}>
            <Icon name="folder" size={13} />
            日志目录
          </button>
          <button className="btn sm danger" onClick={clearLogs}>
            <Icon name="trash" size={13} />
            清空
          </button>
        </div>
      </div>

      <div className="log-view" ref={boxRef}>
        {visible.length === 0 ? (
          <div className="empty" style={{ padding: 30 }}>
            <div className="empty-icon">
              <Icon name="file" size={22} />
            </div>
            <div className="empty-desc">暂无日志。启动游戏后这里会实时显示输出。</div>
          </div>
        ) : (
          visible.map((l, i) => (
            <div key={`${l.time}-${i}`} className={`log-line ${l.level}`}>
              <span className="log-time">{formatTime(l.time)}</span>
              {l.text}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
