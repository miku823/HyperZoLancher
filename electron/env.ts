import { app } from 'electron'
import path from 'node:path'

/**
 * 便携版（portable）会把数据和程序放在同一目录，
 * 保证 U 盘拷贝后配置、账号、游戏目录都能跟着走。
 */
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR
if (portableDir) {
  app.setPath('userData', path.join(portableDir, 'HyperZoLauncher-Data'))
}
