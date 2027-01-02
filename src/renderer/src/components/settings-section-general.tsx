import type { ReactElement } from 'react'
import type {
  ApprovalPolicy,
  AppSettingsV1,
  ConversationViewMode,
  SandboxMode,
  TerminalNotificationKindV1
} from '@shared/app-settings'
import {
  DEFAULT_WRITE_INLINE_COMPLETION_BASE_URL,
  DEFAULT_WRITE_INLINE_COMPLETION_MAX_TOKENS,
  DEFAULT_WRITE_INLINE_COMPLETION_MODEL,
  DEFAULT_WRITE_INLINE_LONG_COMPLETION_MAX_TOKENS,
  DEFAULT_MANAGED_RUNTIME_DATA_DIR,
  WRITE_INLINE_COMPLETION_MODEL_IDS,
  isManagedRuntimeInsecure
} from '@shared/app-settings'
import type { GuiUpdateChannel } from '@shared/gui-update'
import type { SkillRootId } from '../lib/skill-root-preference'
import { FolderOpen, Loader2, PencilLine, RefreshCw, Settings } from 'lucide-react'
import { GuiUpdateControl } from './settings-gui-update'
import { DocumentEngineSettingsCard } from './document-engine-settings-card'
import { OpenCoreLicenseSettingsCard } from './open-core-license-settings-card'
import { WorkspaceMigrationCard } from './workspace-migration-card'
import { WorkspaceTrustControl } from './workspace-trust-control'
import {
  InlineNoticeView,
  SectionJumpButton,
  SettingsCard,
  SettingRow,
  Toggle
} from './settings-controls'
import { AccessibleSelect } from './ui/AccessibleSelect'

const TERMINAL_NOTIFICATION_OPTIONS: Array<{ value: TerminalNotificationKindV1; label: string }> = [
  { value: 'completed', label: 'turnTerminalKind_completed' },
  { value: 'error', label: 'turnTerminalKind_error' },
  { value: 'aborted', label: 'turnTerminalKind_aborted' },
  { value: 'blocked', label: 'turnTerminalKind_blocked' },
  { value: 'max_tokens', label: 'turnTerminalKind_max_tokens' },
  { value: 'waiting_approval', label: 'turnTerminalKind_waiting_approval' }
]

export function GeneralSettingsSection({ ctx }: { ctx: Record<string, any> }): ReactElement {
  const {
    t,
    tCommon,
    form,
    kun,
    update,
    updateKun,
    showRuntimeToken,
    setShowRuntimeToken,
    portError,
    selectControlClass,
    openOnboardingPreview,
    pickWorkspace,
    resetWorkspaceToDefault,
    workspacePickerError,
    guiUpdateInfo,
    checkingGuiUpdate,
    downloadingGuiUpdate,
    installingGuiUpdate,
    guiUpdateDownloaded,
    guiUpdateProgress,
    guiUpdateError,
    guiUpdateErrorDetail,
    checkGuiUpdate,
    downloadGuiUpdate,
    installGuiUpdate,
    logPath,
    logDirOpenError,
    setLogDirOpenError,
    pickWriteWorkspace,
    resetWriteWorkspaceToDefault,
    writeWorkspacePickerError,
    writeInlineBaseUrlInherited,
    effectiveWriteInlineBaseUrl,
    writeInlineModelInherited,
    effectiveWriteInlineModel,
    setWriteDebugModalOpen,
    loadWriteDebugEntries,
    scrollToAgentSection,
    agentsSectionRef,
    skillSectionRef,
    mcpSectionRef,
    permissionsSectionRef,
    selectedSkillRoot,
    skillRootOptions,
    skillRootId,
    setSkillRootId,
    skillNotice,
    openSkillRoot,
    openPlugins,
    mcpConfigPath,
    mcpConfigExists,
    mcpConfigText,
    setMcpConfigText,
    mcpLoading,
    mcpBusy,
    mcpNotice,
    saveMcpConfig,
    loadMcpConfig,
    openMcpConfigDir,
    pickClawWorkspace,
    resetClawWorkspaceToDefault,
    clawWorkspacePickerError,
    splitSettingsList,
    listSettingsText
  } = ctx
  const platform = typeof window !== 'undefined' ? window.workwise?.platform ?? '' : ''
  const openAtLoginSupported = platform === 'win32' || platform === 'darwin'
  const startMinimizedSupported = platform === 'win32'
  const desktopBehavior = form.appBehavior
  const terminalNotifications = form.notifications.turnTerminal ?? {
    enabled: form.notifications.turnComplete,
    kinds: ['completed'] as TerminalNotificationKindV1[],
    suppressActiveThread: false,
    include: [],
    exclude: []
  }
  const updateTerminalNotifications = (patch: Partial<typeof terminalNotifications>): void => {
    update({ notifications: { turnTerminal: patch } })
  }

  return (
            <>
              <SettingsCard title={t('sectionGeneral')}>
                <SettingRow
                  title={t('language')}
                  description={t('languageDesc')}
                  control={
                    <AccessibleSelect<'en' | 'zh'>
                      value={form.locale}
                      ariaLabel={t('language')}
                      testId="settings-select-locale"
                      options={[
                        { value: 'en', label: 'English' },
                        { value: 'zh', label: '简体中文' }
                      ]}
                      onChange={(locale) => update({ locale })}
                    />
                  }
                />
                <SettingRow
                  title={t('theme')}
                  description={t('themeDesc')}
                  control={
                    <AccessibleSelect<AppSettingsV1['theme']>
                      value={form.theme}
                      ariaLabel={t('theme')}
                      testId="settings-select-theme"
                      options={[
                        { value: 'system', label: t('themeSystem') },
                        { value: 'light', label: t('themeLight') },
                        { value: 'dark', label: t('themeDark') }
                      ]}
                      onChange={(theme) => update({ theme })}
                    />
                  }
                />
                <SettingRow
                  title={t('onboardingPreview')}
                  description={t('onboardingPreviewDesc')}
                  control={
                    <button
                      type="button"
                      onClick={openOnboardingPreview}
                      className="h-9 w-full whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                    >
                      {t('onboardingPreviewOpen')}
                    </button>
                  }
                />
                <SettingRow
                  title={t('fontScale')}
                  description={t('fontScaleDesc')}
                  control={
                    <AccessibleSelect<AppSettingsV1['uiFontScale']>
                      value={form.uiFontScale}
                      ariaLabel={t('fontScale')}
                      testId="settings-select-font-scale"
                      options={[
                        { value: 'small', label: t('fontScaleSmall') },
                        { value: 'medium', label: t('fontScaleMedium') },
                        { value: 'large', label: t('fontScaleLarge') }
                      ]}
                      onChange={(uiFontScale) => update({ uiFontScale })}
                    />
                  }
                />
                <SettingRow
                  title={t('conversationViewMode')}
                  description={t('conversationViewModeDesc')}
                  control={
                    <AccessibleSelect<ConversationViewMode>
                      value={form.conversation.viewMode}
                      ariaLabel={t('conversationViewMode')}
                      testId="settings-select-conversation-view-mode"
                      options={[
                        { value: 'concise', label: t('conversationViewModeConcise') },
                        { value: 'standard', label: t('conversationViewModeStandard') },
                        { value: 'developer', label: t('conversationViewModeDeveloper') }
                      ]}
                      onChange={(viewMode) => update({ conversation: { viewMode } })}
                    />
                  }
                />
                <SettingRow
                  title={t('turnCompleteNotification')}
                  description={t('turnCompleteNotificationDesc')}
                  wideControl
                  control={
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-ds-muted">{t('turnTerminalEnabled')}</span>
                        <Toggle
                          ariaLabel={t('turnTerminalEnabled')}
                          testId="settings-toggle-turn-terminal-enabled"
                          checked={terminalNotifications.enabled}
                          onChange={(enabled) => update({ notifications: { turnComplete: enabled, turnTerminal: { enabled } } })}
                        />
                      </div>
                      <fieldset className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12px] text-ds-muted">
                        <legend className="mb-1 text-[12px] text-ds-muted">{t('turnTerminalKinds')}</legend>
                        {TERMINAL_NOTIFICATION_OPTIONS.map((option) => (
                          <label key={option.value} className="flex cursor-pointer items-center gap-2">
                            <input
                              type="checkbox"
                              aria-label={t(option.label)}
                              className="h-3.5 w-3.5 rounded accent-accent"
                              checked={terminalNotifications.kinds.includes(option.value)}
                              onChange={(event) => updateTerminalNotifications({
                                kinds: event.target.checked
                                  ? [...new Set([...terminalNotifications.kinds, option.value])]
                                  : terminalNotifications.kinds.filter((kind: TerminalNotificationKindV1) => kind !== option.value)
                              })}
                            />
                            {t(option.label)}
                          </label>
                        ))}
                      </fieldset>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-ds-muted">{t('turnTerminalSuppressActive')}</span>
                        <Toggle
                          ariaLabel={t('turnTerminalSuppressActive')}
                          testId="settings-toggle-turn-terminal-suppress-active"
                          checked={terminalNotifications.suppressActiveThread}
                          onChange={(suppressActiveThread) => updateTerminalNotifications({ suppressActiveThread })}
                        />
                      </div>
                      <label className="block text-[12px] text-ds-muted">
                        <span className="mb-1 block">{t('turnTerminalInclude')}</span>
                        <input aria-label={t('turnTerminalInclude')} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30" value={terminalNotifications.include.join(', ')} onChange={(event) => updateTerminalNotifications({ include: event.target.value.split(',').map((value) => value.trim()).filter(Boolean) })} placeholder={t('turnTerminalPatternPlaceholder')} />
                      </label>
                      <label className="block text-[12px] text-ds-muted">
                        <span className="mb-1 block">{t('turnTerminalExclude')}</span>
                        <input aria-label={t('turnTerminalExclude')} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30" value={terminalNotifications.exclude.join(', ')} onChange={(event) => updateTerminalNotifications({ exclude: event.target.value.split(',').map((value) => value.trim()).filter(Boolean) })} placeholder={t('turnTerminalPatternPlaceholder')} />
                      </label>
                    </div>
                  }
                />
                <SettingRow
                  title={t('workspaceRoot')}
                  description={t('workspaceRootDesc')}
                  control={
                    <div className="w-full min-w-0 md:max-w-xl">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          aria-label={t('workspaceRoot')}
                          data-testid="settings-input-workspace-root"
                          className="h-9 min-w-[180px] flex-1 rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] text-ds-ink shadow-sm focus:border-accent/40 focus:outline-none focus:ring-1 focus:ring-accent/30"
                          value={form.workspaceRoot}
                          onChange={(e) => update({ workspaceRoot: e.target.value })}
                          placeholder={t('workspaceRootPlaceholder')}
                        />
                        <button
                          type="button"
                          onClick={resetWorkspaceToDefault}
                          className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                        >
                          {t('restoreWorkspaceDefault')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void pickWorkspace()}
                          className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover"
                        >
                          {t('browse')}
                        </button>
                      </div>
                      {workspacePickerError ? (
                        <p className="mt-2 text-[13px] leading-5 text-amber-700 dark:text-amber-300">
                          {workspacePickerError}
                        </p>
                      ) : null}
                    </div>
                  }
                />
                <WorkspaceTrustControl workspaceRoot={form.workspaceRoot} t={t} />
              </SettingsCard>

              <WorkspaceMigrationCard t={t} />

              <SettingsCard title={t('desktopBehavior')} className="mt-6">
                <SettingRow
                  title={t('desktopOpenAtLogin')}
                  description={
                    openAtLoginSupported
                      ? t('desktopOpenAtLoginDesc')
                      : t('desktopOpenAtLoginUnsupportedDesc')
                  }
                  control={
                    <Toggle
                      ariaLabel={t('desktopOpenAtLogin')}
                      testId="settings-toggle-open-at-login"
                      checked={desktopBehavior.openAtLogin}
                      disabled={!openAtLoginSupported}
                      onChange={(v) =>
                        update({
                          appBehavior: {
                            openAtLogin: v,
                            startMinimized: v ? desktopBehavior.startMinimized : false
                          }
                        })
                      }
                    />
                  }
                />
                <SettingRow
                  title={t('desktopStartMinimized')}
                  description={
                    desktopBehavior.openAtLogin && startMinimizedSupported
                      ? t('desktopStartMinimizedDesc')
                      : t('desktopStartMinimizedDisabledDesc')
                  }
                  control={
                    <Toggle
                      ariaLabel={t('desktopStartMinimized')}
                      testId="settings-toggle-start-minimized"
                      checked={desktopBehavior.startMinimized}
                      disabled={!desktopBehavior.openAtLogin || !startMinimizedSupported}
                      onChange={(v) => update({ appBehavior: { startMinimized: v } })}
                    />
                  }
                />
                <SettingRow
                  title={t('desktopCloseToTray')}
                  description={t('desktopCloseToTrayDesc')}
                  control={
                    <Toggle
                      ariaLabel={t('desktopCloseToTray')}
                      testId="settings-toggle-close-to-tray"
                      checked={desktopBehavior.closeToTray}
                      onChange={(v) => update({ appBehavior: { closeToTray: v } })}
                    />
                  }
                />
              </SettingsCard>

              <DocumentEngineSettingsCard
                documents={form.documents}
                workspaceRoot={form.workspaceRoot}
                selectControlClass={selectControlClass}
                update={update}
                t={t}
              />

              <OpenCoreLicenseSettingsCard />

              <SettingsCard title={t('guiUpdate')} className="mt-6">
                <SettingRow
                  title={t('guiUpdateChannel')}
                  description={t('guiUpdateChannelDesc')}
                  control={
                    <AccessibleSelect<GuiUpdateChannel>
                      value={form.guiUpdate.channel}
                      ariaLabel={t('guiUpdateChannel')}
                      testId="settings-select-gui-update-channel"
                      options={[
                        { value: 'frontier', label: t('guiUpdateChannelFrontier') },
                        { value: 'stable', label: t('guiUpdateChannelStable') }
                      ]}
                      onChange={(channel) => update({ guiUpdate: { channel } })}
                    />
                  }
                />
                <SettingRow
                  title={t('guiUpdate')}
                  description={t('guiUpdateDesc')}
                  control={
                    <GuiUpdateControl
                      info={guiUpdateInfo}
                      checking={checkingGuiUpdate}
                      downloading={downloadingGuiUpdate}
                      installing={installingGuiUpdate}
                      downloaded={guiUpdateDownloaded}
                      progress={guiUpdateProgress}
                      error={guiUpdateError}
                      errorDetail={guiUpdateErrorDetail}
                      onCheck={checkGuiUpdate}
                      onDownload={downloadGuiUpdate}
                      onInstall={installGuiUpdate}
                      t={t}
                    />
                  }
                />
              </SettingsCard>

              <SettingsCard title={t('logTitle')} className="mt-6">
                <SettingRow
                  title={t('logEnabled')}
                  description={t('logEnabledDesc')}
                  control={
                    <Toggle
                      ariaLabel={t('logEnabled')}
                      testId="settings-toggle-log-enabled"
                      checked={form.log.enabled}
                      onChange={(v) => update({ log: { enabled: v } })}
                    />
                  }
                />
                <SettingRow
                  title={t('logRetention')}
                  description={t('logRetentionDesc')}
                  control={
                    <AccessibleSelect
                      value={String(form.log.retentionDays)}
                      ariaLabel={t('logRetention')}
                      testId="settings-select-log-retention"
                      options={[
                        { value: '1', label: t('logRetentionOne') },
                        { value: '2', label: t('logRetentionTwo') },
                        { value: '3', label: t('logRetentionThree') },
                        { value: '5', label: t('logRetentionFive') },
                        { value: '7', label: t('logRetentionSeven') }
                      ]}
                      onChange={(value) => update({ log: { retentionDays: Number(value) } })}
                    />
                  }
                />
                <SettingRow
                  title={t('logDir')}
                  description={t('logDirDesc')}
                  wideControl
                  control={
                    <div className="flex w-full min-w-0 flex-col items-start gap-2">
                      {logPath ? (
                        <code className="block w-full max-w-full break-all rounded-lg bg-ds-subtle px-3 py-2 font-mono text-[12px] text-ds-muted">
                          {logPath}
                        </code>
                      ) : (
                        <span className="text-[13px] text-ds-faint">…</span>
                      )}
                      <button
                        type="button"
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[13px] font-medium text-ds-ink shadow-sm transition hover:bg-ds-hover disabled:opacity-50"
                        disabled={typeof window.workwise?.openLogDir !== 'function'}
                        onClick={async () => {
                          if (typeof window.workwise?.openLogDir !== 'function') return
                          setLogDirOpenError(null)
                          try {
                            const result = await window.workwise.openLogDir()
                            if (!result.ok) setLogDirOpenError(result.message ?? 'Unknown error')
                          } catch (e) {
                            setLogDirOpenError(e instanceof Error ? e.message : String(e))
                          }
                        }}
                      >
                        <FolderOpen className="h-4 w-4" />
                        {t('logDirOpen')}
                      </button>
                      {logDirOpenError ? (
                        <p className="text-[12px] text-red-700 dark:text-red-300">
                          {logDirOpenError}
                        </p>
                      ) : null}
                    </div>
                  }
                />
              </SettingsCard>
            </>
  )
}
