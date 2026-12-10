// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  defaultClawSettings,
  defaultKeyboardShortcuts,
  defaultManagedRuntimeSettings,
  defaultModelProviderSettings,
  defaultScheduleSettings,
  defaultWriteSettings,
  type AppSettingsV1
} from '@shared/app-settings'
import { ClawSettingsSection } from './settings-section-claw'

const labels: Record<string, string> = {
  clawRuntime: 'Phone connection',
  clawEnabled: 'Enable phone connection',
  clawEnabledDesc: 'Enable phone connection description',
  clawDefaultWorkspace: 'Default phone workspace',
  clawDefaultWorkspaceDesc: 'Default phone workspace description',
  clawDefaultWorkspacePlaceholder: 'Inherit {{path}}',
  clawDefaultWorkspaceReset: 'Use GUI default',
  browse: 'Browse',
  clawManageAgents: 'Connected phone agents',
  clawManageAgentsEmpty: 'No phone agents',
  clawManageAgentMeta: '{{provider}} {{model}} {{workspace}}',
  clawManageAgentEnabled: 'Enabled',
  clawManageAgentDisabled: 'Disabled',
  clawManageAgentName: 'Agent name',
  clawManageAgentNamePlaceholder: 'Agent name placeholder',
  clawModel: 'Model',
  clawWorkspaceOverride: 'Workspace override',
  clawWorkspaceInherit: 'Use default workspace: {{path}}',
  clawManageAgentDescription: 'Short description',
  clawManageAgentDescriptionPlaceholder: 'Short description placeholder',
  clawManageAgentIdentity: 'Role definition',
  clawManageAgentIdentityPlaceholder: 'Role definition placeholder',
  clawManageAgentPersonality: 'Personality',
  clawManageAgentPersonalityPlaceholder: 'Personality placeholder',
  clawManageAgentUserContext: 'User context',
  clawManageAgentUserContextPlaceholder: 'User context placeholder',
  clawManageAgentReplyRules: 'Reply rules',
  clawManageAgentReplyRulesPlaceholder: 'Reply rules placeholder'
}

function t(key: string, values?: Record<string, unknown>): string {
  let label = labels[key] ?? key
  for (const [name, value] of Object.entries(values ?? {})) {
    label = label.replace(`{{${name}}}`, String(value))
  }
  return label
}

function buildSettings(): AppSettingsV1 {
  const settings: AppSettingsV1 = {
    version: 1,
    locale: 'en',
    theme: 'system',
    uiFontScale: 'medium',
    provider: defaultModelProviderSettings(),
    agents: { kun: defaultManagedRuntimeSettings() },
    workspaceRoot: '/tmp/workspace',
    log: { enabled: true, retentionDays: 7 },
    notifications: { turnComplete: true },
    appBehavior: { openAtLogin: false, startMinimized: false, closeToTray: false },
    keyboardShortcuts: defaultKeyboardShortcuts(),
    write: defaultWriteSettings(),
    claw: defaultClawSettings(),
    schedule: defaultScheduleSettings(),
    guiUpdate: { channel: 'stable' },
    codePromptPrefix: ''
  }
  settings.claw.enabled = true
  settings.claw.im.workspaceRoot = '/tmp/claw'
  settings.claw.channels = [
    {
      id: 'channel_1',
      provider: 'feishu',
      label: 'Team helper',
      enabled: true,
      model: 'auto',
      threadId: 'thr_1',
      workspaceRoot: '',
      agentProfile: {
        name: 'Team helper',
        description: 'Handles team chat requests',
        identity: 'You are the project assistant.',
        personality: 'Concise and practical.',
        userContext: 'The user coordinates product and engineering.',
        replyRules: 'Start with the conclusion.'
      },
      conversations: [],
      createdAt: '2026-06-03T00:00:00.000Z',
      updatedAt: '2026-06-03T00:00:00.000Z'
    }
  ]
  return settings
}

function withWeixinChannel(settings: AppSettingsV1): AppSettingsV1 {
  const channel = settings.claw.channels[0]!
  return {
    ...settings,
    claw: {
      ...settings.claw,
      channels: [{
        ...channel,
        id: 'channel_weixin',
        provider: 'weixin',
        platformCredential: {
          kind: 'weixin',
          accountId: 'wx-test',
          createdAt: '2026-08-15T00:00:00.000Z'
        }
      }]
    }
  }
}

describe('ClawSettingsSection', () => {
  it('renders connected phone agent management fields', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          createElement(ClawSettingsSection, {
            ctx: {
              t,
              form: buildSettings(),
              update: vi.fn(),
              selectControlClass: 'select-control',
              pickClawWorkspace: async () => undefined,
              resetClawWorkspaceToDefault: () => undefined,
              clawWorkspacePickerError: null
            }
          })
        )
      )

      const text = container.textContent ?? ''
      expect(text).toContain('Connected phone agents')
      expect(text).toContain('Team helper')
      expect(text).toContain('Role definition')
      expect(text).toContain('You are the project assistant.')
      expect(text).toContain('Personality')
      expect(text).toContain('Reply rules')
      expect(text).toContain('Start with the conclusion.')
      expect(container.querySelectorAll('select')).toHaveLength(0)

      const modelSelect = container.querySelector<HTMLButtonElement>('[data-testid="settings-select-claw-model-channel_1"]')!
      expect(modelSelect).toBeTruthy()
      await act(async () => modelSelect.click())
      const optionValues = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].map((opt) => opt.getAttribute('data-value'))
      expect(optionValues).toContain('deepseek-flash')
      expect(optionValues).not.toContain('deepseek-v4-pro')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('keeps legacy-looking model ids visible for a custom provider', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const form = buildSettings()
    form.agents.kun.providerId = 'custom-provider'
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          createElement(ClawSettingsSection, {
            ctx: {
              t,
              form,
              update: vi.fn(),
              selectControlClass: 'select-control',
              pickClawWorkspace: async () => undefined,
              resetClawWorkspaceToDefault: () => undefined,
              clawWorkspacePickerError: null
            }
          })
        )
      )

      const modelSelect = container.querySelector<HTMLButtonElement>('[data-testid="settings-select-claw-model-channel_1"]')!
      await act(async () => modelSelect.click())
      const optionValues = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].map((opt) => opt.getAttribute('data-value'))
      expect(optionValues).toContain('deepseek-v4-pro')
      expect(optionValues).toContain('deepseek-v4-flash')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('labels a WeChat phone agent as WeChat instead of Feishu / Lark', () => {
    const html = renderToStaticMarkup(
      createElement(ClawSettingsSection, {
        ctx: {
          t,
          form: withWeixinChannel(buildSettings()),
          update: vi.fn(),
          selectControlClass: 'select-control',
          pickClawWorkspace: async () => undefined,
          resetClawWorkspaceToDefault: () => undefined,
          clawWorkspacePickerError: null
        }
      })
    )

    expect(html).toContain('WeChat auto /tmp/claw')
    expect(html).not.toContain('Feishu / Lark auto /tmp/claw')
  })
})
