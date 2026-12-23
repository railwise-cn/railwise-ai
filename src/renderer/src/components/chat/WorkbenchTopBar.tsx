import type { ReactElement } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditorInfo } from '@shared/editor'
import {
  Check,
  ChevronDown,
  Code2,
  ClipboardList,
  FileEdit,
  FileText,
  FolderOpen,
  Globe2,
  MessageCircleMore,
  Sheet,
  Terminal
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AppRoute } from '../../store/chat-store'
import { readPreferredEditorId, writePreferredEditorId } from '../../lib/editor-preferences'

export type RightPanelMode = 'changes' | 'browser' | 'file' | 'plan' | 'sdd-ai' | null

type Props = {
  rightPanelMode: RightPanelMode
  onToggleRightPanelMode: (mode: Exclude<RightPanelMode, null>) => void
  route?: AppRoute
  workspaceRoot?: string | null
  planPanelEnabled?: boolean
  deliverableCount?: number
  sideChatCount?: number
  sideChatRunningCount?: number
  sideChatOpen?: boolean
  sideChatEnabled?: boolean
  onOpenSideChat?: () => void
  onNewWorkbook?: () => void
  onOpenWorkbook?: () => void
}

export function WorkbenchTopBar({
  rightPanelMode,
  onToggleRightPanelMode,
  route,
  workspaceRoot,
  planPanelEnabled = false,
  deliverableCount = 0,
  sideChatCount = 0,
  sideChatRunningCount = 0,
  sideChatOpen = false,
  sideChatEnabled = true,
  onOpenSideChat,
  onNewWorkbook,
  onOpenWorkbook
}: Props): ReactElement {
  const { t } = useTranslation(['common', 'settings'])
  const [editors, setEditors] = useState<EditorInfo[]>([])
  const [selectedEditorId, setSelectedEditorId] = useState(() => readPreferredEditorId() ?? '')
  const [editorMenuOpen, setEditorMenuOpen] = useState(false)
  const [failedIconIds, setFailedIconIds] = useState<Set<string>>(() => new Set())
  const [hasGitRepo, setHasGitRepo] = useState<boolean>(() => workspaceRoot === undefined)
  const editorMenuRef = useRef<HTMLDivElement>(null)
  const isClawRoute = route === 'claw'
  const showEditorPicker = !isClawRoute && (workspaceRoot === undefined || hasGitRepo)
  const items: Array<{ mode: Exclude<RightPanelMode, null>; label: string; icon: typeof FileEdit; badgeCount?: number }> = [
    ...(planPanelEnabled ? [{ mode: 'plan' as const, label: t('rightPanelPlan'), icon: ClipboardList }] : []),
    { mode: 'file' as const, label: t('rightPanelFiles'), icon: FileText, badgeCount: deliverableCount },
    ...(!isClawRoute ? [{ mode: 'changes' as const, label: t('rightPanelChanges'), icon: FileEdit }] : []),
    { mode: 'browser' as const, label: t('rightPanelBrowser'), icon: Globe2 }
  ]
  const selectedEditor = useMemo(
    () => editors.find((editor) => editor.id === selectedEditorId) ?? editors[0],
    [editors, selectedEditorId]
  )

  useEffect(() => {
    if (workspaceRoot === undefined) {
      setHasGitRepo(true)
      return
    }
    const trimmed = workspaceRoot?.trim() ?? ''
    if (!trimmed || isClawRoute || typeof window.workwise?.getGitBranches !== 'function') {
      setHasGitRepo(false)
      return
    }
    let cancelled = false
    void window.workwise.getGitBranches(trimmed)
      .then((res) => {
        if (!cancelled) setHasGitRepo(Boolean(res?.ok))
      })
      .catch(() => {
        if (!cancelled) setHasGitRepo(false)
      })
    return () => {
      cancelled = true
    }
  }, [isClawRoute, workspaceRoot])

  useEffect(() => {
    let cancelled = false
    if (!showEditorPicker || typeof window.workwise?.listEditors !== 'function') return

    void window.workwise.listEditors()
      .then((result) => {
        if (cancelled) return
        const available = result.editors.filter((editor) => editor.available)
        const stored = readPreferredEditorId()
        const nextId =
          stored && available.some((editor) => editor.id === stored)
            ? stored
            : result.defaultEditorId
        setEditors(available)
        setSelectedEditorId(nextId)
        writePreferredEditorId(nextId)
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
    }
  }, [showEditorPicker])

  useEffect(() => {
    if (!editorMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && editorMenuRef.current?.contains(target)) return
      setEditorMenuOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [editorMenuOpen])

  const chooseEditor = (editor: EditorInfo): void => {
    setSelectedEditorId(editor.id)
    writePreferredEditorId(editor.id)
    setEditorMenuOpen(false)
  }

  const markEditorIconFailed = (editorId: string): void => {
    setFailedIconIds((prev) => {
      if (prev.has(editorId)) return prev
      const next = new Set(prev)
      next.add(editorId)
      return next
    })
  }

  const renderEditorIcon = (editor: EditorInfo | null | undefined, className: string): ReactElement => {
    const Icon =
      editor?.kind === 'terminal' ? Terminal : editor?.kind === 'viewer' ? FolderOpen : Code2

    if (editor?.iconDataUrl && !failedIconIds.has(editor.id)) {
      return (
        <img
          src={editor.iconDataUrl}
          alt=""
          aria-hidden="true"
          className={`${className} shrink-0 rounded-[4px] object-contain`}
          onError={() => markEditorIconFailed(editor.id)}
        />
      )
    }

    return <Icon className={`${className} shrink-0`} strokeWidth={1.8} />
  }

  return (
    <div className="chat-workbench-topbar ds-no-drag flex min-w-0 shrink-0 flex-nowrap items-center justify-end gap-1">
      {!isClawRoute && onNewWorkbook ? <button
        type="button"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
        onClick={onNewWorkbook}
        aria-label={t('newWorkbook')}
        title={t('newWorkbook')}
      ><Sheet className="h-4 w-4" strokeWidth={1.8} /></button> : null}
      {!isClawRoute && onOpenWorkbook ? <button
        type="button"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
        onClick={onOpenWorkbook}
        aria-label={t('openWorkbook')}
        title={t('openWorkbook')}
      ><FolderOpen className="h-4 w-4" strokeWidth={1.8} /></button> : null}
      {showEditorPicker ? (
      <div ref={editorMenuRef} className="relative shrink-0">
        <button
          type="button"
          onClick={() => setEditorMenuOpen((value) => !value)}
          className={`inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 text-[12px] transition ${
            editorMenuOpen
              ? 'bg-ds-hover text-ds-ink'
              : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
          }`}
          aria-label={t('editorPickerTitle')}
          aria-expanded={editorMenuOpen}
          title={
            selectedEditor
              ? t('editorPickerTitleWithEditor', { editor: selectedEditor.label })
              : t('editorPickerTitle')
          }
        >
          {renderEditorIcon(selectedEditor, 'h-4 w-4')}
          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" strokeWidth={1.9} />
        </button>

        {editorMenuOpen ? (
          <div className="absolute right-0 top-full z-50 mt-1.5 w-64 max-w-[calc(100vw-32px)] overflow-hidden rounded-xl border border-ds-border bg-ds-elevated py-1.5 shadow-panel">
            <div className="border-b border-ds-border-muted px-3 pb-2 pt-1.5 text-[11px] font-semibold text-ds-faint">
              {t('editorPickerMenuTitle')}
            </div>
            {editors.map((editor) => {
              const active = editor.id === selectedEditor?.id
              return (
                <button
                  key={editor.id}
                  type="button"
                  onClick={() => chooseEditor(editor)}
                  className={`flex w-full items-center gap-3 px-3 py-2 text-left text-[13px] transition ${
                    active
                      ? 'bg-ds-hover text-ds-ink'
                      : 'text-ds-muted hover:bg-ds-hover/70 hover:text-ds-ink'
                  }`}
                >
                  {renderEditorIcon(editor, 'h-4 w-4')}
                  <span className="min-w-0 flex-1 truncate">{editor.label}</span>
                  {editor.supportsLine ? (
                    <span className="shrink-0 rounded-md bg-accent/10 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                      {t('editorLineBadge')}
                    </span>
                  ) : null}
                  {active ? <Check className="h-4 w-4 shrink-0 text-accent" strokeWidth={2} /> : null}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
      ) : null}

      {onOpenSideChat ? (
        <button
          type="button"
          onClick={onOpenSideChat}
          disabled={!sideChatEnabled}
          className={`relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-45 ${
            sideChatOpen
              ? 'bg-ds-hover text-ds-ink'
              : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
          }`}
          aria-label={t('sidePanelOpen')}
          aria-pressed={sideChatOpen}
          title={t('sidePanelOpen')}
        >
          <MessageCircleMore className="h-4 w-4" strokeWidth={1.75} />
          {sideChatCount > 0 ? (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white">
              {Math.min(sideChatCount, 9)}
            </span>
          ) : null}
          {sideChatRunningCount > 0 ? (
            <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 animate-pulse rounded-full bg-emerald-500 shadow-[0_0_0_2px_rgba(16,185,129,0.18)]" />
          ) : null}
        </button>
      ) : null}

      {items.map((item) => {
        const active = rightPanelMode === item.mode
        const Icon = item.icon
        return (
          <button
            key={item.mode}
            type="button"
            onClick={() => onToggleRightPanelMode(item.mode)}
            className={`relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
              active
                ? 'bg-ds-hover text-ds-ink'
                : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
            }`}
            aria-label={item.label}
            aria-pressed={active}
            title={item.label}
          >
            <Icon className="h-4 w-4" strokeWidth={1.75} />
            {item.badgeCount && item.badgeCount > 0 ? (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold leading-none text-white">
                {Math.min(item.badgeCount, 9)}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
