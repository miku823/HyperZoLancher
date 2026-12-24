import fs from 'node:fs'
import path from 'node:path'
import { LOG_DIR, ensureDir } from './paths'
import type { LogLevel } from '../../src/shared/types'

type Sink = (level: LogLevel, text: string) => void

let sink: Sink | null = null
let logFile: string = ''

export function setLogSink(fn: Sink) {
  sink = fn
}

export function getLogFile() {
  if (!logFile) {
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const name = `hyperzo-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
      d.getHours(),
    )}${pad(d.getMinutes())}${pad(d.getSeconds())}.log`
    logFile = path.join(ensureDir(LOG_DIR), name)
  }
  return logFile
}

export function log(level: LogLevel, text: string) {
  const line = text.replace(/\r\n/g, '\n')
  const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  try {
    fs.appendFileSync(getLogFile(), `[${stamp}] [${level.toUpperCase()}] ${line}\n`, 'utf-8')
  } catch {
    /* 日志写入失败不影响启动 */
  }
  if (sink) sink(level, line)
  if (process.env.NODE_ENV !== 'production') {
    console.log(`[${level}]`, line)
  }
}
