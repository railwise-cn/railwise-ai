import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { ChevronDown, Download, Eye, FileSpreadsheet, FileText, FolderOpen, Loader2, Save, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { WriteExportPdfEngine } from '@shared/write-export'
import {
  BUILTIN_TEMPLATE_IDS,
  cloneExportTemplate,
  type ExportElementType,
  type ExportElementStyle,
  type ExportStyleTemplate,
  type ExportTemplateFeatureOptions
} from '@shared/write-export-templates'
import { WriteExportStyleEditor } from './WriteExportStyleEditor'
import { WriteExportTemplateSelect } from './WriteExportTemplateSelect'

type Props = {
  open: boolean
  exporting: boolean
  /** 导出目标格式（默认 docx，同样支持 pdf 使用模板导出） */
  format?: 'docx' | 'pdf'
  /** 合并后的全部模板（内置 + 用户自定义） */
  templates: ExportStyleTemplate[]
  /** 当前默认模板 id */
  defaultTemplateId: string
  /** 当前文档内容（用于右侧实时分页缩略预览） */
  documentContent?: string
  /** 当前文档路径 */
  documentPath?: string
  /** 当前工作区根目录 */
  workspaceRoot?: string
  onClose: () => void
  /** 执行导出，传入选定的模板 id、本次覆盖样式与工程文档选项 */
  onExport: (payload: {
    templateId: string
    styleOverride?: Partial<Record<ExportElementType, Partial<ExportElementStyle>>>
    featureOverride?: ExportTemplateFeatureOptions
    referenceDocxPath?: string
    pdfEngine?: WriteExportPdfEngine
  }) => void
  /** 保存用户模板（新增或更新）。返回保存后的模板列表 */
  onSaveTemplate: (template: ExportStyleTemplate) => Promise<void>
  /** 删除用户模板（内置不可删） */
  onDeleteTemplate: (templateId: string) => Promise<void>
  /** 设为默认模板 */
  onSetDefaultTemplate: (templateId: string) => Promise<void>
}

const ELEMENT_TABS: ReadonlyArray<{ key: ExportElementType; icon: typeof FileText }> = [
  { key: 'h1', icon: FileText },
  { key: 'h2', icon: FileText },
  { key: 'h3', icon: FileText },
  { key: 'p', icon: FileText },
  { key: 'table', icon: FileText },
  { key: 'code', icon: FileText }
]

type PreviewPageCard = {
  id: string
  pageNumber: number
  kind: 'cover' | 'toc' | 'body' | 'landscape'
  orientation: 'portrait' | 'landscape'
  title: string
  lines: string[]
  hasTable?: boolean
}

function extractPreviewSummaryPages(
  content: string,
  features: Required<Omit<ExportTemplateFeatureOptions, 'referenceDocxPath'>>,
  fallbackTitle: string
): PreviewPageCard[] {
  const fmMatch = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(content)
  const fmRaw = fmMatch?.[1] ?? ''
  const body = fmMatch ? content.slice(fmMatch[0].length) : content
  const fmTitle = fmRaw.match(/^title:\s*["']?(.+?)["']?\s*$/m)?.[1]?.trim()
  const firstH1 = body.match(/^#\s+(.+)$/m)?.[1]?.trim()
  const docTitle = fmTitle || firstH1 || fallbackTitle || '工程技术文档'

  const headings: Array<{ level: number; text: string }> = []
  const rawLines = body.replace(/\r\n?/g, '\n').split('\n')
  const counters = [0, 0, 0, 0]
  const explicitRe = /^(?:\d+(?:\.\d+)*[\s、.）)]|第[一二三四五六七八九十百\d]+[章节部分条款]|[一二三四五六七八九十]+[、.])/

  const segments: Array<{ landscape: boolean; lines: string[] }> = [{ landscape: false, lines: [] }]
  let inLandscape = false
  for (const line of rawLines) {
    if (/^\s*<!--\s*landscape:start\s*-->\s*$/i.test(line)) {
      inLandscape = true
      segments.push({ landscape: true, lines: [] })
      continue
    }
    if (/^\s*<!--\s*landscape:end\s*-->\s*$/i.test(line)) {
      inLandscape = false
      segments.push({ landscape: false, lines: [] })
      continue
    }
    const hMatch = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/)
    if (hMatch) {
      const level = hMatch[1]!.length
      let text = hMatch[2]!.trim()
      if (features.autoNumberHeadings && !explicitRe.test(text)) {
        const idx = level - 1
        counters[idx] += 1
        for (let i = idx + 1; i < 4; i += 1) counters[i] = 0
        const prefix =
          idx === 0 ? `${counters[0]} `
          : idx === 1 ? `${counters[0] || 1}.${counters[1]} `
          : idx === 2 ? `${counters[0] || 1}.${counters[1] || 1}.${counters[2]} `
          : `${counters[0] || 1}.${counters[1] || 1}.${counters[2] || 1}.${counters[3]} `
        text = `${prefix}${text}`
      }
      headings.push({ level, text })
      segments[segments.length - 1]!.lines.push(text)
    } else if (line.trim()) {
      segments[segments.length - 1]!.lines.push(line.trim())
    }
  }

  const pages: PreviewPageCard[] = []
  let pageNum = 1

  if (features.includeCoverPage) {
    pages.push({
      id: 'cover',
      pageNumber: pageNum++,
      kind: 'cover',
      orientation: 'portrait',
      title: docTitle,
      lines: ['工程技术文件封面', '编制 · 校核 · 审核 · 批准（空白签署栏）', '文档修订记录表']
    })
  }

  if (features.includeToc) {
    pages.push({
      id: 'toc',
      pageNumber: pageNum++,
      kind: 'toc',
      orientation: 'portrait',
      title: '目 录',
      lines: headings.length > 0
        ? headings.filter((h) => h.level <= 3).slice(0, 7).map((h, i) => `${'  '.repeat(h.level - 1)}${h.text} ........ ${pageNum + Math.floor(i / 2)}`)
        : ['（自动提取 1–3 级标题与页码）']
    })
  }

  const nonEmptySegments = segments.filter((s) => s.lines.length > 0)
  if (nonEmptySegments.length === 0) {
    pages.push({
      id: 'body-empty',
      pageNumber: pageNum++,
      kind: 'body',
      orientation: 'portrait',
      title: docTitle,
      lines: ['正文内容预览区域']
    })
  } else {
    nonEmptySegments.forEach((seg, segIdx) => {
      const hasTable = seg.lines.some((l) => l.startsWith('|') && l.endsWith('|'))
      const chunkSize = seg.landscape ? 10 : 14
      const chunks: string[][] = []
      for (let i = 0; i < seg.lines.length && chunks.length < 3; i += chunkSize) {
        chunks.push(seg.lines.slice(i, i + chunkSize))
      }
      chunks.forEach((chunk, chunkIdx) => {
        pages.push({
          id: `seg-${segIdx}-${chunkIdx}`,
          pageNumber: pageNum++,
          kind: seg.landscape ? 'landscape' : 'body',
          orientation: seg.landscape ? 'landscape' : 'portrait',
          title: seg.landscape ? `${docTitle}（横向宽表节）` : docTitle,
          lines: chunk.slice(0, 6),
          hasTable
        })
      })
    })
  }

  return pages
}

export function WriteExportDialog({
  open,
  exporting,
  format = 'docx',
  templates,
  defaultTemplateId,
  documentContent = '',
  documentPath = '',
  workspaceRoot,
  onClose,
  onExport,
  onSaveTemplate,
  onDeleteTemplate,
  onSetDefaultTemplate
}: Props): ReactElement | null {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const [selectedTemplateId, setSelectedTemplateId] = useState(defaultTemplateId)
  const [activeElement, setActiveElement] = useState<ExportElementType>('p')
  const [showAdvanced, setShowAdvanced] = useState(false)
  /** 本次导出的临时样式覆盖（编辑后未保存为模板的调整） */
  const [styleOverride, setStyleOverride] = useState<Partial<Record<ExportElementType, Partial<ExportElementStyle>>>>({})
  /** 本次导出的工程排版开关覆盖（封面/目录/页眉页脚/图表编号/三线表） */
  const [featureOverride, setFeatureOverride] = useState<ExportTemplateFeatureOptions>({})
  /** 可选参考 .docx/.dotx 模板路径 */
  const [referenceDocxPath, setReferenceDocxPath] = useState<string>('')
  /** PDF 排版引擎（默认 pagedjs） */
  const [pdfEngine, setPdfEngine] = useState<WriteExportPdfEngine>('pagedjs')
  /** 右侧实时分页预览 HTML（IPC 生成时展示完整渲染，离线/单测回退至分页缩略卡） */
  const [previewHtml, setPreviewHtml] = useState<string | null>(null)
  const [previewMode, setPreviewMode] = useState<'thumbnails' | 'html'>('thumbnails')
  const [saveDialogOpen, setSaveDialogOpen] = useState(false)
  const [newTemplateName, setNewTemplateName] = useState('')
  const [saving, setSaving] = useState(false)
  const [operationError, setOperationError] = useState('')

  const prevOpenRef = useRef(false)

  // 仅在对话框从关闭变为打开时重置状态，避免「设为默认模板」更新 defaultTemplateId 时冲掉正在编辑的 styleOverride
  useEffect(() => {
    const wasOpen = prevOpenRef.current
    prevOpenRef.current = open
    if (open && !wasOpen) {
      setSelectedTemplateId(defaultTemplateId)
      setStyleOverride({})
      setFeatureOverride({})
      const initialTpl = templates.find((tpl) => tpl.id === defaultTemplateId) ?? templates[0]
      setReferenceDocxPath(initialTpl?.referenceDocxPath ?? '')
      setPdfEngine('pagedjs')
      setPreviewHtml(null)
      setPreviewMode('thumbnails')
      setShowAdvanced(false)
      setSaveDialogOpen(false)
      setNewTemplateName('')
      setOperationError('')
    }
  }, [open, defaultTemplateId, templates])

  const selectedTemplate = useMemo(
    () => templates.find((tpl) => tpl.id === selectedTemplateId) ?? templates[0],
    [templates, selectedTemplateId]
  )

  const effectiveFeatures = useMemo<Required<Omit<ExportTemplateFeatureOptions, 'referenceDocxPath'>>>(() => ({
    includeCoverPage: featureOverride.includeCoverPage ?? selectedTemplate?.includeCoverPage ?? false,
    includeToc: featureOverride.includeToc ?? selectedTemplate?.includeToc ?? false,
    includeHeaderFooter: featureOverride.includeHeaderFooter ?? selectedTemplate?.includeHeaderFooter ?? false,
    autoNumberHeadings: featureOverride.autoNumberHeadings ?? selectedTemplate?.autoNumberHeadings ?? false,
    autoNumberCaptions: featureOverride.autoNumberCaptions ?? selectedTemplate?.autoNumberCaptions ?? false,
    threeLineTable: featureOverride.threeLineTable ?? selectedTemplate?.threeLineTable ?? false
  }), [featureOverride, selectedTemplate])

  // 当前生效的样式（模板 + 本次覆盖）
  const effectiveStyle = useMemo<ExportElementStyle | undefined>(() => {
    if (!selectedTemplate) return undefined
    const base = selectedTemplate.styles[activeElement]
    const override = styleOverride[activeElement]
    return override ? { ...base, ...override } : base
  }, [selectedTemplate, activeElement, styleOverride])

  const fallbackDocTitle = useMemo(() => {
    const base = documentPath.split(/[\\/]/).at(-1) ?? ''
    return base.replace(/\.[^.]+$/, '') || (zh ? '工程技术文档' : 'Document')
  }, [documentPath, zh])

  const previewPages = useMemo(
    () => extractPreviewSummaryPages(documentContent, effectiveFeatures, fallbackDocTitle),
    [documentContent, effectiveFeatures, fallbackDocTitle]
  )

  // 请求主进程实时生成带模板样式的预览 HTML（防抖，离线安全降级）
  useEffect(() => {
    if (!open || !selectedTemplate || !documentPath) return
    if (typeof window === 'undefined' || typeof window.workwise?.buildWriteExportPreviewHtml !== 'function') {
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void window.workwise.buildWriteExportPreviewHtml({
        path: documentPath,
        workspaceRoot,
        content: documentContent,
        templateId: selectedTemplate.id,
        styleOverride: Object.keys(styleOverride).length > 0 ? styleOverride : undefined,
        featureOverride: Object.keys(featureOverride).length > 0 ? featureOverride : undefined,
        ...(referenceDocxPath.trim() ? { referenceDocxPath: referenceDocxPath.trim() } : {}),
        pdfEngine
      }).then((res) => {
        if (!cancelled && res.ok) setPreviewHtml(res.html)
      }).catch(() => undefined)
    }, 180)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, selectedTemplate, documentPath, workspaceRoot, documentContent, styleOverride, featureOverride, referenceDocxPath, pdfEngine])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !exporting) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, exporting, onClose])

  if (!open || !selectedTemplate) return null

  const isBuiltin = BUILTIN_TEMPLATE_IDS.has(selectedTemplate.id)

  const updateElementStyle = (elementType: ExportElementType, patch: Partial<ExportElementStyle>): void => {
    setStyleOverride((prev) => ({
      ...prev,
      [elementType]: { ...prev[elementType], ...patch }
    }))
  }

  const handlePickReferenceDocx = async (): Promise<void> => {
    setOperationError('')
    try {
      if (typeof window.workwise?.pickWriteReferenceDocx !== 'function') return
      const picked = await window.workwise.pickWriteReferenceDocx()
      if (!picked.canceled && picked.path) {
        setReferenceDocxPath(picked.path)
      }
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleSaveAsTemplate = async (): Promise<void> => {
    const name = newTemplateName.trim()
    if (!name) return
    setSaving(true)
    setOperationError('')
    try {
      const base = cloneExportTemplate(selectedTemplate)
      for (const elementType of Object.keys(styleOverride) as ExportElementType[]) {
        const override = styleOverride[elementType]
        if (override) {
          base.styles[elementType] = { ...base.styles[elementType], ...override }
        }
      }
      const newTemplate: ExportStyleTemplate = {
        ...base,
        ...effectiveFeatures,
        ...(referenceDocxPath.trim() ? { referenceDocxPath: referenceDocxPath.trim() } : {}),
        id: `user-${crypto.randomUUID()}`,
        name,
        builtin: false,
        isDefault: false,
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
      await onSaveTemplate(newTemplate)
      setSelectedTemplateId(newTemplate.id)
      setStyleOverride({})
      setFeatureOverride({})
      setSaveDialogOpen(false)
      setNewTemplateName('')
    } catch (error) {
      setOperationError(
        t('writeExportTemplateOperationFailed', {
          message: error instanceof Error ? error.message : String(error)
        })
      )
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteTemplate = async (templateId = selectedTemplate.id): Promise<void> => {
    if (BUILTIN_TEMPLATE_IDS.has(templateId)) return
    setOperationError('')
    try {
      await onDeleteTemplate(templateId)
      if (templateId === selectedTemplateId) {
        setSelectedTemplateId(defaultTemplateId)
      }
    } catch (error) {
      setOperationError(
        t('writeExportTemplateOperationFailed', {
          message: error instanceof Error ? error.message : String(error)
        })
      )
    }
  }

  const handleSetDefaultTemplate = async (templateId: string): Promise<void> => {
    setOperationError('')
    try {
      await onSetDefaultTemplate(templateId)
    } catch (error) {
      setOperationError(
        t('writeExportTemplateOperationFailed', {
          message: error instanceof Error ? error.message : String(error)
        })
      )
    }
  }

  const handleExport = (): void => {
    const trimmedRef = referenceDocxPath.trim()
    onExport({
      templateId: selectedTemplate.id,
      styleOverride: Object.keys(styleOverride).length > 0 ? styleOverride : undefined,
      featureOverride: Object.keys(featureOverride).length > 0 ? featureOverride : undefined,
      ...(trimmedRef ? { referenceDocxPath: trimmedRef } : {}),
      ...(format === 'pdf' && pdfEngine !== 'pagedjs' ? { pdfEngine } : {})
    })
  }

  const toggleFeature = (
    key: keyof Omit<ExportTemplateFeatureOptions, 'referenceDocxPath'>,
    checked: boolean
  ): void => {
    setFeatureOverride((prev) => ({ ...prev, [key]: checked }))
  }

  const engineeringFeatureToggles: ReadonlyArray<{
    key: keyof Omit<ExportTemplateFeatureOptions, 'referenceDocxPath'>
    testId: string
    labelZh: string
    labelEn: string
    hintZh: string
    hintEn: string
  }> = [
    {
      key: 'includeCoverPage',
      testId: 'write-export-toggle-cover',
      labelZh: '封面与签署栏',
      labelEn: 'Cover & blank sign-off',
      hintZh: '读取 YAML 属性生成封面、修订表及空白四级签署栏',
      hintEn: 'Generate cover page, revision log and blank sign-off table'
    },
    {
      key: 'includeToc',
      testId: 'write-export-toggle-toc',
      labelZh: '自动目录',
      labelEn: 'Auto TOC',
      hintZh: '插入 Word 原生目录域 / PDF 真实页码目录',
      hintEn: 'Insert native Word TOC field / paginated PDF TOC'
    },
    {
      key: 'includeHeaderFooter',
      testId: 'write-export-toggle-header-footer',
      labelZh: '页眉页脚页码',
      labelEn: 'Header, footer & page numbers',
      hintZh: '页眉显示当前章标题/编号，页脚自动显示第 X 页 共 Y 页',
      hintEn: 'Running header with H1/code and Page X of Y footer'
    },
    {
      key: 'autoNumberCaptions',
      testId: 'write-export-toggle-captions',
      labelZh: '图表自动编号',
      labelEn: 'Auto figure/table captions',
      hintZh: '自动编排图号与表号（Word SEQ 域 / PDF 题注）',
      hintEn: 'Auto-number Figure/Table captions in DOCX and PDF'
    },
    {
      key: 'threeLineTable',
      testId: 'write-export-toggle-threeline',
      labelZh: '三线表样式',
      labelEn: 'Three-line tables',
      hintZh: '工程/学术规范顶底粗线、表头细线、跨页重复表头',
      hintEn: 'Engineering/academic rules with repeating table headers'
    },
    {
      key: 'autoNumberHeadings',
      testId: 'write-export-toggle-autonumber',
      labelZh: '标题自动编号',
      labelEn: 'Auto-number headings',
      hintZh: '自动补全 1 / 1.1 / 1.1.1 层级编号（保留已有编号）',
      hintEn: 'Prefix unnumbered headings with hierarchical numbers'
    }
  ]

  const hasOverride = Object.keys(styleOverride).length > 0 || Object.keys(featureOverride).length > 0
  const referenceDocxName = referenceDocxPath ? referenceDocxPath.split(/[\\/]/).at(-1) : ''

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/38 px-4 py-6 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !exporting) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('writeExportDialogTitle')}
        className="flex max-h-[90vh] w-full max-w-6xl min-w-0 flex-col overflow-hidden rounded-2xl border border-ds-border bg-ds-card shadow-[0_28px_80px_rgba(15,23,42,0.28)]"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-ds-border-muted px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/12 text-accent">
              <Download className="h-[18px] w-[18px]" strokeWidth={1.9} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 truncate text-[15px] font-semibold text-ds-ink">
                <span>{t('writeExportDialogTitle')}</span>
                <span className="rounded bg-accent/12 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold uppercase text-accent">
                  {format}
                </span>
              </div>
              <div className="mt-1 truncate text-[12.5px] text-ds-faint">
                {t('writeExportDialogSub')}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
            aria-label={t('writeExportDialogClose')}
          >
            <X className="h-4 w-4" strokeWidth={1.9} />
          </button>
        </div>

        {/* Body: Left Controls + Right Live Paginated Preview */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-h-0 overflow-y-auto px-5 py-4">
            {/* 模板选择 */}
            <WriteExportTemplateSelect
              templates={templates}
              selectedId={selectedTemplateId}
              onSelect={(id) => {
                setSelectedTemplateId(id)
                setFeatureOverride({})
                const nextTpl = templates.find((tpl) => tpl.id === id)
                if (nextTpl?.referenceDocxPath) setReferenceDocxPath(nextTpl.referenceDocxPath)
              }}
              onSetDefault={handleSetDefaultTemplate}
              onDelete={handleDeleteTemplate}
              isBuiltin={isBuiltin}
            />

            {/* 工程文档排版选项 */}
            <div className="mt-4 rounded-xl border border-ds-border-muted bg-ds-subtle/35 p-3">
              <div className="mb-2 text-[12.5px] font-semibold text-ds-ink">
                {zh ? '工程文档版式与自动化选项' : 'Engineering Document Layout Options'}
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {engineeringFeatureToggles.map((item) => (
                  <label
                    key={item.key}
                    className="flex cursor-pointer items-start gap-2 rounded-lg border border-ds-border-muted/70 bg-ds-card px-2.5 py-2 transition hover:border-accent/40"
                  >
                    <input
                      type="checkbox"
                      data-testid={item.testId}
                      checked={effectiveFeatures[item.key]}
                      onChange={(event) => toggleFeature(item.key, event.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-accent"
                    />
                    <span className="min-w-0">
                      <span className="block text-[12px] font-medium text-ds-ink">
                        {zh ? item.labelZh : item.labelEn}
                      </span>
                      <span className="block text-[11px] leading-4 text-ds-faint">
                        {zh ? item.hintZh : item.hintEn}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            {/* 参考 Word 模板 (.docx/.dotx) 与 PDF 排版引擎 */}
            <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
              <div className="rounded-xl border border-ds-border-muted bg-ds-subtle/35 p-3">
                <div className="flex items-center justify-between gap-2 text-[12px] font-semibold text-ds-ink">
                  <span className="flex items-center gap-1.5">
                    <FileSpreadsheet className="h-3.5 w-3.5 text-accent" />
                    {zh ? '参考 Word 模板 (.docx/.dotx)' : 'Reference .docx/.dotx Template'}
                  </span>
                  {referenceDocxPath ? (
                    <button
                      type="button"
                      data-testid="write-export-clear-ref-docx"
                      onClick={() => setReferenceDocxPath('')}
                      className="text-[11px] font-medium text-ds-faint hover:text-red-600"
                    >
                      {zh ? '清除' : 'Clear'}
                    </button>
                  ) : null}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="write-export-pick-ref-docx"
                    onClick={() => void handlePickReferenceDocx()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-ds-faint" />
                    {zh ? '选择模板文件' : 'Browse…'}
                  </button>
                  <span
                    data-testid="write-export-ref-docx-label"
                    className="min-w-0 flex-1 truncate text-[11.5px] text-ds-muted"
                    title={referenceDocxPath || undefined}
                  >
                    {referenceDocxName || (zh ? '未选择（继承内置页边距/页眉/字体）' : 'None (use template defaults)')}
                  </span>
                </div>
              </div>

              {format === 'pdf' ? (
                <div className="rounded-xl border border-ds-border-muted bg-ds-subtle/35 p-3">
                  <div className="text-[12px] font-semibold text-ds-ink">
                    {zh ? 'PDF 排版引擎' : 'PDF Typesetting Engine'}
                  </div>
                  <div className="mt-2 flex gap-1.5">
                    <button
                      type="button"
                      data-testid="write-export-pdf-engine-pagedjs"
                      aria-pressed={pdfEngine === 'pagedjs'}
                      onClick={() => setPdfEngine('pagedjs')}
                      className={`flex-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                        pdfEngine === 'pagedjs'
                          ? 'border-accent bg-accent/12 text-accent'
                          : 'border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover'
                      }`}
                    >
                      {zh ? 'Paged.js 出版排版' : 'Paged.js (Book)'}
                    </button>
                    <button
                      type="button"
                      data-testid="write-export-pdf-engine-chromium"
                      aria-pressed={pdfEngine === 'chromium'}
                      onClick={() => setPdfEngine('chromium')}
                      className={`flex-1 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                        pdfEngine === 'chromium'
                          ? 'border-accent bg-accent/12 text-accent'
                          : 'border-ds-border bg-ds-card text-ds-muted hover:bg-ds-hover'
                      }`}
                    >
                      {zh ? 'Chromium 快速打印' : 'Chromium Fast'}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {operationError ? (
              <div
                role="alert"
                className="mt-3 rounded-lg border border-red-200/80 bg-red-50/90 px-3 py-2 text-[12px] text-red-700 dark:border-red-900/60 dark:bg-red-950/70 dark:text-red-200"
              >
                {operationError}
              </div>
            ) : null}

            {/* 高级样式设置（可折叠） */}
            <div className="mt-4">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-[13px] font-medium text-ds-ink transition hover:bg-ds-hover/60"
              >
                <span>{t('writeExportAdvancedSettings')}</span>
                <ChevronDown
                  className={`h-4 w-4 text-ds-faint transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
                  strokeWidth={1.9}
                />
              </button>

              {showAdvanced ? (
                <div className="mt-2 rounded-xl border border-ds-border-muted bg-ds-subtle/40 p-3">
                  <div className="mb-3 flex flex-wrap gap-1.5">
                    {ELEMENT_TABS.map(({ key, icon: Icon }) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setActiveElement(key)}
                        className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition ${
                          activeElement === key
                            ? 'bg-accent/15 text-accent'
                            : 'text-ds-faint hover:bg-ds-hover/60 hover:text-ds-ink'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" strokeWidth={1.9} />
                        {t(`writeExportElement_${key}`)}
                      </button>
                    ))}
                  </div>

                  {effectiveStyle ? (
                    <WriteExportStyleEditor
                      style={effectiveStyle}
                      onChange={(patch) => updateElementStyle(activeElement, patch)}
                    />
                  ) : null}

                  {hasOverride ? (
                    <div className="mt-3 flex items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
                      {t('writeExportHasOverride')}
                      <button
                        type="button"
                        onClick={() => {
                          setStyleOverride({})
                          setFeatureOverride({})
                        }}
                        className="ml-auto font-semibold underline-offset-2 hover:underline"
                      >
                        {t('writeExportResetOverride')}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* 另存为新模板 */}
            {saveDialogOpen ? (
              <div className="mt-4 rounded-xl border border-ds-border-muted bg-ds-subtle/40 p-3">
                <div className="text-[13px] font-medium text-ds-ink">{t('writeExportSaveAsTitle')}</div>
                <div className="mt-2 flex gap-2">
                  <input
                    type="text"
                    value={newTemplateName}
                    onChange={(e) => setNewTemplateName(e.target.value)}
                    placeholder={t('writeExportSaveAsPlaceholder')}
                    className="min-w-0 flex-1 rounded-lg border border-ds-border bg-ds-card px-3 py-2 text-[13px] text-ds-ink outline-none focus:border-accent"
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveAsTemplate()
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveAsTemplate()}
                    disabled={!newTemplateName.trim() || saving}
                    className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-[13px] font-semibold text-white transition hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.9} /> : <Save className="h-3.5 w-3.5" strokeWidth={1.9} />}
                    {t('writeExportSaveAsConfirm')}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          {/* Right Live Paginated Thumbnail Preview Pane */}
          <aside
            data-testid="write-export-preview-pane"
            aria-label={zh ? '实时分页排版预览' : 'Live paginated preview'}
            className="flex min-h-0 flex-col border-t border-ds-border-muted bg-ds-subtle/60 lg:border-l lg:border-t-0"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ds-border-muted bg-ds-card px-3.5 py-2.5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ds-ink">
                <Eye className="h-3.5 w-3.5 text-accent" />
                <span>{zh ? '分页版式预览' : 'Page Preview'}</span>
                <span className="rounded bg-ds-subtle px-1.5 py-0.5 font-mono text-[10px] text-ds-faint">
                  {previewPages.length}P
                </span>
              </div>
              {previewHtml ? (
                <div className="flex gap-1 text-[10.5px]">
                  <button
                    type="button"
                    onClick={() => setPreviewMode('thumbnails')}
                    className={`rounded px-1.5 py-0.5 font-medium ${previewMode === 'thumbnails' ? 'bg-accent/15 text-accent' : 'text-ds-faint hover:text-ds-ink'}`}
                  >
                    {zh ? '缩略页' : 'Pages'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('html')}
                    className={`rounded px-1.5 py-0.5 font-medium ${previewMode === 'html' ? 'bg-accent/15 text-accent' : 'text-ds-faint hover:text-ds-ink'}`}
                  >
                    {zh ? '实景' : 'Live'}
                  </button>
                </div>
              ) : null}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
              {previewMode === 'html' && previewHtml ? (
                <iframe
                  title={zh ? '导出排版实时预览' : 'Export live preview'}
                  sandbox=""
                  srcDoc={previewHtml}
                  className="h-[460px] w-full rounded-lg border border-ds-border bg-white shadow-sm"
                />
              ) : (
                <div className="flex flex-col items-center gap-3">
                  {previewPages.map((page) => {
                    const isLandscape = page.orientation === 'landscape'
                    const pStyle = { ...selectedTemplate.styles.p, ...(styleOverride.p ?? {}) }
                    const h1Style = { ...selectedTemplate.styles.h1, ...(styleOverride.h1 ?? {}) }
                    return (
                      <div
                        key={page.id}
                        data-testid={`write-export-preview-page-${page.kind}`}
                        data-orientation={page.orientation}
                        className={`relative flex flex-col justify-between overflow-hidden rounded-md border border-slate-300/90 bg-white text-slate-800 shadow-sm ${
                          isLandscape ? 'h-[168px] w-[264px]' : 'h-[252px] w-[184px]'
                        }`}
                        style={{
                          padding: '12px 14px',
                          fontFamily: `"${pStyle.fontFamilyEastAsia}", "${pStyle.fontFamilyAscii}", serif`
                        }}
                      >
                        {/* Running header */}
                        {effectiveFeatures.includeHeaderFooter && page.kind !== 'cover' ? (
                          <div className="mb-1.5 flex items-center justify-between border-b border-slate-200 pb-0.5 text-[7px] text-slate-400">
                            <span className="truncate">{page.title}</span>
                            <span className="shrink-0">{selectedTemplate.name}</span>
                          </div>
                        ) : null}

                        {/* Page content */}
                        <div className="min-h-0 flex-1 overflow-hidden">
                          {page.kind === 'cover' ? (
                            <div className="flex h-full flex-col justify-between text-center">
                              <div className="text-right text-[7px] text-slate-400">工程技术文件</div>
                              <div>
                                <div
                                  className="line-clamp-2 text-[11px] font-bold leading-snug"
                                  style={{ color: `#${h1Style.color}` }}
                                >
                                  {page.title}
                                </div>
                                <div className="mt-1 text-[7.5px] text-slate-500">
                                  {selectedTemplate.name}
                                </div>
                              </div>
                              <div className="space-y-1 border-t border-slate-200 pt-1.5 text-[6.5px] text-slate-500">
                                <div className="grid grid-cols-4 gap-0.5 border border-slate-300 p-0.5">
                                  <span>编制</span><span>校核</span><span>审核</span><span>批准</span>
                                </div>
                                <div>文档修订记录</div>
                              </div>
                            </div>
                          ) : page.kind === 'toc' ? (
                            <div>
                              <div className="mb-2 text-center text-[10px] font-bold tracking-widest text-slate-800">
                                目 录
                              </div>
                              <div className="space-y-1 text-[7.5px] text-slate-600">
                                {page.lines.map((line, i) => (
                                  <div key={i} className="truncate font-mono">{line}</div>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              {isLandscape ? (
                                <div className="inline-block rounded bg-indigo-50 px-1 py-0.5 text-[6.5px] font-semibold text-indigo-700">
                                  A4 横版宽表节
                                </div>
                              ) : null}
                              {page.lines.map((line, i) => (
                                <p
                                  key={i}
                                  className="truncate text-[7.5px] leading-relaxed text-slate-700"
                                  style={{
                                    textIndent: pStyle.indentationType === 'firstLine' && i > 0 ? '1em' : undefined,
                                    fontWeight: i === 0 ? 700 : 400
                                  }}
                                >
                                  {line}
                                </p>
                              ))}
                              {page.hasTable ? (
                                <div
                                  className={`mt-1.5 text-[6.5px] ${
                                    effectiveFeatures.threeLineTable
                                      ? 'border-y-2 border-slate-800 py-0.5'
                                      : 'border border-slate-300 p-0.5'
                                  }`}
                                >
                                  <div className={effectiveFeatures.threeLineTable ? 'border-b border-slate-600 font-semibold' : 'bg-slate-100 font-semibold'}>
                                    {effectiveFeatures.threeLineTable ? '三线表 · 跨页重复表头' : '网格表 · 跨页重复表头'}
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          )}
                        </div>

                        {/* Running footer */}
                        <div className="mt-1 flex items-center justify-between border-t border-slate-100 pt-0.5 text-[7px] text-slate-400">
                          <span>{isLandscape ? 'Landscape' : 'A4'}</span>
                          <span>
                            {effectiveFeatures.includeHeaderFooter && page.kind !== 'cover'
                              ? `第 ${page.pageNumber} 页 共 ${previewPages.length} 页`
                              : `P${page.pageNumber}`}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </aside>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-ds-border-muted px-5 py-3.5">
          <div className="flex items-center gap-2">
            {!isBuiltin ? (
              <button
                type="button"
                onClick={() => void handleDeleteTemplate()}
                className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-red-600 transition hover:bg-red-500/10 dark:text-red-300"
                title={t('writeExportDeleteTemplate')}
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} />
                {t('writeExportDeleteTemplate')}
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSaveDialogOpen((v) => !v)}
              className="flex items-center gap-1.5 rounded-lg border border-ds-border px-3 py-2 text-[13px] font-medium text-ds-ink transition hover:bg-ds-hover/60"
            >
              <Save className="h-3.5 w-3.5" strokeWidth={1.9} />
              {t('writeExportSaveAsTemplate')}
            </button>
            <button
              type="button"
              onClick={handleExport}
              disabled={exporting}
              aria-busy={exporting ? 'true' : 'false'}
              data-testid="write-export-confirm-btn"
              className="flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.9} /> : <Download className="h-3.5 w-3.5" strokeWidth={1.9} />}
              {t('writeExportConfirm')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
