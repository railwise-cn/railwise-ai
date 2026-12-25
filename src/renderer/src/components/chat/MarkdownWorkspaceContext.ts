import { createContext, useContext } from 'react'
import type { AssistantMathRegistry } from '../../lib/assistant-math'
import { useChatStore } from '../../store/chat-store'

/** An explicit result owner takes precedence over the active chat workspace. */
export const MarkdownWorkspaceContext = createContext<string | undefined>(undefined)

/** Optional link click interceptor (return true to handle navigation in-app instead of opening external browser). */
export const MarkdownLinkHandlerContext = createContext<((href: string) => boolean) | undefined>(undefined)

/** Per-render registry of extracted KaTeX math formulas for StreamdownCode. */
export const MarkdownMathContext = createContext<AssistantMathRegistry | undefined>(undefined)

export function useMarkdownWorkspaceRoot(): string {
  const explicitWorkspace = useContext(MarkdownWorkspaceContext)
  const chatWorkspace = useChatStore(state => state.workspaceRoot)
  return explicitWorkspace ?? chatWorkspace
}

export function useMarkdownLinkHandler(): ((href: string) => boolean) | undefined {
  return useContext(MarkdownLinkHandlerContext)
}

export function useMarkdownMathRegistry(): AssistantMathRegistry | undefined {
  return useContext(MarkdownMathContext)
}
