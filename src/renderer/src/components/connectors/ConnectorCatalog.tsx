import { ReadonlyConnectorSetup } from './ReadonlyConnectorSetup'
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, CheckCircle2, RefreshCw, X } from 'lucide-react'
import { CapabilityGlyph } from '../ui/CapabilityGlyph'
import type { MarketplaceCatalogPackageEntryV1 } from '@shared/marketplace'
import type { ManagedToolStatus } from '@shared/workwise-api'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { DingTalkConnectorSettingsCard } from '../dingtalk-connector-settings-card'
import { ManagedLarkConnection } from './ManagedLarkConnection'
import { ManagedDingTalkConnection } from './ManagedDingTalkConnection'
import { ManagedBrowserSkillConnection } from './ManagedBrowserSkillConnection'
import { ManagedCuaDriverConnection } from './ManagedCuaDriverConnection'
import type { ManagedBrowserSkillStatus } from '@shared/managed-browser-skill'
import type { ManagedCuaDriverStatus } from '@shared/managed-cua-driver'
import { cuaDriverStatusStore, useCuaDriverStatus } from '../../lib/cua-driver-status-store'

type NativeConnector = 'lark' | 'dingtalk' | 'browser-skill' | 'cua-driver'
type ConnectorState = { available?: boolean; enabled?: boolean; authState?: string; credentialState?: string; identityVerified?: boolean }
type RuntimeConnections = Partial<Record<NativeConnector, ConnectorState>>
type Props = {
  entries: MarketplaceCatalogPackageEntryV1[]
  query: string
  refreshKey?: number
  target?: NativeConnector | null
  onTargetOpened?: () => void
  name: (entry: MarketplaceCatalogPackageEntryV1) => string
  summary: (entry: MarketplaceCatalogPackageEntryV1) => string
  status: (entry: MarketplaceCatalogPackageEntryV1) => string
  isReady?: (entry: MarketplaceCatalogPackageEntryV1) => boolean
  onDetails: (entry: MarketplaceCatalogPackageEntryV1) => void
  onInstall?: (entry: MarketplaceCatalogPackageEntryV1) => void
  onRefresh: () => void | Promise<void>
}

// These are existing first-party execution adapters, not catalog packages or
// claims of remote authorization. Keep their setup reachable when catalogs fail.
const nativeConnectors = ['cua-driver', 'browser-skill', 'lark', 'dingtalk'] as const
const CORE_CATALOG_CONNECTOR_IDS = new Set(['railwise-kb', 'amap-maps'])
const larkCatalogIds = new Set(['lark-cli', 'lark-openapi-mcp'])

export function ConnectorCatalog({ entries, query, refreshKey, target, onTargetOpened, name, summary, status, isReady, onDetails, onInstall, onRefresh }: Props): ReactElement {
  const { t } = useTranslation('common')
  const [connections, setConnections] = useState<RuntimeConnections>({})
  const [lark, setLark] = useState<ManagedToolStatus | undefined>()
  const [browser, setBrowser] = useState<ManagedBrowserSkillStatus>()
  const { status: cuaDriver } = useCuaDriverStatus()
  const [checking, setChecking] = useState(false)
  const [readonlyEntry, setReadonlyEntry] = useState<MarketplaceCatalogPackageEntryV1 | null>(null)
  const [selected, setSelected] = useState<NativeConnector | null>(null)
  const [autoConnect, setAutoConnect] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const generation = useRef(0)
  const targetHandled = useRef(onTargetOpened)
  targetHandled.current = onTargetOpened

  useEffect(() => {
    if (!target) return
    setAutoConnect(false)
    setSelected(target)
    targetHandled.current?.()
  }, [target])

  const refreshConnections = useCallback(async (): Promise<void> => {
    const current = ++generation.current
    setChecking(true)
    const results = await Promise.allSettled([
      Promise.resolve().then(() => rendererRuntimeClient.runtimeRequest('/v1/runtime/info')),
      Promise.resolve().then(() => window.workwise.diagnoseManagedTool('lark-cli')),
      Promise.resolve().then(() => window.workwise.diagnoseBrowserSkill()),
      Promise.resolve().then(() => window.workwise.diagnoseCuaDriver?.())
    ])
    if (current !== generation.current) return
    const [runtime, tool, browserCheck, cuaCheck] = results
    // Clear stale success when Runtime/diagnostics cannot be read. Existing
    // installation records are never changed by this display-only check.
    let next: RuntimeConnections = {}
    if (runtime.status === 'fulfilled' && runtime.value.ok) {
      try {
        const payload = JSON.parse(runtime.value.body) as { capabilities?: RuntimeConnections }
        next = { lark: payload.capabilities?.lark, dingtalk: payload.capabilities?.dingtalk }
      } catch { /* unknown is displayed as unverified */ }
    }
    setConnections(next)
    setLark(tool.status === 'fulfilled' && tool.value.ok ? tool.value.status : undefined)
    setBrowser(browserCheck.status === 'fulfilled' ? browserCheck.value.status : undefined)
    if (cuaCheck.status === 'fulfilled' && cuaCheck.value) {
      cuaDriverStatusStore.applyResult(cuaCheck.value)
    }
    setChecking(false)
  }, [])

  useEffect(() => {
    void refreshConnections()
    return () => { generation.current += 1 }
  }, [refreshConnections, refreshKey])

  useEffect(() => {
    if (!selected) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const keydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSelected(null)
      if (event.key !== 'Tab') return
      const dialog = closeRef.current?.closest('[role="dialog"]')
      const elements = [...dialog?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), summary') ?? []].filter(element => {
        const closed = element.closest('details:not([open])')
        return !closed || (element.tagName === 'SUMMARY' && element.parentElement === closed)
      })
      const first = elements[0]
      const last = elements.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }
    document.addEventListener('keydown', keydown)
    return () => { document.removeEventListener('keydown', keydown); previous?.focus() }
  }, [selected])

  const changed = async (): Promise<void> => {
    await refreshConnections()
    await onRefresh()
  }
  const nativeName = (id: NativeConnector): string => t(({ lark: 'connectorHubLark', dingtalk: 'connectorHubDingTalk', 'browser-skill': 'connectorHubBrowserSkill', 'cua-driver': 'connectorHubCuaDriver' })[id])
  const nativeSummary = (id: NativeConnector): string => t(({ lark: 'connectorHubLarkSummary', dingtalk: 'connectorHubDingTalkSummary', 'browser-skill': 'connectorHubBrowserSkillSummary', 'cua-driver': 'connectorHubCuaDriverSummary' })[id])
  const isAvailable = (id: NativeConnector): boolean => {
    if (id === 'browser-skill') return browser?.enabled === true && browser.state === 'ready'
    if (id === 'cua-driver') return cuaDriver?.enabled === true && cuaDriver.state === 'ready'
    const state = connections[id]
    return Boolean(state?.enabled && state.available && (id === 'lark'
      ? state.authState === 'installed' && (lark?.state === 'installed' || lark?.state === 'update_available')
      : state.identityVerified && state.credentialState === 'valid'))
  }
  const nativeStatus = (id: NativeConnector): string => {
    if (id === 'browser-skill') return browser?.enabled === false && browser.state === 'ready' ? t('connectorHubDisabled') : t(`browserSkillState_${browser?.state ?? 'checking'}`)
    if (id === 'cua-driver') return cuaDriver?.enabled === false && cuaDriver.state === 'ready' ? t('connectorHubDisabled') : t(`cuaDriverState_${cuaDriver?.state ?? 'checking'}`)
    if (checking && !connections[id]) return t('connectorHubChecking')
    if (isAvailable(id)) return t(id === 'dingtalk' ? 'connectorHubDingTalkConnected' : 'connectorHubAvailable')
    if (id === 'lark' && lark?.state === 'not_installed') return t('connectorHubNotInstalled')
    if (id === 'lark' && lark?.state === 'needs_login') return t('connectorHubNeedsLogin')
    if (id === 'lark' && lark?.state === 'error') return t('connectorHubCheckFailed')
    if (id === 'lark' && connections.lark?.authState === 'installed') return t('connectorHubScopeReview')
    if (id === 'dingtalk' && connections.dingtalk?.credentialState === 'missing') return t('connectorHubNeedsConfiguration')
    if (id === 'dingtalk' && connections.dingtalk?.credentialState === 'invalid') return t('connectorHubNeedsLogin')
    if (connections[id]?.enabled === false) return t('connectorHubDisabled')
    return t('connectorHubUnverified')
  }
  const nativeSearchKeywords = (id: NativeConnector): string => (
    id === 'lark'
      ? 'feishu 飞书 lark'
      : id === 'dingtalk'
        ? 'dingtalk 钉钉'
        : id === 'cua-driver'
          ? 'cua computer use 电脑操控 桌面 自动化 cua-driver'
          : 'browser 浏览器 browser-skill'
  )
  const needle = query.trim().toLocaleLowerCase()
  const larkPackages = entries.filter(entry => larkCatalogIds.has(entry.package.id))
  const natives = nativeConnectors.filter(id => !needle || [id, nativeName(id), nativeSummary(id), nativeSearchKeywords(id)].some(value => value.toLocaleLowerCase().includes(needle)))
  const catalog = entries.filter(entry => !larkCatalogIds.has(entry.package.id) && !['dingtalk', 'browser-skill'].includes(entry.package.id) && (!needle || [name(entry), summary(entry), entry.package.id, entry.package.publisher.name].some(value => value.toLocaleLowerCase().includes(needle))))
  const coreCatalog = catalog.filter(entry => CORE_CATALOG_CONNECTOR_IDS.has(entry.package.id))
  const mcpCatalog = catalog.filter(entry => !CORE_CATALOG_CONNECTOR_IDS.has(entry.package.id))
  const details = (entry: MarketplaceCatalogPackageEntryV1): void => {
    if (['railwise-kb', 'amap-maps', 'zotero-mcp'].includes(entry.package.id)) setReadonlyEntry(entry)
    else onDetails(entry)
  }
  const open = (id: NativeConnector, connect = false): void => { setAutoConnect(connect); setSelected(id) }

  const renderCatalogCard = (entry: MarketplaceCatalogPackageEntryV1): ReactElement => {
    const ready = isReady?.(entry) === true
    const actionKey = ready
      ? 'connectorHubManage'
      : ['github-mcp', 'railwise-kb', 'amap-maps'].includes(entry.package.id)
        ? 'connectorHubConnect'
        : 'connectorHubDetails'
    return (
      <article key={entry.key} data-connector-card={entry.package.id} data-connector-ready={ready ? 'true' : 'false'} className="group flex min-h-[156px] flex-col rounded-xl border border-ds-border bg-ds-card p-4 transition hover:border-accent/40 hover:shadow-xs">
        <button type="button" onClick={() => details(entry)} aria-label={t('connectorHubViewDetails', { name: name(entry) })} className="flex flex-1 items-start gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/50">
          <CapabilityGlyph id={entry.package.id} category={entry.package.categories?.[0]} size="lg" />
          <span className="min-w-0">
            <span className="block text-[13.5px] font-semibold text-ds-ink group-hover:text-accent">{name(entry)}</span>
            <span className="mt-1 line-clamp-2 block text-[12px] leading-5 text-ds-muted">{summary(entry)}</span>
          </span>
        </button>
        <div className="mt-4 flex items-center justify-between gap-3">
          <span data-testid={`connector-status-${entry.package.id}`} className={`inline-flex min-w-0 break-words items-center gap-1 text-[11px] ${ready ? 'font-medium text-emerald-700 dark:text-emerald-300' : 'text-ds-muted'}`}>
            {ready ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
            {status(entry)}
          </span>
          <button type="button" data-testid={`connector-action-${entry.package.id}`} aria-label={`${t(actionKey)} ${name(entry)}`} onClick={() => details(entry)} className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border px-3 text-[12px] font-medium transition hover:bg-ds-hover">{t(actionKey)}<ArrowRight className="h-3.5 w-3.5" /></button>
        </div>
      </article>
    )
  }

  return <section className="mx-auto w-full max-w-[1200px] px-5 py-5 md:px-7" aria-label={t('connectorHubTitle')}>
    <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] font-semibold text-ds-ink">{t('connectorHubTitle')}</h2>
        <p className="mt-1 max-w-3xl text-[12px] leading-5 text-ds-muted">{t('connectorHubDescription')}</p>
      </div>
      <button type="button" disabled={checking} onClick={() => void changed()} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium transition hover:bg-ds-hover disabled:opacity-50">
        <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${checking ? 'animate-spin' : ''}`} />{t('connectorHubCheckConnections')}
      </button>
    </div>
    {!natives.length && !catalog.length ? <p className="py-12 text-center text-sm text-ds-muted">{t('connectorHubNoResults')}</p> : null}

    {natives.length > 0 || coreCatalog.length > 0 ? (
      <div data-testid="connectors-core-section" className="mb-6">
        <div className="mb-2.5 flex items-baseline justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-ds-ink">{t('connectorHubCoreTitle')}</h3>
          <span className="text-[11px] text-ds-faint">{natives.length + coreCatalog.length}</span>
        </div>
        <div className="connector-catalog-grid gap-3">
          {natives.map(id => <article key={id} className="group flex min-h-[156px] flex-col rounded-xl border border-ds-border bg-ds-card p-4 transition hover:border-accent/40 hover:shadow-xs">
            <button type="button" onClick={() => open(id)} aria-label={t('connectorHubViewDetails', { name: nativeName(id) })} className="flex flex-1 items-start gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/50">
              <CapabilityGlyph id={id} size="lg" />
              <span className="min-w-0">
                <span className="block text-[13.5px] font-semibold text-ds-ink group-hover:text-accent">{nativeName(id)}</span>
                <span className="mt-1 line-clamp-2 block text-[12px] leading-5 text-ds-muted">{nativeSummary(id)}</span>
              </span>
            </button>
            <div className="mt-4 flex items-center justify-between gap-3">
              <span className={`inline-flex min-w-0 break-words items-center gap-1 text-[11px] ${isAvailable(id) ? 'text-emerald-700 dark:text-emerald-300' : 'text-ds-muted'}`}>{isAvailable(id) ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : null}{nativeStatus(id)}</span>
              <button type="button" data-testid={`connector-action-${id}`} aria-label={`${t(isAvailable(id) ? 'connectorHubManage' : 'connectorHubConnect')} ${nativeName(id)}`} onClick={() => open(id, !isAvailable(id))} className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border px-3 text-[12px] font-medium transition hover:bg-ds-hover">{t(isAvailable(id) ? 'connectorHubManage' : 'connectorHubConnect')}<ArrowRight className="h-3.5 w-3.5" /></button>
            </div>
          </article>)}
          {coreCatalog.map(renderCatalogCard)}
        </div>
      </div>
    ) : null}

    {mcpCatalog.length > 0 ? (
      <div data-testid="connectors-mcp-section">
        <div className="mb-2.5 flex items-baseline justify-between gap-2 border-t border-ds-border-muted pt-5">
          <div>
            <h3 className="text-[13px] font-semibold text-ds-ink">{t('connectorHubMcpTitle')}</h3>
            <p className="mt-0.5 text-[11.5px] text-ds-muted">{t('connectorHubMcpDesc')}</p>
          </div>
          <span className="text-[11px] text-ds-faint">{mcpCatalog.length}</span>
        </div>
        <div className="connector-catalog-grid gap-3">
          {mcpCatalog.map(renderCatalogCard)}
        </div>
      </div>
    ) : null}
    {readonlyEntry ? <ReadonlyConnectorSetup entry={readonlyEntry} onClose={() => setReadonlyEntry(null)} onChanged={changed} onInstall={() => { const entry = readonlyEntry; setReadonlyEntry(null); if (onInstall) onInstall(entry); else onDetails(entry) }} /> : null}
    {selected ? <div className="ds-connector-overlay fixed inset-0 z-40 bg-black/30" onMouseDown={event => { if (event.currentTarget === event.target) setSelected(null) }}>
      <aside role="dialog" aria-modal="true" aria-labelledby="connector-hub-detail-title" className="absolute inset-y-0 right-0 flex w-full max-w-[640px] flex-col border-l border-ds-border bg-ds-card shadow-xl">
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-ds-border-muted px-4"><h2 id="connector-hub-detail-title" className="truncate text-[14px] font-semibold">{nativeName(selected)}</h2><button ref={closeRef} type="button" aria-label={t('connectorHubClose')} onClick={() => setSelected(null)} className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"><X className="h-4 w-4" /></button></header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
          <p className="mt-5 text-sm leading-6 text-ds-muted">{nativeSummary(selected)}</p>
          {selected === 'dingtalk' ? <div className="mt-4"><ManagedDingTalkConnection onChanged={changed} autoConnect={autoConnect} /></div> : null}
          {selected === 'browser-skill' ? <ManagedBrowserSkillConnection onChanged={changed} /> : null}
          {selected === 'cua-driver' ? <ManagedCuaDriverConnection onChanged={changed} /> : null}
          <p className="mt-3 rounded-lg border border-ds-border bg-ds-subtle px-3 py-2 text-[12px] leading-5 text-ds-muted">{t(selected === 'cua-driver' ? 'connectorHubCuaWriteBoundary' : 'connectorHubWriteBoundary')}</p>
          <h3 className="mt-5 text-[13px] font-semibold">{t('connectorHubTry')}</h3>
          <ul className="mt-2 list-inside list-disc space-y-2 text-[12px] text-ds-muted"><li>{t(selected === 'lark' ? 'connectorHubLarkExampleRead' : selected === 'browser-skill' ? 'connectorHubBrowserExampleRead' : selected === 'cua-driver' ? 'connectorHubCuaExampleRead' : 'connectorHubDingTalkExampleRead')}</li><li>{t(selected === 'lark' ? 'connectorHubLarkExampleWrite' : selected === 'browser-skill' ? 'connectorHubBrowserExampleWrite' : selected === 'cua-driver' ? 'connectorHubCuaExampleWrite' : 'connectorHubDingTalkExampleWrite')}</li></ul>
          {selected === 'lark' ? <>
            <div className="mt-5"><ManagedLarkConnection onChanged={changed} autoConnect={autoConnect} initialState={lark?.state} initialSkillWarning={lark?.skillWarning} /></div>
            {larkPackages.length ? <details className="mt-6">
              <summary className="cursor-pointer py-2 text-[12px] font-medium text-ds-muted">{t('connectorHubAdvancedPackages')}</summary>
              <p className="mt-1 text-[12px] leading-5 text-ds-muted">{t('connectorHubAdvancedPackagesDescription')}</p>
              <div className="mt-2 space-y-2">{larkPackages.map(entry => <button key={entry.key} type="button" onClick={() => { setSelected(null); onDetails(entry) }} className="flex w-full items-center justify-between gap-3 rounded-lg border border-ds-border px-3 py-2 text-left text-[12px] transition hover:bg-ds-hover"><span>{t('connectorHubManagePackage', { name: name(entry) })}</span><ArrowRight className="h-3.5 w-3.5 shrink-0" /></button>)}</div>
            </details> : null}
          </> : selected === 'dingtalk' ? <><p className="mt-4 text-[12px] leading-5 text-ds-muted">{t('connectorHubDingTalkSetup')}</p><details className="mt-6"><summary className="cursor-pointer py-2 text-[12px] font-medium text-ds-muted">{t('connectorHubAdvancedDingTalk')}</summary><DingTalkConnectorSettingsCard /></details></> : null}
        </div>
      </aside>
    </div> : null}
  </section>
}
