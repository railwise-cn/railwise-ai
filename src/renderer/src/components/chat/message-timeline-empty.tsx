import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, BarChart3, ChevronDown, ChevronUp, FolderOpen, GitFork, KeyRound, RefreshCw, Settings } from 'lucide-react'
import type { ClawImChannelV1 } from '@shared/app-settings'
import { useChatStore } from '../../store/chat-store'
import { CapabilityGlyph } from '../ui/CapabilityGlyph'
import { AnimatedWorkLogo } from './AnimatedWorkLogo'
import { InitialSessionUsageHeatmap } from './InitialSessionUsageHeatmap'
import { KunHeroStage } from './WorkHeroStage'

/**
 * Empty / hero states rendered by `MessageTimeline` when there is no
 * turn content yet. Lifted out of the timeline component so the main
 * file can focus on rendering turns and scroll behaviour.
 */

function clawChannelDisplayName(
  channel: ClawImChannelV1 | null,
  fallback: string
): string {
  if (!channel) return fallback
  return (
    channel.agentProfile.name.trim()
    || channel.label.trim()
    || channel.agentProfile.description.trim()
    || fallback
  )
}

function ClawEmptyHero({
  channel,
  onSelectSuggestion
}: {
  channel: ClawImChannelV1 | null
  onSelectSuggestion?: (prompt: string) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const agentName = clawChannelDisplayName(channel, t('clawEmptyHeroFallbackName'))
  void onSelectSuggestion
  const hasInboundConversation = Boolean(
    channel?.threadId.trim() ||
    channel?.conversations.some((conversation) => conversation.localThreadId.trim()) ||
    channel?.conversations.length ||
    channel?.remoteSession?.chatId?.trim()
  )

  return (
    <div className="ds-no-drag flex justify-center px-4 pb-6 pt-10 md:px-8 md:pt-14">
      <div className="w-full max-w-[980px] rounded-2xl border border-ds-border-muted bg-ds-card px-6 py-8 text-center shadow-sm md:px-10 md:py-12">
        <div className="mx-auto max-w-[680px]">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-ds-border-muted bg-ds-subtle text-accent">
            <AnimatedWorkLogo
              active
              className="ds-claw-empty-work-logo"
              phase="lead"
              size="md"
            />
          </div>

          <h1 className="mt-5 text-[22px] font-semibold tracking-[-0.025em] text-ds-ink sm:text-[24px]">
            {hasInboundConversation
              ? t('clawEmptyHeroTitle', { name: agentName })
              : t('clawEmptyHeroConnectTitle')}
          </h1>
          <p className="mt-2.5 text-[14px] leading-6 text-ds-muted">
            {hasInboundConversation ? t('clawEmptyHeroSub') : t('clawEmptyHeroNeedsInbound')}
          </p>
          {!hasInboundConversation ? (
            <div className="mt-6 grid grid-cols-1 gap-3 text-left sm:grid-cols-3">
              {[
                { step: '01', title: t('clawEmptyHeroStep1Title'), desc: t('clawEmptyHeroStep1Desc') },
                { step: '02', title: t('clawEmptyHeroStep2Title'), desc: t('clawEmptyHeroStep2Desc') },
                { step: '03', title: t('clawEmptyHeroStep3Title'), desc: t('clawEmptyHeroStep3Desc') }
              ].map((item) => (
                <div
                  key={item.step}
                  className="rounded-xl border border-ds-border-muted bg-ds-subtle/70 px-3.5 py-3"
                >
                  <span className="inline-flex h-5 items-center rounded-md bg-accent/12 px-1.5 text-[11px] font-semibold text-accent">
                    {item.step}
                  </span>
                  <div className="mt-2 text-[13px] font-semibold text-ds-ink">{item.title}</div>
                  <p className="mt-1 text-[12px] leading-5 text-ds-muted">{item.desc}</p>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function RuntimeWakeHero({
  runtimeError,
  onRetry,
  onOpenSettings
}: {
  runtimeError?: string | null
  onRetry: () => void
  onOpenSettings: () => void
}): ReactElement {
  const { t } = useTranslation('common')
  // When the runtime probe has surfaced a specific error (e.g. port conflict,
  // missing API key, or unhealthy runtime), prefer a clear "cannot connect"
  // title and show the localized error message as the body. Otherwise fall
  // back to the generic "waking" hero. This addresses issue #78, where users
  // saw the "正在唤醒" title and assumed the app was still loading, never
  // noticing the port-conflict detail text below it.
  const trimmedError = runtimeError?.trim() ?? ''
  const hasError = trimmedError.length > 0
  const title = hasError ? t('runtimeErrorHeroTitle') : t('runtimeOfflineHeroTitle')
  const detail = hasError ? trimmedError : t('runtimeOfflineHeroSub')

  return (
    <div className="ds-runtime-wake-hero ds-no-drag px-6 pb-8 pt-12 text-center md:pt-16">
      <KunHeroStage />

      <h1 className="mt-2 max-w-[620px] text-[22px] font-semibold leading-tight tracking-[-0.025em] text-ds-ink sm:text-[24px]">
        {title}
      </h1>
      <p className="mt-2.5 max-w-[620px] text-[14px] leading-6 text-ds-muted">
        {detail}
      </p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-4 text-[13px] font-medium text-white transition hover:brightness-105"
          onClick={onRetry}
        >
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.8} />
          {t('retryConnection')}
        </button>
        <button
          type="button"
          className="inline-flex h-9 items-center gap-2 rounded-lg border border-ds-border bg-ds-card px-4 text-[13px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
          onClick={onOpenSettings}
        >
          <Settings className="h-3.5 w-3.5" strokeWidth={1.8} />
          {t('openSettings')}
        </button>
      </div>
    </div>
  )
}

function ChatZeroStateLaunchpad({
  onSelectSuggestion
}: {
  onSelectSuggestion?: (prompt: string) => void
}): ReactElement {
  const { t } = useTranslation('common')
  const [usageOpen, setUsageOpen] = useState(false)
  const [needsApiKey, setNeedsApiKey] = useState(false)

  useEffect(() => {
    let active = true
    if (typeof window === 'undefined' || typeof window.workwise?.getSettings !== 'function') return
    void window.workwise.getSettings()
      .then((settings) => {
        if (!active || !settings) return
        const kunKey = settings.agents?.kun?.apiKey?.trim() ?? ''
        const kunBaseUrl = settings.agents?.kun?.baseUrl?.trim() ?? ''
        const providerKey = settings.provider?.apiKey?.trim() ?? ''
        const anyConfiguredProvider = (settings.provider?.providers ?? []).some(
          (item) => Boolean(item.apiKey?.trim()) || /127\.0\.0\.1|localhost|11434/i.test(item.baseUrl ?? '')
        )
        const isLocalEndpoint = /127\.0\.0\.1|localhost|11434/i.test(kunBaseUrl)
        setNeedsApiKey(!kunKey && !providerKey && !anyConfiguredProvider && !isLocalEndpoint)
      })
      .catch(() => undefined)
    return () => { active = false }
  }, [])

  const starters = [
    {
      id: 'ppt',
      glyph: 'starter-ppt',
      title: t('chatLaunchpadPptTitle'),
      desc: t('chatLaunchpadPptDesc'),
      action: () => onSelectSuggestion?.(t('chatLaunchpadPptPrompt'))
    },
    {
      id: 'write',
      glyph: 'starter-write',
      title: t('chatLaunchpadWriteTitle'),
      desc: t('chatLaunchpadWriteDesc'),
      action: () => void useChatStore.getState().openWrite()
    },
    {
      id: 'survey',
      glyph: 'starter-survey',
      title: t('chatLaunchpadSurveyTitle'),
      desc: t('chatLaunchpadSurveyDesc'),
      action: () => useChatStore.getState().openEngineering()
    },
    {
      id: 'cua',
      glyph: 'starter-cua',
      title: t('chatLaunchpadCuaTitle'),
      desc: t('chatLaunchpadCuaDesc'),
      action: () => onSelectSuggestion?.(t('chatLaunchpadCuaPrompt'))
    }
  ]

  return (
    <div
      data-testid="chat-launchpad"
      className="ds-no-drag mx-auto flex w-full max-w-[780px] flex-col items-center px-4 pb-8 pt-10 md:px-6 md:pt-14"
    >
      <KunHeroStage />
      <h1 className="mt-1 text-center text-[22px] font-semibold tracking-[-0.025em] text-ds-ink sm:text-[24px]">
        {t('chatLaunchpadTitle')}
      </h1>
      <p className="mt-2 max-w-[540px] text-center text-[13.5px] leading-6 text-ds-muted">
        {t('chatLaunchpadSub')}
      </p>

      {needsApiKey ? (
        <div
          data-testid="chat-api-key-onboarding"
          className="mt-5 flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/70 bg-amber-50/80 px-4 py-2.5 text-[12.5px] text-amber-950 dark:border-amber-700/50 dark:bg-amber-950/30 dark:text-amber-100"
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            <KeyRound className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" strokeWidth={1.75} />
            <span className="leading-5">{t('chatApiKeyOnboardingHint')}</span>
          </span>
          <button
            type="button"
            data-testid="chat-api-key-setup-btn"
            onClick={() => useChatStore.getState().openSettings('providers')}
            className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105"
          >
            {t('chatApiKeyOnboardingCta')}
            <ArrowRight className="h-3 w-3" />
          </button>
        </div>
      ) : null}

      <div className="mt-6 grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
        {starters.map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={`chat-starter-${item.id}`}
            onClick={item.action}
            className="group flex items-start gap-3 rounded-xl border border-ds-border bg-ds-card px-4 py-3.5 text-left transition hover:-translate-y-0.5 hover:border-accent/40 hover:shadow-xs"
          >
            <CapabilityGlyph id={item.glyph} size="md" className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-[13.5px] font-semibold text-ds-ink group-hover:text-accent">
                  {item.title}
                </span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-ds-faint opacity-0 transition group-hover:translate-x-0.5 group-hover:text-accent group-hover:opacity-100" />
              </span>
              <span className="mt-1 line-clamp-2 block text-[12px] leading-5 text-ds-muted">
                {item.desc}
              </span>
            </span>
          </button>
        ))}
      </div>

      <div className="mt-6 flex w-full flex-col items-center">
        <button
          type="button"
          data-testid="chat-usage-toggle"
          aria-expanded={usageOpen}
          onClick={() => setUsageOpen((open) => !open)}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-ds-border-muted bg-ds-card px-3.5 text-[12px] font-medium text-ds-muted transition hover:border-ds-border hover:bg-ds-hover hover:text-ds-ink"
        >
          <BarChart3 className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>{usageOpen ? t('chatLaunchpadHideUsage') : t('chatLaunchpadShowUsage')}</span>
          {usageOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {usageOpen ? (
          <div className="mt-3 w-full">
            <InitialSessionUsageHeatmap />
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function MessageTimelineEmptyHero({
  route,
  ready,
  hasWorkspace,
  runtimeError,
  activeClawChannel,
  onPickWorkspace,
  onRetry,
  onOpenSettings,
  onSelectSuggestion
}: {
  route: 'chat' | 'claw'
  ready: boolean
  hasWorkspace: boolean
  runtimeError?: string | null
  activeClawChannel: ClawImChannelV1 | null
  onPickWorkspace: () => void
  onRetry: () => void
  onOpenSettings: () => void
  onSelectSuggestion?: (prompt: string) => void
}): ReactElement {
  const { t } = useTranslation('common')

  if (!ready) {
    return <RuntimeWakeHero runtimeError={runtimeError} onRetry={onRetry} onOpenSettings={onOpenSettings} />
  }

  if (!hasWorkspace) {
    return (
      <div className="ds-no-drag flex flex-col items-center justify-center px-6 py-24 text-center">
        <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/10 text-accent">
          <FolderOpen className="h-5 w-5" />
        </span>
        <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ds-ink">
          {t('selectWorkspace')}
        </h1>
        <p className="mt-2 max-w-sm text-[13.5px] leading-6 text-ds-muted">
          {t('emptyHeroSubNoWorkspace')}
        </p>
        <button
          type="button"
          className="mt-5 inline-flex h-9 items-center rounded-lg bg-accent px-4 text-[13px] font-medium text-white transition hover:brightness-105"
          onClick={onPickWorkspace}
        >
          {t('selectWorkspace')}
        </button>
      </div>
    )
  }

  if (route === 'claw') {
    return (
      <ClawEmptyHero
        channel={activeClawChannel}
        onSelectSuggestion={onSelectSuggestion}
      />
    )
  }

  return <ChatZeroStateLaunchpad onSelectSuggestion={onSelectSuggestion} />
}

export function ThreadForkBanner({ parentTitle }: { parentTitle: string }): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="rounded-[18px] border border-accent/16 bg-accent/7 px-4 py-3 text-ds-muted shadow-[0_14px_36px_rgba(0,136,255,0.05)]">
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[12px] bg-accent/12 text-accent">
          <GitFork className="h-4 w-4" strokeWidth={1.85} />
        </span>
        <span className="min-w-0">
          <span className="block text-[13.5px] font-semibold text-ds-ink">
            {t('threadForkBannerTitle')}
          </span>
          <span className="mt-1 block text-[12.5px] leading-5 text-ds-muted">
            {parentTitle
              ? t('threadForkBannerSub', { title: parentTitle })
              : t('threadForkBannerSubUnknown')}
          </span>
        </span>
      </div>
    </div>
  )
}

export function ThreadForkPoint({ parentTitle }: { parentTitle: string }): ReactElement {
  const { t } = useTranslation('common')
  return (
    <div className="flex items-center gap-3 py-1 text-[12px] font-medium text-ds-faint">
      <span className="h-px min-w-6 flex-1 bg-ds-border-muted" />
      <span
        className="inline-flex max-w-[min(100%,420px)] items-center gap-1.5 rounded-full border border-accent/16 bg-ds-card/78 px-3 py-1.5 text-accent shadow-sm"
        title={parentTitle ? t('threadForkPointFrom', { title: parentTitle }) : t('threadForkPoint')}
      >
        <GitFork className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <span className="truncate">
          {parentTitle ? t('threadForkPointFrom', { title: parentTitle }) : t('threadForkPoint')}
        </span>
      </span>
      <span className="h-px min-w-6 flex-1 bg-ds-border-muted" />
    </div>
  )
}
