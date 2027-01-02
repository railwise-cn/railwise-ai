import brand from '@shared/product-brand.json'
import { useEffect, useRef, type Dispatch, type ReactElement, type SetStateAction } from 'react'
import { Bot, ChevronLeft, Globe, HelpCircle, ImageIcon, Keyboard, PencilLine, ServerCog, Settings, Smartphone } from 'lucide-react'

type SettingsCategory = 'general' | 'providers' | 'write' | 'imageGeneration' | 'agents' | 'shortcuts' | 'claw' | 'help'

export function SettingsSidebar({
  category,
  goBack,
  setCategory,
  t
}: {
  category: SettingsCategory
  goBack: () => void
  setCategory: Dispatch<SetStateAction<SettingsCategory>>
  t: (key: string) => string
}): ReactElement {
  const navigation = useRef<HTMLElement>(null)
  useEffect(() => {
    const reveal = (): void => navigation.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    reveal()
    if (!navigation.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(navigation.current)
    return () => observer.disconnect()
  }, [category])
  const catCls = (c: SettingsCategory): string =>
    `group flex min-h-[34px] w-full shrink-0 items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-[13px] transition ${
      category === c
        ? 'bg-[var(--ds-sidebar-row-active)] font-medium text-ds-ink shadow-[inset_0_0_0_1px_var(--ds-sidebar-row-ring)]'
        : 'font-normal text-ds-muted hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink'
    }`
  const iconCls = (c: SettingsCategory): string =>
    `h-4 w-4 shrink-0 transition-colors ${category === c ? 'text-accent' : 'text-ds-faint group-hover:text-ds-ink'}`

  return (
    <aside className="ds-settings-sidebar ds-drag flex min-h-0 w-[260px] shrink-0 flex-col border-r border-[var(--ds-sidebar-divider)] bg-ds-sidebar">
      <div className="ds-settings-sidebar-head shrink-0 px-3 pb-2.5 pt-3">
        <div aria-hidden className="ds-titlebar-safe-block" />
        <button
          type="button"
          data-testid="settings-back"
          onClick={goBack}
          className="ds-no-drag flex min-h-[34px] w-full shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-ds-muted transition hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink"
        >
          <ChevronLeft className="h-4 w-4 shrink-0" strokeWidth={1.75} />
          {t('back')}
        </button>
      </div>
      <nav ref={navigation} aria-label={t('title')} className="ds-settings-categories ds-no-drag flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3">
        <button type="button" data-testid="settings-tab-general" aria-current={category === 'general' ? 'page' : undefined} className={catCls('general')} onClick={() => setCategory('general')}>
          <Globe className={iconCls('general')} strokeWidth={1.75} />
          {t('general')}
        </button>
        <button type="button" data-testid="settings-tab-providers" aria-current={category === 'providers' ? 'page' : undefined} className={catCls('providers')} onClick={() => setCategory('providers')}>
          <ServerCog className={iconCls('providers')} strokeWidth={1.75} />
          {t('providers')}
        </button>
        <button type="button" data-testid="settings-tab-write" aria-current={category === 'write' ? 'page' : undefined} className={catCls('write')} onClick={() => setCategory('write')}>
          <PencilLine className={iconCls('write')} strokeWidth={1.75} />
          {t('write')}
        </button>
        <button
          type="button"
          data-testid="settings-tab-imageGeneration"
          aria-current={category === 'imageGeneration' ? 'page' : undefined} className={catCls('imageGeneration')}
          onClick={() => setCategory('imageGeneration')}
        >
          <ImageIcon className={iconCls('imageGeneration')} strokeWidth={1.75} />
          {t('imageGen')}
        </button>
        <button type="button" data-testid="settings-tab-agents" aria-current={category === 'agents' ? 'page' : undefined} className={catCls('agents')} onClick={() => setCategory('agents')}>
          <Bot className={iconCls('agents')} strokeWidth={1.75} />
          {t('agents')}
        </button>
        <button type="button" data-testid="settings-tab-shortcuts" aria-current={category === 'shortcuts' ? 'page' : undefined} className={catCls('shortcuts')} onClick={() => setCategory('shortcuts')}>
          <Keyboard className={iconCls('shortcuts')} strokeWidth={1.75} />
          {t('keyboardShortcuts')}
        </button>
        <button type="button" data-testid="settings-tab-claw" aria-current={category === 'claw' ? 'page' : undefined} className={catCls('claw')} onClick={() => setCategory('claw')}>
          <Smartphone className={iconCls('claw')} strokeWidth={1.75} />
          {t('claw')}
        </button>
        <button type="button" data-testid="settings-tab-help" aria-current={category === 'help' ? 'page' : undefined} className={catCls('help')} onClick={() => setCategory('help')}>
          <HelpCircle className={iconCls('help')} strokeWidth={1.75} />
          {t('help')}
        </button>
      </nav>
      <div className="ds-settings-footer ds-no-drag mt-auto shrink-0 border-t border-[var(--ds-sidebar-divider)] p-3">
        <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-ds-subtle text-ds-muted">
            <Settings className="h-3.5 w-3.5" strokeWidth={1.75} />
          </div>
          <div className="min-w-0 text-[12px] text-ds-muted">
            <div className="truncate font-medium text-ds-ink">{brand.platform} · {brand.cnBrand}</div>
            <div className="truncate text-[11.5px] text-ds-faint">{t('settingsFooter')}</div>
          </div>
        </div>
      </div>
    </aside>
  )
}
