import { useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Compass, Shapes, Search } from 'lucide-react'
import { formatSvgColor, nextZIndex } from '@shared/design-document'
import {
  SURVEY_DESIGN_SYMBOLS,
  SURVEY_SYMBOL_CATEGORIES,
  createSurveySymbolElement,
  type SurveyDesignSymbol
} from '@shared/survey-design-symbols'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'

type Props = {
  presetShapes: string[]
  onInsertPreset: (presetName: string) => void | Promise<void>
  onInsertSurveySymbol?: (symbol: SurveyDesignSymbol) => void | Promise<void>
}

/** 常用形状分类（i18n 键 + 关键词） */
const SHAPE_CATEGORIES: Array<{ id: string; labelKey: string; keywords: string[] }> = [
  { id: 'arrow', labelKey: 'designShapeCategoryArrow', keywords: ['arrow', 'chevron', 'pentagon'] },
  { id: 'flowchart', labelKey: 'designShapeCategoryFlowchart', keywords: ['flowchart', 'process', 'decision', 'merge', 'extract'] },
  { id: 'star', labelKey: 'designShapeCategoryStar', keywords: ['star', 'ribbon', 'burst'] },
  { id: 'callout', labelKey: 'designShapeCategoryCallout', keywords: ['callout'] },
  { id: 'rect', labelKey: 'designShapeCategoryRect', keywords: ['rect', 'round', 'snip'] },
  { id: 'circle', labelKey: 'designShapeCategoryCircle', keywords: ['ellipse', 'pie', 'arc', 'chord', 'donut', 'moon'] },
  { id: 'triangle', labelKey: 'designShapeCategoryTriangle', keywords: ['triangle', 'diamond', 'hexagon', 'octagon', 'trapezoid'] },
  { id: 'action', labelKey: 'designShapeCategoryAction', keywords: ['actionbutton'] }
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
 * 预设形状库 + 测绘与轨交专业矢量符号库。
 *
 * 负责搜索、分类、几何缩略图预览和一键插入。
 */
export function DesignShapeLibraryPanel({
  presetShapes,
  onInsertPreset,
  onInsertSurveySymbol
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const [activeLibrary, setActiveLibrary] = useState<'survey' | 'presets'>('survey')
  const [query, setQuery] = useState('')

  const handleInsertSurveySymbol = (symbol: SurveyDesignSymbol): void => {
    if (onInsertSurveySymbol) {
      void onInsertSurveySymbol(symbol)
      return
    }
    const store = useDesignWorkspaceStore.getState()
    const page = store.getActivePage()
    if (!page) return
    const x = Math.max(0, Math.round(page.width / 2 - symbol.defaultWidth / 2))
    const y = Math.max(0, Math.round(page.height / 2 - symbol.defaultHeight / 2))
    const element = createSurveySymbolElement(symbol, {
      x,
      y,
      zIndex: nextZIndex(page.elements)
    })
    store.addElement(element)
  }

  const surveySearchResults = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return SURVEY_DESIGN_SYMBOLS.filter(
      (symbol) =>
        symbol.id.toLowerCase().includes(q) ||
        symbol.code.toLowerCase().includes(q) ||
        symbol.nameZh.toLowerCase().includes(q) ||
        symbol.nameEn.toLowerCase().includes(q) ||
        symbol.category.toLowerCase().includes(q) ||
        symbol.keywords.some((kw) => kw.toLowerCase().includes(q))
    )
  }, [query])

  const presetSearchResults = useMemo(() => {
    if (!query.trim()) return []
    const q = query.toLowerCase()
    return presetShapes.filter((name) => name.toLowerCase().includes(q)).slice(0, 30)
  }, [query, presetShapes])

  const surveyByCategory = useMemo(
    () =>
      SURVEY_SYMBOL_CATEGORIES.map((category) => ({
        category,
        symbols: SURVEY_DESIGN_SYMBOLS.filter((symbol) => symbol.category === category)
      })),
    []
  )

  const categorized = useMemo(() => {
    return SHAPE_CATEGORIES.map((cat) => ({
      id: cat.id,
      label: t(cat.labelKey),
      shapes: presetShapes.filter((name) =>
        cat.keywords.some((kw) => name.toLowerCase().includes(kw))
      ).slice(0, 8)
    })).filter((cat) => cat.shapes.length > 0)
  }, [presetShapes, t])

  const hasQuery = Boolean(query.trim())
  const totalSearchHits = surveySearchResults.length + presetSearchResults.length

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-ds-border-muted px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ds-ink">
          <Shapes className="h-3.5 w-3.5 text-accent" strokeWidth={1.85} />
          {t('designShapeLibraryTitle')}
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1 rounded-lg bg-ds-subtle p-0.5">
          <button
            type="button"
            data-testid="design-shape-tab-survey"
            onClick={() => setActiveLibrary('survey')}
            aria-pressed={activeLibrary === 'survey'}
            className={`flex items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
              activeLibrary === 'survey'
                ? 'bg-ds-card text-accent shadow-xs'
                : 'text-ds-faint hover:text-ds-ink'
            }`}
          >
            <Compass className="h-3 w-3 shrink-0" strokeWidth={1.85} />
            <span className="truncate">测绘与轨交符号</span>
          </button>
          <button
            type="button"
            data-testid="design-shape-tab-presets"
            onClick={() => setActiveLibrary('presets')}
            aria-pressed={activeLibrary === 'presets'}
            className={`flex items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition ${
              activeLibrary === 'presets'
                ? 'bg-ds-card text-accent shadow-xs'
                : 'text-ds-faint hover:text-ds-ink'
            }`}
          >
            <Shapes className="h-3 w-3 shrink-0" strokeWidth={1.85} />
            <span className="truncate">通用形状</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="relative mb-4">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ds-faint" strokeWidth={1.85} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索测绘符号（CPIII/沉降/盾构）或通用形状..."
            aria-label={t('designShapeLibrarySearchPlaceholder')}
            className="w-full rounded-lg border border-ds-border bg-ds-card py-1.5 pl-8 pr-2 text-[12.5px] text-ds-ink outline-none focus:border-accent"
          />
        </div>

        {hasQuery ? (
          totalSearchHits > 0 ? (
            <div className="space-y-4">
              {surveySearchResults.length > 0 ? (
                <div>
                  <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ds-faint">
                    测绘与轨交符号 ({surveySearchResults.length})
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {surveySearchResults.map((symbol) => (
                      <SurveySymbolButton
                        key={symbol.id}
                        symbol={symbol}
                        onClick={() => handleInsertSurveySymbol(symbol)}
                      />
                    ))}
                  </div>
                </div>
              ) : null}
              {presetSearchResults.length > 0 ? (
                <div>
                  <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-ds-faint">
                    {t('designShapeLibraryResults')} ({presetSearchResults.length})
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {presetSearchResults.map((name) => (
                      <ShapeButton key={name} name={name} onClick={() => void onInsertPreset(name)} />
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : (
            <p className="mb-4 text-[12px] text-ds-faint">{t('designShapeLibraryNoResults')}</p>
          )
        ) : activeLibrary === 'survey' ? (
          <div data-testid="design-survey-symbol-library">
            {surveyByCategory.map(({ category, symbols }) => (
              <div key={category} className="mb-4">
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-ds-faint">
                  <span>{category}</span>
                  <span className="tabular-nums">{symbols.length}</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {symbols.map((symbol) => (
                    <SurveySymbolButton
                      key={symbol.id}
                      symbol={symbol}
                      onClick={() => handleInsertSurveySymbol(symbol)}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : categorized.length > 0 ? (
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
        ) : presetShapes.length === 0 ? (
          <p className="text-center text-[12px] text-ds-faint">{t('designShapeLibraryLoading')}</p>
        ) : null}
      </div>
    </div>
  )
}

function SurveySymbolButton({
  symbol,
  onClick
}: {
  symbol: SurveyDesignSymbol
  onClick: () => void
}): ReactElement {
  return (
    <button
      type="button"
      data-testid={`survey-symbol-${symbol.id}`}
      onClick={onClick}
      title={`${symbol.nameZh} (${symbol.nameEn})`}
      aria-label={symbol.nameZh}
      className="flex flex-col items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2 py-2 text-ds-ink transition hover:border-accent hover:bg-accent/5"
    >
      <svg viewBox={symbol.viewBox} className="h-8 w-8 shrink-0" aria-hidden="true">
        {symbol.paths.map((p, index) => (
          <path
            key={`${symbol.id}-${index}`}
            d={p.d}
            fill={p.fill === null ? 'none' : formatSvgColor(p.fill) ?? 'none'}
            stroke={p.stroke === null ? 'none' : formatSvgColor(p.stroke) ?? '#1E3A5F'}
            strokeWidth={p.strokeWidth ?? 3.5}
            opacity={p.opacity}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </svg>
      <span className="w-full truncate text-center text-[10.5px] leading-tight text-ds-muted">
        {symbol.nameZh}
      </span>
    </button>
  )
}

function ShapeButton({ name, onClick }: { name: string; onClick: () => void }): ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      title={name}
      aria-label={name}
      className="flex flex-col items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2 py-2 text-ds-muted transition hover:border-accent hover:bg-accent/5 hover:text-accent"
    >
      <svg viewBox="0 0 24 20" className="h-5 w-6 shrink-0" aria-hidden="true">
        {shapeGlyphSvg(name)}
      </svg>
      <span className="w-full truncate text-center text-[10.5px] leading-tight">{name}</span>
    </button>
  )
}
