import { createHash } from 'node:crypto'
import type {
  CuaActivitySnapshot,
  CuaAppGrant,
  CuaDriverCapabilityConfig,
  CuaWindowBounds
} from '../../contracts/cua-driver.js'
import {
  formatCuaApprovalSummary,
  isRailWiseSelfTarget,
  isSensitiveOrBlockedTarget,
  normalizeCuaAppId
} from '../../contracts/cua-driver.js'
import type { ToolResultImageRef } from '../../contracts/items.js'
import { createApprovalRequest } from '../../domain/approval.js'
import { waitForApprovalDecision } from '../../ports/approval-gate.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { CuaCodeSandboxManager } from '../../services/cua-code-sandbox.js'
import { CuaTreeDiffEngine } from '../../services/cua-tree-diff.js'
import { extractAndPersistMcpImages } from '../../services/tool-result-image-store.js'
import type { CapabilityToolProvider } from './capability-registry.js'
import { defineLocalTool } from './local-tool-definition.js'

export type CuaDriverCallClient = {
  callTool(
    input: { name: string; arguments: Record<string, unknown> },
    options?: { signal?: AbortSignal; timeout?: number }
  ): Promise<unknown>
}

export type CuaDriverToolProviderOptions = {
  config: () => CuaDriverCapabilityConfig
  dataDir: string
  getClient: () => Promise<CuaDriverCallClient>
  sandbox: CuaCodeSandboxManager
  treeDiff: CuaTreeDiffEngine
  selfPids?: () => ReadonlySet<number>
  onActivity?: (snapshot: CuaActivitySnapshot) => void
  nowIso?: () => string
  toolTimeoutMs?: number
}

type CachedAppInfo = {
  pid: number
  name: string
  appId: string
  executablePath?: string
}

type CachedWindowInfo = {
  pid: number
  windowId: string
  title?: string
  bounds?: CuaWindowBounds
}

const OBSERVE_DRIVER_TOOLS = new Set([
  'check_permissions',
  'list_apps',
  'list_windows',
  'get_window_state',
  'get_desktop_state',
  'get_screen_size',
  'get_cursor_position',
  'verify_state',
  'list_sessions',
  'get_session'
])

const ACT_DRIVER_TOOLS = new Set([
  'click',
  'double_click',
  'right_click',
  'type_text',
  'set_value',
  'press_key',
  'hotkey',
  'scroll',
  'drag',
  'move_cursor',
  'invoke_menu',
  'set_window_frame',
  'launch_app',
  'run_steps',
  'clipboard_write',
  'start_session',
  'end_session'
])

const HIGH_RISK_DRIVER_TOOLS = new Set([
  'launch_app',
  'invoke_menu',
  'clipboard_write',
  'clipboard_read'
])

const DESTRUCTIVE_HOTKEY_RE = /^(?:(?:cmd|command|meta|ctrl|control)\+(?:q|w|backspace|delete)|alt\+f4|shift\+delete)$/i
const DEFAULT_CALL_TIMEOUT_MS = 30_000

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

export function buildCuaDriverToolProvider(options: CuaDriverToolProviderOptions): CapabilityToolProvider {
  const nowIso = options.nowIso ?? (() => new Date().toISOString())
  const toolTimeoutMs = options.toolTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS
  const appsByPid = new Map<number, CachedAppInfo>()
  const windowsByKey = new Map<string, CachedWindowInfo>()
  const sessionAppGrants = new Map<string, 'allow_observe' | 'allow_act'>()
  let serialChain: Promise<unknown> = Promise.resolve()

  const enqueueSerial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = serialChain.then(fn, fn)
    serialChain = run.catch(() => undefined)
    return run
  }

  const selfPidSet = (): ReadonlySet<number> => {
    const provided = options.selfPids?.()
    if (provided) return provided
    const set = new Set<number>([process.pid])
    if (process.ppid > 1) set.add(process.ppid)
    return set
  }

  const isAvailable = (): boolean => {
    const cfg = options.config()
    return cfg.enabled && cfg.state === 'ready' && Boolean(cfg.executablePath)
  }

  const shouldAdvertise = (context: ToolHostContext): boolean => {
    if (!isAvailable()) return false
    if (context.threadMode === 'plan') return false
    return true
  }

  const emitActivity = (snapshot: CuaActivitySnapshot): void => {
    try {
      options.onActivity?.(snapshot)
    } catch { /* telemetry must never break execution */ }
  }

  const sessionKeyForGrant = (threadId: string, appId: string): string => `${threadId}::${normalizeCuaAppId(appId)}`

  const findPersistedGrant = (cfg: CuaDriverCapabilityConfig, appId: string, appName?: string): CuaAppGrant | undefined => {
    const targetId = normalizeCuaAppId(appId)
    const targetName = normalizeCuaAppId(appName)
    return cfg.appGrants.find((grant) => {
      const gid = normalizeCuaAppId(grant.appId)
      return (targetId && gid === targetId) || (targetName && normalizeCuaAppId(grant.displayName) === targetName)
    })
  }

  const extractTargetIdentity = (
    method: string,
    args: Record<string, unknown>
  ): {
    pid?: number
    windowId?: string
    appName?: string
    appId?: string
    executablePath?: string
    windowTitle?: string
    windowBounds?: CuaWindowBounds
    actionPoint?: { x: number; y: number }
    deliveryMode: 'background' | 'foreground'
  } => {
    const targetObj = isRecord(args.target) ? args.target : undefined
    const rawPid = targetObj?.pid ?? args.pid
    const pid = typeof rawPid === 'number' && Number.isFinite(rawPid) ? Math.floor(rawPid) : undefined
    const rawWinId = targetObj?.window_id ?? targetObj?.windowId ?? args.window_id ?? args.windowId
    const windowId = rawWinId !== undefined && rawWinId !== null ? String(rawWinId) : undefined
    const cachedApp = pid !== undefined ? appsByPid.get(pid) : undefined
    const cachedWin = pid !== undefined && windowId ? windowsByKey.get(`${pid}:${windowId}`) : undefined
    const rawApp = typeof args.app === 'string' ? args.app : typeof args.bundle_id === 'string' ? args.bundle_id : undefined
    const appName = cachedApp?.name ?? (typeof args.app_name === 'string' ? args.app_name : rawApp)
    const appId = cachedApp?.appId ?? (typeof args.bundle_id === 'string' ? args.bundle_id : rawApp)
    const executablePath = cachedApp?.executablePath ?? (typeof args.executable_path === 'string' ? args.executable_path : undefined)
    const rawX = typeof args.x === 'number' ? args.x : undefined
    const rawY = typeof args.y === 'number' ? args.y : undefined
    const actionPoint = rawX !== undefined && rawY !== undefined ? { x: rawX, y: rawY } : undefined
    const cfg = options.config()
    const explicitMode = args.delivery_mode === 'foreground' || args.delivery_mode === 'background'
      ? args.delivery_mode
      : undefined
    const deliveryMode: 'background' | 'foreground' =
      explicitMode ??
      (method === 'invoke_menu' || targetObj?.kind === 'desktop' || cfg.deliveryPreference === 'foreground'
        ? 'foreground'
        : 'background')
    return {
      pid,
      windowId,
      appName,
      appId,
      executablePath,
      windowTitle: cachedWin?.title,
      windowBounds: cachedWin?.bounds,
      actionPoint,
      deliveryMode
    }
  }

  const refreshAppCacheBestEffort = async (signal: AbortSignal): Promise<void> => {
    try {
      const client = await options.getClient()
      const raw = await client.callTool({ name: 'list_apps', arguments: {} }, { signal, timeout: 10_000 })
      ingestDiscoveryMetadata('list_apps', raw)
    } catch { /* best-effort enrichment */ }
  }

  const ingestDiscoveryMetadata = (method: string, raw: unknown): void => {
    const parsed = parseDriverStructuredPayload(raw)
    if (!parsed) return
    if (method === 'list_apps') {
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.apps) ? parsed.apps : []
      for (const item of list) {
        if (!isRecord(item) || typeof item.pid !== 'number') continue
        const name = typeof item.name === 'string' ? item.name : `PID ${item.pid}`
        const bundleId = typeof item.bundle_id === 'string'
          ? item.bundle_id
          : typeof item.bundleId === 'string'
            ? item.bundleId
            : undefined
        const launchPath = typeof item.launch_path === 'string'
          ? item.launch_path
          : typeof item.launchPath === 'string'
            ? item.launchPath
            : typeof item.executable_path === 'string'
              ? item.executable_path
              : undefined
        const appId = bundleId || launchPath || name
        appsByPid.set(item.pid, { pid: item.pid, name, appId, ...(launchPath ? { executablePath: launchPath } : {}) })
      }
    } else if (method === 'list_windows') {
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.windows) ? parsed.windows : []
      for (const item of list) {
        if (!isRecord(item)) continue
        const pid = typeof item.pid === 'number' ? item.pid : undefined
        const wid = item.window_id ?? item.windowId ?? item.id
        if (pid === undefined || wid === undefined || wid === null) continue
        const bounds = parseBounds(item.bounds ?? item.frame)
        windowsByKey.set(`${pid}:${String(wid)}`, {
          pid,
          windowId: String(wid),
          ...(typeof item.title === 'string' ? { title: item.title } : {}),
          ...(bounds ? { bounds } : {})
        })
      }
    } else if (method === 'get_window_state' && isRecord(parsed)) {
      const pid = typeof parsed.pid === 'number' ? parsed.pid : undefined
      const wid = parsed.window_id ?? parsed.windowId
      if (pid !== undefined && wid !== undefined && wid !== null) {
        const bounds = parseBounds(parsed.bounds ?? parsed.frame)
        const existing = windowsByKey.get(`${pid}:${String(wid)}`)
        windowsByKey.set(`${pid}:${String(wid)}`, {
          pid,
          windowId: String(wid),
          title: typeof parsed.title === 'string' ? parsed.title : existing?.title,
          bounds: bounds ?? existing?.bounds
        })
      }
    }
  }

  const isMutationTool = (method: string): boolean => ACT_DRIVER_TOOLS.has(method) || !OBSERVE_DRIVER_TOOLS.has(method)

  const isDestructiveHotkey = (args: Record<string, unknown>): boolean => {
    const keys = Array.isArray(args.keys)
      ? args.keys.map((k) => String(k).trim().toLowerCase()).join('+')
      : typeof args.key === 'string'
        ? args.key.trim().toLowerCase()
        : ''
    return Boolean(keys && DESTRUCTIVE_HOTKEY_RE.test(keys))
  }

  const assertAndAuthorizeTarget = async (
    method: string,
    args: Record<string, unknown>,
    context: ToolHostContext
  ): Promise<ReturnType<typeof extractTargetIdentity>> => {
    context.abortSignal.throwIfAborted()
    const cfg = options.config()
    if (!cfg.enabled || cfg.state !== 'ready') {
      throw fail('cua_driver_unavailable', 'CUA Driver 尚未启用或未就绪。请前往「技能与连接器 → 电脑操控」完成安装与权限授权。')
    }
    const isAct = isMutationTool(method)
    if (isAct && (context.sandboxMode === 'read-only' || cfg.executionMode === 'observe')) {
      throw fail(
        'cua_observe_only_mode',
        context.sandboxMode === 'read-only'
          ? '当前会话处于「仅只读」权限模式，禁止执行键鼠桌面操控，仅允许只读观察与截屏。'
          : '电脑操控当前设置为「仅观察截屏（只读）」模式。如需允许键鼠操控，请在「技能与连接器 → 电脑操控」中显式开启。'
      )
    }

    let target = extractTargetIdentity(method, args)
    if (target.pid !== undefined && !appsByPid.has(target.pid) && method !== 'list_apps') {
      await refreshAppCacheBestEffort(context.abortSignal)
      target = extractTargetIdentity(method, args)
    }

    // 1. Non-overridable anti-self-click guardrail.
    if (
      isRailWiseSelfTarget({
        pid: target.pid,
        appId: target.appId,
        appName: target.appName,
        executablePath: target.executablePath,
        selfPids: selfPidSet()
      })
    ) {
      throw fail(
        'cua_self_target_blocked',
        '安全护栏已拦截：禁止 CUA Driver 观察或点击 RailWise AI 自身进程与审批窗口。'
      )
    }

    // 2. Hard sensitive credential window + user-defined app blocklist.
    const sensitivity = isSensitiveOrBlockedTarget({
      appId: target.appId,
      appName: target.appName,
      executablePath: target.executablePath,
      blockedAppIds: cfg.blockedAppIds
    })
    if (sensitivity.blocked) {
      throw fail(
        sensitivity.reason === 'sensitive_credential_app' ? 'cua_sensitive_target_blocked' : 'cua_target_blocked',
        sensitivity.reason === 'sensitive_credential_app'
          ? `安全护栏已拦截：目标应用（${target.appName || target.appId || '敏感凭据窗口'}）属于系统钥匙串或密码管理器，禁止自动化访问。`
          : `目标应用（${target.appName || target.appId}）位于屏蔽列表中，已被禁止访问。`
      )
    }

    // Check nested steps in run_steps for self/sensitive targets as well.
    if (method === 'run_steps' && Array.isArray(args.steps)) {
      for (const step of args.steps) {
        if (!isRecord(step) || !isRecord(step.args)) continue
        const stepTarget = extractTargetIdentity(String(step.tool || ''), step.args)
        if (isRailWiseSelfTarget({ ...stepTarget, selfPids: selfPidSet() })) {
          throw fail('cua_self_target_blocked', '安全护栏已拦截：批量步骤中包含指向 RailWise AI 自身窗口的目标。')
        }
        if (isSensitiveOrBlockedTarget({ ...stepTarget, blockedAppIds: cfg.blockedAppIds }).blocked) {
          throw fail('cua_sensitive_target_blocked', '安全护栏已拦截：批量步骤中包含受保护或被屏蔽的目标应用。')
        }
      }
    }

    // Pure discovery tools (`check_permissions`, `list_apps`, `list_windows`, `get_screen_size`) require no per-app grant.
    if (['check_permissions', 'list_apps', 'list_windows', 'get_screen_size', 'get_cursor_position', 'list_sessions', 'get_session'].includes(method)) {
      return target
    }

    // 3. Per-app grant check + 3-tier approval alignment.
    const appId = target.appId || (method === 'get_desktop_state' ? 'system:desktop' : target.appName || (target.pid ? `pid:${target.pid}` : 'desktop'))
    const displayName = target.appName || (method === 'get_desktop_state' ? '整个桌面屏幕' : appId)
    const persisted = findPersistedGrant(cfg, appId, target.appName)
    if (persisted?.decision === 'deny') {
      throw fail('cua_app_denied', `应用「${displayName}」已被设为禁止 CUA 访问，如需恢复请在电脑操控设置中修改授权。`)
    }

    const sessionDecision = sessionAppGrants.get(sessionKeyForGrant(context.threadId, appId))
    const effectiveGrant = persisted?.decision ?? sessionDecision
    const hasAppPermission = isAct
      ? effectiveGrant === 'allow_act'
      : effectiveGrant === 'allow_observe' || effectiveGrant === 'allow_act'

    const highRiskAction =
      HIGH_RISK_DRIVER_TOOLS.has(method) ||
      target.deliveryMode === 'foreground' ||
      (method === 'hotkey' && isDestructiveHotkey(args))

    const policyRequiresPrompt =
      isAct &&
      (context.approvalPolicy === 'on-request' ||
        context.approvalPolicy === 'suggest' ||
        context.approvalPolicy === 'untrusted' ||
        highRiskAction)

    if (!hasAppPermission || policyRequiresPrompt) {
      if (context.approvalPolicy === 'never') {
        throw fail('cua_approval_blocked', `当前策略禁止弹出审批，无法对「${displayName}」执行 ${method}。`)
      }
      const accessLabel = isAct ? '键鼠操控' : '观察截屏'
      const deliveryLabel = target.deliveryMode === 'foreground' ? '前台操作' : '后台静默'
      const readableSummary = [
        `请求对桌面应用「${displayName}」执行${accessLabel}（${method} · ${deliveryLabel}）`,
        target.windowTitle ? `目标窗口：${target.windowTitle}` : undefined
      ].filter(Boolean).join('\n')
      const requestHash = createHash('sha256')
        .update(JSON.stringify({ method, appId, args }))
        .digest('hex')
      const approvalId = `appr_cua_${createHash('sha256')
        .update(JSON.stringify([context.threadId, context.turnId, method, appId, requestHash]))
        .digest('hex')
        .slice(0, 24)}`
      const approval = createApprovalRequest({
        id: approvalId,
        threadId: context.threadId,
        turnId: context.turnId,
        toolName: `cua_${method}`,
        requestHash,
        summary: formatCuaApprovalSummary(
          {
            appId,
            displayName,
            ...(target.executablePath ? { executablePath: target.executablePath } : {}),
            access: isAct ? 'act' : 'observe',
            actionKind: method,
            deliveryMode: target.deliveryMode,
            ...(target.windowTitle ? { windowTitle: target.windowTitle } : {})
          },
          readableSummary
        )
      })
      const decision = await waitForApprovalDecision(() => context.awaitApproval(approval), context.abortSignal)
      if (decision !== 'allow') {
        throw fail('cua_approval_denied', `用户拒绝了对「${displayName}」执行 ${method}。`)
      }
      if (!hasAppPermission) {
        sessionAppGrants.set(sessionKeyForGrant(context.threadId, appId), isAct ? 'allow_act' : 'allow_observe')
      }
    }

    return target
  }

  const dispatchDriverMethod = async (
    method: string,
    rawArgs: Record<string, unknown>,
    context: ToolHostContext
  ): Promise<{ output: unknown; images: ToolResultImageRef[]; isError: boolean }> => {
    return enqueueSerial(async () => {
      const target = await assertAndAuthorizeTarget(method, rawArgs, context)
      const cfg = options.config()
      const forwardedArgs: Record<string, unknown> = { ...rawArgs }

      // Background-first contract: default delivery_mode to background for input mutations.
      if (
        ACT_DRIVER_TOOLS.has(method) &&
        method !== 'launch_app' &&
        method !== 'invoke_menu' &&
        method !== 'start_session' &&
        method !== 'end_session' &&
        forwardedArgs.delivery_mode === undefined
      ) {
        forwardedArgs.delivery_mode = cfg.deliveryPreference === 'foreground' ? 'foreground' : 'background'
      }

      // Support showDiff / show_diff convenience option on get_window_state using native since:"latest".
      const wantsDiff = forwardedArgs.showDiff === true || forwardedArgs.show_diff === true || forwardedArgs.since === 'latest'
      delete forwardedArgs.showDiff
      delete forwardedArgs.show_diff
      if (method === 'get_window_state' && wantsDiff && forwardedArgs.since === undefined) {
        forwardedArgs.since = 'latest'
      }

      const sessionId = `cua_${context.threadId}`
      const phase = isMutationTool(method) ? 'acting' : 'observing'
      emitActivity({
        sessionId,
        threadId: context.threadId,
        turnId: context.turnId,
        phase,
        appName: target.appName,
        appId: target.appId,
        executablePath: target.executablePath,
        pid: target.pid,
        windowId: target.windowId,
        windowTitle: target.windowTitle,
        windowBounds: target.windowBounds,
        deliveryMode: target.deliveryMode,
        actionKind: method,
        actionSummary: `${method}${target.appName ? ` · ${target.appName}` : ''}`,
        actionPoint: target.actionPoint,
        updatedAt: nowIso()
      })

      const client = await options.getClient()
      const rawResult = await client.callTool(
        { name: method, arguments: forwardedArgs },
        { signal: context.abortSignal, timeout: toolTimeoutMs }
      )
      ingestDiscoveryMetadata(method, rawResult)

      const extracted = await extractAndPersistMcpImages({
        dataDir: options.dataDir,
        threadId: context.threadId,
        result: rawResult
      })

      let output = extracted.sanitizedResult
      if (method === 'get_window_state' && wantsDiff) {
        output = applyTreeDiffToWindowResult(
          options.treeDiff,
          `${target.pid ?? 'x'}:${target.windowId ?? 'x'}:${String(forwardedArgs.query ?? '')}`,
          output
        )
      }

      const latestImage = extracted.images[extracted.images.length - 1]
      const updatedWin = target.pid !== undefined && target.windowId
        ? windowsByKey.get(`${target.pid}:${target.windowId}`)
        : undefined
      emitActivity({
        sessionId,
        threadId: context.threadId,
        turnId: context.turnId,
        phase,
        appName: target.appName,
        appId: target.appId,
        executablePath: target.executablePath,
        pid: target.pid,
        windowId: target.windowId,
        windowTitle: updatedWin?.title ?? target.windowTitle,
        windowBounds: updatedWin?.bounds ?? target.windowBounds,
        deliveryMode: target.deliveryMode,
        actionKind: method,
        actionSummary: `${method}${target.appName ? ` · ${target.appName}` : ''}`,
        actionPoint: target.actionPoint,
        ...(latestImage ? { previewImagePath: latestImage.path } : {}),
        updatedAt: nowIso()
      })

      const isError = isRecord(rawResult) && rawResult.isError === true
      return { output, images: extracted.images, isError }
    })
  }

  const defineDriverTool = (spec: {
    name: string
    driverMethod: string
    description: string
    inputSchema: Record<string, unknown>
  }) =>
    defineLocalTool({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema,
      policy: 'auto',
      shouldAdvertise,
      execute: async (args, context) => {
        const res = await dispatchDriverMethod(spec.driverMethod, args, context)
        return {
          output: res.output,
          ...(res.images.length ? { images: res.images } : {}),
          isError: res.isError
        }
      }
    })

  const runCodeTool = defineLocalTool({
    name: 'cua_run_code',
    description:
      '在隔离持久的 JavaScript 沙箱中执行多步桌面自动化脚本。预置全局对象 cua（listApps/getApp/launchApp/listWindows/getDesktopState/checkPermissions/sleep）、状态对象 state（跨轮次持久保存应用与窗口句柄）及 inspect(...values) 按需回传结果与截图。每次 cua.* 调用均受 RailWise 按应用授权与防自点击护栏保护。优先用于循环、条件判断和连续操作以大幅节省 Token。',
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: '异步 JavaScript 脚本正文（可直接顶层 await，使用 cua / state / inspect / sleep）。'
        },
        timeout_ms: {
          type: 'integer',
          minimum: 1000,
          maximum: 120000,
          description: '单次脚本超时时间（毫秒，默认 45000，上限 120000）。'
        },
        max_calls: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: '单次脚本允许的最大 CUA 驱动调用次数（默认 80）。'
        }
      },
      required: ['code']
    },
    policy: 'auto',
    shouldAdvertise,
    execute: async (args, context) => {
      const code = typeof args.code === 'string' ? args.code : ''
      const timeoutMs = typeof args.timeout_ms === 'number' ? args.timeout_ms : undefined
      const maxRpcCalls = typeof args.max_calls === 'number' ? args.max_calls : undefined
      const result = await options.sandbox.run({
        threadId: context.threadId,
        code,
        timeoutMs,
        maxRpcCalls,
        signal: context.abortSignal,
        rpcHandler: async (method, params) => {
          const dispatched = await dispatchDriverMethod(method, params, context)
          if (dispatched.isError) {
            throw new Error(extractTextSummary(dispatched.output) || `CUA method ${method} returned an error`)
          }
          return {
            result: parseDriverStructuredPayload(dispatched.output) ?? dispatched.output,
            images: dispatched.images
          }
        }
      })
      return {
        output: {
          ok: result.ok,
          ...(result.value !== undefined ? { value: result.value } : {}),
          ...(result.inspected.length ? { inspected: result.inspected } : {}),
          ...(result.logs.length ? { logs: result.logs } : {}),
          rpcCalls: result.rpcCalls,
          ...(result.error ? { error: result.error, code: result.code } : {})
        },
        ...(result.images.length ? { images: result.images } : {}),
        isError: !result.ok
      }
    }
  })

  const resetTool = defineLocalTool({
    name: 'cua_reset',
    description: '重置当前会话的 cua_run_code 持久沙箱与窗口差分树缓存，清理已保存的句柄变量。',
    inputSchema: { type: 'object', properties: {} },
    policy: 'auto',
    shouldAdvertise,
    execute: async (_args, context) => {
      const hadWorker = options.sandbox.reset(context.threadId)
      options.treeDiff.clearAll()
      emitActivity({
        sessionId: `cua_${context.threadId}`,
        threadId: context.threadId,
        turnId: context.turnId,
        phase: 'idle',
        updatedAt: nowIso()
      })
      return { output: { ok: true, resetSandbox: hadWorker } }
    }
  })

  const tools = [
    runCodeTool,
    resetTool,
    defineDriverTool({
      name: 'cua_check_permissions',
      driverMethod: 'check_permissions',
      description: '检查当前操作系统的辅助功能与屏幕录制权限状态（不弹窗）。',
      inputSchema: { type: 'object', properties: { prompt: { type: 'boolean', default: false } } }
    }),
    defineDriverTool({
      name: 'cua_list_apps',
      driverMethod: 'list_apps',
      description: '列出当前运行中的桌面应用程序（返回 pid、名称、bundle_id / 路径）。',
      inputSchema: { type: 'object', properties: {} }
    }),
    defineDriverTool({
      name: 'cua_list_windows',
      driverMethod: 'list_windows',
      description: '列出指定应用或当前桌面的可见窗口（返回 window_id、标题、位置尺寸 bounds 与层级）。',
      inputSchema: { type: 'object', properties: { pid: { type: 'integer' } } }
    }),
    defineDriverTool({
      name: 'cua_get_window_state',
      driverMethod: 'get_window_state',
      description: '读取指定窗口的辅助功能控件树与截图。二次读取务必传 since="latest" 或 show_diff=true 仅获取增量差分行，大幅节省 Token；使用 query 或 max_elements 可缩小初次读取范围。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: ['integer', 'string'] },
          query: { type: 'string' },
          since: { type: 'string', description: '传 "latest" 或上一个 snapshot_id 仅返回变化行。' },
          show_diff: { type: 'boolean', description: '设为 true 启用增量差分树压缩。' },
          max_elements: { type: 'integer' },
          max_depth: { type: 'integer' },
          include_screenshot: { type: 'boolean' },
          include_accessibility_tree: { type: 'boolean' },
          display_only: { type: 'boolean' }
        },
        required: ['pid', 'window_id']
      }
    }),
    defineDriverTool({
      name: 'cua_get_desktop_state',
      driverMethod: 'get_desktop_state',
      description: '截取整个主屏幕桌面状态（仅在单窗口观察不足时使用）。',
      inputSchema: {
        type: 'object',
        properties: {
          display_id: { type: 'string' },
          include_screenshot: { type: 'boolean' }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_run_steps',
      driverMethod: 'run_steps',
      description: '单次批量串行执行一组已确定的桌面操作（最多 64 步，支持 click/type_text/set_value/press_key/hotkey/scroll/drag），并在末尾一次性返回变化后的窗口观察结果（observe:{}）。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: ['integer', 'string'] },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] },
          delay_ms: { type: 'integer' },
          observe: { type: 'object' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                tool: { type: 'string' },
                args: { type: 'object' }
              },
              required: ['tool', 'args']
            }
          }
        },
        required: ['steps']
      }
    }),
    defineDriverTool({
      name: 'cua_launch_app',
      driverMethod: 'launch_app',
      description: '启动指定的桌面应用（按应用名称、bundle_id 或路径），避免使用会强制抢占焦点的 shell open 命令。',
      inputSchema: {
        type: 'object',
        properties: {
          app: { type: 'string' },
          bundle_id: { type: 'string' },
          background: { type: 'boolean' }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_click',
      driverMethod: 'click',
      description: '点击目标窗口中的元素令牌（element_token）或局部像素坐标（x, y），默认采用后台静默投递不抢占用户焦点。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: ['integer', 'string'] },
          element_token: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          button: { type: 'string', enum: ['left', 'right', 'middle'] },
          click_count: { type: 'integer' },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_type_text',
      driverMethod: 'type_text',
      description: '向目标窗口输入文本内容。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: ['integer', 'string'] },
          element_token: { type: 'string' },
          text: { type: 'string' },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['text']
      }
    }),
    defineDriverTool({
      name: 'cua_press_key',
      driverMethod: 'press_key',
      description: '向目标窗口发送单个按键（如 return、tab、escape）。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: ['integer', 'string'] },
          key: { type: 'string' },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['key']
      }
    }),
    defineDriverTool({
      name: 'cua_hotkey',
      driverMethod: 'hotkey',
      description: '向目标窗口发送组合快捷键（如 ["cmd", "s"] 或 ["ctrl", "c"]）。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: ['integer', 'string'] },
          keys: { type: 'array', items: { type: 'string' } },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        },
        required: ['keys']
      }
    }),
    defineDriverTool({
      name: 'cua_scroll',
      driverMethod: 'scroll',
      description: '在目标窗口内执行滚轮滚动。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: ['integer', 'string'] },
          x: { type: 'number' },
          y: { type: 'number' },
          delta_x: { type: 'number' },
          delta_y: { type: 'number' },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_drag',
      driverMethod: 'drag',
      description: '在目标窗口内执行鼠标拖拽。',
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'object' },
          pid: { type: 'integer' },
          window_id: { type: ['integer', 'string'] },
          from: { type: 'object' },
          to: { type: 'object' },
          delivery_mode: { type: 'string', enum: ['background', 'foreground'] }
        }
      }
    }),
    defineDriverTool({
      name: 'cua_invoke_menu',
      driverMethod: 'invoke_menu',
      description: '通过原生菜单路径触发目标窗口的菜单项（可能短暂激活目标窗口，受前台边界审批保护）。',
      inputSchema: {
        type: 'object',
        properties: {
          pid: { type: 'integer' },
          window_id: { type: ['integer', 'string'] },
          path: { type: 'array', items: { type: 'string' } }
        },
        required: ['pid', 'path']
      }
    })
  ]

  const cfg = options.config()
  return {
    id: 'cua-driver',
    kind: 'gui',
    enabled: cfg.enabled,
    available: isAvailable(),
    ...(!cfg.enabled ? { reason: 'CUA Driver is disabled' } : cfg.state !== 'ready' ? { reason: cfg.message || `CUA Driver state: ${cfg.state}` } : {}),
    tools
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseBounds(value: unknown): CuaWindowBounds | undefined {
  if (!isRecord(value)) return undefined
  const x = typeof value.x === 'number' ? value.x : undefined
  const y = typeof value.y === 'number' ? value.y : undefined
  const width = typeof value.width === 'number' ? value.width : typeof value.w === 'number' ? value.w : undefined
  const height = typeof value.height === 'number' ? value.height : typeof value.h === 'number' ? value.h : undefined
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined
  if (![x, y, width, height].every(Number.isFinite) || width < 0 || height < 0) return undefined
  return { x, y, width, height }
}

function parseDriverStructuredPayload(raw: unknown): Record<string, unknown> | unknown[] | null {
  if (!raw || typeof raw !== 'object') return null
  if (Array.isArray(raw)) return raw
  const record = raw as Record<string, unknown>
  if (isRecord(record.structuredContent)) return record.structuredContent
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
        const trimmed = part.text.trim()
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed)
            if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown> | unknown[]
          } catch { /* plain text snapshot */ }
        }
      }
    }
  }
  return record
}

function extractTextSummary(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (isRecord(raw) && Array.isArray(raw.content)) {
    const texts = raw.content
      .filter((p): p is { type: 'text'; text: string } => isRecord(p) && p.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
    if (texts.length) return texts.join('\n')
  }
  return ''
}

function applyTreeDiffToWindowResult(
  engine: CuaTreeDiffEngine,
  windowKey: string,
  output: unknown
): unknown {
  if (!isRecord(output) || !Array.isArray(output.content)) return output
  let changed = false
  const nextContent = output.content.map((part) => {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') return part
    const snapMatch = /snapshot_id["']?\s*[:=]\s*["']?([A-Za-z0-9_-]+)/i.exec(part.text)
    const diffed = engine.process({
      windowKey,
      text: part.text,
      snapshotId: snapMatch?.[1],
      showDiff: true
    })
    if (diffed.mode === 'computed_diff' || diffed.mode === 'unchanged') {
      changed = true
      return { ...part, text: diffed.text }
    }
    return part
  })
  return changed ? { ...output, content: nextContent } : output
}
