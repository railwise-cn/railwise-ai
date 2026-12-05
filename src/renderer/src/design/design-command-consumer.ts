import type { DesignCanvasCommandV1 } from '@shared/design-workspace'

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
  const activeCommandIndex = commands.findIndex((command) =>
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
