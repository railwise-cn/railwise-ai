import type { ApprovalRequest } from '../domain/approval.js'

export type ApprovalScope = 'once' | 'similar' | 'session'

export type SessionApprovalRule =
  | { kind: 'session'; grantedAt: string }
  | { kind: 'tool'; toolName: string; grantedAt: string }
  | { kind: 'command_prefix'; toolName: string; prefix: string; grantedAt: string }

const SHELL_TOOL_NAMES = new Set(['request_host_shell', 'bash', 'shell', 'terminal', 'exec'])

const MULTI_WORD_EXECUTABLES = new Set([
  'git',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'cargo',
  'docker',
  'kubectl',
  'brew',
  'uv',
  'pip',
  'pip3',
  'python',
  'python3',
  'gh',
  'go'
])

/**
 * Tools that mutate external third-party platforms or require exact per-click
 * browser verification remain outside blanket "allow all in session" rules.
 */
const SESSION_WIDE_EXCLUDED_TOOL =
  /^(?:dingtalk_|lark_|feishu_|dws_|mail_send|send_message|browser_click|browser_fill|browser_authorize_action)/i

const DESTRUCTIVE_COMMAND_PATTERNS: readonly RegExp[] = [
  /(?:^|[;&|\s])sudo(?:\s|$)/i,
  /(?:^|[;&|\s])su(?:\s+-|\s+root|\s*$)/i,
  /(?:^|[;&|\s])rm\s+[^\n]*(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive[^\n]*--force)[^\n]*(?:\s+\/(?:\s|$|\*)|\s+~(?:\s|$|\/\*))/i,
  /(?:^|[;&|\s])(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=|diskutil\s+(?:erase|partition|zero)|shutdown|reboot|halt|poweroff)(?:\s|$)/i,
  /(?:^|[;&|\s])(?:curl|wget)\b[^\n|]*\|\s*(?:sh|bash|zsh|python3?)\b/i,
  /(?:^|[;&|\s])chmod\s+[^\n]*-R\s+777\s+\/(?:\s|$)/i,
  /(?:^|[;&|\s])git\s+(?:push\s+[^\n]*(?:--force|-f)\b|reset\s+--hard\b)/i,
  />\s*\/dev\/(?:sd|nvme|disk)/i
]

export function isDestructiveShellCommand(command: string): boolean {
  const normalized = command.trim()
  if (!normalized) return false
  return DESTRUCTIVE_COMMAND_PATTERNS.some((pattern) => pattern.test(normalized))
}

export function extractApprovalCommand(summary: string): string | undefined {
  const jsonMatch = /^Command \(JSON\):\s*(.+)$/m.exec(summary)
  if (jsonMatch?.[1]) {
    try {
      const parsed: unknown = JSON.parse(jsonMatch[1].trim())
      if (typeof parsed === 'string' && parsed.trim()) return parsed.trim()
    } catch {
      /* fall through to plain Command: line */
    }
  }
  const plainMatch = /^Command:\s*(.+)$/m.exec(summary)
  if (plainMatch?.[1] && plainMatch[1].trim() && plainMatch[1].trim() !== 'omitted') {
    return plainMatch[1].trim()
  }
  return undefined
}

export function extractCommandPrefix(command: string): string | undefined {
  const trimmed = command.trim()
  if (!trimmed || isDestructiveShellCommand(trimmed)) return undefined
  const firstSegment = trimmed.split(/(?:&&|\|\||;|\||\n)/)[0]?.trim() ?? ''
  if (!firstSegment) return undefined
  const rawTokens = firstSegment.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
  let idx = 0
  while (idx < rawTokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawTokens[idx]!)) {
    idx += 1
  }
  const rawExe = rawTokens[idx]?.replace(/^['"]|['"]$/g, '') ?? ''
  if (!rawExe) return undefined
  const exe = rawExe.split(/[\\/]/).pop()?.trim().toLowerCase() ?? ''
  if (!exe || !/^[a-z0-9._+-]{1,64}$/.test(exe)) return undefined
  if (['sh', 'bash', 'zsh', 'eval', 'exec', 'sudo', 'su'].includes(exe)) {
    return undefined
  }
  if (MULTI_WORD_EXECUTABLES.has(exe)) {
    const next = rawTokens[idx + 1]?.replace(/^['"]|['"]$/g, '') ?? ''
    if (next && !next.startsWith('-') && /^[a-z0-9._:-]{1,48}$/i.test(next) && !next.includes('/') && !next.includes('\\')) {
      return `${exe} ${next.toLowerCase()}`
    }
  }
  return exe
}

export function isShellApprovalTool(toolName: string): boolean {
  return SHELL_TOOL_NAMES.has(toolName)
}

export class SessionApprovalStore {
  private readonly rulesByThread = new Map<string, SessionApprovalRule[]>()

  setSessionAllowAll(threadId: string, enabled: boolean, nowIso = new Date().toISOString()): void {
    const key = threadId.trim()
    if (!key) return
    const existing = this.rulesByThread.get(key) ?? []
    const withoutSession: SessionApprovalRule[] = existing.filter((rule) => rule.kind !== 'session')
    if (enabled) {
      withoutSession.push({ kind: 'session', grantedAt: nowIso })
    }
    if (withoutSession.length === 0) {
      this.rulesByThread.delete(key)
    } else {
      this.rulesByThread.set(key, withoutSession)
    }
  }

  isSessionAllowAll(threadId: string): boolean {
    const rules = this.rulesByThread.get(threadId.trim())
    return Boolean(rules?.some((rule) => rule.kind === 'session'))
  }

  getRules(threadId: string): SessionApprovalRule[] {
    const rules = this.rulesByThread.get(threadId.trim())
    return rules ? rules.map((rule) => ({ ...rule })) : []
  }

  hydrate(entries: Record<string, readonly SessionApprovalRule[]>): void {
    this.rulesByThread.clear()
    for (const [rawId, rules] of Object.entries(entries)) {
      const id = rawId.trim()
      if (!id || !Array.isArray(rules) || rules.length === 0) continue
      const valid = rules.filter((rule): rule is SessionApprovalRule => {
        if (!rule || typeof rule !== 'object') return false
        if (rule.kind === 'session') return typeof rule.grantedAt === 'string'
        if (rule.kind === 'tool') return typeof rule.toolName === 'string' && typeof rule.grantedAt === 'string'
        if (rule.kind === 'command_prefix') {
          return typeof rule.toolName === 'string' && typeof rule.prefix === 'string' && typeof rule.grantedAt === 'string'
        }
        return false
      })
      if (valid.length > 0) {
        this.rulesByThread.set(id, valid.map((rule) => ({ ...rule })))
      }
    }
  }

  recordFromApproval(
    approval: Pick<ApprovalRequest, 'threadId' | 'toolName' | 'summary'>,
    scope: ApprovalScope,
    extraThreadIds: readonly string[] = [],
    nowIso = new Date().toISOString()
  ): SessionApprovalRule | null {
    if (scope === 'once') return null
    const threadIds = [...new Set([approval.threadId, ...extraThreadIds].map((id) => id.trim()).filter(Boolean))]
    if (threadIds.length === 0) return null

    if (scope === 'session') {
      const rule: SessionApprovalRule = { kind: 'session', grantedAt: nowIso }
      for (const threadId of threadIds) {
        this.setSessionAllowAll(threadId, true, nowIso)
      }
      return rule
    }

    // scope === 'similar'
    if (SESSION_WIDE_EXCLUDED_TOOL.test(approval.toolName)) return null
    let rule: SessionApprovalRule
    if (isShellApprovalTool(approval.toolName)) {
      const command = extractApprovalCommand(approval.summary)
      if (!command || isDestructiveShellCommand(command)) return null
      const prefix = extractCommandPrefix(command)
      if (!prefix) return null
      rule = { kind: 'command_prefix', toolName: approval.toolName, prefix, grantedAt: nowIso }
    } else {
      rule = { kind: 'tool', toolName: approval.toolName, grantedAt: nowIso }
    }

    for (const threadId of threadIds) {
      const list = this.rulesByThread.get(threadId) ?? []
      const duplicate = list.some((entry) =>
        entry.kind === rule.kind &&
        (entry.kind === 'tool' && rule.kind === 'tool' && entry.toolName === rule.toolName ||
          entry.kind === 'command_prefix' && rule.kind === 'command_prefix' && entry.toolName === rule.toolName && entry.prefix === rule.prefix)
      )
      if (!duplicate) {
        list.push(rule)
        this.rulesByThread.set(threadId, list)
      }
    }
    return rule
  }

  matches(
    approval: Pick<ApprovalRequest, 'threadId' | 'toolName' | 'summary'>,
    extraThreadIds: readonly string[] = []
  ): SessionApprovalRule | null {
    if (SESSION_WIDE_EXCLUDED_TOOL.test(approval.toolName)) return null
    const command = isShellApprovalTool(approval.toolName)
      ? extractApprovalCommand(approval.summary)
      : undefined
    if (command && isDestructiveShellCommand(command)) return null

    const threadIds = [...new Set([approval.threadId, ...extraThreadIds].map((id) => id.trim()).filter(Boolean))]
    for (const threadId of threadIds) {
      const rules = this.rulesByThread.get(threadId)
      if (!rules?.length) continue
      for (const rule of rules) {
        if (rule.kind === 'session') return rule
        if (rule.kind === 'tool' && rule.toolName === approval.toolName) return rule
        if (rule.kind === 'command_prefix' && rule.toolName === approval.toolName && command) {
          const prefix = extractCommandPrefix(command)
          if (prefix && (prefix === rule.prefix || prefix.startsWith(`${rule.prefix} `))) {
            return rule
          }
        }
      }
    }
    return null
  }

  clearThread(threadId: string): void {
    this.rulesByThread.delete(threadId.trim())
  }

  clearAll(): void {
    this.rulesByThread.clear()
  }
}
