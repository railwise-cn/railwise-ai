import { describe, expect, it } from 'vitest'
import type { BrowserStorageLike } from '../lib/browser-storage'
import {
  KNOWLEDGE_ASSISTANT_THREAD_PREFIX,
  forgetKnowledgeAssistantThread,
  isKnowledgeAssistantThread,
  listKnowledgeAssistantThreads,
  markKnowledgeAssistantThread,
  promoteKnowledgeAssistantThread,
  readKnowledgeThreadRegistry,
  stripKnowledgeThreadPrefix
} from './knowledge-thread-registry'

function memoryStorage(): BrowserStorageLike {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
    removeItem: (key) => { values.delete(key) }
  }
}

describe('knowledge-thread-registry', () => {
  it('isolates temporary Knowledge Q&A threads from main Chat until explicitly promoted', () => {
    const storage = memoryStorage()
    markKnowledgeAssistantThread(
      {
        threadId: 'kb-thread-1',
        title: `${KNOWLEDGE_ASSISTANT_THREAD_PREFIX}JGJ 120-2012 抗隆起`,
        sourceTitle: '《建筑基坑支护技术规程》JGJ 120-2012',
        sourceUrl: 'https://kb.railwise.cn/standards/jgj-120/'
      },
      storage
    )

    const reg = readKnowledgeThreadRegistry(storage)
    expect(reg.activeThreadId).toBe('kb-thread-1')
    expect(isKnowledgeAssistantThread({ id: 'kb-thread-1', title: '任意标题' }, reg)).toBe(true)
    expect(isKnowledgeAssistantThread({ id: 'normal-chat-1', title: '普通项目会话' }, reg)).toBe(false)
    expect(isKnowledgeAssistantThread({ id: 'legacy-kb', title: `${KNOWLEDGE_ASSISTANT_THREAD_PREFIX}深基坑` }, reg)).toBe(true)

    // Promote to main Chat -> no longer hidden from main Chat list, still listed in KB history
    const promoted = promoteKnowledgeAssistantThread('kb-thread-1', storage)
    expect(isKnowledgeAssistantThread({ id: 'kb-thread-1', title: `${KNOWLEDGE_ASSISTANT_THREAD_PREFIX}JGJ 120-2012 抗隆起` }, promoted)).toBe(false)
    expect(listKnowledgeAssistantThreads(promoted)[0]?.promotedToChat).toBe(true)
    expect(stripKnowledgeThreadPrefix(`${KNOWLEDGE_ASSISTANT_THREAD_PREFIX}深基坑监测`)).toBe('深基坑监测')

    // Forget deletes record cleanly
    const forgotten = forgetKnowledgeAssistantThread('kb-thread-1', storage)
    expect(listKnowledgeAssistantThreads(forgotten)).toHaveLength(0)
    expect(forgotten.activeThreadId).toBeNull()
  })
})
