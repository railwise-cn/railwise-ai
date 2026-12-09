import { useEffect, useState, type ReactElement } from 'react'
import {
  CLAW_MODEL_IDS,
  getManagedRuntimeSettings,
  type AppSettingsPatch,
  type AppSettingsV1,
  type ClawImAgentProfileV1,
  type ClawImChannelV1,
  type ClawModel
} from '@shared/app-settings'
import { isVisibleComposerModelIdForProvider } from '@shared/default-composer-models'
import { SettingsCard, SettingRow, Toggle } from './settings-controls'
import { AccessibleSelect } from './ui/AccessibleSelect'

type ClawSettingsContext = {
  t: (key: string, values?: Record<string, unknown>) => string
  form: AppSettingsV1
  update: (partial: AppSettingsPatch) => void
  selectControlClass: string
  pickClawWorkspace: () => Promise<void>
  resetClawWorkspaceToDefault: () => void
  clawWorkspacePickerError: string | null
}

type ClawAgentProfileField = keyof ClawImAgentProfileV1

const profileFields: Array<{
  key: ClawAgentProfileField
  labelKey: string
  placeholderKey: string
  rows: number
}> = [
  { key: 'description', labelKey: 'clawManageAgentDescription', placeholderKey: 'clawManageAgentDescriptionPlaceholder', rows: 2 },
  { key: 'identity', labelKey: 'clawManageAgentIdentity', placeholderKey: 'clawManageAgentIdentityPlaceholder', rows: 4 },
  { key: 'personality', labelKey: 'clawManageAgentPersonality', placeholderKey: 'clawManageAgentPersonalityPlaceholder', rows: 3 },
  { key: 'userContext', labelKey: 'clawManageAgentUserContext', placeholderKey: 'clawManageAgentUserContextPlaceholder', rows: 3 },
  { key: 'replyRules', labelKey: 'clawManageAgentReplyRules', placeholderKey: 'clawManageAgentReplyRulesPlaceholder', rows: 4 }
]

function textInputClass(extra = ''): string {
  return `h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30 ${extra}`
}

function updateChannels(
  form: AppSettingsV1,
  update: (partial: AppSettingsPatch) => void,
  mapper: (channel: ClawImChannelV1) => ClawImChannelV1
): void {
  update({ claw: { channels: form.claw.channels.map(mapper) } })
}

function updateChannel(
  form: AppSettingsV1,
  update: (partial: AppSettingsPatch) => void,
  channelId: string,
  patch: Partial<ClawImChannelV1>
): void {
  const now = new Date().toISOString()
  updateChannels(form, update, (channel) =>
    channel.id === channelId ? { ...channel, ...patch, updatedAt: now } : channel
  )
}

function updateChannelProfile(
  form: AppSettingsV1,
  update: (partial: AppSettingsPatch) => void,
  channel: ClawImChannelV1,
  patch: Partial<ClawImAgentProfileV1>
): void {
  const nextProfile = {
    ...channel.agentProfile,
    ...patch
  }
  updateChannel(form, update, channel.id, {
    label: nextProfile.name.trim() || channel.label,
    agentProfile: nextProfile
  })
}

function channelEffectiveWorkspace(form: AppSettingsV1, channel: ClawImChannelV1): string {
  return channel.workspaceRoot.trim() || form.claw.im.workspaceRoot.trim() || form.workspaceRoot
}

export function ClawSettingsSection({ ctx }: { ctx: ClawSettingsContext }): ReactElement {
  const {
    t,
    form,
    update,
    pickClawWorkspace,
    resetClawWorkspaceToDefault,
    clawWorkspacePickerError
  } = ctx

  const [workspaceRootDraft, setWorkspaceRootDraft] = useState(form.claw.im.workspaceRoot)

  useEffect(() => {
    setWorkspaceRootDraft(form.claw.im.workspaceRoot)
  }, [form.claw.im.workspaceRoot])

  const commitWorkspaceRoot = (): void => {
    const trimmed = workspaceRootDraft.trim()
    if (trimmed !== form.claw.im.workspaceRoot) {
      update({
        claw: {
          im: {
            workspaceRoot: trimmed
          }
        }
      })
    }
  }

  return (
    <>
      <SettingsCard title={t('clawRuntime')}>
        <SettingRow
          title={t('clawEnabled')}
          description={t('clawEnabledDesc')}
          control={
            <Toggle
              ariaLabel={t('clawEnabled')}
              testId="settings-toggle-claw-enabled"
              checked={form.claw.enabled}
              onChange={(value) => update({ claw: { enabled: value } })}
            />
          }
        />
        <SettingRow
          title={t('clawDefaultWorkspace')}
          description={t('clawDefaultWorkspaceDesc')}
          control={
            <div className="w-full min-w-0 md:max-w-xl">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={t('clawDefaultWorkspace')}
                  className={textInputClass('min-w-[180px] flex-1')}
                  value={workspaceRootDraft}
                  onChange={(e) => setWorkspaceRootDraft(e.target.value)}
                  onBlur={commitWorkspaceRoot}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitWorkspaceRoot()
                  }}
                  placeholder={t('clawDefaultWorkspacePlaceholder', { path: form.workspaceRoot })}
                />
                <button
                  type="button"
                  onClick={resetClawWorkspaceToDefault}
                  className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                >
                  {t('clawDefaultWorkspaceReset')}
                </button>
                <button
                  type="button"
                  onClick={() => void pickClawWorkspace()}
                  className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                >
                  {t('browse')}
                </button>
              </div>
              {clawWorkspacePickerError ? (
                <p className="mt-2 text-[13px] leading-5 text-amber-700 dark:text-amber-300">
                  {clawWorkspacePickerError}
                </p>
              ) : null}
            </div>
          }
        />
      </SettingsCard>

      <SettingsCard title={t('clawManageAgents')} className="mt-6">
        {form.claw.channels.length === 0 ? (
          <div className="px-3 py-4 text-[13px] leading-6 text-ds-muted">
            {t('clawManageAgentsEmpty')}
          </div>
        ) : (
          form.claw.channels.map((channel) => {
            const name = channel.agentProfile.name.trim() || channel.label
            return (
              <div key={channel.id} className="px-3 py-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold text-ds-ink">{name}</div>
                    <div className="mt-1 text-[12px] text-ds-faint">
                      {t('clawManageAgentMeta', {
                        provider: channel.provider === 'weixin' ? 'WeChat' : 'Feishu / Lark',
                        model: channel.model,
                        workspace: channelEffectiveWorkspace(form, channel)
                      })}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="whitespace-nowrap text-[12px] font-medium text-ds-muted">
                      {channel.enabled ? t('clawManageAgentEnabled') : t('clawManageAgentDisabled')}
                    </span>
                    <Toggle
                      ariaLabel={`${name} ${t('clawManageAgentEnabled')}`}
                      checked={channel.enabled}
                      onChange={(value) => updateChannel(form, update, channel.id, { enabled: value })}
                    />
                  </div>
                </div>

                <div className="mt-4 grid gap-3 md:grid-cols-2">
                  <label className="block min-w-0">
                    <span className="mb-1.5 block text-[12px] font-semibold text-ds-muted">
                      {t('clawManageAgentName')}
                    </span>
                    <input
                      className={textInputClass()}
                      value={channel.agentProfile.name}
                      onChange={(e) => updateChannelProfile(form, update, channel, { name: e.target.value })}
                      placeholder={t('clawManageAgentNamePlaceholder')}
                    />
                  </label>
                  <div className="block min-w-0">
                    <span className="mb-1.5 block text-[12px] font-semibold text-ds-muted">
                      {t('clawModel')}
                    </span>
                    <AccessibleSelect
                      ariaLabel={`${name} ${t('clawModel')}`}
                      testId={`settings-select-claw-model-${channel.id}`}
                      value={channel.model}
                      options={CLAW_MODEL_IDS.filter((model) => isVisibleComposerModelIdForProvider(
                        model,
                        getManagedRuntimeSettings(form).providerId
                      )).map((model) => ({ value: model, label: model }))}
                      onChange={(model) => updateChannel(form, update, channel.id, { model: model as ClawModel })}
                    />
                  </div>
                  <label className="block min-w-0 md:col-span-2">
                    <span className="mb-1.5 block text-[12px] font-semibold text-ds-muted">
                      {t('clawWorkspaceOverride')}
                    </span>
                    <input
                      className={textInputClass()}
                      value={channel.workspaceRoot}
                      onChange={(e) => updateChannel(form, update, channel.id, { workspaceRoot: e.target.value })}
                      placeholder={t('clawWorkspaceInherit', {
                        path: form.claw.im.workspaceRoot.trim() || form.workspaceRoot
                      })}
                    />
                  </label>
                </div>

                <div className="mt-4 grid gap-3">
                  {profileFields.map((field) => (
                    <label key={field.key} className="block min-w-0">
                      <span className="mb-1.5 block text-[12px] font-semibold text-ds-muted">
                        {t(field.labelKey)}
                      </span>
                      <textarea
                        className={textInputClass('!h-auto py-2 resize-y leading-5')}
                        rows={field.rows}
                        value={channel.agentProfile[field.key]}
                        onChange={(e) => updateChannelProfile(form, update, channel, { [field.key]: e.target.value })}
                        placeholder={t(field.placeholderKey)}
                      />
                    </label>
                  ))}
                </div>
              </div>
            )
          })
        )}
      </SettingsCard>
    </>
  )
}
