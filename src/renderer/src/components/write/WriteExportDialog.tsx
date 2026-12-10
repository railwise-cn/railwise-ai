import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { ChevronDown, Download, FileText, Loader2, Save, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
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
  onClose: () => void
  /** 执行导出，传入选定的模板 id、本次覆盖样式与工程文档选项 */
  onExport: (payload: {
    templateId: string
    styleOverride?: Partial<Record<ExportElementType, Partial<ExportElementStyle>>>
    featureOverride?: ExportTemplateFeatureOptions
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

export function WriteExportDialog({
  open,
  exporting,
  format = 'docx',
  templates,
  defaultTemplateId,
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
      setShowAdvanced(false)
      setSaveDialogOpen(false)
      setNewTemplateName('')
      setOperationError('')
    }
  }, [open, defaultTemplateId])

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

  const handleSaveAsTemplate = async (): Promise<void> => {
    const name = newTemplateName.trim()
    if (!name) return
    setSaving(true)
    setOperationError('')
    try {
      // 基于当前模板 + 本次覆盖，生成新模板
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
    onExport({
      templateId: selectedTemplate.id,
      styleOverride: Object.keys(styleOverride).length > 0 ? styleOverride : undefined,
      featureOverride: Object.keys(featureOverride).length > 0 ? featureOverride : undefined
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
      hintZh: '插入 Word 原生目录域（TOC 1-3 级）',
      hintEn: 'Insert native Word TOC field (levels 1–3)'
    },
    {
      key: 'includeHeaderFooter',
      testId: 'write-export-toggle-header-footer',
      labelZh: '页眉页脚页码',
      labelEn: 'Header, footer & page numbers',
      hintZh: '页眉显示标题/编号，页脚自动显示第 X 页 共 Y 页',
      hintEn: 'Running header with title/code and Page X of Y footer'
    },
    {
      key: 'autoNumberCaptions',
      testId: 'write-export-toggle-captions',
      labelZh: '图表自动编号',
      labelEn: 'Auto figure/table captions',
      hintZh: '使用 Word SEQ 域自动编排图号与表号',
      hintEn: 'Emit Word SEQ Figure/Table fields for captions'
    },
    {
      key: 'threeLineTable',
      testId: 'write-export-toggle-threeline',
      labelZh: '三线表样式',
      labelEn: 'Three-line tables',
      hintZh: '工程/学术规范顶底粗线、表头细线、无竖线边框',
      hintEn: 'Engineering/academic top-bottom rules with no vertical borders'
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/38 px-4 py-6 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !exporting) onClose()
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl min-w-0 flex-col overflow-hidden rounded-2xl border border-ds-border bg-ds-card shadow-[0_28px_80px_rgba(15,23,42,0.28)]">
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

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {/* 模板选择 */}
          <WriteExportTemplateSelect
            templates={templates}
            selectedId={selectedTemplateId}
            onSelect={(id) => {
              setSelectedTemplateId(id)
              setFeatureOverride({})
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
                  className="flex cursor-pointer items-start gap-2 rounded-lg border border-ds-border-muted/70 bg-ds-card/85 px-2.5 py-2 transition hover:border-accent/40"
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
                {/* 元素类型 Tab */}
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

                {/* 当前元素的样式编辑器 */}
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
                      onClick={() => setStyleOverride({})}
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
