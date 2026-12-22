import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import { parse as parseYaml } from 'yaml'
import type {
  CommentDisposition,
  CommentSeverity,
  DocumentConflict,
  CheckedDocumentWritePayload,
  CheckedDocumentWriteResult,
  DocumentHistoryEntry,
  DocumentHistoryListResult,
  DocumentHistoryPayload,
  DocumentReadPayload,
  DocumentRestorePayload,
  DocumentComment,
  DocumentCommentCreatePayload,
  DocumentCommentUpdatePayload,
  DocumentSemantics,
  DocumentSemanticsPayload,
  DocumentRevision,
  DocumentSnapshot,
  ExpertReviewComment,
  ExportReviewResponseTablePayload,
  ExportReviewResponseTableResult,
  FrontmatterParseResult,
  ImportDocxCommentsPayload,
  ImportDocxCommentsResult,
  ImportDocumentToMarkdownPayload,
  ImportDocumentToMarkdownResult,
  ImportedDocxComment,
  MarkdownLink,
  WorkspaceSearchResponse
} from '../../shared/write-document'
import type { DocumentEngineService } from './document-engine-service'
import { atomicWriteFile, runSerialized } from './durable-file'
import { expandHomePath } from './workspace-paths'
import { canonicalizeContainmentRoot, recheckContainedParent, resolveContainedPath } from './canonical-containment'
import { decodeWorkspaceTextBuffer } from './workspace-files'
import { invalidateWriteDocumentIndex, loadWriteDocumentIndex, WRITE_DOCUMENT_INDEX_LIMITS } from './write-document-index'

const MAX_SEARCH_RESULTS = 200
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024
const MAX_SIDECAR_BYTES = MAX_DOCUMENT_BYTES * 6 + 8192
const HISTORY_ID = /^\d{13}-[a-f0-9-]{36}$/
const COMMENT_ID = /^[a-f0-9-]{36}$/

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

async function documentTarget(path: string, workspaceRoot: string): Promise<{ root: string; path: string }> {
  const expandedRoot = expandHomePath(workspaceRoot)
  const root = await canonicalizeContainmentRoot(expandedRoot)
  const target = await resolveContainedPath({ root: expandedRoot, target: expandHomePath(path), expect: 'file', rejectFinalLink: true })
  return { root, path: target }
}

function detectBufferEncoding(bytes: Buffer): DocumentSnapshot['encoding'] {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8-bom'
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le'
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be'
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return 'utf-8'
  } catch {
    return 'gb18030'
  }
}

async function readRegularFile(path: string, maxBytes: number): Promise<{ content: string; size: number; modifiedAt: number; encoding: DocumentSnapshot['encoding'] }> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const metadata = await handle.stat()
    if (!metadata.isFile()) throw new Error('Document target is not a regular file.')
    if (metadata.size > maxBytes) throw new Error(`Document exceeds the ${maxBytes} byte read limit.`)
    const bytes = await handle.readFile()
    const encoding = detectBufferEncoding(bytes)
    const content = decodeWorkspaceTextBuffer(bytes) ?? bytes.toString('utf8')
    const size = Buffer.byteLength(content, 'utf8')
    if (size > maxBytes) throw new Error(`Document exceeds the ${maxBytes} byte read limit.`)
    return { content, size, modifiedAt: metadata.mtimeMs, encoding }
  } finally { await handle.close() }
}

function isContained(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

export function computeDocumentRevision(content: string, metadata?: { size?: number; modifiedAt?: number }): DocumentRevision {
  return {
    fingerprint: createHash('sha256').update(content, 'utf8').digest('hex'),
    size: metadata?.size ?? Buffer.byteLength(content, 'utf8'),
    modifiedAt: metadata?.modifiedAt ?? 0
  }
}

export function revisionsEqual(a: DocumentRevision | null | undefined, b: DocumentRevision | null | undefined): boolean {
  if (!a || !b) return a === b
  return a.fingerprint === b.fingerprint && a.size === b.size
}

export async function readDocumentSnapshot(path: string, workspaceRoot: string): Promise<DocumentSnapshot> {
  const target = await documentTarget(path, workspaceRoot)
  const file = await readRegularFile(target.path, MAX_DOCUMENT_BYTES)
  return {
    path: target.path,
    content: file.content,
    revision: computeDocumentRevision(file.content, file),
    encoding: file.encoding
  }
}

async function readCurrent(path: string, root: string): Promise<DocumentSnapshot | null> {
  try { return await readDocumentSnapshot(path, root) }
  catch (error) { if (isMissing(error)) return null; throw error }
}

class BaselineChangedError extends Error {
  constructor(readonly conflict: DocumentConflict) { super('Document changed while saving.') }
}

function conflictFor(path: string, expected: DocumentRevision | null, current: DocumentSnapshot | null, attemptedContent: string): DocumentConflict {
  return { path, expectedRevision: expected, currentRevision: current?.revision ?? null, currentContent: current?.content ?? null, attemptedContent }
}

export async function writeDocumentChecked(input: CheckedDocumentWritePayload): Promise<CheckedDocumentWriteResult> {
  try {
    if (Buffer.byteLength(input.content, 'utf8') > MAX_DOCUMENT_BYTES) return { ok: false, message: 'Document is too large to save safely.' }
    const target = await documentTarget(input.path, input.workspaceRoot)
    return await runSerialized(`document:${target.path}`, async () => {
      const current = await readCurrent(target.path, target.root)
      if (input.expectedRevision !== undefined && !revisionsEqual(input.expectedRevision, current?.revision ?? null)) {
        return { ok: false, conflict: conflictFor(target.path, input.expectedRevision, current, input.content) }
      }
      // A broken or unsafe history location must fail before any document mutation, including creation.
      const historyDir = (await sidecarDirectory(target.root, 'document-history', target.path, true))!
      if (current) {
        const latestFingerprint = await latestHistoryFingerprint(historyDir, target.path)
        if (latestFingerprint !== current.revision.fingerprint) {
          await appendHistory(target.root, current, 'external')
        }
      }
      await mkdir(dirname(target.path), { recursive: true })
      await atomicWriteFile(target.path, input.content, { beforeReplace: async () => {
        await recheckContainedParent(target.root, target.path)
        const latest = await readCurrent(target.path, target.root)
        if (!revisionsEqual(current?.revision ?? null, latest?.revision ?? null)) {
          throw new BaselineChangedError(conflictFor(target.path, current?.revision ?? null, latest, input.content))
        }
      } })
      const snapshot = await readDocumentSnapshot(target.path, target.root)
      invalidateWriteDocumentIndex(target.root, target.path)
      await appendHistory(target.root, snapshot, input.source ?? 'user')
      return { ok: true, snapshot }
    })
  } catch (error) {
    if (error instanceof BaselineChangedError) return { ok: false, conflict: error.conflict }
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** Sidecar directories may never be symbolic links, even when their target is contained. */
async function sidecarDirectory(root: string, kind: string, path: string, create: boolean): Promise<string | null> {
  const key = createHash('sha256').update(relative(root, path)).digest('hex')
  let current = root
  for (const segment of ['.workwise', kind, key]) {
    current = resolve(current, segment)
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Document sidecar directory must be a regular directory.')
    } catch (error) {
      if (!isMissing(error)) throw error
      if (!create) return null
      await recheckContainedParent(root, current)
      await mkdir(current).catch((mkdirError: NodeJS.ErrnoException) => { if (mkdirError.code !== 'EEXIST') throw mkdirError })
      const info = await lstat(current)
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Document sidecar directory must be a regular directory.')
    }
    await resolveContainedPath({ root, target: current, expect: 'directory', mustExist: true, rejectFinalLink: true })
  }
  return current
}

const MAX_HISTORY_ENTRIES_PER_DOCUMENT = 50

async function latestHistoryFingerprint(directory: string, path: string): Promise<string | null> {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    const latest = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && HISTORY_ID.test(entry.name.slice(0, -5)))
      .sort((a, b) => b.name.localeCompare(a.name))[0]
    if (!latest) return null
    const file = await readRegularFile(resolve(directory, latest.name), MAX_SIDECAR_BYTES)
    const parsed = validateHistoryEntry(JSON.parse(file.content), path)
    return parsed.revision.fingerprint
  } catch {
    return null
  }
}

const HISTORY_INDEX_FILENAME = '_index.json'

async function readHistoryMetadataIndex(directory: string, path: string): Promise<DocumentHistoryListResult['entries'] | null> {
  try {
    const file = await readRegularFile(resolve(directory, HISTORY_INDEX_FILENAME), MAX_SIDECAR_BYTES)
    const parsed = JSON.parse(file.content) as { version?: number; entries?: unknown[] }
    if (parsed?.version !== 1 || !Array.isArray(parsed.entries)) return null
    const valid: DocumentHistoryListResult['entries'] = []
    for (const item of parsed.entries) {
      const candidate = item as DocumentHistoryListResult['entries'][number]
      if (!candidate || !HISTORY_ID.test(candidate.id) || candidate.path !== path) continue
      if (!['user', 'agent', 'external', 'restore'].includes(candidate.source)) continue
      valid.push(candidate)
    }
    return valid
  } catch {
    return null
  }
}

async function writeHistoryMetadataIndex(directory: string, entries: DocumentHistoryListResult['entries']): Promise<void> {
  try {
    await atomicWriteFile(
      resolve(directory, HISTORY_INDEX_FILENAME),
      JSON.stringify({ version: 1, entries: entries.slice(0, 200) })
    )
  } catch {
    // Index cache is best-effort; full scan remains authoritative fallback.
  }
}

async function upsertHistoryMetadataIndex(directory: string, entry: DocumentHistoryEntry): Promise<void> {
  const { content: _content, ...summary } = entry
  const existing = (await readHistoryMetadataIndex(directory, entry.path)) ?? []
  const next = [summary, ...existing.filter((item) => item.id !== summary.id)]
    .sort((a, b) => b.id.localeCompare(a.id))
    .slice(0, MAX_HISTORY_ENTRIES_PER_DOCUMENT)
  await writeHistoryMetadataIndex(directory, next)
}

async function pruneOldHistoryEntries(directory: string): Promise<void> {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    const sorted = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json') && HISTORY_ID.test(entry.name.slice(0, -5)))
      .sort((a, b) => b.name.localeCompare(a.name))
    if (sorted.length <= MAX_HISTORY_ENTRIES_PER_DOCUMENT) return
    const { unlink } = await import('node:fs/promises')
    for (const stale of sorted.slice(MAX_HISTORY_ENTRIES_PER_DOCUMENT)) {
      await unlink(resolve(directory, stale.name)).catch(() => undefined)
    }
  } catch {
    // Non-fatal cleanup.
  }
}

async function appendHistory(root: string, snapshot: DocumentSnapshot, source: DocumentHistoryEntry['source']): Promise<DocumentHistoryEntry> {
  const directory = (await sidecarDirectory(root, 'document-history', snapshot.path, true))!
  const entry: DocumentHistoryEntry = { ...snapshot, id: `${Date.now()}-${randomUUID()}`, createdAt: new Date().toISOString(), source }
  const target = resolve(directory, `${entry.id}.json`)
  await atomicWriteFile(target, JSON.stringify(entry), { beforeReplace: async () => {
    await sidecarDirectory(root, 'document-history', snapshot.path, false)
    await recheckContainedParent(root, target)
    await resolveContainedPath({ root, target, expect: 'file', rejectFinalLink: true })
  } })
  await pruneOldHistoryEntries(directory)
  await upsertHistoryMetadataIndex(directory, entry)
  return entry
}

/** Register a completed candidate commit without rewriting a file an external editor may now own. */
export async function recordDocumentCommitHistory(workspaceRoot: string, snapshot: DocumentSnapshot, source: DocumentHistoryEntry['source'], operationKey: string): Promise<DocumentHistoryEntry> {
  const root = await canonicalizeContainmentRoot(expandHomePath(workspaceRoot))
  const path = await resolveContainedPath({ root, target: snapshot.path, expect: 'file', rejectFinalLink: true })
  if (!revisionsEqual(snapshot.revision, computeDocumentRevision(snapshot.content))) throw new Error('Invalid committed snapshot.')
  const digest = createHash('sha256').update(`${operationKey}:${source}:${snapshot.revision.fingerprint}`).digest('hex')
  const uuid = `${digest.slice(0,8)}-${digest.slice(8,12)}-${digest.slice(12,16)}-${digest.slice(16,20)}-${digest.slice(20,32)}`
  const id = `${String(Math.max(0,Math.trunc(snapshot.revision.modifiedAt))).padStart(13,'0')}-${uuid}`
  const directory = (await sidecarDirectory(root, 'document-history', path, true))!
  const target = resolve(directory, `${id}.json`)
  try { return validateHistoryEntry(JSON.parse((await readRegularFile(target,MAX_SIDECAR_BYTES)).content),path) }
  catch (error) { if (!isMissing(error)) throw error }
  const entry: DocumentHistoryEntry = { ...snapshot, path, id, source, createdAt:new Date().toISOString() }
  await atomicWriteFile(target,JSON.stringify(entry), { beforeReplace:async()=> { await recheckContainedParent(root,target); await resolveContainedPath({root,target,expect:'file',rejectFinalLink:true}) } })
  await pruneOldHistoryEntries(directory)
  await upsertHistoryMetadataIndex(directory, entry)
  invalidateWriteDocumentIndex(root, path)
  return entry
}

function validateHistoryEntry(value: unknown, path: string): DocumentHistoryEntry {
  const entry = value as DocumentHistoryEntry
  if (!entry || !HISTORY_ID.test(entry.id) || entry.path !== path || typeof entry.content !== 'string'
    || !['user', 'agent', 'external', 'restore'].includes(entry.source) || !Number.isFinite(Date.parse(entry.createdAt))
    || !revisionsEqual(entry.revision, computeDocumentRevision(entry.content))) throw new Error('Invalid document history entry.')
  return entry
}

export async function getDocumentHistoryEntry(input: DocumentHistoryPayload): Promise<DocumentHistoryEntry> {
  if (!HISTORY_ID.test(input.id)) throw new Error('Invalid history entry ID.')
  const target = await documentTarget(input.path, input.workspaceRoot)
  const directory = await sidecarDirectory(target.root, 'document-history', target.path, false)
  if (!directory) throw new Error('Document history entry was not found.')
  const file = await readRegularFile(resolve(directory, `${input.id}.json`), MAX_SIDECAR_BYTES)
  return validateHistoryEntry(JSON.parse(file.content), target.path)
}

export async function listDocumentHistory(input: DocumentReadPayload): Promise<DocumentHistoryListResult> {
  const target = await documentTarget(input.path, input.workspaceRoot)
  const directory = await sidecarDirectory(target.root, 'document-history', target.path, false)
  if (!directory) return { entries: [], total: 0, truncated: false, limit: 200 }
  const entries = await readdir(directory, { withFileTypes: true })
  const eligible = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json') && HISTORY_ID.test(entry.name.slice(0, -5))).sort((a, b) => b.name.localeCompare(a.name))
  const eligibleIds = new Set(eligible.map((entry) => entry.name.slice(0, -5)))
  const cachedIndex = await readHistoryMetadataIndex(directory, target.path)
  if (cachedIndex && cachedIndex.length === Math.min(eligible.length, 200) && cachedIndex.every((item) => eligibleIds.has(item.id))) {
    return { entries: cachedIndex, total: eligible.length, truncated: eligible.length > 200, limit: 200 }
  }
  const result: DocumentHistoryListResult['entries'] = []
  for (const entry of eligible.slice(0, 200)) {
    try {
      const file = await readRegularFile(resolve(directory, entry.name), MAX_SIDECAR_BYTES)
      const { content: _content, ...summary } = validateHistoryEntry(JSON.parse(file.content), target.path)
      result.push(summary)
    } catch {
      // Skip corrupted sidecar entry so one bad JSON file never bricks the History panel.
    }
  }
  await writeHistoryMetadataIndex(directory, result)
  return { entries: result, total: eligible.length, truncated: eligible.length > 200, limit: 200 }
}

export async function restoreDocumentHistory(input: DocumentRestorePayload): Promise<CheckedDocumentWriteResult> {
  const entry = await getDocumentHistoryEntry(input)
  return writeDocumentChecked({ ...input, content: entry.content, source: 'restore' })
}

export type {
  CommentSeverity,
  CommentDisposition,
  ExpertReviewComment,
  ImportedDocxComment
} from '../../shared/write-document'

export type ExpertReviewCommentCreatePayload = DocumentCommentCreatePayload
export type ExpertReviewCommentUpdatePayload = DocumentCommentUpdatePayload

export type RelocatedCommentAnchor = {
  from: number
  to: number
  text: string
  strategy: 'exact' | 'context' | 'paragraph-fingerprint' | 'nearest-occurrence'
}

const VALID_SEVERITIES = new Set<CommentSeverity>(['major', 'minor', 'suggestion'])
const VALID_DISPOSITIONS = new Set<CommentDisposition>(['pending', 'accepted', 'partially-accepted', 'rejected'])
const COMMENT_CONTEXT_CHARS = 48

function normalizeParagraphForFingerprint(paragraphText: string): string {
  return paragraphText.replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim()
}

export function computeParagraphFingerprint(paragraphText: string): string {
  return createHash('sha256').update(normalizeParagraphForFingerprint(paragraphText), 'utf8').digest('hex').slice(0, 24)
}

function paragraphSpanAtOffset(content: string, offset: number): { from: number; to: number; text: string } {
  const safeOffset = Math.max(0, Math.min(content.length, offset))
  const before = content.slice(0, safeOffset)
  const sepBefore = before.lastIndexOf('\n\n')
  const start = sepBefore >= 0 ? sepBefore + 2 : 0
  const sepAfter = content.indexOf('\n\n', safeOffset)
  const end = sepAfter >= 0 ? sepAfter : content.length
  return { from: start, to: end, text: content.slice(start, end) }
}

export function extractHeadingPathAtOffset(content: string, offset: number): string[] {
  const prefix = content.slice(0, Math.max(0, Math.min(content.length, offset))).replace(/\r\n?/g, '\n')
  const lines = prefix.split('\n')
  const stack: Array<{ level: number; text: string }> = []
  let inFence = false
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (!match) continue
    const level = match[1]!.length
    const text = match[2]!.trim()
    while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
      stack.pop()
    }
    stack.push({ level, text })
  }
  return stack.map((item) => item.text)
}

function allOccurrences(haystack: string, needle: string): number[] {
  if (!needle) return []
  const positions: number[] = []
  let cursor = 0
  while (cursor <= haystack.length) {
    const found = haystack.indexOf(needle, cursor)
    if (found < 0) break
    positions.push(found)
    cursor = found + Math.max(1, needle.length)
  }
  return positions
}

function closestPosition(positions: number[], targetOffset: number): number {
  return positions.reduce((best, pos) =>
    Math.abs(pos - targetOffset) < Math.abs(best - targetOffset) ? pos : best
  )
}

/**
 * 弹性批注重定位：接受前序批注修改导致字符偏移漂移时，按
 * 1) 精确 [from, to]
 * 2) prefixContext + text + suffixContext 上下文窗口
 * 3) 所在段落指纹 paragraphFingerprint
 * 4) 章节/全文最近匹配
 * 依次重定位，确保接受批注 #1 不会破坏批注 #2..#N。
 */
export function relocateCommentAnchor(
  content: string,
  comment: Pick<ExpertReviewComment, 'anchor' | 'prefixContext' | 'suffixContext' | 'paragraphFingerprint' | 'headingPath'>
): RelocatedCommentAnchor | null {
  const anchor = comment.anchor
  if (!anchor || typeof anchor.text !== 'string' || !anchor.text.length) return null
  const { from, to, text } = anchor

  // 1. 精确偏移匹配
  if (
    Number.isInteger(from) &&
    Number.isInteger(to) &&
    from >= 0 &&
    to > from &&
    to <= content.length &&
    content.slice(from, to) === text
  ) {
    return { from, to, text, strategy: 'exact' }
  }

  const targetOffset = Number.isFinite(from) ? Math.max(0, from) : 0
  const prefix = typeof comment.prefixContext === 'string' ? comment.prefixContext : ''
  const suffix = typeof comment.suffixContext === 'string' ? comment.suffixContext : ''

  // 2. 前后文窗口精确匹配（完整窗口 -> 半窗口）
  const contextCandidates: Array<{ pre: string; post: string }> = []
  if (prefix && suffix) contextCandidates.push({ pre: prefix, post: suffix })
  if (prefix.length >= 8 && suffix.length >= 8) {
    contextCandidates.push({ pre: prefix.slice(-16), post: suffix.slice(0, 16) })
  }
  if (prefix.length >= 4) contextCandidates.push({ pre: prefix.slice(-24), post: '' })
  if (suffix.length >= 4) contextCandidates.push({ pre: '', post: suffix.slice(0, 24) })

  for (const candidate of contextCandidates) {
    const pattern = `${candidate.pre}${text}${candidate.post}`
    const hits = allOccurrences(content, pattern)
    if (hits.length > 0) {
      const best = closestPosition(hits, Math.max(0, targetOffset - candidate.pre.length))
      const matchedFrom = best + candidate.pre.length
      return {
        from: matchedFrom,
        to: matchedFrom + text.length,
        text,
        strategy: 'context'
      }
    }
  }

  // 3. 段落指纹匹配
  if (comment.paragraphFingerprint) {
    const paragraphs: Array<{ from: number; text: string }> = []
    let cursor = 0
    while (cursor <= content.length) {
      const nextSep = content.indexOf('\n\n', cursor)
      const end = nextSep >= 0 ? nextSep : content.length
      paragraphs.push({ from: cursor, text: content.slice(cursor, end) })
      if (nextSep < 0) break
      cursor = nextSep + 2
    }
    const matchingParagraphs = paragraphs.filter(
      (p) => computeParagraphFingerprint(p.text) === comment.paragraphFingerprint
    )
    const fpPositions: number[] = []
    for (const para of matchingParagraphs) {
      for (const localIdx of allOccurrences(para.text, text)) {
        fpPositions.push(para.from + localIdx)
      }
    }
    if (fpPositions.length > 0) {
      const best = closestPosition(fpPositions, targetOffset)
      return { from: best, to: best + text.length, text, strategy: 'paragraph-fingerprint' }
    }
  }

  // 4. 章节优先 / 全文最近唯一出现
  const globalHits = allOccurrences(content, text)
  if (globalHits.length === 0) return null
  if (comment.headingPath?.length) {
    const wantedHeading = comment.headingPath.join(' > ')
    const sameSection = globalHits.filter(
      (pos) => extractHeadingPathAtOffset(content, pos).join(' > ') === wantedHeading
    )
    if (sameSection.length > 0) {
      const best = closestPosition(sameSection, targetOffset)
      return { from: best, to: best + text.length, text, strategy: 'nearest-occurrence' }
    }
  }
  const best = closestPosition(globalHits, targetOffset)
  return { from: best, to: best + text.length, text, strategy: 'nearest-occurrence' }
}

function validateComment(value: unknown, path: string): ExpertReviewComment {
  const comment = value as ExpertReviewComment
  if (!comment || !COMMENT_ID.test(comment.id) || comment.path !== path || typeof comment.text !== 'string'
    || !comment.anchor || !Number.isInteger(comment.anchor.from) || !Number.isInteger(comment.anchor.to)
    || comment.anchor.from < 0 || comment.anchor.to < comment.anchor.from || typeof comment.anchor.text !== 'string'
    || !['open', 'resolved'].includes(comment.status) || !Number.isFinite(Date.parse(comment.createdAt))
    || !Number.isFinite(Date.parse(comment.updatedAt))) throw new Error('Invalid document comment.')
  return comment
}

export async function listDocumentComments(input: DocumentReadPayload): Promise<ExpertReviewComment[]> {
  const target = await documentTarget(input.path, input.workspaceRoot)
  const directory = await sidecarDirectory(target.root, 'document-comments', target.path, false)
  if (!directory) return []
  const entries = await readdir(directory, { withFileTypes: true })
  const result: ExpertReviewComment[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || !COMMENT_ID.test(entry.name.slice(0, -5))) continue
    try {
      const file = await readRegularFile(resolve(directory, entry.name), MAX_SIDECAR_BYTES)
      result.push(validateComment(JSON.parse(file.content), target.path))
    } catch {
      // Skip corrupted comment entry so the remaining comments stay accessible.
    }
  }
  return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

async function persistComment(root: string, comment: ExpertReviewComment): Promise<void> {
  const directory = (await sidecarDirectory(root, 'document-comments', comment.path, true))!
  const target = resolve(directory, `${comment.id}.json`)
  await atomicWriteFile(target, JSON.stringify(comment), { beforeReplace: async () => {
    await sidecarDirectory(root, 'document-comments', comment.path, false)
    await resolveContainedPath({ root, target, expect: 'file', rejectFinalLink: true })
    await recheckContainedParent(root, target)
  } })
}

export async function createDocumentComment(input: ExpertReviewCommentCreatePayload): Promise<ExpertReviewComment> {
  if (!input.text.trim() || input.text.length > 20_000) throw new Error('Comment text must contain 1–20000 characters.')
  const snapshot = await readDocumentSnapshot(input.path, input.workspaceRoot)
  const { from, to, text } = input.anchor
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > snapshot.content.length
    || snapshot.content.slice(from, to) !== text) throw new Error('The selected text has changed. Select it again before adding a comment.')
  const now = new Date().toISOString()
  const para = paragraphSpanAtOffset(snapshot.content, from)
  const headingPath = input.headingPath ?? extractHeadingPathAtOffset(snapshot.content, from)
  const prefixContext = input.prefixContext ?? snapshot.content.slice(Math.max(0, from - COMMENT_CONTEXT_CHARS), from)
  const suffixContext = input.suffixContext ?? snapshot.content.slice(to, Math.min(snapshot.content.length, to + COMMENT_CONTEXT_CHARS))
  const paragraphFingerprint = input.paragraphFingerprint ?? computeParagraphFingerprint(para.text)
  const comment: ExpertReviewComment = {
    id: randomUUID(),
    path: snapshot.path,
    text: input.text.trim(),
    anchor: { ...input.anchor },
    status: 'open',
    createdAt: now,
    updatedAt: now,
    headingPath,
    paragraphFingerprint,
    prefixContext,
    suffixContext,
    ...(typeof input.reviewer === 'string' && input.reviewer.trim() ? { reviewer: input.reviewer.trim().slice(0, 120) } : {}),
    ...(typeof input.authorRole === 'string' && input.authorRole.trim() ? { authorRole: input.authorRole.trim().slice(0, 120) } : {}),
    ...(typeof input.reviewRound === 'number' && Number.isInteger(input.reviewRound) && input.reviewRound > 0 ? { reviewRound: input.reviewRound } : {}),
    ...(input.severity && VALID_SEVERITIES.has(input.severity) ? { severity: input.severity } : {}),
    ...(typeof input.category === 'string' && input.category.trim() ? { category: input.category.trim().slice(0, 80) } : {}),
    ...(input.disposition && VALID_DISPOSITIONS.has(input.disposition) ? { disposition: input.disposition } : { disposition: 'pending' }),
    ...(typeof input.responseNote === 'string' && input.responseNote.trim() ? { responseNote: input.responseNote.trim().slice(0, 20_000) } : {}),
    ...(typeof input.resolution === 'string' && input.resolution.trim() ? { resolution: input.resolution.trim().slice(0, 20_000) } : {}),
    ...(typeof input.revisedLocation === 'string' && input.revisedLocation.trim() ? { revisedLocation: input.revisedLocation.trim().slice(0, 500) } : {}),
    ...(typeof input.standardRef === 'string' && input.standardRef.trim() ? { standardRef: input.standardRef.trim().slice(0, 240) } : {})
  }
  const root = await canonicalizeContainmentRoot(expandHomePath(input.workspaceRoot))
  await persistComment(root, comment)
  return comment
}

export async function updateDocumentComment(input: ExpertReviewCommentUpdatePayload): Promise<ExpertReviewComment> {
  if (!COMMENT_ID.test(input.id) || (input.status !== undefined && !['open', 'resolved'].includes(input.status))) {
    throw new Error('Invalid document comment update.')
  }
  const target = await documentTarget(input.path, input.workspaceRoot)
  return runSerialized(`comment:${target.path}:${input.id}`, async () => {
    const current = (await listDocumentComments(input)).find((comment) => comment.id === input.id)
    if (!current) throw new Error('Document comment was not found.')
    const updated: ExpertReviewComment = {
      ...current,
      status: input.status ?? current.status,
      updatedAt: new Date().toISOString(),
      ...(Array.isArray(input.headingPath) ? { headingPath: input.headingPath.map((s) => String(s).trim().slice(0, 240)).filter(Boolean).slice(0, 12) } : {}),
      ...(typeof input.prefixContext === 'string' ? { prefixContext: input.prefixContext.slice(0, 240) } : {}),
      ...(typeof input.suffixContext === 'string' ? { suffixContext: input.suffixContext.slice(0, 240) } : {}),
      ...(typeof input.paragraphFingerprint === 'string' ? { paragraphFingerprint: input.paragraphFingerprint.slice(0, 64) } : {}),
      ...(typeof input.reviewer === 'string' ? { reviewer: input.reviewer.trim().slice(0, 120) || undefined } : {}),
      ...(typeof input.authorRole === 'string' ? { authorRole: input.authorRole.trim().slice(0, 120) || undefined } : {}),
      ...(typeof input.reviewRound === 'number' && Number.isInteger(input.reviewRound) && input.reviewRound > 0 ? { reviewRound: input.reviewRound } : {}),
      ...(input.severity && VALID_SEVERITIES.has(input.severity) ? { severity: input.severity } : {}),
      ...(typeof input.category === 'string' ? { category: input.category.trim().slice(0, 80) || undefined } : {}),
      ...(input.disposition && VALID_DISPOSITIONS.has(input.disposition) ? { disposition: input.disposition } : {}),
      ...(typeof input.responseNote === 'string' ? { responseNote: input.responseNote.trim().slice(0, 20_000) || undefined } : {}),
      ...(typeof input.resolution === 'string' ? { resolution: input.resolution.trim().slice(0, 20_000) || undefined } : {}),
      ...(typeof input.revisedLocation === 'string' ? { revisedLocation: input.revisedLocation.trim().slice(0, 500) || undefined } : {}),
      ...(typeof input.standardRef === 'string' ? { standardRef: input.standardRef.trim().slice(0, 240) || undefined } : {})
    }
    await persistComment(target.root, updated)
    return updated
  })
}

/**
 * 解析 Word `.docx` 文件中的 `word/comments.xml` 批注（并尽量从 `word/document.xml`
 * 的 `commentRangeStart` / `commentRangeEnd` 提取被批注原文摘录）。
 */
export async function importDocxComments(docxBuffer: Buffer): Promise<ImportedDocxComment[]> {
  const zip = await JSZip.loadAsync(docxBuffer)
  const commentsFile = zip.file('word/comments.xml')
  if (!commentsFile) return []

  const commentsXml = await commentsFile.async('string')
  const parser = new DOMParser()
  const commentsDoc = parser.parseFromString(commentsXml, 'application/xml')

  // 从 word/document.xml 提取每个 commentId 对应的批注选区文本
  const quotedById = new Map<string, string>()
  const documentFile = zip.file('word/document.xml')
  if (documentFile) {
    const docXml = await documentFile.async('string')
    const rangeRegex = /<w:commentRangeStart\b[^>]*w:id="([^"]+)"[^>]*\/?>([\s\S]*?)<w:commentRangeEnd\b[^>]*w:id="\1"[^>]*\/?>/g
    for (const match of docXml.matchAll(rangeRegex)) {
      const id = match[1]
      const fragment = match[2] ?? ''
      const texts = [...fragment.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)]
        .map((m) => m[1]!.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&'))
        .join('')
        .trim()
      if (id && texts) quotedById.set(id, texts)
    }
  }

  const results: ImportedDocxComment[] = []
  const commentNodes = Array.from(commentsDoc.getElementsByTagName('w:comment'))
  for (const node of commentNodes) {
    const commentId = node.getAttribute('w:id') ?? ''
    const author = (node.getAttribute('w:author') ?? '评审专家').trim() || '评审专家'
    const date = node.getAttribute('w:date') ?? undefined
    const paragraphs = Array.from(node.getElementsByTagName('w:p'))
    const text = (paragraphs.length > 0
      ? paragraphs.map((p) =>
          Array.from(p.getElementsByTagName('w:t')).map((t) => t.textContent ?? '').join('')
        ).join('\n')
      : Array.from(node.getElementsByTagName('w:t')).map((t) => t.textContent ?? '').join('')
    ).trim()
    if (!text) continue
    results.push({
      commentId,
      author,
      ...(date ? { date } : {}),
      text,
      ...(quotedById.has(commentId) ? { quotedText: quotedById.get(commentId) } : {})
    })
  }
  return results
}

function escapeResponseCell(value: string | undefined): string {
  return (value ?? '—').replaceAll('|', '\\|').replace(/\r?\n+/g, '<br/>').trim() || '—'
}

const DISPOSITION_LABELS: Record<CommentDisposition, string> = {
  pending: '待处理',
  accepted: '已采纳',
  'partially-accepted': '部分采纳',
  rejected: '未采纳（附说明）'
}

const SEVERITY_LABELS: Record<CommentSeverity, string> = {
  major: '严重 / 必改',
  minor: '一般',
  suggestion: '建议'
}

/**
 * 生成标准中文《内审/专家评审意见回复表》（Markdown 与 DOCX-ready 文本）。
 * 签署栏默认保持空白，不代签。
 */
export function exportReviewResponseTable(
  comments: readonly ExpertReviewComment[],
  docTitle: string
): {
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
} {
  const cleanTitle = docTitle.trim() || '工程技术文件'
  const tableTitle = `${cleanTitle} — 内审/专家评审意见回复表`
  const dateStr = new Date().toISOString().slice(0, 10)
  const stats = {
    total: comments.length,
    accepted: comments.filter((c) => c.disposition === 'accepted').length,
    partiallyAccepted: comments.filter((c) => c.disposition === 'partially-accepted').length,
    rejected: comments.filter((c) => c.disposition === 'rejected').length,
    pending: comments.filter((c) => !c.disposition || c.disposition === 'pending').length,
    resolved: comments.filter((c) => c.status === 'resolved').length
  }

  const rows = comments.map((item, idx) => {
    const roundLabel = item.reviewRound ? `第 ${item.reviewRound} 轮` : '第 1 轮'
    const sectionPath = item.headingPath?.length ? item.headingPath.join(' / ') : '正文'
    const reviewer = item.reviewer || '内部/专家评审'
    const severity = item.severity ? SEVERITY_LABELS[item.severity] : '一般'
    const quote = item.anchor?.text ? item.anchor.text.slice(0, 80) : '—'
    const disposition = DISPOSITION_LABELS[item.disposition ?? 'pending']
    const response = item.responseNote || item.resolution || (item.status === 'resolved' ? '已按意见修订' : '待补充回复说明')
    const revisedLoc = item.revisedLocation || sectionPath
    const statusLabel = item.status === 'resolved' ? '已闭环' : '待闭环'
    return `| ${idx + 1} | ${roundLabel} | ${escapeResponseCell(sectionPath)} | ${escapeResponseCell(reviewer)} | ${severity} | ${escapeResponseCell(quote)} | ${escapeResponseCell(item.text)} | ${disposition} | ${escapeResponseCell(response)} | ${escapeResponseCell(revisedLoc)} | ${statusLabel} |`
  })

  const markdown = [
    '---',
    `title: "${tableTitle}"`,
    `date: "${dateStr}"`,
    'version: "V1.0"',
    'signoffRoles:',
    '  preparedBy: ""',
    '  checkedBy: ""',
    '  reviewedBy: ""',
    '  approvedBy: ""',
    '---',
    '',
    `# ${tableTitle}`,
    '',
    `- **文档名称**：${cleanTitle}`,
    `- **汇总日期**：${dateStr}`,
    `- **意见统计**：共 ${stats.total} 条（已采纳 ${stats.accepted} 条、部分采纳 ${stats.partiallyAccepted} 条、未采纳 ${stats.rejected} 条、待处理 ${stats.pending} 条；已闭环 ${stats.resolved} 条）。`,
    '',
    '<!-- landscape:start -->',
    '',
    '表 1 内审 / 专家评审意见逐条回复表',
    '',
    '| 序号 | 轮次 | 章节位置 | 评审人 | 严重度 | 原文摘录 | 评审意见 | 处理结论 | 修改说明 / 回复 | 修改后位置 | 闭环状态 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...(rows.length > 0 ? rows : ['| — | — | — | — | — | — | 当前暂无评审意见记录 | — | — | — | — |']),
    '',
    '<!-- landscape:end -->',
    '',
    '## 评审复核签署栏（保留空白）',
    '',
    '| 签署角色 | 姓名 | 执业资格 / 职称 | 日期 | 签字 |',
    '| --- | --- | --- | --- | --- |',
    '| 编制 / 修改人 |  |  |  |  |',
    '| 校核人 |  |  |  |  |',
    '| 评审组长 / 审核人 |  |  |  |  |',
    '| 批准人 |  |  |  |  |',
    ''
  ].join('\n')

  return { title: tableTitle, markdown, stats }
}

/**
 * IPC-backed DOCX comment importer: parses a `.docx` file (from path or base64),
 * anchors every comment onto the active Markdown document, persists anchored items
 * into the JSON sidecar with full ExpertReviewComment metadata, and returns both
 * persisted and unanchored comments.
 */
export async function importDocxCommentsForDocument(
  payload: ImportDocxCommentsPayload
): Promise<ImportDocxCommentsResult> {
  try {
    let buffer: Buffer
    if (typeof payload.docxBase64 === 'string' && payload.docxBase64.trim()) {
      buffer = Buffer.from(payload.docxBase64.trim(), 'base64')
    } else if (typeof payload.docxPath === 'string' && payload.docxPath.trim()) {
      buffer = await readFile(expandHomePath(payload.docxPath.trim()))
    } else {
      return { ok: false, message: 'No .docx file was provided.' }
    }
    const imported = await importDocxComments(buffer)
    if (imported.length === 0) {
      return { ok: true, imported: [], persisted: [], unanchored: [] }
    }
    const snapshot = await readDocumentSnapshot(payload.path, payload.workspaceRoot)
    const round = typeof payload.reviewRound === 'number' && Number.isInteger(payload.reviewRound) && payload.reviewRound > 0
      ? payload.reviewRound
      : 1
    const persisted: ExpertReviewComment[] = []
    const unanchored: ImportedDocxComment[] = []

    for (const entry of imported) {
      const quoted = entry.quotedText?.trim() ?? ''
      let matchedFrom = quoted ? snapshot.content.indexOf(quoted) : -1
      let matchedText = quoted
      if (matchedFrom < 0 && quoted.length >= 8) {
        const snippet = quoted.slice(0, Math.min(32, quoted.length))
        const partialIdx = snapshot.content.indexOf(snippet)
        if (partialIdx >= 0) {
          matchedFrom = partialIdx
          matchedText = snippet
        }
      }
      if (matchedFrom >= 0 && matchedText.length > 0) {
        const created = await createDocumentComment({
          workspaceRoot: payload.workspaceRoot,
          path: payload.path,
          text: entry.text,
          anchor: {
            from: matchedFrom,
            to: matchedFrom + matchedText.length,
            text: matchedText
          },
          reviewer: entry.author,
          reviewRound: entry.reviewRound ?? round,
          severity: 'minor',
          disposition: 'pending'
        })
        persisted.push(created)
      } else {
        unanchored.push({ ...entry, reviewRound: entry.reviewRound ?? round })
      }
    }
    return { ok: true, imported, persisted, unanchored }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

export async function exportReviewResponseTableForDocument(
  payload: ExportReviewResponseTablePayload
): Promise<ExportReviewResponseTableResult> {
  const comments = await listDocumentComments({
    workspaceRoot: payload.workspaceRoot,
    path: payload.path
  })
  let docTitle = payload.docTitle?.trim() || ''
  if (!docTitle) {
    try {
      const snapshot = await readDocumentSnapshot(payload.path, payload.workspaceRoot)
      const fm = parseMarkdownFrontmatter(snapshot.content)
      docTitle =
        (typeof fm.data.title === 'string' && fm.data.title.trim()) ||
        fm.body.match(/^#\s+(.+)$/m)?.[1]?.trim() ||
        basename(snapshot.path, extname(snapshot.path))
    } catch {
      docTitle = basename(payload.path, extname(payload.path))
    }
  }
  const exported = exportReviewResponseTable(comments, docTitle)
  return { ok: true, ...exported }
}

function sanitizeImportedSlug(rawName: string): string {
  const cleaned = rawName
    .replace(/[\\/:*?"<>|\r\n]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64)
  return cleaned || `imported-${Date.now()}`
}

async function fallbackExtractDocxToMarkdown(
  docxPath: string,
  imgDirAbs: string,
  imgRelPrefix: string
): Promise<{ markdown: string; extractedImages: number }> {
  const zip = await JSZip.loadAsync(await readFile(docxPath))
  const docXml = await zip.file('word/document.xml')?.async('string')
  if (!docXml) throw new Error('Invalid .docx archive: missing word/document.xml')
  const parser = new DOMParser()
  const doc = parser.parseFromString(docXml, 'application/xml')
  const relsXml = await zip.file('word/_rels/document.xml.rels')?.async('string')
  const relTargetById = new Map<string, string>()
  if (relsXml) {
    const relsDoc = parser.parseFromString(relsXml, 'application/xml')
    for (const rel of Array.from(relsDoc.getElementsByTagName('Relationship'))) {
      const id = rel.getAttribute('Id')
      const target = rel.getAttribute('Target')
      if (id && target) relTargetById.set(id, target)
    }
  }

  let extractedImages = 0
  const savedMedia = new Map<string, string>()
  const extractImageRel = async (relId: string): Promise<string | null> => {
    const target = relTargetById.get(relId)
    if (!target) return null
    const zipEntryPath = target.startsWith('/') ? target.slice(1) : `word/${target.replace(/^\.\//, '')}`
    if (savedMedia.has(zipEntryPath)) return savedMedia.get(zipEntryPath)!
    const entry = zip.file(zipEntryPath)
    if (!entry) return null
    const bytes = await entry.async('nodebuffer')
    const ext = extname(zipEntryPath) || '.png'
    extractedImages += 1
    const fileName = `fig-${String(extractedImages).padStart(2, '0')}${ext}`
    await mkdir(imgDirAbs, { recursive: true })
    await atomicWriteFile(join(imgDirAbs, fileName), bytes)
    const relPath = `${imgRelPrefix}/${fileName}`
    savedMedia.set(zipEntryPath, relPath)
    return relPath
  }

  const lines: string[] = []
  const body = doc.getElementsByTagName('w:body')[0]
  const children = body ? Array.from(body.childNodes) : []
  for (const node of children) {
    if (node.nodeType !== 1) continue
    type XmlElementLike = {
      tagName: string
      textContent: string | null
      getAttribute: (attr: string) => string | null
      getElementsByTagName: (name: string) => ArrayLike<XmlElementLike>
    }
    const el = node as unknown as XmlElementLike
    if (el.tagName === 'w:p') {
      const pStyle = el.getElementsByTagName('w:pStyle')[0]?.getAttribute('w:val') ?? ''
      const headingMatch = /^(?:Heading|标题)(\d)$/i.exec(pStyle)
      const blips = Array.from(el.getElementsByTagName('a:blip'))
      for (const blip of blips) {
        const embedId = blip.getAttribute('r:embed')
        if (embedId) {
          const imgPath = await extractImageRel(embedId)
          if (imgPath) lines.push(`![插图 ${extractedImages}](${imgPath})`, '')
        }
      }
      const text = Array.from(el.getElementsByTagName('w:t'))
        .map((t) => t.textContent ?? '')
        .join('')
        .trim()
      if (!text) continue
      if (headingMatch) {
        const level = Math.max(1, Math.min(6, Number(headingMatch[1])))
        lines.push(`${'#'.repeat(level)} ${text}`, '')
      } else {
        lines.push(text, '')
      }
    } else if (el.tagName === 'w:tbl') {
      const trs = Array.from(el.getElementsByTagName('w:tr'))
      const rows = trs.map((tr) =>
        Array.from(tr.getElementsByTagName('w:tc')).map((tc) =>
          Array.from(tc.getElementsByTagName('w:t'))
            .map((t) => t.textContent ?? '')
            .join('')
            .replace(/\s+/g, ' ')
            .replaceAll('|', '\\|')
            .trim()
        )
      ).filter((row) => row.length > 0)
      if (rows.length > 0) {
        const colCount = Math.max(...rows.map((r) => r.length))
        const padRow = (row: string[]): string[] => [...row, ...Array(Math.max(0, colCount - row.length)).fill('')]
        const header = padRow(rows[0]!)
        lines.push(`| ${header.join(' | ')} |`)
        lines.push(`| ${header.map(() => '---').join(' | ')} |`)
        for (const row of rows.slice(1)) {
          lines.push(`| ${padRow(row).join(' | ')} |`)
        }
        lines.push('')
      }
    }
  }

  return { markdown: `${lines.join('\n').trim()}\n`, extractedImages }
}

/**
 * One-click import of a `.docx` or `.pdf` document into editable Markdown inside the workspace.
 * Reuses `DocumentEngineService.parse()` (MarkItDown / MinerU / OCR) and extracts embedded images
 * into `img/<slug>/`, falling back to direct OOXML extraction for `.docx` if the sidecar is unavailable.
 */
export async function importDocumentToEditableMarkdown(
  payload: ImportDocumentToMarkdownPayload,
  options?: {
    documentEngineService?: DocumentEngineService
    unlimitedOcrServerUrl?: string
  }
): Promise<ImportDocumentToMarkdownResult> {
  try {
    if (!payload.sourcePath?.trim()) {
      return { ok: false, canceled: true }
    }
    const workspaceRoot = await canonicalizeContainmentRoot(expandHomePath(payload.workspaceRoot))
    const rawSourcePath = expandHomePath(payload.sourcePath.trim())
    const ext = extname(rawSourcePath).toLowerCase()
    if (ext !== '.docx' && ext !== '.pdf') {
      return { ok: false, message: '仅支持导入 .docx 或 .pdf 文档。' }
    }

    const baseName = basename(rawSourcePath, ext)
    const slug = sanitizeImportedSlug(baseName)
    let sourceRelPath: string
    let stagedCopyPath: string | null = null

    if (isContained(workspaceRoot, rawSourcePath)) {
      sourceRelPath = relative(workspaceRoot, rawSourcePath).split(sep).join('/')
    } else {
      const stageDir = resolve(workspaceRoot, '.workwise', 'imports')
      await mkdir(stageDir, { recursive: true })
      stagedCopyPath = resolve(stageDir, `${slug}-${Date.now()}${ext}`)
      await copyFile(rawSourcePath, stagedCopyPath)
      sourceRelPath = relative(workspaceRoot, stagedCopyPath).split(sep).join('/')
    }

    const imgRelPrefix = `img/${slug}`
    const imgDirAbs = resolve(workspaceRoot, 'img', slug)
    let markdown = ''
    let extractedImages = 0
    let engine = 'ooxml-fallback'
    const warnings: string[] = []

    if (options?.documentEngineService) {
      try {
        const parsed = await options.documentEngineService.parse({
          workspaceRoot,
          relativePath: sourceRelPath,
          mode: 'auto',
          idempotencyKey: `write-import-${slug}-${Date.now()}`,
          unlimitedOcrServerUrl: options.unlimitedOcrServerUrl
        })
        markdown = parsed.markdown
        engine = parsed.engine
        warnings.push(...parsed.warnings)
        for (const media of parsed.media) {
          try {
            const mediaAbs = resolve(workspaceRoot, media.relativePath)
            const fileName = basename(media.relativePath)
            await mkdir(imgDirAbs, { recursive: true })
            const destAbs = join(imgDirAbs, fileName)
            await copyFile(mediaAbs, destAbs)
            const nextRel = `${imgRelPrefix}/${fileName}`
            markdown = markdown.replaceAll(media.relativePath, nextRel)
            extractedImages += 1
          } catch {
            // Skip unreadable media references without failing the markdown import.
          }
        }
      } catch (parseError) {
        if (ext !== '.docx') {
          throw parseError
        }
        warnings.push(`文档解析引擎降级为本地 DOCX 提取：${parseError instanceof Error ? parseError.message : String(parseError)}`)
      }
    }

    if (!markdown.trim() && ext === '.docx') {
      const fallback = await fallbackExtractDocxToMarkdown(stagedCopyPath ?? rawSourcePath, imgDirAbs, imgRelPrefix)
      markdown = fallback.markdown
      extractedImages = fallback.extractedImages
      engine = 'ooxml-fallback'
    }

    if (!markdown.trim()) {
      return { ok: false, message: '未能从该文档中提取到可编辑文本内容。' }
    }

    // Also copy images from .docx if documentEngineService returned text without media
    if (ext === '.docx' && extractedImages === 0) {
      try {
        const zip = await JSZip.loadAsync(await readFile(stagedCopyPath ?? rawSourcePath))
        const mediaFiles = Object.keys(zip.files).filter((name) => /^word\/media\/.+\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(name))
        if (mediaFiles.length > 0) {
          await mkdir(imgDirAbs, { recursive: true })
          const appendedRefs: string[] = []
          for (const entryName of mediaFiles) {
            const bytes = await zip.file(entryName)?.async('nodebuffer')
            if (!bytes) continue
            extractedImages += 1
            const fileName = basename(entryName)
            await atomicWriteFile(join(imgDirAbs, fileName), bytes)
            const relImg = `${imgRelPrefix}/${fileName}`
            if (!markdown.includes(fileName)) {
              appendedRefs.push(`![提取图片 ${extractedImages}](${relImg})`)
            }
          }
          if (appendedRefs.length > 0) {
            markdown = `${markdown.trimEnd()}\n\n## 提取图片附录\n\n${appendedRefs.join('\n\n')}\n`
          }
        }
      } catch {
        // Non-fatal image extraction.
      }
    }

    const frontmatterBlock = [
      '---',
      `title: "${baseName.replaceAll('"', '\\"')}"`,
      `importedFrom: "${basename(rawSourcePath).replaceAll('"', '\\"')}"`,
      `importedAt: "${new Date().toISOString()}"`,
      `importEngine: "${engine}"`,
      '---',
      ''
    ].join('\n')
    const finalMarkdown = markdown.trimStart().startsWith('---')
      ? markdown
      : `${frontmatterBlock}\n${markdown.trimStart()}`

    // Pick a non-clobbering destination .md path in workspaceRoot
    let candidateName = `${baseName}.md`
    for (let suffix = 2; suffix < 100; suffix += 1) {
      try {
        await lstat(resolve(workspaceRoot, candidateName))
        candidateName = `${baseName}-${suffix}.md`
      } catch (err) {
        if (isMissing(err)) break
        throw err
      }
    }
    const targetPath = resolve(workspaceRoot, candidateName)
    await writeDocumentChecked({
      workspaceRoot,
      path: targetPath,
      content: finalMarkdown,
      source: 'user'
    })

    return {
      ok: true,
      markdownPath: targetPath,
      relativePath: relative(workspaceRoot, targetPath).split(sep).join('/'),
      sourcePath: rawSourcePath,
      extractedImages,
      engine,
      warnings
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** Copy metadata to the new identity before an internal rename; old records remain available for recovery. */
export async function relocateDocumentSidecars(input: { workspaceRoot: string; previousPath: string; path: string }): Promise<void> {
  const root = await canonicalizeContainmentRoot(expandHomePath(input.workspaceRoot))
  const previousPath = await resolveContainedPath({ root: input.workspaceRoot, target: input.previousPath, expect: 'any', rejectFinalLink: true })
  const nextPath = await resolveContainedPath({ root: input.workspaceRoot, target: input.path, expect: 'any', rejectFinalLink: true })
  if (previousPath === nextPath) return
  const metadataRoot = resolve(root, '.workwise')
  try {
    const info = await lstat(metadataRoot)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Document sidecar directory must be a regular directory.')
  } catch (error) { if (isMissing(error)) return; throw error }
  for (const kind of ['document-history', 'document-comments']) {
    const base = resolve(metadataRoot, kind)
    let directories
    try {
      await resolveContainedPath({ root, target: base, mustExist: true, expect: 'directory', rejectFinalLink: true })
      directories = await readdir(base, { withFileTypes: true })
    } catch (error) { if (isMissing(error)) continue; throw error }
    for (const directory of directories) {
      if (!directory.isDirectory() || !/^[a-f0-9]{64}$/.test(directory.name)) continue
      const sourceDirectory = resolve(base, directory.name)
      const files = await readdir(sourceDirectory, { withFileTypes: true })
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue
        if (kind === 'document-history' ? !HISTORY_ID.test(file.name.slice(0, -5)) : !COMMENT_ID.test(file.name.slice(0, -5))) continue
        const record = JSON.parse((await readRegularFile(resolve(sourceDirectory, file.name), MAX_SIDECAR_BYTES)).content) as DocumentHistoryEntry | DocumentComment
        if (typeof record.path !== 'string' || !isContained(previousPath, record.path)) continue
        const newDocumentPath = resolve(nextPath, relative(previousPath, record.path))
        if (kind === 'document-history') validateHistoryEntry(record, record.path)
        else validateComment(record, record.path)
        const destination = (await sidecarDirectory(root, kind, newDocumentPath, true))!
        const target = resolve(destination, file.name)
        // The copied record keeps its immutable identity and timestamp. Existing matching
        // IDs may already have arrived via a prior interrupted rename; never replace them.
        try { await lstat(target); continue } catch (error) { if (!isMissing(error)) throw error }
        await atomicWriteFile(target, JSON.stringify({ ...record, path: newDocumentPath }), { beforeReplace: async () => {
          await sidecarDirectory(root, kind, newDocumentPath, false)
          await recheckContainedParent(root, target)
          await resolveContainedPath({ root, target, expect: 'file', rejectFinalLink: true })
        } })
      }
    }
  }
  invalidateWriteDocumentIndex(root)
}

export function parseMarkdownFrontmatter(content: string): FrontmatterParseResult {
  const bomOffset = content.startsWith('\uFEFF') ? 1 : 0
  const normalized = content.slice(bomOffset)
  if (!normalized.startsWith('---')) return { data: {}, body: content, raw: '', startOffset: 0, endOffset: 0 }
  const firstBreak = normalized.indexOf('\n')
  if (firstBreak < 0 || normalized.slice(0, firstBreak).trim() !== '---') {
    return { data: {}, body: content, raw: '', startOffset: 0, endOffset: 0 }
  }
  const matcher = /\n(?:---|\.\.\.)[ \t]*\r?(?:\n|$)/g
  matcher.lastIndex = firstBreak
  const match = matcher.exec(normalized)
  if (!match) return { data: {}, body: content, raw: '', startOffset: 0, endOffset: 0, error: 'Frontmatter is not closed.' }
  const endOffset = match.index + match[0].length + bomOffset
  const raw = normalized.slice(firstBreak + 1, match.index)
  try {
    const parsed = parseYaml(raw, { maxAliasCount: 100 })
    if (parsed != null && (typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error('Frontmatter must be a YAML field mapping.')
    const data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
    return { data, body: content.slice(endOffset), raw, startOffset: bomOffset, endOffset }
  } catch (error) {
    return {
      data: {},
      body: content.slice(endOffset),
      raw,
      startOffset: bomOffset,
      endOffset,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

function lineAt(content: string, offset: number): number {
  return content.slice(0, offset).split('\n').length
}

export function extractMarkdownLinks(content: string, sourcePath: string): MarkdownLink[] {
  const links: MarkdownLink[] = []
  const frontmatter = parseMarkdownFrontmatter(content)
  const mask = (value: string): string => value.replace(/[^\r\n]/g, ' ')
  const body = mask(content.slice(0, frontmatter.endOffset)) + content.slice(frontmatter.endOffset)
  const visible = body.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*(?:\n|$)/gm, mask).replace(/(`+)[\s\S]*?\1/g, mask)
  const markdownPattern = /!?(?:\[([^\]]*)\])\((<[^>]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\)/g
  for (const match of visible.matchAll(markdownPattern)) {
    const target = match[2].trim().replace(/^<|>$/g, '')
    if (!target || /^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(target)) continue
    links.push({ sourcePath, target, label: match[1] || undefined, kind: 'markdown', line: lineAt(content, match.index ?? 0) })
  }
  const wikiPattern = /!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g
  for (const match of visible.matchAll(wikiPattern)) {
    const target = match[1].trim()
    if (!target) continue
    links.push({ sourcePath, target, label: match[2]?.trim() || undefined, kind: 'wiki', line: lineAt(content, match.index ?? 0) })
  }
  return links.sort((a, b) => a.line - b.line)
}

export function resolveDocumentLink(sourcePath: string, target: string, workspaceRoot: string): string | null {
  let clean: string
  try { clean = decodeURIComponent(target.split('#', 1)[0].split('?', 1)[0]).trim() } catch { return null }
  if (!clean || clean.includes('\0') || clean.includes('\\') || /^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(clean)) return null
  const root = resolve(workspaceRoot)
  const candidate = clean.startsWith('/') ? resolve(root, `.${clean}`) : resolve(dirname(sourcePath), clean)
  if (!isContained(root, candidate)) return null
  return candidate
}

export function buildBacklinks(files: Array<{ path: string; content: string }>, workspaceRoot: string): Map<string, MarkdownLink[]> {
  const result = new Map<string, MarkdownLink[]>()
  for (const file of files) {
    for (const link of extractMarkdownLinks(file.content, file.path)) {
      const target = resolveDocumentLink(file.path, link.target, workspaceRoot)
      if (!target) continue
      const current = result.get(target) ?? []
      current.push(link)
      result.set(target, current)
    }
  }
  return result
}

function documentTitle(path: string, content: string): string {
  const metadata = parseMarkdownFrontmatter(content)
  return typeof metadata.data.title === 'string' ? metadata.data.title : metadata.body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? basename(path)
}

export async function searchWorkspaceDocuments(input: { workspaceRoot: string; query: string; limit?: number }): Promise<WorkspaceSearchResponse> {
  const root = await canonicalizeContainmentRoot(expandHomePath(input.workspaceRoot))
  const query = input.query.trim().toLocaleLowerCase()
  const limit = Math.max(1, Math.min(input.limit ?? 50, MAX_SEARCH_RESULTS))
  const response: WorkspaceSearchResponse = { query: input.query, results: [], indexedFiles: 0, skippedFiles: 0, truncated: false, limits: { maxFiles: WRITE_DOCUMENT_INDEX_LIMITS.maxFiles, maxFileBytes: WRITE_DOCUMENT_INDEX_LIMITS.maxFileBytes, maxResults: limit } }
  if (!query) return response
  const index = await loadWriteDocumentIndex(root)
  response.skippedFiles = index.skippedFiles
  response.truncated = index.truncated
  for (const { path, content } of index.documents.filter((document) => document.markdown)) {
    response.indexedFiles++
    const title = documentTitle(path, content)
    const relativePath = relative(root, path)
    const lines = content.split(/\r?\n/)
    let matchedBody = false
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index].toLocaleLowerCase().includes(query)) continue
      matchedBody = true
      if (response.results.length >= limit) { response.truncated = true; continue }
      response.results.push({ path, relativePath, title, line: index + 1, snippet: lines[index].trim().slice(0, 320) })
    }
    if (!matchedBody && (relativePath.toLocaleLowerCase().includes(query) || title.toLocaleLowerCase().includes(query))) {
      if (response.results.length >= limit) response.truncated = true
      else response.results.push({ path, relativePath, title, line: 1, snippet: lines.find((line) => line.trim())?.slice(0, 320) ?? relativePath })
    }
  }
  return response
}

export async function getDocumentSemantics(input: DocumentSemanticsPayload): Promise<DocumentSemantics> {
  const target = await documentTarget(input.path, input.workspaceRoot)
  const content = input.content ?? (await readDocumentSnapshot(target.path, target.root)).content
  if (Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) throw new Error('Document exceeds the semantic analysis limit.')
  const index = await loadWriteDocumentIndex(target.root)
  const files: Array<{ path: string; content: string }> = index.documents.filter((document) => document.markdown).map((document) => ({ path: document.path, content: document.path === target.path ? content : document.content }))
  if (!files.some((file) => file.path === target.path)) files.push({ path: target.path, content })
  const knownPaths = new Set(files.map((file) => file.path))
  const outgoing: DocumentSemantics['outgoing'] = []
  const backlinks: MarkdownLink[] = []
  const edges: DocumentSemantics['relations']['edges'] = []
  for (const file of files) for (const link of extractMarkdownLinks(file.content, file.path)) {
    let resolvedPath = resolveDocumentLink(file.path, link.target, target.root)
    let status: 'valid' | 'broken' | 'unsafe' = resolvedPath ? 'broken' : 'unsafe'
    if (resolvedPath) {
      if (link.kind === 'wiki' && !extname(resolvedPath)) {
        resolvedPath = ['.md', '.markdown', '.mdx'].map((extension) => `${resolvedPath}${extension}`).find((candidate) => knownPaths.has(candidate)) ?? `${resolvedPath}.md`
      }
      try {
        resolvedPath = await resolveContainedPath({ root: target.root, target: resolvedPath, mustExist: true, expect: 'file', rejectFinalLink: true })
        status = 'valid'
      } catch (error) { status = isMissing(error) ? 'broken' : 'unsafe' }
    }
    if (file.path === target.path) outgoing.push({ ...link, resolvedPath, status })
    if (resolvedPath && status === 'valid') {
      if (resolvedPath === target.path && file.path !== target.path) backlinks.push(link)
      if (knownPaths.has(resolvedPath)) edges.push({ from: file.path, to: resolvedPath, line: link.line })
    }
  }
  return { frontmatter: parseMarkdownFrontmatter(content), outgoing, backlinks, relations: { nodes: files.map((file) => ({ path: file.path, title: documentTitle(file.path, file.content) })), edges, truncated: index.truncated, skippedFiles: index.skippedFiles } }
}
