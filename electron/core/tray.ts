import { app, Menu, Tray, nativeImage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { log } from './log'

/**
 * 系统托盘：常驻托盘图标，菜单提供显示主界面、启动游戏、查看任务与退出。
 * 关闭窗口时是否隐藏到托盘由配置 closeToTray 决定，见 main.ts 的 close 事件。
 */

let tray: Tray | null = null

/** 托盘与系统通知共用的图标：打包后从 resources 读取，开发时用 build 目录 */
export function resolveAppIcon(): string {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'icon.ico'), path.join(app.getAppPath(), 'build', 'icon.ico')]
    : [
        path.join(process.cwd(), 'build', 'icon.ico'),
        path.join(__dirname, '../../build/icon.ico'),
      ]
  return candidates.find((file) => fs.existsSync(file)) || candidates[0]
}

export interface TrayHandlers {
  /** 显示并聚焦主界面 */
  show: () => void
  /** 显示主界面后启动游戏 */
  launch: () => void
  /** 显示主界面并打开下载任务 */
  tasks: () => void
  /** 真正退出启动器 */
  quit: () => void
}

/** 创建托盘；重复调用时只更新菜单动作 */
export function createTray(handlers: TrayHandlers): void {
  try {
    const image = nativeImage.createFromPath(resolveAppIcon())
    // 图标缺失时不创建托盘，避免窗口隐藏后无法找回
    if (image.isEmpty()) {
      log('warn', `未找到托盘图标：${resolveAppIcon()}`)
      return
    }
    if (!tray) {
      tray = new Tray(image.resize({ width: 16, height: 16 }))
      tray.setToolTip('HyperZoLauncher')
      tray.on('click', handlers.show)
    }
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主界面', click: handlers.show },
        { label: '启动游戏', click: handlers.launch },
        { label: '查看任务', click: handlers.tasks },
        { type: 'separator' },
        { label: '退出启动器', click: handlers.quit },
      ]),
    )
  } catch (err) {
    log('warn', `创建系统托盘失败：${(err as Error).message}`)
  }
}

export function destroyTray(): void {
  tray?.destroy()
  tray = null
}

/** 托盘是否可用：不可用时关闭按钮不能隐藏窗口 */
export function isTrayReady(): boolean {
  return !!tray
}
