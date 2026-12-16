import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { Pin, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WriteDocumentTab, WriteRecentlyOpenedTab } from '../../write/write-workspace-store-types'
import { writeBasenameFromPath, writeRelativeToWorkspace } from '../../write/write-workspace-store'
import { workspacePathsEqual } from '../../lib/workspace-file-key'

export function WriteDocumentTabs({ tabs, activeTabId, workspaceRoot, canRestore, recent, dirty, onSelect, onClose, onPin, onRestore, onOpenRecent }: {
  tabs: WriteDocumentTab[]; activeTabId: string | null; workspaceRoot: string
  canRestore: boolean; recent: WriteRecentlyOpenedTab[]; dirty: boolean
  onSelect: (id: string) => void; onClose: (path: string) => void
  onPin: (id: string) => void; onRestore: () => void; onOpenRecent: (path: string) => void
}): ReactElement | null {
  const { i18n } = useTranslation('common')
  const [recentOpen, setRecentOpen] = useState(false)
  const activeTabRef = useRef<HTMLDivElement | null>(null)
  const recentContainerRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    activeTabRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'auto' })
  }, [activeTabId, tabs])
  useEffect(() => {
    if (!recentOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setRecentOpen(false)
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (recentContainerRef.current && !recentContainerRef.current.contains(event.target as Node)) {
        setRecentOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mousedown', onPointerDown)
    }
  }, [recentOpen])
  const label = (cn: string, en: string): string => i18n.language.startsWith('zh') ? cn : en
  if (!tabs.length && !canRestore && !recent.length) return null
  if (tabs.length === 1 && !tabs[0]?.pinned && !canRestore && recent.length <= 1) return null
  return (
    <div className="ds-no-drag relative flex h-9 min-w-0 shrink-0 items-center gap-1 border-b border-ds-border-muted/75 bg-ds-main/30 px-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={label('打开的文档', 'Open documents')} onKeyDown={(event) => {
        const target = event.target as HTMLElement
        if (target.getAttribute('role') !== 'tab' || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        const index = buttons.indexOf(target as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
        event.preventDefault(); buttons[next]?.focus(); buttons[next]?.click()
      }}>
        {[...tabs].sort((a, b) => Number(b.pinned) - Number(a.pinned)).map((tab) => {
          const active = Boolean(activeTabId && (workspacePathsEqual(tab.id, activeTabId) || workspacePathsEqual(tab.path, activeTabId)))
          const name = writeBasenameFromPath(tab.path)
          return (
            <div key={tab.id} ref={active ? activeTabRef : null} className={`group inline-flex h-7 max-w-[190px] shrink-0 items-center rounded-md transition ${active ? 'bg-ds-card text-ds-ink shadow-2xs ring-1 ring-ds-border-muted/80' : 'text-ds-muted hover:bg-ds-hover/80 hover:text-ds-ink'}`}>
              <button type="button" role="tab" tabIndex={active ? 0 : -1} aria-selected={active} className="min-w-0 truncate px-2.5 text-[12px] font-medium" title={writeRelativeToWorkspace(workspaceRoot, tab.path)} onClick={() => onSelect(tab.id)}>{name}{active && dirty ? ' •' : ''}</button>
              <button type="button" className={`shrink-0 rounded p-0.5 text-ds-faint hover:text-accent focus:opacity-100 ${tab.pinned ? 'mr-1 text-accent' : 'opacity-0 group-hover:opacity-100'}`} aria-label={`${tab.pinned ? label('取消固定', 'Unpin') : label('固定', 'Pin')} ${name}`} title={tab.pinned ? label('取消固定', 'Unpin') : label('固定', 'Pin')} onClick={(event) => { event.stopPropagation(); onPin(tab.id) }}><Pin className="h-3 w-3" fill={tab.pinned ? 'currentColor' : 'none'} /></button>
              {!tab.pinned ? (
                <button type="button" className="mr-1 shrink-0 rounded p-0.5 text-ds-faint opacity-60 hover:bg-ds-hover hover:text-ds-ink group-hover:opacity-100" aria-label={`${label('关闭', 'Close')} ${name}`} onClick={(event) => { event.stopPropagation(); onClose(tab.path) }}><X className="h-3 w-3" /></button>
              ) : null}
            </div>
          )
        })}
      </div>
      {canRestore ? <button type="button" className="shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-[11.5px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink" title={label('恢复最近关闭的文档', 'Restore the last closed document')} onClick={onRestore}>{label('恢复关闭', 'Reopen')}</button> : null}
      {recent.length ? (
        <div ref={recentContainerRef} className="relative shrink-0">
          <button type="button" aria-expanded={recentOpen} className="shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-[11.5px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink" onClick={() => setRecentOpen((value) => !value)}>{label('最近打开', 'Recent')}</button>
          {recentOpen ? <div className="absolute right-0 top-full z-40 mt-1 w-64 max-w-[calc(100vw-32px)] rounded-xl border border-ds-border bg-ds-card p-1.5 shadow-xl">{recent.slice(0, 10).map((item) => <button key={item.path} type="button" className="block w-full truncate rounded-lg px-2.5 py-2 text-left text-[12px] text-ds-ink hover:bg-ds-hover" title={item.path} onClick={() => { onOpenRecent(item.path); setRecentOpen(false) }}>{writeRelativeToWorkspace(workspaceRoot, item.path)}</button>)}</div> : null}
        </div>
      ) : null}
    </div>
  )
}
