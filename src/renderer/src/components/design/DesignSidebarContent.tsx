import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import { Check, Copy, FileText, Layers3, Palette, Pencil, Plus, Presentation, RefreshCw, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { DesignDocumentSummaryV1 } from '@shared/design-workspace'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { useChatStore } from '../../store/chat-store'
import { hydrateLegacyDesignThreadRegistry } from '../../design/design-thread-registry'
import { SidebarIconButton } from '../sidebar/SidebarPrimitives'

type Props = {
  workspaceRoot: string
}

function dispatchDesignEvent(name: string, detail?: Record<string, string>): void {
  window.dispatchEvent(new CustomEvent(name, { detail }))
}

export function DesignSidebarContent({ workspaceRoot }: Props): ReactElement {
  const { t } = useTranslation('common')
  const activeDocument = useDesignWorkspaceStore((state) => state.document)
  const activeDocumentId = activeDocument?.id ?? ''
  const [documents, setDocuments] = useState<DesignDocumentSummaryV1[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [busyDocId, setBusyDocId] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    if (!workspaceRoot.trim() || typeof window.workwise?.listDesignDocuments !== 'function') {
      setDocuments([])
      return
    }
    setLoading(true)
    setError(null)
    try {
      const result = await window.workwise.listDesignDocuments({ workspaceRoot })
      if (!result.ok) throw new Error(result.message || '无法读取设计会话')
      // Read threads imperatively instead of subscribing so unrelated chat activity never triggers disk scans
      hydrateLegacyDesignThreadRegistry(result.documents, useChatStore.getState().threads)
      setDocuments(result.documents)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [workspaceRoot])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const syncDocuments = (): void => { void refresh() }
    window.addEventListener('workwise:design-documents-changed', syncDocuments)
    return () => window.removeEventListener('workwise:design-documents-changed', syncDocuments)
  }, [refresh])

  const orderedDocuments = useMemo(() => {
    const merged = [...documents]
    if (activeDocument && !merged.some((item) => item.id === activeDocument.id)) {
      merged.push({
        id: activeDocument.id,
        name: activeDocument.name,
        revision: activeDocument.revision,
        pageCount: activeDocument.pages.length,
        updatedAt: activeDocument.updatedAt || Date.now(),
        documentKind: activeDocument.documentKind === 'pptx' ? 'pptx' : 'free-canvas'
      })
    }
    return merged.sort((left, right) => right.updatedAt - left.updatedAt)
  }, [activeDocument, documents])

  const handleRenameSubmit = async (doc: DesignDocumentSummaryV1): Promise<void> => {
    const nextName = renameDraft.trim()
    setRenamingId(null)
    if (!nextName || nextName === doc.name || typeof window.workwise?.renameDesignDocument !== 'function') return
    setBusyDocId(doc.id)
    setError(null)
    try {
      const result = await window.workwise.renameDesignDocument({
        workspaceRoot,
        documentId: doc.id,
        name: nextName
      })
      if (!result.ok) throw new Error(result.message || '重命名失败')
      dispatchDesignEvent('workwise:design-document-renamed', { documentId: doc.id, name: nextName })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyDocId(null)
    }
  }

  const handleDuplicate = async (doc: DesignDocumentSummaryV1): Promise<void> => {
    if (busyDocId || typeof window.workwise?.duplicateDesignDocument !== 'function') return
    setBusyDocId(doc.id)
    setError(null)
    try {
      const result = await window.workwise.duplicateDesignDocument({
        workspaceRoot,
        documentId: doc.id
      })
      if (!result.ok || !result.document) throw new Error(result.message || '复制失败')
      await refresh()
      dispatchDesignEvent('workwise:design-open-document', { documentId: result.document.id })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyDocId(null)
    }
  }

  const handleDelete = async (doc: DesignDocumentSummaryV1): Promise<void> => {
    if (busyDocId || typeof window.workwise?.deleteDesignDocument !== 'function') return
    if (!window.confirm(t('designDeleteDocumentConfirm', { name: doc.name }))) return
    setBusyDocId(doc.id)
    setError(null)
    try {
      const result = await window.workwise.deleteDesignDocument({
        workspaceRoot,
        documentId: doc.id
      })
      if (!result.ok) throw new Error(result.message || '删除失败')
      dispatchDesignEvent('workwise:design-document-deleted', {
        documentId: doc.id,
        ...(result.nextActiveDocumentId ? { nextActiveDocumentId: result.nextActiveDocumentId } : {})
      })
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyDocId(null)
    }
  }

  return (
    <div className="ds-no-drag flex min-h-0 flex-1 flex-col px-1">
      <div className="flex min-h-[38px] items-center justify-between px-2 pb-1 pt-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px] text-ds-faint">
          <Palette className="h-3.5 w-3.5 shrink-0 text-accent" strokeWidth={1.8} />
          <span className="truncate">{t('design')}</span>
          <span className="tabular-nums text-[11px] text-ds-faint">{orderedDocuments.length}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <SidebarIconButton
            onClick={() => dispatchDesignEvent('workwise:design-new-document')}
            className="h-7 w-7"
            title={t('designNewDocument')}
            ariaLabel={t('designNewDocument')}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.9} />
          </SidebarIconButton>
          <SidebarIconButton
            onClick={() => void refresh()}
            active={loading}
            className="h-7 w-7"
            title={t('refresh', { defaultValue: '刷新' })}
            ariaLabel={t('refresh', { defaultValue: '刷新' })}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.8} />
          </SidebarIconButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {error ? (
          <div role="alert" className="mx-1 my-2 flex items-center justify-between gap-2 rounded-lg border border-red-400/20 bg-red-500/10 px-2.5 py-2 text-[11px] leading-4 text-red-700 dark:text-red-200">
            <span className="min-w-0 flex-1">{error}</span>
            <button type="button" onClick={() => setError(null)} className="shrink-0 opacity-70 hover:opacity-100">
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : null}
        {!loading && orderedDocuments.length === 0 && !error ? (
          <button
            type="button"
            onClick={() => dispatchDesignEvent('workwise:design-new-document')}
            className="mx-1 mt-1 flex w-[calc(100%-8px)] items-center gap-2 rounded-lg border border-dashed border-ds-border-muted px-2.5 py-3 text-left text-[11.5px] text-ds-faint transition hover:border-accent/60 hover:text-accent"
          >
            <FileText className="h-4 w-4 shrink-0" strokeWidth={1.7} />
            <span className="min-w-0 truncate">{t('designEmptyTitle')}</span>
          </button>
        ) : null}
        <div className="space-y-0.5">
          {orderedDocuments.map((document) => {
            const active = document.id === activeDocumentId
            const isPptx = document.documentKind === 'pptx'
            const isRenaming = renamingId === document.id
            const isBusy = busyDocId === document.id
            return (
              <div
                key={document.id}
                className={`group flex min-h-[42px] w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 transition ${
                  active
                    ? 'bg-[var(--ds-sidebar-row-active)] text-ds-ink shadow-[inset_0_0_0_1px_var(--ds-sidebar-row-ring)]'
                    : 'text-ds-muted hover:bg-[var(--ds-sidebar-row-hover)] hover:text-ds-ink'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (!isRenaming) dispatchDesignEvent('workwise:design-open-document', { documentId: document.id })
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  aria-current={active ? 'page' : undefined}
                >
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${active ? 'bg-accent/15 text-accent' : 'bg-ds-main text-ds-faint group-hover:text-accent'}`}>
                    {isPptx
                      ? <Presentation className="h-3.5 w-3.5" strokeWidth={1.75} />
                      : <Layers3 className="h-3.5 w-3.5" strokeWidth={1.75} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    {isRenaming ? (
                      <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="text"
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleRenameSubmit(document)
                            if (e.key === 'Escape') setRenamingId(null)
                          }}
                          onBlur={() => void handleRenameSubmit(document)}
                          autoFocus
                          className="w-full min-w-0 rounded border border-accent bg-ds-card px-1.5 py-0.5 text-[12px] text-ds-ink outline-none"
                        />
                        <Check className="h-3.5 w-3.5 shrink-0 text-accent" />
                      </span>
                    ) : (
                      <>
                        <span className="block truncate text-[12.5px] font-medium">{document.name}</span>
                        <span className="mt-0.5 block truncate text-[11px] text-ds-faint">
                          {isPptx ? 'PPTX' : 'Canvas'} · {t('designPageCount', { count: document.pageCount })}
                          {document.workspaceRelativePath ? ` · ${document.workspaceRelativePath}` : ''}
                        </span>
                      </>
                    )}
                  </span>
                </button>
                {!isRenaming ? (
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation()
                        setRenameDraft(document.name)
                        setRenamingId(document.id)
                      }}
                      title={t('designRenameDocument')}
                      aria-label={t('designRenameDocument')}
                      className="flex h-6 w-6 items-center justify-center rounded text-ds-faint hover:bg-ds-hover hover:text-ds-ink disabled:opacity-40"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleDuplicate(document)
                      }}
                      title={t('designDuplicateDocument')}
                      aria-label={t('designDuplicateDocument')}
                      className="flex h-6 w-6 items-center justify-center rounded text-ds-faint hover:bg-ds-hover hover:text-ds-ink disabled:opacity-40"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleDelete(document)
                      }}
                      title={t('designDeleteDocument')}
                      aria-label={t('designDeleteDocument')}
                      className="flex h-6 w-6 items-center justify-center rounded text-ds-faint hover:bg-red-500/10 hover:text-red-600 disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
