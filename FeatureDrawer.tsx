import { Icon } from './icons'
import { Mask } from './Mask'
import { useStore, type PageKey } from '../store/useStore'

type Tone = 'blue' | 'violet' | 'green' | 'amber' | 'pink' | 'slate'

interface DrawerItem {
  key: string
  label: string
  desc: string
  icon: string
  tone: Tone
  /** 跳转页面，或直接执行动作 */
  page?: PageKey
  action?: () => void
}

const GROUPS: Array<{ title: string; items: DrawerItem[] }> = [
  {
    title: '内容管理',
    items: [
      { key: 'versions', label: '版本管理', desc: '安装、配置与隔离游戏版本', icon: 'layers', tone: 'violet', page: 'versions' },
      { key: 'mods', label: '模组管理', desc: '启用、禁用与检测模组更新', icon: 'puzzle', tone: 'green', page: 'mods' },
      { key: 'resources', label: '资源中心', desc: '搜索并下载模组、光影与整合包', icon: 'sparkles', tone: 'pink', page: 'resources' },
      { key: 'saves', label: '存档与实例', desc: '世界备份与完整实例迁移', icon: 'cube', tone: 'amber', page: 'saves' },
      { key: 'multiplayer', label: '联机', desc: '樱花穿透隧道与远程地址', icon: 'link', tone: 'blue', page: 'multiplayer' },
    ],
  },
  {
    title: '工具',
    items: [
      { key: 'dir', label: '游戏目录', desc: '在资源管理器中打开 .minecraft', icon: 'folder', tone: 'blue' },
      { key: 'memory', label: '内存与性能', desc: '分配内存、内存优化与 Java 设置', icon: 'memory', tone: 'amber', page: 'settings' },
      { key: 'wiki', label: 'MC 中文 Wiki', desc: '查询方块、合成与游戏机制', icon: 'info', tone: 'green' },
    ],
  },
  {
    title: '启动器',
    items: [
      { key: 'settings', label: '启动器设置', desc: '外观、下载源、代理与更新', icon: 'settings', tone: 'slate', page: 'settings' },
    ],
  },
]

/** 主页「全部功能」抽屉：从右侧滑入，收起主页之外的入口 */
export function FeatureDrawer({ onClose }: { onClose: () => void }) {
  const setPage = useStore((s) => s.setPage)

  function run(item: DrawerItem) {
    onClose()
    if (item.key === 'dir') {
      void window.api.game.openDir()
      return
    }
    if (item.key === 'wiki') {
      void window.api.system.openExternal('https://zh.minecraft.wiki/')
      return
    }
    if (item.page) setPage(item.page)
  }

  return (
    <Mask onClose={onClose} className="drawer-mask">
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <div className="drawer-title">全部功能</div>
            <div className="drawer-sub">主页未展示的入口都在这里</div>
          </div>
          <button className="btn sm icon ghost" onClick={onClose} title="关闭">
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="drawer-body">
          {GROUPS.map((group) => (
            <div className="drawer-group" key={group.title}>
              <div className="drawer-group-title">{group.title}</div>
              {group.items.map((item) => (
                <button
                  key={item.key}
                  className="drawer-item"
                  data-tone={item.tone}
                  onClick={() => run(item)}
                >
                  <span className="drawer-icon">
                    <Icon name={item.icon} size={16} />
                  </span>
                  <span className="drawer-text">
                    <b>{item.label}</b>
                    <i>{item.desc}</i>
                  </span>
                  <Icon name="chevronRight" size={14} className="drawer-arrow" />
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </Mask>
  )
}
