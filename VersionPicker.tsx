import { useMemo, useState } from 'react'
import { Icon } from './icons'
import { Mask } from './Mask'
import { useStore } from '../store/useStore'
import { LOADER_LABEL } from '../utils/format'

/** 版本选择遮罩层：列出全部本地版本，点击即切换当前版本 */
export function VersionPicker({ onClose }: { onClose: () => void }) {
  const versions = useStore((s) => s.versions)
  const selected = useStore((s) => s.config.selectedVersion)
  const saveConfig = useStore((s) => s.saveConfig)
  const [keyword, setKeyword] = useState('')

  const list = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    if (!q) return versions
    return versions.filter(
      (v) =>
        v.id.toLowerCase().includes(q) ||
        (v.coreVersion || '').toLowerCase().includes(q) ||
        LOADER_LABEL[v.loader].toLowerCase().includes(q),
    )
  }, [versions, keyword])

  return (
    <Mask onClose={onClose}>
      <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="grow">
            <div className="modal-title">选择游戏版本</div>
            <div className="page-subtitle" style={{ marginTop: 2 }}>
              共 {versions.length} 个本地版本
            </div>
          </div>
          <button className="btn sm icon" onClick={onClose} title="关闭">
            <Icon name="x" size={15} />
          </button>
        </div>
        <div style={{ padding: '12px 18px 0' }}>
          <input
            className="input"
            placeholder="搜索版本号、核心版本或加载器"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <div className="modal-body" style={{ paddingTop: 12 }}>
          {list.length === 0 ? (
            <div className="muted" style={{ fontSize: 12, padding: '10px 0' }}>
              {versions.length === 0 ? '暂无本地版本，请先在「版本管理」中安装' : '没有匹配的版本'}
            </div>
          ) : (
            <div className="list">
              {list.map((v) => {
                const current = v.id === selected
                return (
                  <button
                    key={v.id}
                    className={`row-card${current ? ' selected' : ''}`}
                    style={{ cursor: 'pointer', textAlign: 'left' }}
                    onClick={() => {
                      saveConfig({ selectedVersion: v.id })
                      onClose()
                    }}
                  >
                    <div className="row-icon">
                      <Icon name="layers" size={17} />
                    </div>
                    <div className="row-main">
                      <div className="row-name">{v.id}</div>
                      <div className="row-meta">
                        {v.coreVersion && v.coreVersion !== v.id ? `${v.coreVersion} · ` : ''}
                        {LOADER_LABEL[v.loader]}
                        {v.javaVersion ? ` · Java ${v.javaVersion}` : ''}
                      </div>
                    </div>
                    {current && <Icon name="check" size={15} className="muted" />}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </Mask>
  )
}
