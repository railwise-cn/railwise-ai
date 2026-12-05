import type { ApprovalPolicy, SandboxMode } from './app-settings-types'
import type { WorkspaceTrustLevel } from './agent-workbench'

export type PermissionPresetId = 'default' | 'full-access' | 'read-only'

export type PermissionPresetSpec = {
  id: PermissionPresetId
  approvalPolicy: ApprovalPolicy
  sandboxMode: SandboxMode
  workspaceTrust: WorkspaceTrustLevel
}

export const PERMISSION_PRESETS: readonly PermissionPresetSpec[] = [
  {
    id: 'default',
    approvalPolicy: 'on-request',
    sandboxMode: 'workspace-write',
    workspaceTrust: 'workspace-write'
  },
  {
    id: 'full-access',
    approvalPolicy: 'auto',
    sandboxMode: 'danger-full-access',
    workspaceTrust: 'full-access'
  },
  {
    id: 'read-only',
    approvalPolicy: 'suggest',
    sandboxMode: 'read-only',
    workspaceTrust: 'read-only'
  }
] as const

export function permissionPresetSpec(id: PermissionPresetId): PermissionPresetSpec {
  return PERMISSION_PRESETS.find((item) => item.id === id) ?? PERMISSION_PRESETS[0]
}

/**
 * Maps underlying runtime approvalPolicy + sandboxMode into one of the three
 * user-facing Codex/Antigravity-style presets so users never have to decipher
 * an 80-combination policy matrix.
 */
export function inferPermissionPreset(
  approvalPolicy: ApprovalPolicy,
  sandboxMode: SandboxMode
): PermissionPresetId {
  if (sandboxMode === 'read-only' || approvalPolicy === 'never' || approvalPolicy === 'suggest') {
    return 'read-only'
  }
  if (sandboxMode === 'danger-full-access' && approvalPolicy === 'auto') {
    return 'full-access'
  }
  return 'default'
}
