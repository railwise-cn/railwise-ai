import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Download, FileText, Loader2, Plus, Search, Trash2 } from 'lucide-react'
import { formatSvgColor, type DesignDocumentV1, type DesignPage } from '@shared/design-document'
import { buildGroupTreeIndex } from '../../design/design-svg'
import {
  designExportFileStem,
  encodeBytesBase64,
  encodeUtf8Base64,
  exportPagesToPdfBytes,
  exportPagesToPngBundle,
  exportPagesToSvgBundle,
  triggerBrowserBlobDownload
} from '../../design/design-export'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { DesignElementRenderer, DesignSvgDefs } from './DesignElementRenderer'

type Props = {
  document: DesignDocumentV1 | null
  activePageId: string | null
  assetDataUrls: Record<string, string>
  onAddPage: () => void
  onSelectPage: (id: string) => void
  onMovePage: (fromIndex: number, toIndex: number) => void
  onRemovePage: () => void
}

/** 底部页面导航条：实时 SVG 缩略图 + 搜索筛选 + 拖拽排序 + 增删/复制 + 多页批量导出 (PDF/SVG/PNG)。 */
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
  const duplicatePage = useDesignWorkspaceStore((s) => s.duplicatePage)
  const allPages = document?.pages ?? []
  const [query, setQuery] = useState('')
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null)
  const [batchMenuOpen, setBatchMenuOpen] = useState(false)
  const [batchExporting, setBatchExporting] = useState<'pdf' | 'svg' | 'png' | null>(null)
  const [batchNotice, setBatchNotice] = useState<string | null>(null)

  const visiblePages = allPages.filter((page, index) => {
    if (!query.trim()) return true
    const term = query.trim().toLowerCase()
    return page.name.toLowerCase().includes(term) || String(index + 1).includes(term)
  })

  const handleBatchExport = async (format: 'pdf' | 'svg' | 'png'): Promise<void> => {
    if (!document || allPages.length === 0 || batchExporting) return
    setBatchMenuOpen(false)
    setBatchExporting(format)
    setBatchNotice(null)
    try {
      const stem = designExportFileStem(document.name)
      if (format === 'pdf') {
        const pdfBytes = await exportPagesToPdfBytes(allPages, assetDataUrls)
        const suggestedName = `${stem}-all-pages.pdf`
        if (typeof window.workwise?.exportDesignPdfBytes === 'function') {
          const res = await window.workwise.exportDesignPdfBytes({
            name: suggestedName,
            bytes: pdfBytes
          })
          if (res.ok) setBatchNotice(`已导出 ${allPages.length} 页合并 PDF`)
          else if (!res.canceled) setBatchNotice(res.message || 'PDF 导出失败')
        } else if (typeof window.workwise?.saveWorkspaceFileAs === 'function') {
          const res = await window.workwise.saveWorkspaceFileAs({
            suggestedName,
            dataBase64: encodeBytesBase64(pdfBytes),
            mimeType: 'application/pdf'
          })
          if (res.ok) setBatchNotice(`已导出 ${allPages.length} 页合并 PDF`)
        } else {
          triggerBrowserBlobDownload(new Blob([pdfBytes as unknown as BlobPart], { type: 'application/pdf' }), suggestedName)
          setBatchNotice(`已下载 ${allPages.length} 页合并 PDF`)
        }
      } else if (format === 'svg') {
        const bundle = exportPagesToSvgBundle(document.name, allPages, assetDataUrls)
        for (const item of bundle) {
          if (typeof window.workwise?.saveWorkspaceFileAs === 'function' && bundle.length === 1) {
            await window.workwise.saveWorkspaceFileAs({
              suggestedName: item.filename,
              dataBase64: encodeUtf8Base64(item.svg),
              mimeType: 'image/svg+xml'
            })
          } else {
            triggerBrowserBlobDownload(new Blob([item.svg], { type: 'image/svg+xml;charset=utf-8' }), item.filename)
          }
        }
        setBatchNotice(`已批量导出 ${bundle.length} 页 SVG`)
      } else {
        const bundle = await exportPagesToPngBundle(document.name, allPages, assetDataUrls)
        for (const item of bundle) {
          const binary = atob(item.base64)
          const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
          triggerBrowserBlobDownload(new Blob([bytes], { type: 'image/png' }), item.filename)
        }
        setBatchNotice(`已批量导出 ${bundle.length} 页 PNG`)
      }
    } catch (error) {
      setBatchNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBatchExporting(null)
    }
  }

  return (
    <div className="relative flex h-14 shrink-0 items-center gap-1 border-t border-ds-border-muted bg-ds-card px-2">
      <button
        type="button"
        onClick={onAddPage}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
        title={t('designAddPage')}
        aria-label={t('designAddPage')}
      >
        <Plus className="h-4 w-4" strokeWidth={1.85} />
      </button>
      {activePageId ? (
        <button
          type="button"
          data-testid="design-duplicate-page-btn"
          onClick={() => duplicatePage(activePageId)}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
          title={t('designDuplicatePage', { defaultValue: '复制当前页' })}
          aria-label={t('designDuplicatePage', { defaultValue: '复制当前页' })}
        >
          <Copy className="h-3.5 w-3.5" strokeWidth={1.85} />
        </button>
      ) : null}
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
              data-testid={`design-page-tab-${page.id}`}
              onClick={() => onSelectPage(page.id)}
              draggable={allPages.length > 1 && !query}
              onDragStart={() => setDraggedIndex(index)}
              onDragEnd={() => setDraggedIndex(null)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => {
                if (draggedIndex !== null && draggedIndex !== index) onMovePage(draggedIndex, index)
                setDraggedIndex(null)
              }}
              className={`flex h-11 min-w-[92px] shrink-0 items-center gap-2 rounded-lg border px-2 text-[11.5px] transition ${
                page.id === activePageId
                  ? 'border-accent/50 bg-accent/10 text-ds-ink'
                  : 'border-transparent text-ds-muted hover:border-ds-border hover:bg-ds-hover hover:text-ds-ink'
              }`}
              title={page.name}
            >
              <span className="flex h-7 w-12 shrink-0 items-center justify-center overflow-hidden rounded border border-ds-border-muted bg-white shadow-2xs">
                {reference ? (
                  <img src={reference} alt="" className="h-full w-full object-contain" draggable={false} />
                ) : (
                  <LivePageThumbnailSvg page={page} assetDataUrls={assetDataUrls} />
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

      {batchNotice ? (
        <span className="max-w-[160px] shrink-0 truncate text-[10.5px] text-accent" title={batchNotice}>
          {batchNotice}
        </span>
      ) : null}

      {/* 多页批量导出菜单 */}
      {allPages.length > 0 ? (
        <div className="relative shrink-0">
          <button
            type="button"
            data-testid="design-batch-export-btn"
            onClick={() => setBatchMenuOpen((v) => !v)}
            disabled={batchExporting !== null}
            className="flex h-7 shrink-0 items-center gap-1 rounded-lg border border-ds-border bg-ds-main px-2 text-[11px] font-medium text-ds-ink transition hover:border-accent hover:text-accent disabled:opacity-40"
            title={t('designBatchExport', { defaultValue: '多页批量导出 (PDF / SVG / PNG)' })}
          >
            {batchExporting ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Download className="h-3 w-3" strokeWidth={1.85} />
            )}
            <span>{t('designBatchExportShort', { defaultValue: '批量导出' })}</span>
          </button>
          {batchMenuOpen ? (
            <div
              role="menu"
              className="absolute bottom-full right-0 z-30 mb-1.5 w-48 rounded-lg border border-ds-border bg-ds-card p-1 shadow-lg"
            >
              <button
                type="button"
                role="menuitem"
                data-testid="design-batch-export-pdf"
                onClick={() => void handleBatchExport('pdf')}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-ds-ink transition hover:bg-ds-hover"
              >
                <FileText className="h-3.5 w-3.5 text-accent" />
                <span>合并导出 PDF ({allPages.length} 页)</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="design-batch-export-svg"
                onClick={() => void handleBatchExport('svg')}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-ds-ink transition hover:bg-ds-hover"
              >
                <Download className="h-3.5 w-3.5 text-ds-muted" />
                <span>批量导出 SVG ({allPages.length} 页)</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="design-batch-export-png"
                onClick={() => void handleBatchExport('png')}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-ds-ink transition hover:bg-ds-hover"
              >
                <Download className="h-3.5 w-3.5 text-ds-muted" />
                <span>批量导出 PNG ({allPages.length} 页)</span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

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

function LivePageThumbnailSvg({
  page,
  assetDataUrls
}: {
  page: DesignPage
  assetDataUrls: Record<string, string>
}): ReactElement {
  const { rootElements } = buildGroupTreeIndex(page.elements)
  const visibleRoots = rootElements.filter((el) => !el.hidden).slice(0, 120)
  const prefix = `thumb_${page.id}_`
  return (
    <svg
      data-testid={`design-page-thumb-${page.id}`}
      viewBox={`0 0 ${page.width} ${page.height}`}
      preserveAspectRatio="xMidYMid meet"
      className="h-full w-full"
      style={{ background: formatSvgColor(page.background) ?? '#FFFFFF', pointerEvents: 'none' }}
    >
      <DesignSvgDefs elements={page.elements} idPrefix={prefix} />
      {visibleRoots.map((el) => (
        <DesignElementRenderer
          key={el.id}
          element={el}
          assetDataUrl={el.imageAssetId ? assetDataUrls[el.imageAssetId] : undefined}
          assetDataUrls={assetDataUrls}
          allElements={page.elements}
          defsPrefix={prefix}
        />
      ))}
    </svg>
  )
}
