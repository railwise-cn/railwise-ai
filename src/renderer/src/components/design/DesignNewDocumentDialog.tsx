import { useEffect, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Compass, FilePlus2, Presentation, Shapes, X } from 'lucide-react'
import {
  DEFAULT_DESIGN_CANVAS_FORMAT,
  DESIGN_CANVAS_PRESETS,
  canvasSizeForFormat,
  type DesignCanvasFormat,
  type DesignDocumentV1
} from '@shared/design-document'
import {
  SURVEY_DESIGN_TEMPLATES,
  type SurveyDesignTemplateId
} from '@shared/survey-design-symbols'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { setDesignEngineeringGrid } from './DesignCanvas'

export type DesignNewDocumentOptions = {
  kind: 'pptx' | 'free-canvas'
  name: string
  format: DesignCanvasFormat
  customSize?: { width: number; height: number }
  templateId?: SurveyDesignTemplateId
}

type Props = {
  open: boolean
  defaultKind?: 'pptx' | 'free-canvas'
  onClose: () => void
  onCreate: (options: DesignNewDocumentOptions) => void
  onCreateDocument?: (document: DesignDocumentV1) => void
}

const PPTX_PRESETS = DESIGN_CANVAS_PRESETS.filter(
  (preset) => preset.format === 'ppt169' || preset.format === 'ppt43'
)

/**
 * 新建设计文档对话框：明确区分「演示文稿（原生 .pptx）」、「自由视觉画布」与「测绘工程制图快速模板」。
 */
export function DesignNewDocumentDialog({
  open,
  defaultKind = 'pptx',
  onClose,
  onCreate,
  onCreateDocument
}: Props): ReactElement | null {
  const { t } = useTranslation('common')
  const [kind, setKind] = useState<'pptx' | 'free-canvas'>(defaultKind)
  const [name, setName] = useState('')
  const [format, setFormat] = useState<DesignCanvasFormat>(DEFAULT_DESIGN_CANVAS_FORMAT)
  const [customWidth, setCustomWidth] = useState('1280')
  const [customHeight, setCustomHeight] = useState('720')
  const [selectedTemplateId, setSelectedTemplateId] = useState<SurveyDesignTemplateId | null>(null)

  useEffect(() => {
    if (!open) return
    setKind(defaultKind)
    setFormat(DEFAULT_DESIGN_CANVAS_FORMAT)
    setSelectedTemplateId(null)
  }, [defaultKind, open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, open])

  if (!open) return null

  const effectiveFormat: DesignCanvasFormat =
    kind === 'pptx' && format !== 'ppt169' && format !== 'ppt43'
      ? 'ppt169'
      : format

  const resetDialogFields = (): void => {
    setName('')
    setFormat(DEFAULT_DESIGN_CANVAS_FORMAT)
    setCustomWidth('1280')
    setCustomHeight('720')
    setSelectedTemplateId(null)
  }

  const handleCreate = (): void => {
    if (selectedTemplateId) {
      const template = SURVEY_DESIGN_TEMPLATES.find((item) => item.id === selectedTemplateId)
      if (template) {
        const doc = template.createDocument(name.trim() || undefined)
        setDesignEngineeringGrid({ enabled: true, scale: template.scaleDenominator })
        if (onCreateDocument) {
          onCreateDocument(doc)
        } else {
          useDesignWorkspaceStore.getState().loadDocument(doc, {
            activePageId: doc.pages[0]?.id,
            persistedRevision: null
          })
          window.dispatchEvent(new CustomEvent('workwise:design-documents-changed'))
        }
        resetDialogFields()
        onClose()
        return
      }
    }

    const trimmedName = name.trim() || t('designUntitled')
    const options: DesignNewDocumentOptions = {
      kind,
      name: trimmedName,
      format: effectiveFormat
    }
    if (kind === 'free-canvas' && effectiveFormat === 'custom') {
      const w = Math.max(1, Math.round(Number(customWidth) || 1280))
      const h = Math.max(1, Math.round(Number(customHeight) || 720))
      options.customSize = { width: w, height: h }
    }
    onCreate(options)
    resetDialogFields()
  }

  const previewSize = canvasSizeForFormat(
    effectiveFormat,
    kind === 'free-canvas' && effectiveFormat === 'custom'
      ? { width: Number(customWidth) || 0, height: Number(customHeight) || 0 }
      : undefined
  )

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/38 px-4 py-6 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[88vh] w-full max-w-lg min-w-0 flex-col overflow-hidden rounded-2xl border border-ds-border bg-ds-card shadow-[0_28px_80px_rgba(15,23,42,0.28)]"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-ds-border-muted px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/12 text-accent">
              <FilePlus2 className="h-[18px] w-[18px]" strokeWidth={1.9} />
            </span>
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold text-ds-ink">
                {t('designNewDocumentTitle')}
              </div>
              <div className="mt-1 truncate text-[12.5px] text-ds-faint">
                {t('designNewDocumentSub')}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
            aria-label={t('cancel')}
          >
            <X className="h-4 w-4" strokeWidth={1.9} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {/* 测绘与轨交工程制图快速模板 */}
          <div className="mb-4">
            <div className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium text-ds-ink">
              <Compass className="h-3.5 w-3.5 text-accent" strokeWidth={1.9} />
              <span>测绘与轨交工程制图模板</span>
            </div>
            <div className="space-y-1.5">
              {SURVEY_DESIGN_TEMPLATES.map((template) => {
                const selected = selectedTemplateId === template.id
                return (
                  <button
                    key={template.id}
                    type="button"
                    data-testid={`design-template-${template.id}`}
                    aria-pressed={selected}
                    onClick={() => {
                      if (selected) {
                        setSelectedTemplateId(null)
                      } else {
                        setSelectedTemplateId(template.id)
                        setKind('free-canvas')
                        setFormat('ppt169')
                      }
                    }}
                    className={`flex w-full items-start justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                      selected
                        ? 'border-accent bg-accent/10'
                        : 'border-ds-border bg-ds-card hover:bg-ds-hover/40'
                    }`}
                  >
                    <span className="min-w-0">
                      <span
                        className={`block text-[12.5px] font-semibold ${
                          selected ? 'text-accent' : 'text-ds-ink'
                        }`}
                      >
                        {template.title}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-4 text-ds-faint">
                        {template.subtitle}
                      </span>
                    </span>
                    {selected ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" strokeWidth={2.2} /> : null}
                  </button>
                )
              })}
            </div>
          </div>

          {/* 文档类型 */}
          <div className="mb-4">
            <label className="mb-1.5 block text-[12.5px] font-medium text-ds-ink">
              {t('designDocumentKindLabel')}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedTemplateId(null)
                  setKind('pptx')
                  if (format !== 'ppt169' && format !== 'ppt43') setFormat('ppt169')
                }}
                className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition ${
                  kind === 'pptx' && !selectedTemplateId
                    ? 'border-accent bg-accent/10'
                    : 'border-ds-border bg-ds-card hover:bg-ds-hover/40'
                }`}
              >
                <Presentation className={`mt-0.5 h-4 w-4 shrink-0 ${kind === 'pptx' && !selectedTemplateId ? 'text-accent' : 'text-ds-faint'}`} />
                <span className="min-w-0">
                  <span className={`block text-[12.5px] font-semibold ${kind === 'pptx' && !selectedTemplateId ? 'text-accent' : 'text-ds-ink'}`}>
                    {t('designDocumentKindPptx')}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-ds-faint">
                    {t('designDocumentKindPptxDesc')}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedTemplateId(null)
                  setKind('free-canvas')
                }}
                className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition ${
                  kind === 'free-canvas' && !selectedTemplateId
                    ? 'border-accent bg-accent/10'
                    : 'border-ds-border bg-ds-card hover:bg-ds-hover/40'
                }`}
              >
                <Shapes className={`mt-0.5 h-4 w-4 shrink-0 ${kind === 'free-canvas' && !selectedTemplateId ? 'text-accent' : 'text-ds-faint'}`} />
                <span className="min-w-0">
                  <span className={`block text-[12.5px] font-semibold ${kind === 'free-canvas' && !selectedTemplateId ? 'text-accent' : 'text-ds-ink'}`}>
                    {t('designDocumentKindCanvas')}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-ds-faint">
                    {t('designDocumentKindCanvasDesc')}
                  </span>
                </span>
              </button>
            </div>
          </div>

          {/* 文档名 */}
          <div className="mb-4">
            <label className="mb-1.5 block text-[12.5px] font-medium text-ds-ink">
              {t('designDocumentName')}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                selectedTemplateId
                  ? SURVEY_DESIGN_TEMPLATES.find((item) => item.id === selectedTemplateId)?.title ?? t('designDocumentNamePlaceholder')
                  : t('designDocumentNamePlaceholder')
              }
              className="w-full rounded-lg border border-ds-border bg-ds-card px-3 py-2 text-[13px] text-ds-ink outline-none focus:border-accent"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreate()
              }}
            />
          </div>

          {/* 尺寸预设（仅未选工程模板时展示） */}
          {!selectedTemplateId ? (
            <>
              <div className="mb-2">
                <label className="mb-1.5 block text-[12.5px] font-medium text-ds-ink">
                  {t('designCanvasSize')}
                </label>
              </div>
              {kind === 'pptx' ? (
                <div className="grid grid-cols-2 gap-2">
                  {PPTX_PRESETS.map((preset) => (
                    <SizePresetCard
                      key={preset.format}
                      selected={effectiveFormat === preset.format}
                      onClick={() => setFormat(preset.format)}
                      label={t(preset.labelKey)}
                      width={preset.width}
                      height={preset.height}
                    />
                  ))}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    {DESIGN_CANVAS_PRESETS.map((preset) => (
                      <SizePresetCard
                        key={preset.format}
                        selected={effectiveFormat === preset.format}
                        onClick={() => setFormat(preset.format)}
                        label={t(preset.labelKey)}
                        width={preset.width}
                        height={preset.height}
                      />
                    ))}
                    <SizePresetCard
                      selected={effectiveFormat === 'custom'}
                      onClick={() => setFormat('custom')}
                      label={t('designFormatCustom')}
                      width={null}
                      height={null}
                    />
                  </div>

                  {effectiveFormat === 'custom' ? (
                    <div className="mt-3 rounded-xl border border-ds-border-muted bg-ds-subtle/40 p-3">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-ds-faint">
                            {t('designCustomWidth')}
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={50000}
                            value={customWidth}
                            onChange={(e) => setCustomWidth(e.target.value)}
                            className="w-full rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[13px] text-ds-ink outline-none focus:border-accent"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-ds-faint">
                            {t('designCustomHeight')}
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={50000}
                            value={customHeight}
                            onChange={(e) => setCustomHeight(e.target.value)}
                            className="w-full rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[13px] text-ds-ink outline-none focus:border-accent"
                          />
                        </div>
                      </div>
                      <p className="mt-2 text-[11px] text-ds-faint">
                        {t('designCustomHint', { width: previewSize.width, height: previewSize.height })}
                      </p>
                    </div>
                  ) : (
                    <p className="mt-3 text-[11.5px] text-ds-faint">
                      {previewSize.width} × {previewSize.height} px
                    </p>
                  )}
                </>
              )}
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-ds-border-muted px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-[13px] font-medium text-ds-faint transition hover:bg-ds-hover/60 hover:text-ds-ink"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            data-testid="design-create-submit-btn"
            onClick={handleCreate}
            className="flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-accent/90"
          >
            <FilePlus2 className="h-3.5 w-3.5" strokeWidth={1.9} />
            {t('designCreate')}
          </button>
        </div>
      </div>
    </div>
  )
}

function SizePresetCard({
  selected,
  onClick,
  label,
  width,
  height
}: {
  selected: boolean
  onClick: () => void
  label: string
  width: number | null
  height: number | null
}): ReactElement {
  let thumbW = 24
  let thumbH = 18
  if (width !== null && height !== null && width > 0 && height > 0) {
    const ratio = width / height
    if (ratio >= 1) {
      thumbW = 28
      thumbH = Math.max(8, Math.round(28 / ratio))
    } else {
      thumbH = 24
      thumbW = Math.max(8, Math.round(24 * ratio))
    }
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex flex-col items-center justify-center gap-1.5 rounded-xl border p-2.5 transition ${
        selected
          ? 'border-accent bg-accent/10'
          : 'border-ds-border bg-ds-card hover:border-ds-border-muted hover:bg-ds-hover/40'
      }`}
    >
      <div className="flex h-7 items-center justify-center">
        <div
          className={`rounded-sm border-2 ${selected ? 'border-accent' : 'border-ds-faint/40'}`}
          style={{ width: thumbW, height: thumbH }}
        />
      </div>
      <span className={`text-[11.5px] font-medium ${selected ? 'text-accent' : 'text-ds-ink'}`}>
        {label}
      </span>
      {width !== null && height !== null ? (
        <span className="text-[10px] text-ds-faint">{width}×{height}</span>
      ) : (
        <span className="text-[10px] text-ds-faint">∞</span>
      )}
      {selected ? <Check className="h-3 w-3 text-accent" strokeWidth={2.2} /> : null}
    </button>
  )
}
