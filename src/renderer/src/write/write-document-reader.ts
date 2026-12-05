import type { DocumentRevision } from '@shared/write-document'

const MAX_EDITABLE_DOCUMENT_BYTES = 1_500_000

/** Single-read document snapshot loader; falls back to legacy readWorkspaceFile only when snapshot IPC is absent or file exceeds snapshot limit. */
export async function readWriteDocument(workspaceRoot: string, path: string): Promise<{
  path: string; content: string; size: number; truncated: boolean; documentRevision: DocumentRevision | null; documentBaselineKnown: boolean; encoding?: string
}> {
  if (typeof window.workwise.readDocumentSnapshot === 'function') {
    try {
      const snapshot = await window.workwise.readDocumentSnapshot({ path, workspaceRoot })
      const truncated = snapshot.revision.size > MAX_EDITABLE_DOCUMENT_BYTES
      return {
        path: snapshot.path,
        content: truncated ? snapshot.content.slice(0, MAX_EDITABLE_DOCUMENT_BYTES) : snapshot.content,
        size: snapshot.revision.size,
        truncated,
        documentRevision: truncated ? null : snapshot.revision,
        documentBaselineKnown: !truncated,
        ...(snapshot.encoding ? { encoding: snapshot.encoding } : {})
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const shouldFallback =
        message.includes('No handler registered for') ||
        message.includes('byte read limit') ||
        message.includes('not a regular file')
      if (!shouldFallback) throw error
    }
  }
  const legacy = await window.workwise.readWorkspaceFile({ path, workspaceRoot })
  if (!legacy.ok) throw new Error(legacy.message)
  return { ...legacy, documentRevision: null, documentBaselineKnown: false }
}
