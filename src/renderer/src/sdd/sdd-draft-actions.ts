import { useSddDraftStore } from './sdd-draft-store'

type SddDraftDiskSnapshot = {
  path?: string
  content?: string
  size?: number
  truncated?: boolean
  message?: string
}

function normalizePath(value: string): string {
  return value.trim().replaceAll('\\', '/').replace(/\/+$/, '')
}

function snapshotMatchesActiveDraft(path: string): boolean {
  const draft = useSddDraftStore.getState().activeDraft
  if (!draft) return false
  const normalized = normalizePath(path)
  const relativePath = normalizePath(draft.relativePath)
  const candidates = [
    draft.absolutePath,
    draft.relativePath,
    `${draft.workspaceRoot}/${draft.relativePath}`
  ]
    .filter((value): value is string => Boolean(value))
    .map(normalizePath)
  return candidates.includes(normalized) || normalized.endsWith(`/${relativePath}`)
}

export async function syncActiveSddDraftFromDisk(snapshot: SddDraftDiskSnapshot): Promise<boolean> {
  const state = useSddDraftStore.getState()
  const draft = state.activeDraft
  if (!draft) return false
  if (
    state.saveStatus === 'dirty' ||
    state.saveStatus === 'saving' ||
    state.saveStatus === 'error' ||
    state.content !== state.lastSavedContent
  ) return false
  if (snapshot.path && !snapshotMatchesActiveDraft(snapshot.path)) return false

  if (snapshot.message) {
    useSddDraftStore.getState().setSaveStatus('error', snapshot.message)
    return false
  }

  let content = snapshot.content
  if (typeof content !== 'string') {
    const result = await window.workwise.readWorkspaceFile({
      workspaceRoot: draft.workspaceRoot,
      path: draft.relativePath
    })
    if (!result.ok) {
      useSddDraftStore.getState().setSaveStatus('error', result.message)
      return false
    }
    content = result.content
  }

  const latest = useSddDraftStore.getState()
  if (latest.activeDraft?.id !== draft.id) return false
  if (
    latest.saveStatus === 'dirty' ||
    latest.saveStatus === 'saving' ||
    latest.saveStatus === 'error' ||
    latest.content !== latest.lastSavedContent
  ) return false

  latest.syncFromDisk(content)
  return true
}

let pendingSddSave: Promise<boolean> | null = null

export async function saveActiveSddDraftToDisk(): Promise<boolean> {
  if (pendingSddSave) {
    const prevOk = await pendingSddSave
    return prevOk ? saveActiveSddDraftToDisk() : false
  }
  const snapshot = useSddDraftStore.getState()
  const draft = snapshot.activeDraft
  if (!draft) return true
  if (snapshot.saveStatus === 'saved' && snapshot.content === snapshot.lastSavedContent) return true

  const contentToSave = snapshot.content
  useSddDraftStore.getState().setSaveStatus('saving')
  const task = (async (): Promise<boolean> => {
    try {
      let ok = false
      let errorMessage = ''
      if (
        typeof window.workwise.readDocumentSnapshot === 'function' &&
        typeof window.workwise.writeDocumentChecked === 'function'
      ) {
        let expectedRevision = null
        try {
          const snap = await window.workwise.readDocumentSnapshot({
            workspaceRoot: draft.workspaceRoot,
            path: draft.relativePath
          })
          expectedRevision = snap.revision
        } catch {
          expectedRevision = null
        }
        const checked = await window.workwise.writeDocumentChecked({
          workspaceRoot: draft.workspaceRoot,
          path: draft.relativePath,
          content: contentToSave,
          expectedRevision,
          source: 'user'
        })
        if (checked.ok) {
          ok = true
        } else if ('conflict' in checked) {
          // Re-check against latest revision if disk matched our last saved content, else surface conflict
          if (checked.conflict.currentContent === snapshot.lastSavedContent) {
            const retried = await window.workwise.writeDocumentChecked({
              workspaceRoot: draft.workspaceRoot,
              path: draft.relativePath,
              content: contentToSave,
              expectedRevision: checked.conflict.currentRevision,
              source: 'user'
            })
            ok = retried.ok
            errorMessage = retried.ok ? '' : 'message' in retried ? retried.message : 'Document conflict while saving SDD draft.'
          } else {
            ok = false
            errorMessage = 'Document changed externally while saving SDD draft.'
          }
        } else {
          ok = false
          errorMessage = checked.message
        }
      } else {
        const result = await window.workwise.writeWorkspaceFile({
          workspaceRoot: draft.workspaceRoot,
          path: draft.relativePath,
          content: contentToSave
        })
        ok = result.ok
        errorMessage = result.ok ? '' : result.message
      }
      if (!ok) {
        useSddDraftStore.getState().setSaveStatus('error', errorMessage || 'Failed to save SDD draft.')
        return false
      }
      const latest = useSddDraftStore.getState()
      if (latest.activeDraft?.id === draft.id) {
        latest.markSaved(contentToSave)
      }
      return true
    } catch (error) {
      useSddDraftStore.getState().setSaveStatus(
        'error',
        error instanceof Error ? error.message : String(error)
      )
      return false
    }
  })()
  pendingSddSave = task
  try { return await task } finally { if (pendingSddSave === task) pendingSddSave = null }
}
