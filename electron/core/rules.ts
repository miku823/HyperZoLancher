import os from 'node:os'

export interface Rule {
  action: 'allow' | 'disallow'
  os?: {
    name?: string
    arch?: string
    version?: string
  }
  features?: Record<string, boolean>
}

function currentOsName(): string {
  switch (process.platform) {
    case 'win32':
      return 'windows'
    case 'darwin':
      return 'osx'
    default:
      return 'linux'
  }
}

function normalizeArch(arch: string): string {
  if (arch === 'x64') return 'x86_64'
  if (arch === 'ia32') return 'x86'
  if (arch === 'arm64') return 'arm64'
  return arch
}

function ruleMatches(rule: Rule, features: Record<string, boolean>): boolean {
  if (rule.os) {
    const name = currentOsName()
    if (rule.os.name && rule.os.name !== name) return false
    if (rule.os.arch) {
      const myArch = normalizeArch(os.arch())
      if (rule.os.arch !== myArch && rule.os.arch !== os.arch()) return false
    }
    if (rule.os.version && !new RegExp(rule.os.version).test(os.release())) return false
  }
  if (rule.features) {
    for (const [key, value] of Object.entries(rule.features)) {
      if ((features[key] ?? false) !== value) return false
    }
  }
  return true
}

/**
 * Mojang 规则判定：默认不允许，逐条匹配，最后一条匹配的规则决定结果。
 * 没有 rules 时视为允许。
 */
export function checkRules(rules: Rule[] | undefined, features: Record<string, boolean> = {}): boolean {
  if (!rules || rules.length === 0) return true
  let result = false
  for (const rule of rules) {
    if (ruleMatches(rule, features)) {
      result = rule.action === 'allow'
    }
  }
  return result
}

/** 处理 arguments 数组中的字符串或条件对象 */
export function resolveArgs(
  args: Array<string | { rules?: Rule[]; value: string | string[] }> | undefined,
  features: Record<string, boolean> = {},
): string[] {
  if (!args) return []
  const out: string[] = []
  for (const arg of args) {
    if (typeof arg === 'string') {
      out.push(arg)
    } else if (arg && typeof arg === 'object') {
      if (checkRules(arg.rules, features)) {
        if (Array.isArray(arg.value)) out.push(...arg.value)
        else out.push(arg.value)
      }
    }
  }
  return out
}
