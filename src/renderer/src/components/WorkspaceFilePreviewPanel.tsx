import type { WorkspaceFileReadResult, WorkspaceFileTarget } from '@shared/workspace-file'
import {
  isDocumentQualityReasonV1,
  type DocumentParsingMode,
  type DocumentQualityReasonV1,
  type WorkspacePreviewResultV1
} from '@shared/agent-workbench'
import {
  Check,
  ChevronRight,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FileCode2,
  FolderOpen,
  Loader2,
  PanelRightClose,
  Save,
  X
} from 'lucide-react'
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement
} from 'react'
import { useTranslation } from 'react-i18next'
import { WORKBOOK_SUFFIX } from '@shared/workspace-sheet'
import { formatFilePathForDisplay } from '../lib/diff-stats'
import { openWorkspacePathInEditor } from '../lib/open-workspace-path'
import { languageFromFilePath } from '../lib/code-highlighting'
import { isSlideDeckTargetPath, slideDeckDisplayName } from '../lib/session-deliverables'
import {
  canonicalFileTargetKey,
  sameWorkspaceFileTarget,
  stripWorkspacePathPrefix
} from '../lib/workspace-file-key'
import { formatWorkspacePathForDisplay } from '../lib/workspace-label'
import { confirmDialog } from '../lib/confirm-dialog'
import { WorkbenchPanelLoader } from './workbench-panel-loader'
import {
  builtinWorkspaceFileViewers,
  resolveBuiltinWorkspaceFileViewer
} from './workspace-file-viewers'

type Props = {
  target: WorkspaceFileTarget | null
  openTabs?: WorkspaceFileTarget[]
  onCloseTab?: (target: WorkspaceFileTarget) => void
  onCloseAllTabs?: () => void
  workspaceRoot: string
  className?: string
  deliverables?: WorkspaceFileTarget[]
  onSelectTarget?: (target: WorkspaceFileTarget) => void
  onOpenPptxInDesign?: (target: WorkspaceFileTarget) => void | Promise<void>
  onClose: () => void
}

const COPY_RESET_MS = 1400
const Spreadsheet = lazy(() => import('./WorkspaceSpreadsheet').then(module => ({ default: module.WorkspaceSpreadsheet })))
const PptxViewer = lazy(() => import('./WorkspacePptxViewer').then(module => ({ default: module.WorkspacePptxViewer })))
const SlideDeckViewer = lazy(() => import('./WorkspaceSlideDeckViewer').then(module => ({ default: module.WorkspaceSlideDeckViewer })))

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function fileNameFromPath(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path
}

function splitPath(path: string): string[] {
  return path.split(/[/\\]/).filter(Boolean)
}

function relativePathSegments(path: string, workspaceRoot: string): string[] {
  const stripped = workspaceRoot ? stripWorkspacePathPrefix(path, workspaceRoot) : null
  if (stripped !== null) {
    return splitPath(stripped)
  }
  return splitPath(path)
}

function extensionBadge(path: string, language: string): string {
  const fileName = fileNameFromPath(path)
  const ext = fileName.includes('.') ? fileName.split('.').pop() ?? '' : ''
  const value = ext || language || 'txt'
  return value.slice(0, 3).toUpperCase()
}

function previewTabIdentity(item: WorkspaceFileTarget, fallbackWorkspaceRoot: string): string {
  return canonicalFileTargetKey(item, fallbackWorkspaceRoot)
}

export function WorkspaceFilePreviewPanel({
  target,
  openTabs,
  onCloseTab,
  onCloseAllTabs,
  workspaceRoot,
  className,
  deliverables,
  onSelectTarget,
  onOpenPptxInDesign,
  onClose
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = /^zh/i.test(i18n.resolvedLanguage || i18n.language || 'zh')
  const isPptx = /\.pptx$/i.test(target?.path ?? '')
  const isSlideDeck = Boolean(target?.path && isSlideDeckTargetPath(target.path))
  const isSpreadsheet = target?.path.toLowerCase().endsWith(WORKBOOK_SUFFIX) || /\.(?:xlsx|csv)$/i.test(target?.path ?? '')
  const isHtml = /\.html?$/i.test(target?.path ?? '')
  const isEditableText = /\.(?:md|markdown|txt|json|jsonc|yaml|yml|toml|ini|conf|cfg|env|xml|html?|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|sh|zsh|bash|sql|go|rs|java|kt|c|h|cpp|hpp|cs|rb|php|lua|csv|tsv|log|in\d|suc|dat|gsi)$/i.test(target?.path ?? '')
  const [result, setResult] = useState<WorkspaceFileReadResult | null>(null)
  const [richResult, setRichResult] = useState<WorkspacePreviewResultV1 | null>(null)
  const [loading, setLoading] = useState(false)
  const [copied, setCopied] = useState(false)
  const [htmlViewMode, setHtmlViewMode] = useState<'preview' | 'source'>('preview')
  const [markdownEditMode, setMarkdownEditMode] = useState(false)
  const [markdownDraft, setMarkdownDraft] = useState('')
  const [baselineContent, setBaselineContent] = useState('')
  const [baselineSha256, setBaselineSha256] = useState<string | undefined>(undefined)
  const [markdownSaving, setMarkdownSaving] = useState(false)
  const [markdownSaveMessage, setMarkdownSaveMessage] = useState('')
  const copyResetRef = useRef<number | null>(null)
  const activeParseIdRef = useRef<string | null>(null)
  const previewGenerationRef = useRef(0)

  const canInlineEdit = Boolean(
    isEditableText && (
      richResult?.kind === 'markdown' ||
      (result?.ok && !result.truncated)
    )
  )
  const hasUnsavedInlineEdit = markdownEditMode && markdownDraft !== baselineContent

  const confirmDiscardUnsavedInlineEdit = async (): Promise<boolean> => {
    if (!hasUnsavedInlineEdit) return true
    return confirmDialog(
      zh ? '放弃未保存的更改？' : 'Discard unsaved changes?',
      zh ? '当前文件有尚未保存的编辑内容，继续将丢失这些改动。' : 'You have unsaved edits in this file. Continuing will discard them.'
    )
  }

  const cancelActiveParse = (): void => {
    previewGenerationRef.current += 1
    const parseId = activeParseIdRef.current
    if (!parseId) return
    activeParseIdRef.current = null
    try {
      void window.workwise?.cancelDocumentParse?.(parseId)?.catch?.(() => undefined)
    } catch {
      // Never allow parse cancellation errors to block tab closing or switching.
    }
  }

  const closePreview = async (): Promise<void> => {
    if (!(await confirmDiscardUnsavedInlineEdit())) return
    cancelActiveParse()
    onClose()
  }

  useEffect(() => {
    setMarkdownEditMode(false)
    setMarkdownSaveMessage('')
    setHtmlViewMode('preview')
    if (!target || isSpreadsheet || isPptx || isSlideDeck) {
      setResult(null)
      setRichResult(null)
      setLoading(false)
      return
    }

    let cancelled = false
    const previewGeneration = ++previewGenerationRef.current
    setLoading(true)
    setResult(null)
    setRichResult(null)

    const extension = target.path.split('.').at(-1)?.toLowerCase() ?? ''
    const rich = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'md', 'markdown', 'txt', 'pdf', 'docx', 'pptx', 'xlsx'].includes(extension)
    const workspace = target.workspaceRoot ?? workspaceRoot
    const parseId = `preview:${workspace}:${target.path}`
    const documentBacked = ['pdf', 'docx', 'pptx', 'xlsx'].includes(extension)
    activeParseIdRef.current = documentBacked ? parseId : null
    const pending = rich
      ? window.workwise.previewWorkspaceFile({
          workspaceRoot: workspace,
          relativePath: target.path,
          idempotencyKey: parseId
        })
      : window.workwise.readWorkspaceFile({ ...target, workspaceRoot: workspace })

    void pending
      .then((next) => {
        if (cancelled || previewGenerationRef.current !== previewGeneration) return
        if (rich) {
          const preview = next as WorkspacePreviewResultV1
          setRichResult(preview)
          if (preview.kind === 'markdown') {
            setMarkdownDraft(preview.source)
            setBaselineContent(preview.source)
            setBaselineSha256(undefined)
            // Compute SHA-256 of loaded markdown content for optimistic locking on save.
            if (typeof crypto !== 'undefined' && crypto.subtle) {
              void crypto.subtle.digest('SHA-256', new TextEncoder().encode(preview.source)).then((buf) => {
                if (cancelled || previewGenerationRef.current !== previewGeneration) return
                const hex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
                setBaselineSha256(hex)
              }).catch(() => undefined)
            }
          }
        } else {
          const read = next as WorkspaceFileReadResult
          setResult(read)
          if (read.ok) {
            setMarkdownDraft(read.content)
            setBaselineContent(read.content)
            setBaselineSha256(read.sha256)
          }
        }
      })
      .catch((error) => {
        if (!cancelled && previewGenerationRef.current === previewGeneration) {
          setResult({
            ok: false,
            message: error instanceof Error ? error.message : String(error)
          })
        }
      })
      .finally(() => {
        if (!cancelled && previewGenerationRef.current === previewGeneration) setLoading(false)
        if (activeParseIdRef.current === parseId) activeParseIdRef.current = null
      })

    return () => {
      cancelled = true
      cancelActiveParse()
    }
  }, [target, workspaceRoot, isSpreadsheet, isPptx, isSlideDeck])

  useEffect(
    () => () => {
      if (copyResetRef.current !== null) window.clearTimeout(copyResetRef.current)
    },
    []
  )

  const displayPath = useMemo(() => {
    if (result?.ok) return formatFilePathForDisplay(result.path, workspaceRoot) ?? result.path
    return target?.path ?? ''
  }, [result, target, workspaceRoot])
  const language = useMemo(() => {
    if (result?.ok) return languageFromFilePath(result.path)
    return target?.path ? languageFromFilePath(target.path) : ''
  }, [result, target])
  const breadcrumbSegments = useMemo(() => {
    const path = result?.ok ? result.path : target?.path ?? ''
    if (!path) return []
    const rootDisplay = workspaceRoot ? formatWorkspacePathForDisplay(workspaceRoot) : ''
    const projectName = rootDisplay && !rootDisplay.includes('/') && !rootDisplay.includes('\\')
      ? rootDisplay
      : workspaceRoot
        ? fileNameFromPath(workspaceRoot)
        : 'Project'
    const segments = relativePathSegments(path, workspaceRoot)
    if (isSlideDeck && segments.length > 0) {
      return [projectName, ...segments.slice(0, -1), zh ? '幻灯片预览' : 'Slide Preview']
    }
    return [projectName, ...segments]
  }, [isSlideDeck, result, target, workspaceRoot, zh])
  const currentFileName = isSlideDeck && target
    ? slideDeckDisplayName(target.path, zh)
    : displayPath
      ? fileNameFromPath(displayPath)
      : t('filePreviewTitle')
  const effectiveTabs = useMemo(() => {
    const base = openTabs ? [...openTabs] : []
    if (target) {
      const targetId = previewTabIdentity(target, workspaceRoot)
      if (!base.some((item) => previewTabIdentity(item, workspaceRoot) === targetId)) {
        base.push(target)
      }
    }
    return base
  }, [openTabs, target, workspaceRoot])
  const effectiveTabIds = useMemo(
    () => new Set(effectiveTabs.map((item) => previewTabIdentity(item, workspaceRoot))),
    [effectiveTabs, workspaceRoot]
  )
  const totalClosableCount = useMemo(() => {
    const ids = new Set(effectiveTabIds)
    for (const item of deliverables ?? []) {
      ids.add(previewTabIdentity(item, workspaceRoot))
    }
    return ids.size
  }, [deliverables, effectiveTabIds, workspaceRoot])
  const showDeliverableStrip = Boolean(
    deliverables &&
    deliverables.length > 0 &&
    onSelectTarget &&
    (deliverables.length > 1 || deliverables.some((item) => !effectiveTabIds.has(previewTabIdentity(item, workspaceRoot))))
  )
  const activeTabId = target ? previewTabIdentity(target, workspaceRoot) : null
  const activeTabElRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    activeTabElRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [activeTabId])
  const handleCloseTab = async (tab: WorkspaceFileTarget): Promise<void> => {
    const closingActive = Boolean(activeTabId && previewTabIdentity(tab, workspaceRoot) === activeTabId)
    if (closingActive) {
      if (!(await confirmDiscardUnsavedInlineEdit())) return
      cancelActiveParse()
    }
    if (onCloseTab) {
      onCloseTab(tab)
    } else {
      onClose()
    }
  }

  const handleCloseAllTabs = async (): Promise<void> => {
    if (!onCloseAllTabs) return
    if (!(await confirmDiscardUnsavedInlineEdit())) return
    cancelActiveParse()
    onCloseAllTabs()
  }

  const handleSelectTab = async (tab: WorkspaceFileTarget): Promise<void> => {
    if (activeTabId && previewTabIdentity(tab, workspaceRoot) === activeTabId) return
    if (!(await confirmDiscardUnsavedInlineEdit())) return
    onSelectTarget?.(tab)
  }
  const activeViewer = useMemo(() => {
    if (!richResult && !result?.ok) return null
    const resolved = resolveBuiltinWorkspaceFileViewer({
      fileName: result?.ok ? result.path : target?.path ?? '',
      ...(result?.ok
        ? { bytes: new TextEncoder().encode(result.content.slice(0, 4096)) }
        : {})
    })
    if (resolved?.id === 'rich' && !richResult && result?.ok) {
      return builtinWorkspaceFileViewers.resolveFileViewer({ fileName: 'fallback.log' })
    }
    return resolved
  }, [result, richResult, target])

  const revealInFolder = (): void => {
    const path = result?.ok ? result.path : target?.path
    if (!path || typeof window.workwise?.revealWorkspaceFile !== 'function') return
    void window.workwise.revealWorkspaceFile({
      path,
      workspaceRoot: target?.workspaceRoot ?? workspaceRoot
    }).catch(() => undefined)
  }

  const saveMarkdownEdit = async (): Promise<void> => {
    if (!target || markdownSaving || typeof window.workwise?.writeWorkspaceFile !== 'function') return
    const workspace = target.workspaceRoot ?? workspaceRoot
    setMarkdownSaving(true)
    setMarkdownSaveMessage('')
    try {
      const saved = await window.workwise.writeWorkspaceFile({
        path: target.path,
        workspaceRoot: workspace,
        content: markdownDraft,
        ...(baselineSha256 ? { expectedSha256: baselineSha256 } : {})
      })
      if (!saved.ok) {
        setMarkdownSaveMessage(saved.message)
        return
      }
      setBaselineContent(markdownDraft)
      if (saved.sha256) setBaselineSha256(saved.sha256)
      setRichResult((prev) => (prev && prev.kind === 'markdown' ? { ...prev, source: markdownDraft, sizeBytes: new Blob([markdownDraft]).size } : prev))
      setResult((prev) => (prev && prev.ok ? { ...prev, content: markdownDraft, size: new Blob([markdownDraft]).size, ...(saved.sha256 ? { sha256: saved.sha256 } : {}) } : prev))
      setMarkdownSaveMessage(zh ? '已保存' : 'Saved')
    } catch (error) {
      setMarkdownSaveMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setMarkdownSaving(false)
    }
  }

  const openInEditor = (): void => {
    const path = result?.ok ? result.path : target?.path
    if (!path) return
    void openWorkspacePathInEditor(
      {
        path,
        line: result?.ok ? result.line : target?.line,
        column: result?.ok ? result.column : target?.column
      },
      target?.workspaceRoot ?? workspaceRoot
    ).then((next) => {
      if (!next.ok) {
        void window.workwise?.logError?.('editor-open', 'Failed to open previewed file', {
          message: next.message,
          target
        })?.catch(() => undefined)
      }
    })
  }

  const copyPath = async (): Promise<void> => {
    const path = result?.ok ? result.path : target?.path
    if (!path || !navigator?.clipboard?.writeText) return
    try {
      await navigator.clipboard.writeText(path)
      setCopied(true)
      if (copyResetRef.current !== null) window.clearTimeout(copyResetRef.current)
      copyResetRef.current = window.setTimeout(() => setCopied(false), COPY_RESET_MS)
    } catch {
      setCopied(false)
    }
  }

  const requestAccuratePdf = (): void => {
    if (!target || target.path.split('.').at(-1)?.toLowerCase() !== 'pdf') return
    const workspace = target.workspaceRoot ?? workspaceRoot
    const parseId = `preview:${workspace}:${target.path}:accurate`
    const retryReasons: DocumentQualityReasonV1[] = richResult?.kind === 'pdf'
      ? [...new Set([
          ...(richResult.retryReasons ?? []),
          ...(richResult.document?.route.switchReason ?? []),
          ...(richResult.document?.quality.reasons ?? [])
        ].filter(isDocumentQualityReasonV1))]
      : []
    const previewGeneration = ++previewGenerationRef.current
    activeParseIdRef.current = parseId
    setLoading(true)
    void window.workwise.previewWorkspaceFile({
      workspaceRoot: workspace,
      relativePath: target.path,
      parsingMode: 'accurate' as DocumentParsingMode,
      ...(retryReasons.length ? { retryReasons } : {}),
      idempotencyKey: parseId
    }).then((next) => {
      if (previewGenerationRef.current !== previewGeneration) return
      const mergedRetryReasons: DocumentQualityReasonV1[] = next.kind === 'pdf'
        ? [...new Set([...(next.retryReasons ?? []), ...retryReasons])]
        : []
      const accurateResult = next.kind === 'pdf' && mergedRetryReasons.length > 0
        ? {
            ...next,
            retryReasons: mergedRetryReasons
          }
        : next
      setResult(null)
      setRichResult(accurateResult)
    }).catch((error) => {
      if (previewGenerationRef.current !== previewGeneration) return
      setResult({ ok: false, message: error instanceof Error ? error.message : String(error) })
    }).finally(() => {
      if (previewGenerationRef.current === previewGeneration) setLoading(false)
      if (activeParseIdRef.current === parseId) activeParseIdRef.current = null
    })
  }

  return (
    <aside
      className={`ds-opaque-work-surface ds-no-drag ds-code-sidebar flex min-h-0 flex-col border-l border-ds-border-muted ${className ?? ''}`}
    >
      <div className="ds-code-sidebar-topbar">
        <div
          role="tablist"
          aria-label={zh ? '已打开的预览文件标签' : 'Open file preview tabs'}
          className="ds-code-sidebar-tabs"
        >
          {effectiveTabs.length > 0 ? effectiveTabs.map((tab) => {
            const tabId = previewTabIdentity(tab, workspaceRoot)
            const isActive = tabId === activeTabId
            const tabIsSlideDeck = isSlideDeckTargetPath(tab.path)
            const tabLanguage = languageFromFilePath(tab.path)
            const tabBadge = tabIsSlideDeck ? 'PPT' : extensionBadge(tab.path, tabLanguage)
            const tabFileName = tabIsSlideDeck
              ? slideDeckDisplayName(tab.path, zh)
              : fileNameFromPath(tab.path)
            const closeLabel = zh ? `关闭 ${tabFileName}` : `Close ${tabFileName}`
            return (
              <div
                key={tabId}
                ref={isActive ? activeTabElRef : null}
                role="tab"
                aria-selected={isActive}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault()
                    void handleCloseTab(tab)
                  }
                }}
                className={`ds-code-sidebar-tab ${isActive ? 'is-active' : 'is-inactive'}`}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (!isActive) void handleSelectTab(tab)
                  }}
                  onDoubleClick={isActive ? openInEditor : undefined}
                  className="ds-code-sidebar-tab-main"
                  title={isActive && displayPath ? displayPath : tab.path}
                >
                  <span className="ds-code-sidebar-file-badge">{tabBadge}</span>
                  <span className="truncate">{tabFileName}</span>
                </button>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    void handleCloseTab(tab)
                  }}
                  className="ds-code-sidebar-tab-close"
                  title={closeLabel}
                  aria-label={closeLabel}
                >
                  <X className="h-3.5 w-3.5" strokeWidth={2.1} />
                </button>
              </div>
            )
          }) : (
            <div className="ds-code-sidebar-tab is-empty" aria-disabled="true">
              <span className="ds-code-sidebar-file-badge">TXT</span>
              <span className="truncate">{t('filePreviewTitle')}</span>
            </div>
          )}
          {!showDeliverableStrip && onCloseAllTabs && effectiveTabs.length > 1 ? (
            <button
              type="button"
              onClick={() => void handleCloseAllTabs()}
              className="ds-no-drag ml-0.5 shrink-0 whitespace-nowrap rounded-md px-1.5 py-1 text-[11px] font-medium text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
              title={zh ? '关闭全部文件' : 'Close all files'}
              aria-label={zh ? '关闭全部文件' : 'Close all files'}
            >
              {zh ? '全部关闭' : 'Close all'}
            </button>
          ) : null}
        </div>

        <div className="ds-code-sidebar-actions">
          {canInlineEdit ? (
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  if (markdownEditMode && !(await confirmDiscardUnsavedInlineEdit())) return
                  setMarkdownEditMode((value) => !value)
                })()
              }}
              className="ds-code-sidebar-icon-button"
              title={markdownEditMode ? (zh ? '返回预览' : 'Preview') : (zh ? '编辑文件' : 'Edit file')}
              aria-label={markdownEditMode ? (zh ? '返回预览' : 'Preview') : (zh ? '编辑文件' : 'Edit file')}
            >
              {markdownEditMode ? <Eye className="h-4 w-4" strokeWidth={1.75} /> : <Edit3 className="h-4 w-4" strokeWidth={1.75} />}
            </button>
          ) : null}
          {isHtml && result?.ok ? (
            <button
              type="button"
              onClick={() => setHtmlViewMode((value) => (value === 'preview' ? 'source' : 'preview'))}
              className="ds-code-sidebar-icon-button"
              title={htmlViewMode === 'preview' ? (zh ? '查看源码' : 'View source') : (zh ? '网页预览' : 'Preview HTML')}
              aria-label={htmlViewMode === 'preview' ? (zh ? '查看源码' : 'View source') : (zh ? '网页预览' : 'Preview HTML')}
            >
              {htmlViewMode === 'preview' ? <FileCode2 className="h-4 w-4" strokeWidth={1.75} /> : <Eye className="h-4 w-4" strokeWidth={1.75} />}
            </button>
          ) : null}
          <button
            type="button"
            onClick={revealInFolder}
            disabled={!target}
            className="ds-code-sidebar-icon-button"
            title={t('generatedFileReveal')}
            aria-label={t('generatedFileReveal')}
          >
            <FolderOpen className="h-4 w-4" strokeWidth={1.75} />
          </button>
          {!isSlideDeck ? (
            <button
              type="button"
              onClick={openInEditor}
              disabled={!target}
              className="ds-code-sidebar-icon-button"
              title={t('filePreviewOpenEditor')}
              aria-label={t('filePreviewOpenEditor')}
            >
              <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
            </button>
          ) : null}
          {!isSlideDeck ? (
            <button
              type="button"
              onClick={() => void copyPath()}
              disabled={!target}
              className="ds-code-sidebar-icon-button"
              title={copied ? t('copySuccess') : t('filePreviewCopyPath')}
              aria-label={copied ? t('copySuccess') : t('filePreviewCopyPath')}
            >
              {copied ? (
                <Check className="h-4 w-4 text-emerald-600" strokeWidth={2} />
              ) : (
                <Copy className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void closePreview()}
            className="ds-code-sidebar-icon-button"
            title={t('rightPanelCollapse')}
            aria-label={t('rightPanelCollapse')}
          >
            <PanelRightClose className="h-4 w-4" strokeWidth={1.85} />
          </button>
        </div>
      </div>

      <div className="ds-code-sidebar-breadcrumbs">
        <div className="min-w-0 flex flex-1 items-center gap-1 overflow-hidden">
          {breadcrumbSegments.length ? breadcrumbSegments.map((segment, index) => (
            <span key={`${segment}-${index}`} className="contents">
              {index > 0 ? (
                <ChevronRight className="h-3 w-3 shrink-0 text-ds-faint/70" strokeWidth={1.8} />
              ) : null}
              <span
                className={[
                  'truncate',
                  index === breadcrumbSegments.length - 1 ? 'max-w-[65%] shrink-0 text-ds-ink' : 'min-w-0 text-ds-muted'
                ].join(' ')}
                title={segment}
              >
                {segment}
              </span>
            </span>
          )) : (
            <span className="truncate text-ds-muted">{t('filePreviewEmpty')}</span>
          )}
        </div>
        {result?.ok || richResult ? (
          <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-ds-faint">
            {formatBytes(result?.ok ? result.size : richResult?.sizeBytes ?? 0)}
            {language ? ` · ${language}` : ''}
          </span>
        ) : null}
      </div>

      {showDeliverableStrip && deliverables && onSelectTarget ? (
        <div className="ds-no-drag flex shrink-0 items-center gap-1 overflow-x-auto border-b border-ds-border-muted bg-ds-subtle/60 px-2.5 py-1.5">
          {deliverables.map((item) => {
            const itemId = previewTabIdentity(item, workspaceRoot)
            const active = sameWorkspaceFileTarget(target, item, workspaceRoot)
            const name = isSlideDeckTargetPath(item.path)
              ? slideDeckDisplayName(item.path, zh)
              : fileNameFromPath(item.path)
            const closeLabel = zh ? `关闭 ${name}` : `Close ${name}`
            return (
              <div
                key={itemId}
                className={`inline-flex max-w-[200px] shrink-0 items-center rounded-md border text-[11px] font-medium transition ${
                  active
                    ? 'border-accent/40 bg-accent/10 text-accent'
                    : 'border-ds-border-muted bg-ds-card text-ds-muted hover:text-ds-ink'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void handleSelectTab(item)}
                  title={item.path}
                  className="min-w-0 truncate py-0.5 pl-2 pr-1.5 text-left"
                >
                  {name}
                </button>
                {onCloseTab ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      void handleCloseTab(item)
                    }}
                    className="mr-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-70 transition hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10"
                    title={closeLabel}
                    aria-label={closeLabel}
                  >
                    <X className="h-3 w-3" strokeWidth={2.1} />
                  </button>
                ) : null}
              </div>
            )
          })}
          {onCloseAllTabs && totalClosableCount > 0 ? (
            <button
              type="button"
              onClick={() => void handleCloseAllTabs()}
              className="ml-auto shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
              title={zh ? '关闭全部文件' : 'Close all files'}
              aria-label={zh ? '关闭全部文件' : 'Close all files'}
            >
              {zh ? '全部关闭' : 'Close all'}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col">
        {!target ? (
          <div className="flex flex-1 items-center justify-center px-6 text-center text-[12px] leading-6 text-ds-muted">
            <div className="flex flex-col items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-ds-border-muted text-ds-faint">
                <FileCode2 className="h-5 w-5" strokeWidth={1.7} />
              </div>
              {t('filePreviewEmpty')}
            </div>
          </div>
        ) : isPptx ? (
          <Suspense fallback={<p className="px-3 py-2 text-xs text-ds-muted">{t('filePreviewLoading')}</p>}>
            <PptxViewer
              key={`${target.workspaceRoot ?? workspaceRoot}:${target.path}`}
              workspaceRoot={target.workspaceRoot ?? workspaceRoot}
              path={target.path}
              displayName={currentFileName}
              onOpenInDesign={
                onOpenPptxInDesign
                  ? () => onOpenPptxInDesign({ path: target.path, workspaceRoot: target.workspaceRoot ?? workspaceRoot })
                  : undefined
              }
              onOpenSystem={() => {
                void window.workwise.openWorkspaceFile({ path: target.path, workspaceRoot: target.workspaceRoot ?? workspaceRoot })
              }}
            />
          </Suspense>
        ) : isSlideDeck ? (
          <Suspense fallback={<p className="px-3 py-2 text-xs text-ds-muted">{t('filePreviewLoading')}</p>}>
            <SlideDeckViewer
              key={`${target.workspaceRoot ?? workspaceRoot}:${target.path}`}
              workspaceRoot={target.workspaceRoot ?? workspaceRoot}
              deckPath={target.path}
              onSelectPptx={(pptxPath) =>
                onSelectTarget?.({ path: pptxPath, workspaceRoot: target.workspaceRoot ?? workspaceRoot })
              }
            />
          </Suspense>
        ) : isSpreadsheet ? (
          <Suspense fallback={<p className="px-3 py-2 text-xs text-ds-muted">{t('filePreviewLoading')}</p>}>
            <Spreadsheet
              key={`${target.workspaceRoot ?? workspaceRoot}:${target.path}`}
              target={{ workspaceRoot: target.workspaceRoot ?? workspaceRoot, path: target.path }}
              displayName={currentFileName}
              onOpenSystem={/\.(?:xlsx|csv)$/i.test(target.path) ? () => {
                void window.workwise.openWorkspaceFile({ path: target.path, workspaceRoot: target.workspaceRoot ?? workspaceRoot })
              } : undefined}
            />
          </Suspense>
        ) : loading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-[12px] text-ds-muted">
            <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.8} />
            {t('filePreviewLoading')}
          </div>
        ) : canInlineEdit && markdownEditMode ? (
          <div className="flex min-h-0 flex-1 flex-col bg-ds-main">
            <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-2 gap-y-1.5 border-b border-ds-border-muted bg-ds-sidebar px-3 py-1.5 text-[12px]">
              <span className="min-w-0 truncate text-ds-muted">
                {markdownSaveMessage || (hasUnsavedInlineEdit ? (zh ? '有未保存更改' : 'Unsaved changes') : (zh ? '原位编辑模式' : 'Inline edit mode'))}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    void (async () => {
                      if (!(await confirmDiscardUnsavedInlineEdit())) return
                      setMarkdownDraft(baselineContent)
                      setMarkdownEditMode(false)
                    })()
                  }}
                  className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"
                >
                  {zh ? '返回预览' : 'Preview'}
                </button>
                <button
                  type="button"
                  disabled={markdownSaving}
                  onClick={() => void saveMarkdownEdit()}
                  className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-accent px-2.5 text-[12px] font-medium text-white transition hover:brightness-105 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {markdownSaving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存' : 'Save')}
                </button>
              </div>
            </div>
            <textarea
              aria-label={zh ? '编辑文档内容' : 'Edit document content'}
              value={markdownDraft}
              onChange={(event) => {
                setMarkdownDraft(event.target.value)
                setMarkdownSaveMessage('')
              }}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                  event.preventDefault()
                  void saveMarkdownEdit()
                }
              }}
              className="min-h-0 flex-1 resize-none bg-ds-main p-4 font-mono text-[13px] leading-6 text-ds-ink outline-none"
            />
          </div>
        ) : isHtml && htmlViewMode === 'preview' && result?.ok ? (
          <iframe
            title={currentFileName}
            sandbox="allow-scripts"
            srcDoc={result.content}
            className="h-full min-h-0 w-full flex-1 border-0 bg-white"
          />
        ) : activeViewer && (richResult || result?.ok) ? (
          <WorkbenchPanelLoader
            registry={builtinWorkspaceFileViewers}
            kind="viewer"
            panelId={activeViewer.id}
            title={t('workbenchPanelErrorTitle')}
            retryLabel={t('workbenchPanelRetry')}
          >
            {(module) => activeViewer.render(module, {
              richResult,
              textResult: result?.ok ? result : null,
              language,
              onRequestAccuratePdf: requestAccuratePdf
            })}
          </WorkbenchPanelLoader>
        ) : (
          <div className="flex flex-1 items-center justify-center px-6 text-center text-[12px] leading-6 text-red-700 dark:text-red-300">
            {(result && !result.ok ? result.message : undefined) ?? t('filePreviewFailed')}
          </div>
        )}
      </div>
    </aside>
  )
}
