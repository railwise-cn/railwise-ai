import type { ChatBlock, ToolBlock } from '../../agent/types'
import {
  extractDiffFilePath,
  extractUnifiedDiffText,
  formatFilePathForDisplay,
} from '../../lib/diff-stats'
import {
  isProcessBlock,
  splitThink,
  type Turn
} from './message-timeline-turns'

export type TurnAssistantBlock = Extract<ChatBlock, { kind: 'assistant' }>

export type TurnInterruptionKind = 'budget' | 'interrupted'

export type TurnSections = {
  processBlocks: ChatBlock[]
  assistantContentBlocks: TurnAssistantBlock[]
  generatedFileBlocks: ToolBlock[]
  turnFileChanges: ToolBlock[]
  interruptionKind?: TurnInterruptionKind
}

type ResolvedFileChangeBlock = ToolBlock & {
  detail: string
  filePath: string
}

type DeriveTurnSectionsInput = {
  turn: Turn
  isProcessing: boolean
  liveProcessText: string
  liveContent: string
  workspaceRoot: string
  foldIntermediateNarration?: boolean
}

function fileChangeGroupKey(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
}

function mergeFileChangeBlocks(changes: ResolvedFileChangeBlock[]): ToolBlock[] {
  const merged: ResolvedFileChangeBlock[] = []
  const indexByPath = new Map<string, number>()

  for (const change of changes) {
    const key = fileChangeGroupKey(change.filePath)
    const existingIndex = indexByPath.get(key)
    if (existingIndex === undefined) {
      indexByPath.set(key, merged.length)
      merged.push(change)
      continue
    }

    const existing = merged[existingIndex]
    merged[existingIndex] = {
      ...existing,
      detail: [existing.detail, change.detail].filter(Boolean).join('\n\n')
    }
  }

  return merged
}

function metaArrayLength(meta: Record<string, unknown> | undefined, key: string): number {
  const value = meta?.[key]
  return Array.isArray(value) ? value.length : 0
}

function hasGeneratedFiles(block: ToolBlock): boolean {
  return (
    block.status === 'success' &&
    (metaArrayLength(block.meta, 'attachments') > 0 || metaArrayLength(block.meta, 'generatedFiles') > 0)
  )
}

/**
 * Pure derivation of a turn's three view slices:
 *  - `processBlocks`: chronological reasoning/tool/compaction/approval
 *    trace. Private reasoning stays in this internal slice and is filtered
 *    before rendering; assistant text always belongs to the conversation.
 *  - `assistantContentBlocks`: assistant content that should render as the
 *    visible message body once it is no longer part of the active work timeline.
 *  - `turnFileChanges`: successful file_change tool blocks whose detail
 *    is a unified diff, with paths normalised for display.
 *
 * Pulled out of `MessageTurn` so the derivation is testable in isolation
 * and the component body stays focused on rendering.
 */
export function deriveTurnSections({
  turn,
  isProcessing,
  liveProcessText,
  liveContent,
  workspaceRoot,
  foldIntermediateNarration = false
}: DeriveTurnSectionsInput): TurnSections {
  const processBlocks: ChatBlock[] = []
  const assistantContentBlocks: TurnAssistantBlock[] = []
  let latestAssistantContentBlock: TurnAssistantBlock | null = null

  let lastToolBlockIndex = -1
  if (foldIntermediateNarration) {
    for (let index = turn.blocks.length - 1; index >= 0; index -= 1) {
      if (turn.blocks[index]?.kind === 'tool') {
        lastToolBlockIndex = index
        break
      }
    }
  }

  for (let index = 0; index < turn.blocks.length; index += 1) {
    const block = turn.blocks[index]!
    if (block.kind === 'assistant') {
      const split = splitThink(block.text)
      if (split.think) {
        processBlocks.push({ kind: 'reasoning', id: `${block.id}-think`, text: split.think })
      }
      if (split.content.trim() || block.capabilityCard || block.intentCard) {
        const contentBlock: TurnAssistantBlock = { ...block, text: split.content }
        latestAssistantContentBlock = contentBlock
        const hasInteractiveCard = Boolean(block.capabilityCard || block.intentCard || block.uiBlocks?.length)
        const isIntermediateBeforeTool =
          foldIntermediateNarration &&
          !hasInteractiveCard &&
          lastToolBlockIndex >= 0 &&
          index < lastToolBlockIndex
        if (isIntermediateBeforeTool) {
          processBlocks.push(contentBlock)
        } else {
          assistantContentBlocks.push(contentBlock)
        }
      }
      continue
    }
    if (isProcessBlock(block)) {
      processBlocks.push(block)
    }
  }

  let promotedDanglingNarration = false
  if (!isProcessing && assistantContentBlocks.length === 0 && latestAssistantContentBlock) {
    assistantContentBlocks.push(latestAssistantContentBlock)
    promotedDanglingNarration = true
    const foldedIndex = processBlocks.findIndex((item) => item.id === latestAssistantContentBlock!.id)
    if (foldedIndex >= 0) processBlocks.splice(foldedIndex, 1)
  }

  let interruptionKind: TurnInterruptionKind | undefined
  if (!isProcessing && turn.blocks.length > 0) {
    let lastVisibleAssistantTurnIdx = -1
    for (let index = turn.blocks.length - 1; index >= 0; index -= 1) {
      const candidate = turn.blocks[index]
      if (candidate?.kind === 'assistant' && splitThink(candidate.text).content.trim()) {
        lastVisibleAssistantTurnIdx = index
        break
      }
    }
    const trailingBlocks = lastVisibleAssistantTurnIdx >= 0
      ? turn.blocks.slice(lastVisibleAssistantTurnIdx + 1)
      : turn.blocks
    const hasBudgetSignal = trailingBlocks.some((block) => {
      if (block.kind === 'system') {
        return (
          block.code === 'execution_budget_exhausted' ||
          block.code === 'duration_budget_exhausted' ||
          block.code === 'turn_total_timeout' ||
          /执行时间上限|总时长上限|execution_budget_exhausted|turn_total_timeout/i.test(block.text)
        )
      }
      if (block.kind === 'tool' && block.status === 'error') {
        const hay = `${block.summary} ${block.detail ?? ''}`
        return /execution_budget_exhausted|duration_budget_exhausted|turn_total_timeout|执行时间上限|总时长上限/i.test(hay)
      }
      return false
    })
    if (hasBudgetSignal) {
      interruptionKind = 'budget'
    } else {
      const hasInterruptSignal = trailingBlocks.some((block) => {
        if (block.kind !== 'system') return false
        if (block.code === 'turn_attempt_exception' || block.code === 'task_acceptance_retry') return false
        return (
          block.code === 'turn_interrupted' ||
          block.code === 'aborted' ||
          /已中断|已停止|interrupted|aborted/i.test(block.text)
        )
      })
      const endsWithColonBeforeTools =
        promotedDanglingNarration &&
        lastToolBlockIndex > lastVisibleAssistantTurnIdx &&
        /[：:]\s*$/.test(latestAssistantContentBlock?.text.trim() ?? '')
      if (hasInterruptSignal || endsWithColonBeforeTools) {
        interruptionKind = 'interrupted'
      }
    }
  }

  if (liveProcessText.trim()) {
    processBlocks.push({ kind: 'reasoning', id: 'live-reasoning', text: liveProcessText })
  }
  if (isProcessing && liveContent.trim()) {
    const liveText = liveContent.trim()
    const latestText = latestAssistantContentBlock?.text.trim() ?? ''
    if (liveText !== latestText) {
      assistantContentBlocks.push({
        kind: 'assistant',
        id: 'live-assistant',
        text: liveContent
      } satisfies TurnAssistantBlock)
    }
  }

  const turnFileChanges: ToolBlock[] = isProcessing
    ? []
    : mergeFileChangeBlocks(turn.blocks.flatMap((block): ResolvedFileChangeBlock[] => {
        if (
          !(block.kind === 'tool' && block.toolKind === 'file_change' && block.status === 'success')
        ) {
          return []
        }

        const detailText = extractUnifiedDiffText(block.detail)
        if (!detailText) return []

        const resolvedFilePath = formatFilePathForDisplay(
          extractDiffFilePath(detailText, block.filePath),
          workspaceRoot
        )
        if (!resolvedFilePath) return []

        return [{ ...block, detail: detailText, filePath: resolvedFilePath }]
      }))

  const generatedFileBlocks: ToolBlock[] = isProcessing
    ? []
    : turn.blocks.filter((block): block is ToolBlock => block.kind === 'tool' && hasGeneratedFiles(block))

  return {
    processBlocks,
    assistantContentBlocks,
    generatedFileBlocks,
    turnFileChanges,
    ...(interruptionKind ? { interruptionKind } : {})
  }
}
