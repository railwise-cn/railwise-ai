import { useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Shapes, Search } from 'lucide-react'

type Props = {
  presetShapes: string[]
  onInsertPreset: (presetName: string) => void | Promise<void>
}

/** 常用形状分类（中英双语标签 + 关键词） */
const SHAPE_CATEGORIES: Array<{ id: string; labelZh: string; labelEn: string; keywords: string[] }> = [
  { id: 'arrow', labelZh: '箭头', labelEn: 'Arrows', keywords: ['arrow', 'chevron', 'pentagon'] },
  { id: 'flowchart', labelZh: '流程图', labelEn: 'Flowchart', keywords: ['flowchart', 'process', 'decision', 'merge', 'extract'] },
  { id: 'star', labelZh: '星形', labelEn: 'Stars & Ribbons', keywords: ['star', 'ribbon', 'burst'] },
  { id: 'callout', labelZh: '标注', labelEn: 'Callouts', keywords: ['callout'] },
  { id: 'rect', labelZh: '矩形', labelEn: 'Rectangles', keywords: ['rect', 'round', 'snip'] },
  { id: 'circle', labelZh: '圆形与弧', labelEn: 'Circles & Arcs', keywords: ['ellipse', 'pie', 'arc', 'chord', 'donut', 'moon'] },
  { id: 'triangle', labelZh: '三角形与多边形', labelEn: 'Triangles & Polygons', keywords: ['triangle', 'diamond', 'hexagon', 'octagon', 'trapezoid'] },
  { id: 'action', labelZh: '动作按钮', labelEn: 'Action Buttons', keywords: ['actionbutton'] }
]

function shapeGlyphSvg(name: string): ReactElement {
  const lower = name.toLowerCase()
  if (lower.includes('leftarrow') || lower.includes('arrowleft')) {
    return <path d="M18 10H6M6 10l4-4M6 10l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  }
  if (lower.includes('uparrow') || lower.includes('arrowup')) {
    return <path d="M12 18V6M12 6l-4 4M12 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  }
  if (lower.includes('downarrow') || lower.includes('arrowdown')) {
    return <path d="M12 6v12M12 18l-4-4M12 18l4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  }
  if (lower.includes('chevron')) {
    return <polygon points="5,5 14,5 19,10 14,15 5,15 10,10" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" />
  }
  if (lower.includes('arrow') || lower.includes('pentagon')) {
    return <polygon points="4,7.5 13,7.5 13,4.5 20,10 13,15.5 13,12.5 4,12.5" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  }
  if (lower.includes('star') || lower.includes('burst')) {
    return <polygon points="12,3.5 14.3,8.2 19.5,8.9 15.7,12.6 16.6,17.8 12,15.3 7.4,17.8 8.3,12.6 4.5,8.9 9.7,8.2" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
  }
  if (lower.includes('callout')) {
    return <path d="M4 5.5A1.5 1.5 0 015.5 4h13A1.5 1.5 0 0120 5.5v7A1.5 1.5 0 0118.5 14H11l-3.5 3.5V14H5.5A1.5 1.5 0 014 12.5z" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  }
  if (lower.includes('decision') || lower.includes('diamond')) {
    return <polygon points="12,4 20,10 12,16 4,10" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  }
  if (lower.includes('triangle')) {
    return <polygon points="12,4 20,16 4,16" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  }
  if (lower.includes('hexagon')) {
    return <polygon points="7.5,4.5 16.5,4.5 20,10 16.5,15.5 7.5,15.5 4,10" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  }
  if (lower.includes('ellipse') || lower.includes('circle') || lower.includes('pie') || lower.includes('donut')) {
    return <ellipse cx="12" cy="10" rx="7.5" ry="5.8" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" />
  }
  if (lower.includes('round')) {
    return <rect x="4" y="5" width="16" height="10" rx="3.5" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" />
  }
  if (lower.includes('flowchart') || lower.includes('process')) {
    return <rect x="4" y="5" width="16" height="10" rx="1.5" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" />
  }
  return <rect x="4.5" y="5" width="15" height="10" rx="1" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeWidth="1.4" />
}

/**
 * 预设形状库。
 *
 * 负责搜索、分类、几何缩略图预览和一键插入。
 */
export function DesignShapeLibraryPanel({ presetShapes, onInsertPreset }: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = /^zh/i.test(i18n.resolvedLanguage || i18n.language)
  const [query, setQuery] = useState('')

  const searchResults = useMemo(() => {
    if (!query.trim()) return []
    const q = query.toLowerCase()
    return presetShapes.filter((name) => name.toLowerCase().includes(q)).slice(0, 30)
  }, [query, presetShapes])

  const categorized = useMemo(() => {
    return SHAPE_CATEGORIES.map((cat) => ({
      id: cat.id,
      label: zh ? cat.labelZh : cat.labelEn,
      shapes: presetShapes.filter((name) =>
        cat.keywords.some((kw) => name.toLowerCase().includes(kw))
      ).slice(0, 8)
    })).filter((cat) => cat.shapes.length > 0)
  }, [presetShapes, zh])

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-ds-border-muted px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ds-ink">
          <Shapes className="h-3.5 w-3.5 text-accent" strokeWidth={1.85} />
          {t('designShapeLibraryTitle')}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="relative mb-4">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ds-faint" strokeWidth={1.85} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('designShapeLibrarySearchPlaceholder')}
            className="w-full rounded-lg border border-ds-border bg-ds-card py-1.5 pl-8 pr-2 text-[12.5px] text-ds-ink outline-none focus:border-accent"
          />
        </div>

        {query.trim() && searchResults.length > 0 ? (
          <div className="mb-4">
            <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ds-faint">
              {t('designShapeLibraryResults')} ({searchResults.length})
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {searchResults.map((name) => (
                <ShapeButton key={name} name={name} onClick={() => void onInsertPreset(name)} />
              ))}
            </div>
          </div>
        ) : query.trim() ? (
          <p className="mb-4 text-[12px] text-ds-faint">{t('designShapeLibraryNoResults')}</p>
        ) : null}

        {!query.trim() && categorized.length > 0 ? (
          categorized.map((cat) => (
            <div key={cat.id} className="mb-4">
              <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ds-faint">
                {cat.label}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {cat.shapes.map((name) => (
                  <ShapeButton key={name} name={name} onClick={() => void onInsertPreset(name)} />
                ))}
              </div>
            </div>
          ))
        ) : null}

        {!query.trim() && presetShapes.length === 0 ? (
          <p className="text-center text-[12px] text-ds-faint">{t('designShapeLibraryLoading')}</p>
        ) : null}
      </div>
    </div>
  )
}

function ShapeButton({ name, onClick }: { name: string; onClick: () => void }): ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      title={name}
      className="flex flex-col items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2 py-2 text-ds-muted transition hover:border-accent hover:bg-accent/5 hover:text-accent"
    >
      <svg viewBox="0 0 24 20" className="h-5 w-6 shrink-0" aria-hidden="true">
        {shapeGlyphSvg(name)}
      </svg>
      <span className="w-full truncate text-center text-[10.5px] leading-tight">{name}</span>
    </button>
  )
}
