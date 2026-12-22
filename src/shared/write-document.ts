export type DocumentRevision = {
  fingerprint: string
  size: number
  modifiedAt: number
}

export type DocumentSnapshot = {
  path: string
  content: string
  revision: DocumentRevision
  encoding?: 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'gb18030'
}

export type DocumentConflict = {
  path: string
  expectedRevision: DocumentRevision | null
  currentRevision: DocumentRevision | null
  currentContent: string | null
  attemptedContent: string
}

export type DocumentHistoryEntry = {
  id: string
  path: string
  revision: DocumentRevision
  content: string
  createdAt: string
  source: 'user' | 'agent' | 'external' | 'restore'
}

export type DocumentHistorySummary = Omit<DocumentHistoryEntry, 'content'>
export type DocumentHistoryListResult = { entries: DocumentHistorySummary[]; total: number; truncated: boolean; limit: number }

export type FrontmatterParseResult = {
  data: Record<string, unknown>
  body: string
  raw: string
  startOffset: number
  endOffset: number
  error?: string
} | {
  data: Record<string, unknown>
  body: string
  raw: ''
  startOffset: 0
  endOffset: 0
  error?: string
}

export type MarkdownLink = {
  sourcePath: string
  target: string
  label?: string
  kind: 'markdown' | 'wiki'
  line: number
}

export type WorkspaceSearchResult = {
  path: string
  relativePath: string
  title: string
  line: number
  snippet: string
}

export type WorkspaceSearchResponse = {
  query: string
  results: WorkspaceSearchResult[]
  indexedFiles: number
  skippedFiles: number
  truncated: boolean
  limits: { maxFiles: number; maxFileBytes: number; maxResults: number }
}

export type DocumentReadPayload = {
  path: string
  workspaceRoot: string
}

export type DocumentSearchPayload = {
  workspaceRoot: string
  query: string
  limit?: number
}

export type CheckedDocumentWritePayload = {
  path: string
  workspaceRoot: string
  content: string
  expectedRevision?: DocumentRevision | null
  source?: DocumentHistoryEntry['source']
}

export type CheckedDocumentWriteResult =
  | { ok: true; snapshot: DocumentSnapshot }
  | { ok: false; conflict: DocumentConflict }
  | { ok: false; message: string }

export type DocumentHistoryPayload = DocumentReadPayload & { id: string }
export type DocumentRestorePayload = DocumentHistoryPayload & { expectedRevision: DocumentRevision | null }
export type DocumentCommentAnchor = { from: number; to: number; text: string }
export type CommentSeverity = 'major' | 'minor' | 'suggestion'
export type CommentDisposition = 'pending' | 'accepted' | 'partially-accepted' | 'rejected'
export type CommentCategory = 'technical' | 'standard' | 'data' | 'formatting' | 'editorial' | 'other'

export type ExpertReviewCommentMetadata = {
  headingPath?: string[]
  paragraphFingerprint?: string
  prefixContext?: string
  suffixContext?: string
  reviewer?: string
  authorRole?: string
  reviewRound?: number
  severity?: CommentSeverity
  category?: CommentCategory | string
  disposition?: CommentDisposition
  responseNote?: string
  resolution?: string
  revisedLocation?: string
  standardRef?: string
}

export type DocumentComment = ExpertReviewCommentMetadata & {
  id: string
  path: string
  text: string
  anchor: DocumentCommentAnchor
  status: 'open' | 'resolved'
  createdAt: string
  updatedAt: string
}

export type ExpertReviewComment = DocumentComment

export type DocumentCommentCreatePayload = DocumentReadPayload &
  ExpertReviewCommentMetadata & {
    text: string
    anchor: DocumentCommentAnchor
  }

export type DocumentCommentUpdatePayload = DocumentReadPayload &
  ExpertReviewCommentMetadata & {
    id: string
    status?: DocumentComment['status']
  }

export type ImportedDocxComment = {
  commentId: string
  author: string
  date?: string
  text: string
  quotedText?: string
  reviewRound?: number
}

export type ImportDocxCommentsPayload = DocumentReadPayload & {
  /** Optional explicit .docx path; if omitted and docxBase64 is omitted, opens native file dialog. */
  docxPath?: string
  /** Optional base64-encoded .docx payload (useful for drag/drop or renderer file inputs). */
  docxBase64?: string
  reviewRound?: number
}

export type ImportDocxCommentsResult =
  | {
      ok: true
      canceled?: false
      imported: ImportedDocxComment[]
      persisted: ExpertReviewComment[]
      unanchored: ImportedDocxComment[]
    }
  | {
      ok: false
      canceled?: boolean
      message?: string
    }

export type ExportReviewResponseTablePayload = DocumentReadPayload & {
  docTitle?: string
}

export type ExportReviewResponseTableResult = {
  ok: true
  title: string
  markdown: string
  stats: {
    total: number
    accepted: number
    partiallyAccepted: number
    rejected: number
    pending: number
    resolved: number
  }
}

export type ImportDocumentToMarkdownPayload = {
  workspaceRoot: string
  /** Optional source file path (.docx / .pdf). If omitted, opens native file picker. */
  sourcePath?: string
}

export type ImportDocumentToMarkdownResult =
  | {
      ok: true
      canceled?: false
      markdownPath: string
      relativePath: string
      sourcePath: string
      extractedImages: number
      engine: string
      warnings: string[]
    }
  | {
      ok: false
      canceled?: boolean
      message?: string
    }
export type DocumentSemanticsPayload = DocumentReadPayload & { content?: string }
export type DocumentLinkState = MarkdownLink & {
  resolvedPath: string | null
  status: 'valid' | 'broken' | 'unsafe'
}
export type WorkspaceRelations = {
  nodes: Array<{ path: string; title: string }>
  edges: Array<{ from: string; to: string; line: number }>
  truncated: boolean
  skippedFiles: number
}
export type DocumentSemantics = {
  frontmatter: FrontmatterParseResult
  outgoing: DocumentLinkState[]
  backlinks: MarkdownLink[]
  relations: WorkspaceRelations
}
