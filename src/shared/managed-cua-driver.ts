import type {
  CuaActivitySnapshot,
  CuaAppGrant,
  CuaAppGrantDecision,
  CuaDriverCapabilityConfig,
  CuaDriverDeliveryPreference,
  CuaDriverExecutionMode,
  CuaDriverSource
} from '../../kun/src/contracts/cua-driver.js'

export type CuaDragTargetInfo = {
  supported: boolean
  appPath?: string
  appName: string
  bundleId: string
  iconDataUrl?: string | null
  isPackagedApp: boolean
}

export type CuaDriverSelfTestResult = {
  ok: boolean
  checkedAt: string
  executablePath?: string
  responsibleBundleId?: string
  responsibleExecutable?: string
  accessibility: boolean
  screenRecording: boolean
  screenRecordingNeedsRestart: boolean
  appCount?: number
  message: string
}

export type CuaOsPermissionStatus = {
  platform: 'darwin' | 'win32' | 'linux' | 'other'
  accessibility: 'granted' | 'denied' | 'not_applicable' | 'unknown'
  screenRecording: 'granted' | 'denied' | 'restricted' | 'not_determined' | 'not_applicable' | 'unknown'
  uiAutomationReady: boolean
  ready: boolean
  guidance?: string
  screenRecordingNeedsRestart?: boolean
  dragTarget?: CuaDragTargetInfo
}

export type SystemCuaDriverInstallation = {
  found: boolean
  executablePath?: string
  version?: string
  appBundleFound?: boolean
}

export type ManagedCuaDriverStatus = CuaDriverCapabilityConfig & {
  permissions: CuaOsPermissionStatus
  systemInstallation: SystemCuaDriverInstallation
}

export type ManagedCuaDriverResult = {
  ok: boolean
  status: ManagedCuaDriverStatus
  message?: string
  runtimeSynced?: boolean
}

export type CuaDriverConfigureRequest = {
  enabled: boolean
  source?: CuaDriverSource
  executionMode: CuaDriverExecutionMode
  deliveryPreference: CuaDriverDeliveryPreference
  showVisualOverlay: boolean
  showLivePreview: boolean
  blockedAppIds: string[]
  expectedRevision: number
}

export type CuaDriverUpsertAppGrantRequest = {
  appId: string
  displayName: string
  executablePath?: string
  decision: CuaAppGrantDecision
  expectedRevision?: number
}

export type CuaDriverRevokeAppGrantRequest = {
  appId: string
  expectedRevision?: number
}

export type CuaDriverPermissionPane = 'accessibility' | 'screen'

export type CuaDriverEmergencyStopResult = {
  ok: boolean
  stopped: boolean
  clearedThreadId?: string
  clearedTurnId?: string
  message?: string
}

export type CuaApprovalMetadata = {
  appId: string
  displayName: string
  executablePath?: string
  access: 'observe' | 'act'
  actionKind: string
  deliveryMode: 'background' | 'foreground'
  windowTitle?: string
}

export const CUA_APPROVAL_META_PREFIX = '[CUA_APPROVAL_META]'

export function parseCuaApprovalSummary(summary: string): { text: string; meta?: CuaApprovalMetadata } {
  const idx = summary.indexOf(CUA_APPROVAL_META_PREFIX)
  if (idx < 0) return { text: summary }
  const text = summary.slice(0, idx).trim()
  const rawJson = summary.slice(idx + CUA_APPROVAL_META_PREFIX.length).trim()
  try {
    const parsed = JSON.parse(rawJson) as CuaApprovalMetadata
    if (parsed && typeof parsed.appId === 'string' && typeof parsed.displayName === 'string') {
      return { text, meta: parsed }
    }
  } catch { /* fall through */ }
  return { text }
}

export type {
  CuaActivitySnapshot,
  CuaAppGrant,
  CuaAppGrantDecision,
  CuaDriverCapabilityConfig,
  CuaDriverDeliveryPreference,
  CuaDriverExecutionMode,
  CuaDriverSource
}
