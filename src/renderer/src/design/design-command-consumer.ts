import type { DesignElement } from '@shared/design-document'
import type { DesignCanvasCommandV1 } from '@shared/design-workspace'
import { parsePresetPathsFromSvg } from '@shared/design-svg-parser'

export type ActiveDesignCanvasTarget = {
  workspaceRoot: string
  documentId: string
  pageId: string
}

export function selectActiveCanvasCommandForLatestRequest(
  commands: DesignCanvasCommandV1[],
  target: ActiveDesignCanvasTarget
): {
  command: DesignCanvasCommandV1 | null
  ignoredCommandIds: string[]
} {
  const activeCommandIndex = commands.findIndex(
    (command) =>
      command.workspaceRoot === target.workspaceRoot &&
      command.documentId === target.documentId &&
      command.pageId === target.pageId
  )
  if (activeCommandIndex < 0) {
    return {
      command: null,
      ignoredCommandIds: commands.map((command) => command.idempotencyKey)
    }
  }
  return {
    command: commands[activeCommandIndex],
    ignoredCommandIds: commands
      .filter((_, index) => index !== activeCommandIndex)
      .map((command) => command.idempotencyKey)
  }
}

/**
 * Selects ALL matching commands for the active workspace/document/page in order
 * so multi-batch AI tool calls in a single turn are applied sequentially instead
 * of silently dropping batch #2 and beyond.
 */
export function selectActiveCanvasCommandsForLatestRequest(
  commands: DesignCanvasCommandV1[],
  target: ActiveDesignCanvasTarget
): {
  commands: DesignCanvasCommandV1[]
  ignoredCommandIds: string[]
} {
  const matched: DesignCanvasCommandV1[] = []
  const ignoredCommandIds: string[] = []
  for (const command of commands) {
    if (
      command.workspaceRoot === target.workspaceRoot &&
      command.documentId === target.documentId &&
      command.pageId === target.pageId
    ) {
      matched.push(command)
    } else {
      ignoredCommandIds.push(command.idempotencyKey)
    }
  }
  return { commands: matched, ignoredCommandIds }
}

/**
 * Hydrate geometry (`presetPaths` / `pathData`) for any AI-added `preset`
 * element that only supplied `presetName`, so it renders cleanly instead of
 * showing a blank placeholder.
 */
export async function hydrateCanvasCommandPresets(
  command: DesignCanvasCommandV1
): Promise<DesignCanvasCommandV1> {
  const renderPreset =
    typeof window !== 'undefined' ? window.workwise?.renderPresetShape : undefined
  if (typeof renderPreset !== 'function') return command

  let mutated = false
  const operations = await Promise.all(
    command.operations.map(async (op) => {
      if (op.kind !== 'add') return op
      const el = op.element
      if (
        el.type !== 'preset' ||
        !el.presetName ||
        (el.presetPaths && el.presetPaths.length > 0) ||
        el.pathData
      ) {
        return op
      }
      try {
        const fillHex = el.fill ? `#${el.fill.replace(/^#/, '')}` : '#1E3A5F'
        const rendered = await renderPreset({
          presetName: el.presetName,
          x: 0,
          y: 0,
          w: Math.max(1, Math.round(el.w || 200)),
          h: Math.max(1, Math.round(el.h || 150)),
          fill: fillHex
        })
        if (!rendered.ok || !rendered.svg) return op
        const presetPaths = parsePresetPathsFromSvg(rendered.svg)
        if (presetPaths.length === 0) return op
        const defaultFillNormalized = fillHex.replace(/^#/, '').toUpperCase()
        const inheritedPaths = presetPaths.map((p) =>
          p.fill && p.fill.replace(/^#/, '').toUpperCase() === defaultFillNormalized
            ? { ...p, fill: undefined }
            : p
        )
        mutated = true
        const hydrated: DesignElement = {
          ...el,
          presetPaths: inheritedPaths,
          pathData: inheritedPaths[0]?.d ?? ''
        }
        return { ...op, element: hydrated }
      } catch {
        return op
      }
    })
  )
  return mutated ? { ...command, operations } : command
}

/**
 * Resolve the effective `expectedRevision` for sequential multi-batch commands
 * issued within a single turn (where batch #2+ was stamped with the turn's
 * initial revision before batch #1 bumped `document.revision`).
 */
export function resolveChainedExpectedRevision(
  commandExpectedRevision: number,
  batchTurnBaseRevision: number | null,
  currentDocumentRevision: number
): number {
  if (
    batchTurnBaseRevision !== null &&
    commandExpectedRevision === batchTurnBaseRevision &&
    currentDocumentRevision > batchTurnBaseRevision
  ) {
    return currentDocumentRevision
  }
  return commandExpectedRevision
}
