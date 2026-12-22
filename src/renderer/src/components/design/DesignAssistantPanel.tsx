import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { AlertTriangle, Check, CheckCircle2, Eye, Loader2, Send, Sparkles, Square, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatSvgColor, type DesignDocumentV1, type DesignPage } from '@shared/design-document'
import type { DesignCanvasCommandV1 } from '@shared/design-workspace'
import type { ChatBlock, ThreadEventSink } from '../../agent/types'
import { getProvider } from '../../agent/registry'
import { useChatStore } from '../../store/chat-store'
import {
  designAssistantThreadIdForDocument,
  hydrateLegacyDesignThreadRegistry,
  markDesignAssistantThread
} from '../../design/design-thread-registry'
import { designPageToPngBase64 } from '../../design/design-export'
import { buildGroupTreeIndex } from '../../design/design-svg'
import {
  applyVisualAuditAutoFix,
  runDesignVisualAudit,
  simulateCanvasCommandsOnPage,
  type DesignVisualAuditReport
} from '../../design/design-visual-audit'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { DesignElementRenderer, DesignSvgDefs } from './DesignElementRenderer'

const designThreadCreations = new Map<string, Promise<string>>()

export type DesignPageCommandV1 = {
  schema: 'workwise.design.page_command'
  version: 1
  idempotencyKey: string
  workspaceRoot: string
  documentId: string
  expectedRevision: number
  action: 'add' | 'duplicate' | 'reorder' | 'delete' | 'resize'
  pageId?: string
  name?: string
  format?: DesignDocumentV1['format']
  width?: number
  height?: number
  fromIndex?: number
  toIndex?: number
}

type PendingAiProposal = {
  id: string
  commands: DesignCanvasCommandV1[]
  pageCommands: DesignPageCommandV1[]
  beforePage: DesignPage
  rawAfterPage: DesignPage
  fixedAfterPage: DesignPage
  auditBeforeFix: DesignVisualAuditReport
  auditAfterFix: DesignVisualAuditReport
  appliedAutoFixes: string[]
  fixPatchOperations: DesignCanvasCommandV1['operations']
  summaries: string[]
  useAutoFix: boolean
}

type Props = {
  document: DesignDocumentV1
  page: DesignPage
  workspaceRoot: string
  selectedElementIds: string[]
  commandNotice: { tone: 'success' | 'error'; message: string } | null
  disabled?: boolean
  /** Callback invoked with structured `designCanvasCommand` batches after user confirms diff preview. */
  onCanvasCommands?: (commands: DesignCanvasCommandV1[]) => void
}

export function designAssistantScopeKey(documentId: string, pageId: string): string {
  return `${documentId}:${pageId}`
}

export function buildDesignPrompt(
  request: string,
  document: DesignDocumentV1,
  page: DesignPage,
  selectedElementIds: string[],
  idempotencyKey = `design-${Date.now()}-${crypto.randomUUID()}`
): string {
  const hasImportedSlideReference = page.elements.some(
    (element) => element.type === 'image' && element.name?.startsWith('幻灯片 ')
  )
  const canvasContext = {
    documentId: document.id,
    pageId: page.id,
    revision: document.revision,
    format: document.format,
    width: page.width,
    height: page.height,
    background: page.background ?? 'FFFFFF',
    pageCount: document.pages.length,
    selectedElementIds,
    selectedElements: page.elements.filter((element) => selectedElementIds.includes(element.id)),
    capabilities: [
      'add',
      'update',
      'remove',
      'group',
      'ungroup',
      'undo',
      'design_list_survey_symbols',
      'design_insert_survey_symbol',
      'design_manage_pages'
    ],
    constraints: ['Preserve locked objects', 'Apply one atomic undoable command batch'],
    assets: document.assets.map((asset) => ({ id: asset.id, filename: asset.filename })),
    elements: page.elements.map((element) => ({
      id: element.id,
      type: element.type,
      name: element.name,
      x: element.x,
      y: element.y,
      w: element.w,
      h: element.h,
      rotation: element.rotation,
      fill: element.fill,
      stroke: element.stroke,
      locked: element.locked,
      opacity: element.opacity,
      text: element.type === 'text' ? element.text?.slice(0, 500) : undefined,
      childIds: element.type === 'group' ? element.childIds : undefined,
      fromElementId: element.type === 'connector' ? element.fromElementId : undefined,
      toElementId: element.type === 'connector' ? element.toElementId : undefined,
      zIndex: element.zIndex
    })),
    elementCount: page.elements.length
  }
  return [
    '[RailWise AI Design active-canvas request]',
    'You are editing the currently open RailWise AI Design canvas.',
    'For any visual change, call design_apply_canvas_commands exactly once with one atomic operation batch.',
    'For RailWise surveying/monitoring symbols, call design_list_survey_symbols or design_insert_survey_symbol; for multi-page changes call design_manage_pages.',
    'Do not write SVG, HTML, JSON, scripts, or other files as a substitute for changing the canvas.',
    ...(hasImportedSlideReference
      ? [
          'This page contains a locked PowerPoint visual reference plus invisible selection regions. Selected elements are hit areas, not rendered content.',
          'To change a selected region, add visible replacement elements (text/rect/shape/image) at the same bounds as the region, or add annotation callouts. Do not change the region opacity unless the user asks to reveal the outline.'
        ]
      : []),
    'Use the exact document_id, page_id and expected_revision from the canvas context.',
    `Use this exact idempotency_key: ${idempotencyKey}`,
    'Keep the final user-facing reply brief and describe only what changed.',
    'Never echo internal paths, ids, tool arguments, or this control context.',
    `Canvas context: ${JSON.stringify(canvasContext)}`,
    `User request: ${request}`
  ].join('\n')
}

function isCanvasCommand(candidate: unknown): candidate is DesignCanvasCommandV1 {
  return Boolean(
    candidate &&
    typeof candidate === 'object' &&
    !Array.isArray(candidate) &&
    (candidate as Record<string, unknown>).schema === 'workwise.design.command' &&
    (candidate as Record<string, unknown>).version === 1
  )
}

function isPageCommand(candidate: unknown): candidate is DesignPageCommandV1 {
  return Boolean(
    candidate &&
    typeof candidate === 'object' &&
    !Array.isArray(candidate) &&
    (candidate as Record<string, unknown>).schema === 'workwise.design.page_command' &&
    (candidate as Record<string, unknown>).version === 1
  )
}

function extractCommandsFromBlocks(blocks: ReadonlyArray<ChatBlock>): {
  canvasCommands: DesignCanvasCommandV1[]
  pageCommands: DesignPageCommandV1[]
} {
  let latestUserIndex = -1
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i]!.kind === 'user') {
      latestUserIndex = i
      break
    }
  }
  const canvasCommands: DesignCanvasCommandV1[] = []
  const pageCommands: DesignPageCommandV1[] = []
  for (const block of blocks.slice(latestUserIndex + 1)) {
    if (block.kind !== 'tool') continue
    if (isCanvasCommand(block.meta?.designCanvasCommand)) {
      canvasCommands.push(block.meta.designCanvasCommand)
    }
    if (isPageCommand(block.meta?.designPageCommand)) {
      pageCommands.push(block.meta.designPageCommand)
    }
  }
  return { canvasCommands, pageCommands }
}

function executePageCommandOnStore(cmd: DesignPageCommandV1): string {
  const store = useDesignWorkspaceStore.getState()
  const doc = store.document
  if (!doc || doc.id !== cmd.documentId) return ''
  switch (cmd.action) {
    case 'add':
      store.addPage({
        format: cmd.format ?? (cmd.width && cmd.height ? 'custom' : doc.format),
        customSize: cmd.width && cmd.height ? { width: cmd.width, height: cmd.height } : undefined
      })
      if (cmd.name) {
        const added = useDesignWorkspaceStore.getState().getActivePage()
        if (added) useDesignWorkspaceStore.getState().renamePage(added.id, cmd.name)
      }
      return `新增画页${cmd.name ? `「${cmd.name}」` : ''}`
    case 'duplicate': {
      const targetId = cmd.pageId ?? store.activePageId
      if (targetId) store.duplicatePage(targetId)
      return '复制当前画页'
    }
    case 'delete': {
      const targetId = cmd.pageId ?? store.activePageId
      if (targetId) store.removePage(targetId)
      return '删除指定画页'
    }
    case 'reorder': {
      if (typeof cmd.fromIndex === 'number' && typeof cmd.toIndex === 'number') {
        store.movePage(cmd.fromIndex, cmd.toIndex)
        return `移动第 ${cmd.fromIndex + 1} 页至第 ${cmd.toIndex + 1} 位`
      }
      return ''
    }
    case 'resize': {
      const targetId = cmd.pageId ?? store.activePageId
      if (targetId && cmd.width && cmd.height) {
        store.resizePage(targetId, cmd.width, cmd.height)
        return `调整画页尺寸为 ${cmd.width}×${cmd.height}`
      }
      return ''
    }
  }
}

/**
 * Isolated canvas AI assistant panel with:
 * - Automatic active-page PNG screenshot capture & VLM attachment
 * - Offscreen trial render + Visual Critic self-audit (text overflow, clipping, contrast, label collision)
 * - Interactive Visual Diff Preview Card (应用 / 放弃) before mutating the active document
 */
export function DesignAssistantPanel({
  document,
  page,
  workspaceRoot,
  selectedElementIds,
  commandNotice,
  disabled = false,
  onCanvasCommands
}: Props): ReactElement {
  const { t } = useTranslation('common')
  const runtimeConnection = useChatStore((state) => state.runtimeConnection)
  const assetDataUrls = useDesignWorkspaceStore((state) => state.assetDataUrls)
  const [prompt, setPrompt] = useState('')
  const [requestLabel, setRequestLabel] = useState<string | null>(null)
  const [assistantThreadId, setAssistantThreadId] = useState('')
  const [threadError, setThreadError] = useState<string | null>(null)
  const [localBlocks, setLocalBlocks] = useState<ChatBlock[]>([])
  const [liveAssistant, setLiveAssistant] = useState('')
  const [busy, setBusy] = useState(false)
  const [turnError, setTurnError] = useState<string | null>(null)
  const [attachedSnapshotNotice, setAttachedSnapshotNotice] = useState<string | null>(null)
  const [pendingProposal, setPendingProposal] = useState<PendingAiProposal | null>(null)
  const [appliedLocalNotice, setAppliedLocalNotice] = useState<string | null>(null)

  const onCanvasCommandsRef = useRef(onCanvasCommands)
  onCanvasCommandsRef.current = onCanvasCommands
  const runTokenRef = useRef(0)
  const pendingTurnRef = useRef<{ threadId: string; turnId: string } | null>(null)
  const streamAbortRef = useRef<AbortController | null>(null)
  const handledProposalKeysRef = useRef(new Set<string>())

  useEffect(
    () => () => {
      runTokenRef.current += 1
      streamAbortRef.current?.abort()
      streamAbortRef.current = null
      const active = pendingTurnRef.current
      pendingTurnRef.current = null
      if (active) {
        void getProvider().interruptTurn(active.threadId, active.turnId).catch(() => undefined)
      }
    },
    []
  )

  useEffect(() => {
    let cancelled = false
    runTokenRef.current += 1
    streamAbortRef.current?.abort()
    streamAbortRef.current = null
    setBusy(false)
    setLiveAssistant('')
    setTurnError(null)
    setRequestLabel(null)
    setPendingProposal(null)
    setAppliedLocalNotice(null)

    if (runtimeConnection !== 'ready' || !workspaceRoot.trim()) {
      setAssistantThreadId('')
      setLocalBlocks([])
      return
    }

    const ensureThread = async (): Promise<void> => {
      setThreadError(null)
      const provider = getProvider()
      const currentThreads = useChatStore.getState().threads
      hydrateLegacyDesignThreadRegistry([{ id: document.id, name: document.name }], currentThreads)
      let threadId = designAssistantThreadIdForDocument(document.id)

      const createFresh = async (): Promise<string> => {
        const creationKey = `${workspaceRoot}:${document.id}`
        let pending = designThreadCreations.get(creationKey)
        if (!pending) {
          pending = provider
            .createThread({
              workspace: workspaceRoot,
              title: `Design · ${document.name}`,
              mode: 'agent'
            })
            .then((thread) => {
              markDesignAssistantThread(document.id, thread.id, workspaceRoot)
              return thread.id
            })
            .finally(() => designThreadCreations.delete(creationKey))
          designThreadCreations.set(creationKey, pending)
        }
        return pending
      }

      if (!threadId) {
        threadId = await createFresh()
      }
      if (cancelled) return
      try {
        const detail = await provider.getThreadDetail(threadId)
        if (cancelled) return
        setLocalBlocks(detail.blocks)
      } catch {
        threadId = await createFresh()
        if (cancelled) return
        setLocalBlocks([])
      }
      setAssistantThreadId((current) => (current === threadId ? current : threadId))
    }

    void ensureThread().catch((cause) => {
      if (!cancelled) setThreadError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => {
      cancelled = true
    }
  }, [document.id, document.name, runtimeConnection, workspaceRoot])

  const messages = useMemo(
    () =>
      localBlocks.filter(
        (block): block is Extract<ChatBlock, { kind: 'user' | 'assistant' }> =>
          (block.kind === 'user' || block.kind === 'assistant') && block.text.trim().length > 0
      ),
    [localBlocks]
  )

  const selectedElements = useMemo(
    () =>
      selectedElementIds
        .map((id) => page.elements.find((element) => element.id === id))
        .filter((element): element is DesignPage['elements'][number] => Boolean(element)),
    [page.elements, selectedElementIds]
  )

  const stageCommandsForDiffPreview = (
    canvasCommands: DesignCanvasCommandV1[],
    pageCommands: DesignPageCommandV1[]
  ): void => {
    const proposalKey = [
      ...canvasCommands.map((c) => c.idempotencyKey),
      ...pageCommands.map((c) => c.idempotencyKey)
    ].join('|')
    if (!proposalKey || handledProposalKeysRef.current.has(proposalKey)) return

    const beforePage = structuredClone(page)
    const simulated = simulateCanvasCommandsOnPage(beforePage, canvasCommands, document.assets)
    const auditBeforeFix = runDesignVisualAudit(simulated.previewPage)
    const autoFixed = applyVisualAuditAutoFix(simulated.previewPage, auditBeforeFix)
    const auditAfterFix = runDesignVisualAudit(autoFixed.page)

    const pageSummaries = pageCommands.map((cmd) => {
      switch (cmd.action) {
        case 'add': return `+ 新增画页${cmd.name ? `「${cmd.name}」` : ''}`
        case 'duplicate': return '+ 复制当前画页'
        case 'delete': return '- 删除画页'
        case 'reorder': return `~ 移动画页 (${(cmd.fromIndex ?? 0) + 1} → ${(cmd.toIndex ?? 0) + 1})`
        case 'resize': return `~ 调整画页尺寸 ${cmd.width ?? ''}×${cmd.height ?? ''}`
      }
    })

    setPendingProposal({
      id: proposalKey,
      commands: canvasCommands,
      pageCommands,
      beforePage,
      rawAfterPage: simulated.previewPage,
      fixedAfterPage: autoFixed.page,
      auditBeforeFix,
      auditAfterFix,
      appliedAutoFixes: autoFixed.appliedFixes,
      fixPatchOperations: autoFixed.patchOperations,
      summaries: [...simulated.summaries, ...pageSummaries],
      useAutoFix: autoFixed.patchOperations.length > 0
    })
  }

  const handleApplyProposal = (): void => {
    if (!pendingProposal) return
    handledProposalKeysRef.current.add(pendingProposal.id)
    const commandsToCommit: DesignCanvasCommandV1[] = [...pendingProposal.commands]
    if (
      pendingProposal.useAutoFix &&
      pendingProposal.fixPatchOperations.length > 0 &&
      commandsToCommit.length > 0
    ) {
      const last = commandsToCommit[commandsToCommit.length - 1]!
      commandsToCommit.push({
        ...last,
        idempotencyKey: `${last.idempotencyKey}-visual-fix`,
        operations: pendingProposal.fixPatchOperations
      })
    }
    if (commandsToCommit.length > 0) {
      onCanvasCommandsRef.current?.(commandsToCommit)
    }
    const pageNotes: string[] = []
    for (const pageCmd of pendingProposal.pageCommands) {
      const note = executePageCommandOnStore(pageCmd)
      if (note) pageNotes.push(note)
    }
    if (pageNotes.length > 0) {
      setAppliedLocalNotice(`已执行：${pageNotes.join('、')}`)
    }
    setPendingProposal(null)
  }

  const handleDiscardProposal = (): void => {
    if (!pendingProposal) return
    handledProposalKeysRef.current.add(pendingProposal.id)
    setPendingProposal(null)
    setAppliedLocalNotice('已放弃本次 AI 画布变更预览')
  }

  const handleInterrupt = (): void => {
    runTokenRef.current += 1
    streamAbortRef.current?.abort()
    streamAbortRef.current = null
    setBusy(false)
    setLiveAssistant('')
    const active = pendingTurnRef.current
    pendingTurnRef.current = null
    if (active) {
      void getProvider().interruptTurn(active.threadId, active.turnId).catch(() => undefined)
    }
  }

  const handleSubmit = async (): Promise<void> => {
    const request = prompt.trim()
    if (!request || !assistantThreadId || disabled || busy || runtimeConnection !== 'ready') return
    const currentToken = ++runTokenRef.current
    const abortController = new AbortController()
    streamAbortRef.current = abortController

    setRequestLabel(request)
    setPrompt('')
    setBusy(true)
    setLiveAssistant('')
    setTurnError(null)
    setAppliedLocalNotice(null)
    setAttachedSnapshotNotice(null)

    const provider = getProvider()
    let sinceSeq = 0
    try {
      const existing = await provider.getThreadDetail(assistantThreadId)
      sinceSeq = existing.latestSeq ?? 0
    } catch {
      sinceSeq = 0
    }

    try {
      // 自动渲染并附加当前页高清 PNG 截图，供多模态 VLM 视觉感知真实排版
      const attachmentIds: string[] = []
      if (typeof provider.uploadAttachment === 'function') {
        try {
          const pngBase64 = await designPageToPngBase64(page, assetDataUrls, { maxWidth: 1280 })
          if (currentToken !== runTokenRef.current) return
          const uploaded = await provider.uploadAttachment({
            name: `canvas-${page.name || 'page'}.png`,
            mimeType: 'image/png',
            dataBase64: pngBase64,
            threadId: assistantThreadId,
            workspace: workspaceRoot
          })
          attachmentIds.push(uploaded.id)
          setAttachedSnapshotNotice('已自动附带当前画布视觉截图')
        } catch {
          // Graceful fallback when Canvas2D is unavailable
        }
      }

      if (currentToken !== runTokenRef.current) return
      const optimisticUserBlock: ChatBlock = {
        id: `local-user-${Date.now()}`,
        kind: 'user',
        text: request,
        meta: { displayText: request }
      } as ChatBlock
      setLocalBlocks((prev) => [...prev, optimisticUserBlock])

      const turn = await provider.sendUserMessage(
        assistantThreadId,
        buildDesignPrompt(request, document, page, selectedElementIds),
        {
          mode: 'agent',
          displayText: request,
          ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          guiDesign: {
            workspaceRoot,
            documentId: document.id,
            pageId: page.id,
            expectedRevision: document.revision
          }
        }
      )
      pendingTurnRef.current = { threadId: assistantThreadId, turnId: turn.turnId }

      const streamedCanvasCommands: DesignCanvasCommandV1[] = []
      const streamedPageCommands: DesignPageCommandV1[] = []

      if (typeof provider.subscribeThreadEvents === 'function') {
        try {
          await new Promise<void>((resolveStream) => {
            const subAbort = new AbortController()
            const forwardAbort = (): void => {
              subAbort.abort()
              resolveStream()
            }
            abortController.signal.addEventListener('abort', forwardAbort, { once: true })
            const noop = (): void => undefined
            const sink: ThreadEventSink = {
              onSeq: noop,
              onUserMessage: noop,
              onTool: (toolBlock) => {
                if (currentToken !== runTokenRef.current) return
                if (isCanvasCommand(toolBlock.meta?.designCanvasCommand)) {
                  streamedCanvasCommands.push(toolBlock.meta.designCanvasCommand)
                }
                if (isPageCommand(toolBlock.meta?.designPageCommand)) {
                  streamedPageCommands.push(toolBlock.meta.designPageCommand)
                }
              },
              onCompaction: noop,
              onApproval: noop,
              onUserInput: noop,
              onUserInputStatus: noop,
              onGoal: noop,
              onDeltas: (deltas) => {
                if (currentToken !== runTokenRef.current) {
                  subAbort.abort()
                  resolveStream()
                  return
                }
                let appended = ''
                for (const delta of deltas) {
                  if (delta.kind === 'agent_message' && delta.text) appended += delta.text
                }
                if (appended) setLiveAssistant((prev) => prev + appended)
              },
              onTurnComplete: (options) => {
                if (!options?.turnId || options.turnId === turn.turnId) {
                  subAbort.abort()
                  resolveStream()
                }
              },
              onError: () => {
                subAbort.abort()
                resolveStream()
              }
            }
            void provider
              .subscribeThreadEvents(assistantThreadId, sinceSeq, sink, subAbort.signal)
              .catch(() => undefined)
              .finally(() => {
                abortController.signal.removeEventListener('abort', forwardAbort)
                resolveStream()
              })
          })
        } catch {
          // Fall through to status polling
        }
        if (currentToken !== runTokenRef.current) return
      }

      for (;;) {
        if (currentToken !== runTokenRef.current) return
        const detail = await provider.getThreadDetail(assistantThreadId)
        setLocalBlocks(detail.blocks)
        const extracted = extractCommandsFromBlocks(detail.blocks)
        const allCanvasCmds = extracted.canvasCommands.length > 0 ? extracted.canvasCommands : streamedCanvasCommands
        const allPageCmds = extracted.pageCommands.length > 0 ? extracted.pageCommands : streamedPageCommands

        if (
          detail.latestTurnId === turn.turnId &&
          ['completed', 'failed', 'aborted', 'cancelled', 'blocked'].includes(detail.latestTurnStatus ?? '')
        ) {
          if (detail.latestTurnStatus !== 'completed') {
            setTurnError(detail.latestTurnError || t('designAssistantApplyFailed'))
          } else if (allCanvasCmds.length > 0 || allPageCmds.length > 0) {
            stageCommandsForDiffPreview(allCanvasCmds, allPageCmds)
          }
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
    } catch (cause) {
      if (currentToken === runTokenRef.current) {
        setTurnError(cause instanceof Error ? cause.message : String(cause))
        setPrompt(request)
      }
    } finally {
      if (streamAbortRef.current === abortController) streamAbortRef.current = null
      if (currentToken === runTokenRef.current) {
        setBusy(false)
        setLiveAssistant('')
        pendingTurnRef.current = null
      }
    }
  }

  const activeAudit = pendingProposal
    ? (pendingProposal.useAutoFix ? pendingProposal.auditAfterFix : pendingProposal.auditBeforeFix)
    : null
  const previewAfterPage = pendingProposal
    ? (pendingProposal.useAutoFix ? pendingProposal.fixedAfterPage : pendingProposal.rawAfterPage)
    : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <div className="mb-3 rounded-xl border border-ds-border-muted bg-ds-card p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-ds-muted">{t('designAssistantEditTarget')}</span>
            <span className="inline-flex items-center gap-1 rounded bg-accent/10 px-1.5 py-0.5 text-[10px] font-medium text-accent">
              <Eye className="h-2.5 w-2.5" />
              VLM 视觉闭环
            </span>
          </div>
          {selectedElements.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {selectedElements.map((element) => (
                <span
                  key={element.id}
                  className="max-w-full truncate rounded-md bg-accent/10 px-2 py-1 text-[10.5px] text-accent"
                >
                  {element.name || element.type}
                </span>
              ))}
            </div>
          ) : (
            <p className="mt-1 text-[10.5px] leading-4 text-ds-faint">
              {t('designAssistantNoSelectionHint')}
            </p>
          )}
        </div>

        {/* 可视化差异预览卡（变更前 / 变更后 + 视觉自检审计 + 应用 / 放弃） */}
        {pendingProposal && previewAfterPage && activeAudit ? (
          <div
            data-testid="design-ai-diff-preview"
            className="mb-3 space-y-2.5 rounded-xl border border-accent/40 bg-ds-card p-2.5 shadow-sm"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-ds-ink">
                AI 变更差异预览
              </span>
              <span className="rounded-full bg-accent/12 px-2 py-0.5 text-[10px] font-medium text-accent">
                {pendingProposal.summaries.length} 项变更
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <div className="space-y-1">
                <div className="text-[10px] font-medium text-ds-faint">变更前</div>
                <div className="aspect-video overflow-hidden rounded border border-ds-border bg-white">
                  <MiniDiffSvg page={pendingProposal.beforePage} assetDataUrls={assetDataUrls} prefix="diff_before_" />
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-[10px] font-medium text-accent">变更后</div>
                <div className="aspect-video overflow-hidden rounded border border-accent/50 bg-white">
                  <MiniDiffSvg page={previewAfterPage} assetDataUrls={assetDataUrls} prefix="diff_after_" />
                </div>
              </div>
            </div>

            {/* Visual Critic 视觉自检摘要 */}
            <div
              data-testid="design-ai-visual-audit"
              className={`rounded-lg border px-2 py-1.5 text-[11px] ${
                activeAudit.issues.length === 0
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/35 dark:text-emerald-200'
                  : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-200'
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium">
                {activeAudit.issues.length === 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>视觉自检评分 {activeAudit.score}/100</span>
              </div>
              {pendingProposal.appliedAutoFixes.length > 0 ? (
                <label className="mt-1 flex items-center gap-1.5 text-[10.5px]">
                  <input
                    type="checkbox"
                    checked={pendingProposal.useAutoFix}
                    onChange={(e) =>
                      setPendingProposal((cur) => (cur ? { ...cur, useAutoFix: e.target.checked } : null))
                    }
                  />
                  <span>自动修补 {pendingProposal.appliedAutoFixes.length} 处排版/对比度问题</span>
                </label>
              ) : null}
              {activeAudit.issues.length > 0 ? (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10.5px]">
                  {activeAudit.issues.slice(0, 3).map((issue) => (
                    <li key={issue.id}>{issue.message}</li>
                  ))}
                </ul>
              ) : null}
            </div>

            {pendingProposal.summaries.length > 0 ? (
              <ul className="max-h-24 space-y-0.5 overflow-y-auto rounded-lg bg-ds-main px-2 py-1.5 text-[10.5px] text-ds-muted">
                {pendingProposal.summaries.slice(0, 8).map((line, idx) => (
                  <li key={idx} className="truncate">{line}</li>
                ))}
              </ul>
            ) : null}

            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <button
                type="button"
                data-testid="design-ai-discard-btn"
                onClick={handleDiscardProposal}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-ds-border bg-ds-main px-2.5 text-[11.5px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
              >
                <X className="h-3.5 w-3.5" />
                放弃
              </button>
              <button
                type="button"
                data-testid="design-ai-apply-btn"
                onClick={handleApplyProposal}
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-medium text-white transition hover:bg-accent/90"
              >
                <Check className="h-3.5 w-3.5" />
                应用
              </button>
            </div>
          </div>
        ) : null}

        {!requestLabel && messages.length === 0 && !pendingProposal ? (
          <div className="rounded-xl border border-ds-border-muted bg-ds-main/70 p-3">
            <Sparkles className="mb-2 h-4 w-4 text-accent" strokeWidth={1.8} />
            <div className="text-[12px] font-medium text-ds-ink">{t('designAssistantEmptyTitle')}</div>
            <p className="mt-1 text-[11.5px] leading-5 text-ds-faint">{t('designAssistantEmptyHint')}</p>
          </div>
        ) : null}

        <div className="space-y-2">
          {messages.map((message) => (
            <div
              key={message.id}
              className={`whitespace-pre-wrap rounded-xl px-3 py-2 text-[12px] leading-5 ${
                message.kind === 'user' ? 'ml-5 bg-accent/10 text-ds-ink' : 'mr-5 bg-ds-main text-ds-ink'
              }`}
            >
              {message.kind === 'user' ? message.meta?.displayText || message.text : message.text}
            </div>
          ))}
          {busy && requestLabel ? (
            <div className="flex items-center gap-2 px-1 py-2 text-[11.5px] text-ds-faint">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" strokeWidth={1.8} />
              <span className="min-w-0 break-words">{liveAssistant.trim() || t('designAssistantWorking')}</span>
            </div>
          ) : null}
          {attachedSnapshotNotice ? (
            <div className="text-[10.5px] text-ds-faint">{attachedSnapshotNotice}</div>
          ) : null}
          {appliedLocalNotice ? (
            <div className="rounded-lg border border-ds-border bg-ds-main px-2.5 py-1.5 text-[11px] text-ds-muted">
              {appliedLocalNotice}
            </div>
          ) : null}
          {commandNotice ? (
            <div
              className={`rounded-lg border px-2.5 py-2 text-[11.5px] ${
                commandNotice.tone === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/35 dark:text-emerald-200'
                  : 'border-red-200 bg-red-50 text-red-700 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-200'
              }`}
            >
              {commandNotice.message}
            </div>
          ) : null}
          {turnError && requestLabel ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11.5px] text-red-700 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-200">
              {turnError}
            </div>
          ) : null}
          {threadError ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11.5px] text-red-700 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-200">
              {threadError}
            </div>
          ) : null}
        </div>
      </div>

      <div className="shrink-0 border-t border-ds-border-muted p-2">
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void handleSubmit()
            }
          }}
          rows={3}
          disabled={disabled || runtimeConnection !== 'ready' || !assistantThreadId}
          placeholder={
            runtimeConnection === 'ready' && !disabled && assistantThreadId
              ? t('designAssistantPlaceholder')
              : t('runtimeActionNeedsConnection')
          }
          className="w-full resize-none rounded-lg border border-ds-border bg-ds-main px-2.5 py-2 text-[12px] leading-5 text-ds-ink outline-none transition placeholder:text-ds-faint focus:border-accent disabled:cursor-not-allowed disabled:opacity-60"
        />
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[10.5px] text-ds-faint">{t('designAssistantCanvasScope')}</span>
          {busy ? (
            <button
              type="button"
              onClick={handleInterrupt}
              className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-red-600 px-2.5 text-[11.5px] font-medium text-white transition hover:bg-red-700"
            >
              <Square className="h-3 w-3 shrink-0 fill-current" strokeWidth={1.8} />
              {t('designAssistantStop')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={!prompt.trim() || !assistantThreadId || disabled || runtimeConnection !== 'ready'}
              className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-2.5 text-[11.5px] font-medium text-white transition hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
              {t('send')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function MiniDiffSvg({
  page,
  assetDataUrls,
  prefix
}: {
  page: DesignPage
  assetDataUrls: Record<string, string>
  prefix: string
}): ReactElement {
  const { rootElements } = buildGroupTreeIndex(page.elements)
  return (
    <svg
      viewBox={`0 0 ${page.width} ${page.height}`}
      preserveAspectRatio="xMidYMid meet"
      className="h-full w-full"
      style={{ background: formatSvgColor(page.background) ?? '#FFFFFF' }}
    >
      <DesignSvgDefs elements={page.elements} idPrefix={prefix} />
      {rootElements.filter((el) => !el.hidden).map((el) => (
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
