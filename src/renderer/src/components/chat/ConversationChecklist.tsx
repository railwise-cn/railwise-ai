import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { ThreadTodoList, ThreadTodoStatus } from '../../agent/types'
import { useChatStore } from '../../store/chat-store'

const statuses: ThreadTodoStatus[] = ['pending', 'in_progress', 'completed']

export function ConversationChecklist({ threadId, conversationActive, onOpenPlan }: {
  threadId: string
  conversationActive?: boolean
  onOpenPlan: () => void
}): ReactElement | null {
  const checklist = useChatStore(state => state.activeThreadTodos?.threadId === threadId ? state.activeThreadTodos : null)
  const blocks = useChatStore(state => state.blocks)
  const updateStatus = useChatStore(state => state.setActiveThreadTodoStatus)
  const clearChecklist = useChatStore(state => state.clearActiveThreadTodos)
  if (checklist) {
    const hasInProgress = checklist.items.some(item => item.status === 'in_progress')
    const hasOpenPlanItems = checklist.items.some(
      item => item.source?.kind === 'plan' && item.status !== 'completed'
    )
    const itemTimestamps = checklist.items
      .map(item => Date.parse(item.updatedAt))
      .filter(Number.isFinite)
    const latestItemMs = itemTimestamps.length > 0
      ? Math.max(...itemTimestamps)
      : Date.parse(checklist.updatedAt)
    if (!hasInProgress && !hasOpenPlanItems) {
      if (conversationActive && Number.isFinite(latestItemMs) && Date.now() - latestItemMs > 5_000) {
        return null
      }
      if (
        !conversationActive &&
        checklist.items.length > 0 &&
        checklist.items.every(item => item.status === 'completed') &&
        Number.isFinite(latestItemMs) &&
        Date.now() - latestItemMs > 30_000
      ) {
        return null
      }
      let latestUserMs = NaN
      for (let idx = blocks.length - 1; idx >= 0; idx -= 1) {
        const block = blocks[idx]
        if (block?.kind === 'user' && block.createdAt) {
          latestUserMs = Date.parse(block.createdAt)
          break
        }
      }
      if (Number.isFinite(latestUserMs) && Number.isFinite(latestItemMs) && latestUserMs - latestItemMs > 5_000) {
        return null
      }
    }
  }
  return <ConversationChecklistDetails checklist={checklist} standalone actions={{ updateStatus, clearChecklist, onOpenPlan }} />
}

export function ConversationChecklistDetails({ checklist, standalone = false, actions }: {
  checklist: ThreadTodoList | null
  standalone?: boolean
  actions?: {
    updateStatus: (id: string, status: ThreadTodoStatus) => Promise<boolean>
    clearChecklist: () => Promise<boolean>
    onOpenPlan: () => void
  }
}): ReactElement | null {
  const { t } = useTranslation('common')
  if (!checklist?.items.length) return null

  const completed = checklist.items.filter(item => item.status === 'completed').length
  return (
    <details className={standalone
      ? 'my-1 min-w-0 rounded-xl border border-ds-border-muted bg-ds-subtle px-3.5 py-2 text-xs text-ds-muted'
      : 'min-w-0 border-ds-border-muted py-1.5 text-xs text-ds-muted [&:not(:first-child)]:border-t'
    }>
      <summary className="cursor-pointer focus-visible:outline-offset-2">
        {t('conversationChecklistProgress', { completed, total: checklist.items.length })}
      </summary>
      <ul
        style={{ maxHeight: 'min(calc(22dvh / var(--ds-ui-scale, 1)), 9rem)' }}
        className="mt-1 space-y-0.5 overflow-y-auto pl-3"
      >
        {checklist.items.map(item => (
          <li key={item.id} className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1">
            <span className="min-w-0 flex-1 basis-32 break-words text-ds-ink">{item.content}</span>
            {actions ? <select
              className="max-w-full rounded-md border border-ds-border bg-ds-card px-1 py-0.5 text-xs text-ds-muted"
              aria-label={t('conversationChecklistItemStatus', { item: item.content })}
              value={item.status}
              onChange={event => void actions.updateStatus(item.id, event.currentTarget.value as ThreadTodoStatus)}
            >
              {statuses.map(status => <option key={status} value={status}>{t(`todoStatus.${status}`)}</option>)}
            </select> : <span>{t(`todoStatus.${item.status}`)}</span>}
          </li>
        ))}
      </ul>
      {actions ? <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 pl-3">
        {checklist.items.some(item => item.source?.kind === 'plan') ? (
          <button type="button" className="text-accent hover:underline" onClick={actions.onOpenPlan}>{t('rightPanelPlan')}</button>
        ) : null}
        <button type="button" className="hover:underline" onClick={() => void actions.clearChecklist()}>{t('todoClear')}</button>
      </div> : null}
    </details>
  )
}
