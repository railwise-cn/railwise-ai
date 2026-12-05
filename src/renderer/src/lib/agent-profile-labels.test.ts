import { describe, expect, it } from 'vitest'
import { inferPermissionPreset, permissionPresetSpec } from '@shared/permission-presets'
import { localizeAgentName, localizeAgentProfile } from './agent-profile-labels'

describe('permission presets and agent profile localization', () => {
  it('maps runtime policies into the 3 Codex/Antigravity presets cleanly', () => {
    expect(inferPermissionPreset('on-request', 'workspace-write')).toBe('default')
    expect(inferPermissionPreset('untrusted', 'workspace-write')).toBe('default')
    expect(inferPermissionPreset('auto', 'danger-full-access')).toBe('full-access')
    expect(inferPermissionPreset('suggest', 'read-only')).toBe('read-only')
    expect(inferPermissionPreset('never', 'workspace-write')).toBe('read-only')

    expect(permissionPresetSpec('default')).toEqual({
      id: 'default',
      approvalPolicy: 'on-request',
      sandboxMode: 'workspace-write',
      workspaceTrust: 'workspace-write'
    })
    expect(permissionPresetSpec('full-access')).toEqual({
      id: 'full-access',
      approvalPolicy: 'auto',
      sandboxMode: 'danger-full-access',
      workspaceTrust: 'full-access'
    })
    expect(permissionPresetSpec('read-only')).toEqual({
      id: 'read-only',
      approvalPolicy: 'suggest',
      sandboxMode: 'read-only',
      workspaceTrust: 'read-only'
    })
  })

  it('localizes all built-in agent names cleanly without mixing languages and preserves custom profiles', () => {
    expect(localizeAgentName({ id: 'general', name: 'General' }, 'zh-CN')).toBe('通用助手')
    expect(localizeAgentName({ id: 'explore', name: 'Explore' }, 'zh')).toBe('探索分析')
    expect(localizeAgentName({ id: 'review', name: 'Review' }, 'zh')).toBe('审阅校对')
    expect(localizeAgentName({ id: 'research', name: 'Research' }, 'zh')).toBe('深度调研')
    expect(localizeAgentName({ id: 'tender-master', name: '招投标编制专家' }, 'zh')).toBe('招投标编制专家')

    expect(localizeAgentName({ id: 'general', name: 'General' }, 'en-US')).toBe('General')
    expect(localizeAgentName({ id: 'tender-master', name: '招投标编制专家' }, 'en')).toBe('Tender Specialist')

    expect(localizeAgentProfile({ id: 'custom-survey', name: '我的测量助手', role: '自定义角色' }, 'zh')).toEqual({
      name: '我的测量助手',
      role: '自定义角色'
    })
  })
})
