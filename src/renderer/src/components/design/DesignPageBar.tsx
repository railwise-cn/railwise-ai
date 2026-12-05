import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, Search, Trash2 } from 'lucide-react'
import type { DesignDocumentV1 } from '@shared/design-document'

type Props = {
  document: DesignDocumentV1 | null
  activePageId: string | null
  assetDataUrls: Record<string, string>
  onAddPage: () => void
  onSelectPage: (id: string) => void
  onMovePage: (fromIndex: number, toIndex: number) => void
  onRemovePage: () => void
}

/** 底部页面导航条：显示页面缩略条 + 搜索筛选 + 拖拽排序 + 增删。 */
export function DesignPageBar({
  document,
  activePageId,
  assetDataUrls,
  onAddPage,
  onSelectPage,
  onMovePage,
  onRemovePage
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const allPages = document?.pages ?? []
  const [query, setQuery] = useState('')
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null)
  const visiblePages = allPages.filter((page, index) => {
    if (!query.trim()) return true
    const term = query.trim().toLowerCase()
    return page.name.toLowerCase().includes(term) || String(index + 1).includes(term)
  })

  return (
    <div className="flex h-14 shrink-0 items-center gap-1 border-t border-ds-border-muted bg-ds-card/95 px-2">
      <button
        type="button"
        onClick={onAddPage}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
        title={t('designAddPage')}
        aria-label={t('designAddPage')}
      >
        <Plus className="h-4 w-4" strokeWidth={1.85} />
      </button>
      <label className="design-pagebar-search flex h-7 w-28 shrink-0 items-center gap-1 rounded-md border border-ds-border bg-ds-main px-2 text-ds-faint">
        <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('designPageSearch')}
          aria-label={t('designPageSearch')}
          className="min-w-0 flex-1 bg-transparent text-[11px] text-ds-ink outline-none placeholder:text-ds-faint"
        />
      </label>
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {visiblePages.map((page) => {
          const index = allPages.findIndex((item) => item.id === page.id)
          const reference = page.fidelityImageAssetId ? assetDataUrls[page.fidelityImageAssetId] : undefined
          return (
            <button
              key={page.id}
              type="button"
              onClick={() => onSelectPage(page.id)}
              draggable={allPages.length > 1 && !query}
              onDragStart={() => setDraggedIndex(index)}
              onDragEnd={() => setDraggedIndex(null)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => {
                if (draggedIndex !== null && draggedIndex !== index) onMovePage(draggedIndex, index)
                setDraggedIndex(null)
              }}
              className={`flex h-11 min-w-[84px] shrink-0 items-center gap-2 rounded-lg border px-2 text-[11.5px] transition ${
                page.id === activePageId
                  ? 'border-accent/50 bg-accent/10 text-ds-ink'
                  : 'border-transparent text-ds-muted hover:border-ds-border hover:bg-ds-hover hover:text-ds-ink'
              }`}
              title={page.name}
            >
              <span className="flex h-7 w-11 shrink-0 items-center justify-center overflow-hidden rounded border border-ds-border-muted bg-white shadow-2xs">
                {reference ? (
                  <img src={reference} alt="" className="h-full w-full object-contain" draggable={false} />
                ) : (
                  <span
                    className="h-full w-full"
                    style={{
                      background: `linear-gradient(135deg, #${page.background ?? 'FFFFFF'} 0%, #E8EDF3 100%)`
                    }}
                  />
                )}
              </span>
              <span className="min-w-0 text-left leading-tight">
                <span className={`block font-mono text-[10.5px] ${page.id === activePageId ? 'font-semibold text-accent' : 'text-ds-faint'}`}>{index + 1}</span>
                <span className="block max-w-[60px] truncate font-medium">{page.name}</span>
              </span>
            </button>
          )
        })}
      </div>
      {allPages.length > 1 ? (
        <button
          type="button"
          onClick={onRemovePage}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-red-500/10 hover:text-red-600"
          title={t('designRemovePage')}
          aria-label={t('designRemovePage')}
        >
          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.85} />
        </button>
      ) : null}
    </div>
  )
}
