import { browserStorage, type BrowserStorageLike } from '../lib/browser-storage'

export const KNOWLEDGE_THREAD_REGISTRY_KEY = 'railwise.knowledge.threads.v1'
export const KNOWLEDGE_ASSISTANT_THREAD_PREFIX = '知识库 · '
export const KNOWLEDGE_ASSISTANT_THREAD_PREFIX_EN = 'KB · '

export type KnowledgeThreadRecord = {
  threadId: string
  title: string
  sourceTitle?: string
  sourceUrl?: string
  promotedToChat?: boolean
  createdAt: string
  updatedAt: string
}

export type KnowledgeThreadRegistry = {
  version: 1
  activeThreadId: string | null
  threads: Record<string, KnowledgeThreadRecord>
}

function emptyRegistry(): KnowledgeThreadRegistry {
  return { version: 1, activeThreadId: null, threads: {} }
}

export function readKnowledgeThreadRegistry(
  storage: BrowserStorageLike | null = browserStorage()
): KnowledgeThreadRegistry {
  if (!storage) return emptyRegistry()
  try {
    const raw = storage.getItem(KNOWLEDGE_THREAD_REGISTRY_KEY)
    if (!raw) return emptyRegistry()
    const parsed = JSON.parse(raw) as Partial<KnowledgeThreadRegistry> | null
    if (!parsed || typeof parsed !== 'object' || typeof parsed.threads !== 'object' || !parsed.threads) {
      return emptyRegistry()
    }
    const cleanThreads: Record<string, KnowledgeThreadRecord> = {}
    for (const [id, entry] of Object.entries(parsed.threads)) {
      if (!entry || typeof entry !== 'object' || typeof entry.threadId !== 'string' || !entry.threadId.trim()) continue
      cleanThreads[id] = {
        threadId: entry.threadId.trim(),
        title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : '知识问答',
        sourceTitle: typeof entry.sourceTitle === 'string' && entry.sourceTitle.trim() ? entry.sourceTitle.trim() : undefined,
        sourceUrl: typeof entry.sourceUrl === 'string' && entry.sourceUrl.trim() ? entry.sourceUrl.trim() : undefined,
        promotedToChat: entry.promotedToChat === true,
        createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : new Date().toISOString(),
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString()
      }
    }
    const activeId =
      typeof parsed.activeThreadId === 'string' && cleanThreads[parsed.activeThreadId]
        ? parsed.activeThreadId
        : null
    return { version: 1, activeThreadId: activeId, threads: cleanThreads }
  } catch {
    return emptyRegistry()
  }
}

export function saveKnowledgeThreadRegistry(
  registry: KnowledgeThreadRegistry,
  storage: BrowserStorageLike | null = browserStorage()
): void {
  if (!storage) return
  try {
    storage.setItem(KNOWLEDGE_THREAD_REGISTRY_KEY, JSON.stringify(registry))
  } catch {
    /* Ignore storage quota errors cleanly */
  }
}

export function markKnowledgeAssistantThread(
  input: {
    threadId: string
    title: string
    sourceTitle?: string
    sourceUrl?: string
  },
  storage: BrowserStorageLike | null = browserStorage()
): KnowledgeThreadRegistry {
  const id = input.threadId.trim()
  const registry = readKnowledgeThreadRegistry(storage)
  if (!id) return registry
  const now = new Date().toISOString()
  const existing = registry.threads[id]
  const next: KnowledgeThreadRegistry = {
    version: 1,
    activeThreadId: id,
    threads: {
      ...registry.threads,
      [id]: {
        threadId: id,
        title: input.title.trim() || existing?.title || '知识问答',
        sourceTitle: input.sourceTitle?.trim() || existing?.sourceTitle,
        sourceUrl: input.sourceUrl?.trim() || existing?.sourceUrl,
        promotedToChat: existing?.promotedToChat ?? false,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      }
    }
  }
  saveKnowledgeThreadRegistry(next, storage)
  return next
}

export function setActiveKnowledgeThreadId(
  threadId: string | null,
  storage: BrowserStorageLike | null = browserStorage()
): KnowledgeThreadRegistry {
  const registry = readKnowledgeThreadRegistry(storage)
  const id = threadId?.trim() || null
  const next: KnowledgeThreadRegistry = {
    ...registry,
    activeThreadId: id && registry.threads[id] ? id : null
  }
  saveKnowledgeThreadRegistry(next, storage)
  return next
}

export function promoteKnowledgeAssistantThread(
  threadId: string,
  storage: BrowserStorageLike | null = browserStorage()
): KnowledgeThreadRegistry {
  const id = threadId.trim()
  const registry = readKnowledgeThreadRegistry(storage)
  const existing = registry.threads[id]
  if (!existing) return registry
  const next: KnowledgeThreadRegistry = {
    ...registry,
    threads: {
      ...registry.threads,
      [id]: {
        ...existing,
        promotedToChat: true,
        updatedAt: new Date().toISOString()
      }
    }
  }
  saveKnowledgeThreadRegistry(next, storage)
  return next
}

export function forgetKnowledgeAssistantThread(
  threadId: string,
  storage: BrowserStorageLike | null = browserStorage()
): KnowledgeThreadRegistry {
  const id = threadId.trim()
  const registry = readKnowledgeThreadRegistry(storage)
  if (!registry.threads[id]) return registry
  const nextThreads = { ...registry.threads }
  delete nextThreads[id]
  const remaining = Object.values(nextThreads).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  const next: KnowledgeThreadRegistry = {
    version: 1,
    activeThreadId: registry.activeThreadId === id ? (remaining[0]?.threadId ?? null) : registry.activeThreadId,
    threads: nextThreads
  }
  saveKnowledgeThreadRegistry(next, storage)
  return next
}

export function listKnowledgeAssistantThreads(
  registry: KnowledgeThreadRegistry = readKnowledgeThreadRegistry()
): KnowledgeThreadRecord[] {
  return Object.values(registry.threads).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

export function stripKnowledgeThreadPrefix(title: string): string {
  const trimmed = title.trim()
  if (trimmed.startsWith(KNOWLEDGE_ASSISTANT_THREAD_PREFIX)) {
    return trimmed.slice(KNOWLEDGE_ASSISTANT_THREAD_PREFIX.length).trim()
  }
  if (trimmed.startsWith(KNOWLEDGE_ASSISTANT_THREAD_PREFIX_EN)) {
    return trimmed.slice(KNOWLEDGE_ASSISTANT_THREAD_PREFIX_EN.length).trim()
  }
  return trimmed
}

/**
 * Keep temporary Knowledge Hub Q&A threads isolated from the main Chat project
 * session list unless the user explicitly promotes them to main Chat.
 */
export function isKnowledgeAssistantThread(
  thread: { id?: string | null; title?: string | null },
  registry: KnowledgeThreadRegistry = readKnowledgeThreadRegistry()
): boolean {
  const id = thread.id?.trim() ?? ''
  if (id && registry.threads[id]) {
    return registry.threads[id].promotedToChat !== true
  }
  const title = thread.title?.trim() ?? ''
  return (
    title.startsWith(KNOWLEDGE_ASSISTANT_THREAD_PREFIX) ||
    title.startsWith(KNOWLEDGE_ASSISTANT_THREAD_PREFIX_EN)
  )
}
