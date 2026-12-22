import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/icons'
import { useStore } from '../store/useStore'
import { formatTime } from '../utils/format'

export function Logs() {
  const logs = useStore((s) => s.logs)
  const clearLogs = useStore((s) => s.clearLogs)
  const toast = useStore((s) => s.toast)
  const crash = useStore((s) => s.crash)
  const setCrash = useStore((s) => s.setCrash)
  const [autoScroll, setAutoScroll] = useState(true)
  const [onlyImportant, setOnlyImportant] = useState(false)
  const [crashOpen, setCrashOpen] = useState(true)
  const [exporting, setExporting] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  const visible = onlyImportant ? logs.filter((l) => l.level !== 'game') : logs

  useEffect(() => {
    if (autoScroll && boxRef.current) {
      boxRef.current.scrollTop = boxRef.current.scrollHeight
    }
  }, [visible.length, autoScroll])

  async function exportBundle() {
    if (!crash) return
    setExporting(true)
    try {
      const res = await window.api.crash.exportBundle(crash)
      if (res.ok) {
        toast('诊断包已导出到启动器数据目录的 diagnostics 文件夹', 'success')
      } else {
        toast(res.message, 'error')
      }
    } finally {
      setExporting(false)
    }
  }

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

      {crash && (
        <div className="card card-pad" style={{ flexShrink: 0 }}>
          <div className="card-title">
            <Icon name="alert" size={14} />
            上次异常退出诊断
            <span className="hint">
              版本 {crash.versionId} · 退出码 {crash.exitCode ?? '未知'}
            </span>
            <button className="btn sm" onClick={() => setCrashOpen((v) => !v)}>
              {crashOpen ? '收起' : '展开'}
            </button>
            <button className="btn sm" disabled={exporting} onClick={() => void exportBundle()}>
              <Icon name="download" size={13} className={exporting ? 'spin' : undefined} />
              导出诊断包
            </button>
            <button className="btn sm icon ghost" title="忽略本次诊断" onClick={() => setCrash(null)}>
              <Icon name="x" size={13} />
            </button>
          </div>
          {crashOpen && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {crash.findings.map((f, i) => (
                <div
                  key={`${f.title}-${i}`}
                  style={{
                    borderLeft: `3px solid ${
                      f.level === 'error' ? 'var(--red)' : f.level === 'warn' ? 'var(--amber)' : 'var(--primary)'
                    }`,
                    paddingLeft: 9,
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{f.title}</div>
                  {f.detail && (
                    <div className="mono muted" style={{ fontSize: 10.5, margin: '3px 0', wordBreak: 'break-all' }}>
                      {f.detail}
                    </div>
                  )}
                  <div className="field-desc" style={{ marginTop: 0 }}>
                    建议：{f.suggestion}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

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
