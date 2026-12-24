import fs from 'node:fs'
import path from 'node:path'
import { APP_DIR, ensureDir } from './paths'
import type { Account } from '../../src/shared/types'

const FILE = () => path.join(APP_DIR, 'accounts.json')

export function loadAccounts(): Account[] {
  try {
    const f = FILE()
    if (fs.existsSync(f)) {
      const list = JSON.parse(fs.readFileSync(f, 'utf-8'))
      if (Array.isArray(list)) return list as Account[]
    }
  } catch (err) {
    console.error('读取账号失败', err)
  }
  return []
}

export function saveAccounts(list: Account[]): Account[] {
  ensureDir(APP_DIR)
  fs.writeFileSync(FILE(), JSON.stringify(list, null, 2), 'utf-8')
  return list
}

export function upsertAccount(acc: Account): Account[] {
  const list = loadAccounts()
  const i = list.findIndex((a) => a.id === acc.id)
  if (i >= 0) list[i] = { ...list[i], ...acc }
  else list.push(acc)
  return saveAccounts(list)
}

export function removeAccount(id: string): Account[] {
  return saveAccounts(loadAccounts().filter((a) => a.id !== id))
}

export function getAccount(id: string): Account | null {
  return loadAccounts().find((a) => a.id === id) || null
}
