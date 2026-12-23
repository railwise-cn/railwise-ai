import type { ReactElement } from 'react'
import { Compass, Focus, MessageSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AppRoute } from '../../store/chat-store'

type Props = {
  activeRoute: AppRoute
  focusModeEnabled?: boolean
  onCodeOpen: () => void
  onEngineeringOpen: () => void
  onToggleFocusMode?: () => void
}

export function WorkspaceModeTabs({
  activeRoute,
  focusModeEnabled = false,
  onCodeOpen,
  onEngineeringOpen,
  onToggleFocusMode
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const showFocusToggle = typeof onToggleFocusMode === 'function'

  const tabClass = (active: boolean): string =>
    `group inline-flex min-h-[32px] flex-1 min-w-0 items-center justify-center gap-1.5 rounded-md px-2.5 py-1 text-left text-[13px] outline-none transition focus-visible:ring-2 focus-visible:ring-accent/35 ${
      active
        ? 'bg-[var(--ds-sidebar-field-focus)] font-medium text-ds-ink shadow-[0_1px_2px_rgba(15,23,42,0.06),inset_0_0_0_1px_var(--ds-sidebar-row-ring)]'
        : 'font-normal text-ds-muted hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink'
    }`

  const iconClass = (active: boolean): string =>
    `flex h-5 w-5 shrink-0 items-center justify-center rounded-md transition ${
      active
        ? 'bg-accent/12 text-accent'
        : 'text-ds-faint group-hover:text-ds-ink'
    }`

  const tabs = (
    <nav
      aria-label={`${t('code')} / ${t('survey')}`}
      className={`${showFocusToggle ? '' : 'mb-2'} flex flex-row gap-1 rounded-lg border border-[var(--ds-sidebar-row-ring)] bg-[var(--ds-sidebar-field-bg)] p-0.5`}
    >
      <button
        type="button"
        data-testid="nav-mode-chat"
        aria-current={activeRoute === 'chat' ? 'page' : undefined}
        onClick={onCodeOpen}
        className={tabClass(activeRoute === 'chat')}
      >
        <span className={iconClass(activeRoute === 'chat')}>
          <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.9} />
        </span>
        <span className="truncate">{t('code')}</span>
      </button>
      <button
        type="button"
        data-testid="nav-mode-engineering"
        aria-current={activeRoute === 'engineering' ? 'page' : undefined}
        onClick={onEngineeringOpen}
        className={tabClass(activeRoute === 'engineering')}
      >
        <span className={iconClass(activeRoute === 'engineering')}>
          <Compass className="h-3.5 w-3.5" strokeWidth={1.9} />
        </span>
        <span className="truncate">{t('survey')}</span>
      </button>
    </nav>
  )

  if (!showFocusToggle) return tabs

  return (
    <div className="mb-2 space-y-1.5">
      {tabs}
      <button
        type="button"
        role="switch"
        aria-checked={focusModeEnabled}
        aria-label={t('focusMode')}
        data-testid="nav-focus-mode"
        onClick={onToggleFocusMode}
        className={`group flex min-h-[34px] w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] outline-none transition focus-visible:ring-2 focus-visible:ring-accent/35 ${
          focusModeEnabled
            ? 'bg-accent/10 font-medium text-ds-ink shadow-[inset_0_0_0_1px_rgba(0,136,255,0.2)]'
            : 'font-normal text-ds-muted hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink'
        }`}
      >
        <span
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md transition ${
            focusModeEnabled
              ? 'text-accent'
              : 'text-ds-faint group-hover:text-ds-ink'
          }`}
        >
          <Focus className="h-4 w-4" strokeWidth={1.75} />
        </span>
        <span className="min-w-0 flex-1 truncate">{t('focusMode')}</span>
        <span className="shrink-0 whitespace-nowrap text-[11.5px] text-ds-faint">
          {focusModeEnabled ? t('switchOn') : t('switchOff')}
        </span>
        <span
          className={`relative h-[18px] w-[32px] shrink-0 rounded-full transition ${
            focusModeEnabled
              ? 'bg-accent'
              : 'bg-ds-border'
          }`}
          aria-hidden="true"
        >
          <span
            className={`absolute top-[3px] h-3 w-3 rounded-full bg-white shadow-[0_1px_3px_rgba(15,23,42,0.22)] transition-transform ${
              focusModeEnabled ? 'translate-x-[17px]' : 'translate-x-[3px]'
            }`}
          />
        </span>
      </button>
    </div>
  )
}
