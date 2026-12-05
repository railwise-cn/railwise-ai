import { ProductIcon } from '../ProductIcon'
import { useEffect, useState, type ReactElement } from 'react'
import { ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AppRoute } from '../../store/chat-store'
import type { CoreRuntimeCapabilityManifestJson } from '../../agent/runtime-contract'
import { SidebarCommandRow } from './SidebarPrimitives'

type Props = {
  activeRoute: AppRoute
  onWriteOpen: () => void
  onOpenPlugins: () => void
  onScheduleOpen: () => void
  onFlowOpen: () => void
  onDesignOpen: () => void
  toolCapabilities?: CoreRuntimeCapabilityManifestJson['workspaces']
}

const TOOLS_NAV_OPEN_STORAGE_KEY = 'workwise:tools-nav-open'

function readStoredToolsNavOpen(): boolean | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const raw = window.localStorage.getItem(TOOLS_NAV_OPEN_STORAGE_KEY)
    if (raw === '1') return true
    if (raw === '0') return false
    return null
  } catch {
    return null
  }
}

export function WorkspaceSecondaryNavigation({
  activeRoute,
  onWriteOpen,
  onOpenPlugins,
  onScheduleOpen,
  onFlowOpen,
  onDesignOpen,
  toolCapabilities
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const toolRouteActive = ['schedule', 'flow', 'design'].includes(activeRoute)
  const [open, setOpen] = useState<boolean>(() => toolRouteActive || (readStoredToolsNavOpen() ?? false))
  const toolVisible = (route: 'schedule' | 'flow' | 'design'): boolean => {
    if (activeRoute === route) return true
    // While runtime is offline or starting up (capabilities not yet loaded),
    // keep the Tools menu discoverable so users can still reach Schedule/Flow/Design.
    if (!toolCapabilities) return true
    const capability = toolCapabilities[route]
    return Boolean(capability?.enabled && capability.available && capability.status === 'available')
  }
  const hasTools = (['schedule', 'flow', 'design'] as const).some(toolVisible)

  // Keep a deep-linked tool discoverable after navigation while leaving the
  // default work surface focused on the two primary modes.
  useEffect(() => {
    if (toolRouteActive) setOpen(true)
  }, [toolRouteActive])

  const handleToggleTools = (nextOpen: boolean): void => {
    setOpen(nextOpen)
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(TOOLS_NAV_OPEN_STORAGE_KEY, nextOpen ? '1' : '0')
      }
    } catch {
      /* Ignore storage errors in restricted environments. */
    }
  }

  return (
    <nav aria-label={t('workspaceToolsNavigation')} className="flex flex-col [&_button]:min-h-11">
      <SidebarCommandRow icon={<ProductIcon name="write" className="h-4 w-4" strokeWidth={1.75} />} label={t('write')} onClick={onWriteOpen} active={activeRoute === 'write'} />
      <SidebarCommandRow icon={<ProductIcon name="plugins" className="h-4 w-4" strokeWidth={1.75} />} label={t('connectorHubHeading')} onClick={onOpenPlugins} active={activeRoute === 'plugins'} />
      {hasTools ? <details open={open} onToggle={(event) => handleToggleTools(event.currentTarget.open)}>
        <summary className="group flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[13px] text-ds-muted outline-none transition hover:bg-[color-mix(in_srgb,var(--ds-sidebar-field-focus)_56%,transparent)] hover:text-ds-ink focus-visible:ring-2 focus-visible:ring-black/10 dark:focus-visible:ring-white/20">
          <span className="flex h-[21px] w-[21px] shrink-0 items-center justify-center rounded-[7px] text-ds-faint group-hover:text-accent">
            <ProductIcon name="tools" className="h-3.5 w-3.5" strokeWidth={1.8} />
          </span>
          <span className="min-w-0 flex-1 truncate font-medium">{t('workspaceTools')}</span>
          <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </summary>
      <div id="workspace-tools-menu" className="mt-0.5 space-y-0.5 border-l border-ds-border-muted pl-2">
        {toolVisible('schedule') ? <SidebarCommandRow icon={<ProductIcon name="schedule" className="h-4 w-4" strokeWidth={1.75} />} label={t('schedule')} onClick={onScheduleOpen} active={activeRoute === 'schedule'} /> : null}
        {toolVisible('flow') ? <SidebarCommandRow icon={<ProductIcon name="flow" className="h-4 w-4" strokeWidth={1.75} />} label={t('flow')} onClick={onFlowOpen} active={activeRoute === 'flow'} /> : null}
        {toolVisible('design') ? <SidebarCommandRow icon={<ProductIcon name="design" className="h-4 w-4" strokeWidth={1.75} />} label={t('design')} onClick={onDesignOpen} active={activeRoute === 'design'} /> : null}
      </div>
      </details> : null}
    </nav>
  )
}
