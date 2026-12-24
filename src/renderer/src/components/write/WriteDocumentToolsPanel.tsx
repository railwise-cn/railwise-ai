import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactElement, type ReactNode } from 'react'
import { diffLines } from 'diff'
import JSZip from 'jszip'
import { parseDocument, stringify } from 'yaml'
import { ArrowUpRight, CheckCircle2, ClipboardCheck, FileDown, FileSliders, History, Link2, MessageSquare, ShieldCheck, Sparkles, Upload, X } from 'lucide-react'
import { WriteCitationAuditPanel } from './WriteCitationAuditPanel'
import type { CitationAuditReport } from '../knowledge/CitationVerifyBadge'
import { writeRelativeToWorkspace } from '../../write/write-workspace-store'
import { useTranslation } from 'react-i18next'
import type {
  CommentDisposition,
  CommentSeverity,
  DocumentComment,
  DocumentHistoryEntry,
  DocumentHistorySummary,
  DocumentSemantics,
  DocumentRevision,
  ExpertReviewCommentMetadata
} from '@shared/write-document'
import { validateSchemeConsistency, type SchemeConsistencyReport } from '@shared/engineering-project-profile'
import {
  manifestToInitialMonitoringLedger,
  reconcileManifestWithMarkdown,
  type SurveyManifestReconciliationResult,
  type SurveyPointManifestV1
} from '@shared/survey-point-manifest'
import type { WriteEditorSelectionState } from './WriteMarkdownEditor'
import { useWriteDialogFocus } from './use-write-dialog-focus'

type ReviewCommentMeta = ExpertReviewCommentMetadata
type EnrichedComment = DocumentComment

type Tool = 'properties' | 'links' | 'history' | 'comments' | 'citations' | 'ai'
type Props = {
  workspaceRoot: string
  path: string
  content: string
  selection: WriteEditorSelectionState
  readOnly: boolean
  saveRevision: number
  onChange: (content: string) => void
  onOpenFile: (path: string) => void
  onReviewComment: (comment: DocumentComment) => Promise<void>
  aiEditBusy: boolean
  aiActionsSlot?: ReactNode
  onBeforeRestore: () => Promise<DocumentRevision | null>
  onRestoreHistory: (id: string, content: string, historyContent: string) => Promise<boolean>
  onExportReviewResponseTable?: (markdown: string, suggestedTitle: string) => Promise<void> | void
  /** External request to open Comments drawer and highlight a specific comment (e.g. clicking a CM6 gutter pin). */
  focusedCommentRequest?: { commentId: string; token: number } | null
  /** Emits the unified comment list to sync inline CM6 comment highlights & gutter pins. */
  onCommentsChange?: (comments: DocumentComment[]) => void
  /** Jumps the editor to a comment's anchor range when clicked in the drawer. */
  onFocusCommentAnchor?: (comment: DocumentComment) => void
  /** Jumps the editor to a 1-based line number (e.g. from the Citation Audit panel). */
  onJumpToLine?: (line: number) => void
  /** External request to open a specific tool tab (e.g. clicking an inline standard pill opens Citations). */
  focusedToolRequest?: { tool: Tool; token: number } | null
  /** Emits the latest document citation audit report so inline CM6 pills reflect live verification status. */
  onCitationAuditReportChange?: (report: CitationAuditReport | null) => void
}

export function replaceDocumentFrontmatter(content: string, raw: string): string {
  const match = /^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(content)
  const body = match ? content.slice(match[0].length) : content
  return raw.trim() ? `---\n${raw.trimEnd()}\n---\n${body}` : body
}

const LEGACY_REVIEW_META_PREFIX = 'workwise.write.reviewMeta:'
const LEGACY_REVIEW_MIGRATED_PREFIX = 'workwise.write.reviewMetaMigrated:'

/**
 * Read legacy renderer-only localStorage review metadata (pre-v0.7.0 split-brain storage)
 * for non-destructive one-time migration into the main-process JSON sidecar.
 */
export function loadLegacyLocalReviewMeta(docPath: string): Record<string, ReviewCommentMeta> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const stored = localStorage.getItem(`${LEGACY_REVIEW_META_PREFIX}${docPath}`)
    if (!stored) return {}
    const parsed = JSON.parse(stored)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, ReviewCommentMeta> : {}
  } catch {
    return {}
  }
}

function isLegacyReviewMetaMigrated(docPath: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    return localStorage.getItem(`${LEGACY_REVIEW_MIGRATED_PREFIX}${docPath}`) === '1'
  } catch {
    return false
  }
}

function markLegacyReviewMetaMigrated(docPath: string): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(`${LEGACY_REVIEW_MIGRATED_PREFIX}${docPath}`, '1')
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

/**
 * One-time non-destructive migration from legacy `localStorage` `workwise.write.reviewMeta:*`
 * into the unified main-process JSON sidecar. Never deletes legacy storage; merges only fields
 * that are not yet persisted on the sidecar record.
 */
export async function migrateLegacyLocalReviewComments(options: {
  workspaceRoot: string
  path: string
  sidecarComments: readonly DocumentComment[]
  updateComment?: (payload: Parameters<Window['workwise']['updateDocumentComment']>[0]) => Promise<DocumentComment>
}): Promise<{ comments: DocumentComment[]; migratedCount: number }> {
  const legacyById = loadLegacyLocalReviewMeta(options.path)
  const legacyKeys = Object.keys(legacyById)
  if (legacyKeys.length === 0 || isLegacyReviewMetaMigrated(options.path)) {
    return { comments: [...options.sidecarComments], migratedCount: 0 }
  }

  let migratedCount = 0
  const nextComments: DocumentComment[] = []
  let allPersisted = true

  for (const item of options.sidecarComments) {
    const legacy = legacyById[item.id]
    if (!legacy) {
      nextComments.push(item)
      continue
    }
    const patch: ReviewCommentMeta = {}
    if (legacy.reviewer && !item.reviewer) patch.reviewer = legacy.reviewer
    if (legacy.authorRole && !item.authorRole) patch.authorRole = legacy.authorRole
    if (legacy.reviewRound && !item.reviewRound) patch.reviewRound = legacy.reviewRound
    if (legacy.severity && !item.severity) patch.severity = legacy.severity
    if (legacy.category && !item.category) patch.category = legacy.category
    if (legacy.disposition && (!item.disposition || item.disposition === 'pending')) patch.disposition = legacy.disposition
    if (legacy.responseNote && !item.responseNote) patch.responseNote = legacy.responseNote
    if (legacy.resolution && !item.resolution) patch.resolution = legacy.resolution
    if (legacy.revisedLocation && !item.revisedLocation) patch.revisedLocation = legacy.revisedLocation
    if (legacy.standardRef && !item.standardRef) patch.standardRef = legacy.standardRef
    if (legacy.headingPath?.length && !item.headingPath?.length) patch.headingPath = legacy.headingPath
    if (legacy.prefixContext && !item.prefixContext) patch.prefixContext = legacy.prefixContext
    if (legacy.suffixContext && !item.suffixContext) patch.suffixContext = legacy.suffixContext

    if (Object.keys(patch).length === 0) {
      nextComments.push(item)
      continue
    }

    if (typeof options.updateComment === 'function') {
      try {
        const persisted = await options.updateComment({
          workspaceRoot: options.workspaceRoot,
          path: options.path,
          id: item.id,
          status: item.status,
          ...patch
        })
        nextComments.push(persisted)
        migratedCount += 1
        continue
      } catch {
        allPersisted = false
      }
    } else {
      allPersisted = false
    }
    nextComments.push({ ...item, ...patch })
  }

  if (allPersisted && migratedCount > 0) {
    markLegacyReviewMetaMigrated(options.path)
  }
  return { comments: nextComments, migratedCount }
}

function extractHeadingPathClient(content: string, offset: number): string[] {
  const lines = content.slice(0, Math.max(0, Math.min(content.length, offset))).replace(/\r\n?/g, '\n').split('\n')
  const stack: Array<{ level: number; text: string }> = []
  for (const line of lines) {
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (!match) continue
    const level = match[1]!.length
    while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop()
    stack.push({ level, text: match[2]!.trim() })
  }
  return stack.map((item) => item.text)
}

function commentAnchorStatus(content: string, item: EnrichedComment): 'exact' | 'relocated' | 'missing' {
  const { from, to, text } = item.anchor
  if (!text) return 'missing'
  if (content.slice(from, to) === text) return 'exact'
  return content.includes(text) ? 'relocated' : 'missing'
}

export async function parseDocxCommentsInRenderer(buffer: ArrayBuffer): Promise<Array<{
  commentId: string
  author: string
  date?: string
  text: string
  quotedText?: string
}>> {
  const zip = await JSZip.loadAsync(buffer)
  const commentsFile = zip.file('word/comments.xml')
  if (!commentsFile) return []
  const parser = new DOMParser()
  const commentsDoc = parser.parseFromString(await commentsFile.async('string'), 'application/xml')
  const quotedById = new Map<string, string>()
  const docFile = zip.file('word/document.xml')
  if (docFile) {
    const docXml = await docFile.async('string')
    const rangeRegex = /<w:commentRangeStart\b[^>]*w:id="([^"]+)"[^>]*\/?>([\s\S]*?)<w:commentRangeEnd\b[^>]*w:id="\1"[^>]*\/?>/g
    for (const match of docXml.matchAll(rangeRegex)) {
      const id = match[1]
      const fragment = match[2] ?? ''
      const text = [...fragment.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)]
        .map((m) => m[1]!)
        .join('')
        .trim()
      if (id && text) quotedById.set(id, text)
    }
  }
  const nodes = Array.from(commentsDoc.getElementsByTagName('w:comment'))
  const out: Array<{ commentId: string; author: string; date?: string; text: string; quotedText?: string }> = []
  for (const node of nodes) {
    const commentId = node.getAttribute('w:id') ?? ''
    const author = (node.getAttribute('w:author') ?? '评审专家').trim() || '评审专家'
    const date = node.getAttribute('w:date') ?? undefined
    const text = Array.from(node.getElementsByTagName('w:t')).map((t) => t.textContent ?? '').join('').trim()
    if (!text) continue
    out.push({ commentId, author, ...(date ? { date } : {}), text, ...(quotedById.has(commentId) ? { quotedText: quotedById.get(commentId) } : {}) })
  }
  return out
}

const DISPOSITION_LABELS: Record<CommentDisposition, string> = {
  pending: '待处理',
  accepted: '已采纳',
  'partially-accepted': '部分采纳',
  rejected: '未采纳'
}

const SEVERITY_LABELS: Record<CommentSeverity, string> = {
  major: '严重/必改',
  minor: '一般',
  suggestion: '建议'
}

export function buildReviewResponseTableMarkdown(comments: readonly EnrichedComment[], docTitle: string): string {
  const title = `${docTitle.trim() || '工程技术文件'} — 内审/专家评审意见回复表`
  const dateStr = new Date().toISOString().slice(0, 10)
  const escapeCell = (v: string | undefined): string => (v ?? '—').replaceAll('|', '\\|').replace(/\r?\n+/g, '<br/>').trim() || '—'
  const accepted = comments.filter((c) => c.disposition === 'accepted').length
  const partial = comments.filter((c) => c.disposition === 'partially-accepted').length
  const rejected = comments.filter((c) => c.disposition === 'rejected').length
  const pending = comments.filter((c) => !c.disposition || c.disposition === 'pending').length
  const rows = comments.map((item, idx) => {
    const sec = item.headingPath?.length ? item.headingPath.join(' / ') : '正文'
    return `| ${idx + 1} | 第 ${item.reviewRound ?? 1} 轮 | ${escapeCell(sec)} | ${escapeCell(item.reviewer || '内部/专家评审')} | ${SEVERITY_LABELS[item.severity ?? 'minor']} | ${escapeCell(item.anchor.text.slice(0, 80))} | ${escapeCell(item.text)} | ${DISPOSITION_LABELS[item.disposition ?? 'pending']} | ${escapeCell(item.responseNote || (item.status === 'resolved' ? '已按意见修订' : '待补充回复'))} | ${escapeCell(item.revisedLocation || sec)} | ${item.status === 'resolved' ? '已闭环' : '待闭环'} |`
  })
  return [
    '---',
    `title: "${title}"`,
    `date: "${dateStr}"`,
    'version: "V1.0"',
    'signoffRoles:',
    '  preparedBy: ""',
    '  checkedBy: ""',
    '  reviewedBy: ""',
    '  approvedBy: ""',
    '---',
    '',
    `# ${title}`,
    '',
    `- **文档名称**：${docTitle.trim() || '工程技术文件'}`,
    `- **汇总日期**：${dateStr}`,
    `- **意见统计**：共 ${comments.length} 条（已采纳 ${accepted} 条、部分采纳 ${partial} 条、未采纳 ${rejected} 条、待处理 ${pending} 条）。`,
    '',
    '<!-- landscape:start -->',
    '',
    '表 1 内审 / 专家评审意见逐条回复表',
    '',
    '| 序号 | 轮次 | 章节位置 | 评审人 | 严重度 | 原文摘录 | 评审意见 | 处理结论 | 修改说明 / 回复 | 修改后位置 | 闭环状态 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...(rows.length ? rows : ['| — | — | — | — | — | — | 当前暂无评审意见 | — | — | — | — |']),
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
}

const buttonClass = 'whitespace-nowrap rounded-lg border border-ds-border px-3 py-1.5 text-[12px] text-ds-ink transition hover:bg-ds-hover disabled:opacity-40'
const fieldClass = 'w-full rounded-lg border border-ds-border bg-ds-panel px-3 py-2 text-[12px] text-ds-ink outline-none focus:border-accent'

export function WriteDocumentToolsPanel({
  workspaceRoot,
  path,
  content,
  selection,
  readOnly,
  saveRevision,
  onChange,
  onOpenFile,
  onReviewComment,
  aiEditBusy,
  aiActionsSlot,
  onBeforeRestore,
  onRestoreHistory,
  onExportReviewResponseTable,
  focusedCommentRequest = null,
  onCommentsChange,
  onFocusCommentAnchor,
  onJumpToLine,
  focusedToolRequest = null,
  onCitationAuditReportChange
}: Props): ReactElement {
  const { t, i18n } = useTranslation('common')
  const zh = i18n.language.startsWith('zh')
  const label = (cn: string, en: string): string => zh ? cn : en
  const [tool, setTool] = useState<Tool | null>(null)
  const [focusedCommentId, setFocusedCommentId] = useState<string | null>(null)
  const [autoTermPropagation, setAutoTermPropagation] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('workwise.write.autoTermPropagation') === '1' } catch { return false }
  })
  const [semantics, setSemantics] = useState<DocumentSemantics | null>(null)
  const [history, setHistory] = useState<DocumentHistorySummary[]>([])
  const [historyTotal, setHistoryTotal] = useState(0)
  const [comments, setComments] = useState<EnrichedComment[]>([])
  const [importedComments, setImportedComments] = useState<EnrichedComment[]>([])
  const [localReviewOverlayById, setLocalReviewOverlayById] = useState<Record<string, ReviewCommentMeta>>({})
  const [consistencyReport, setConsistencyReport] = useState<SchemeConsistencyReport | null>(null)
  const [figureReconciliations, setFigureReconciliations] = useState<Array<{ manifestPath: string; manifest: SurveyPointManifestV1; result: SurveyManifestReconciliationResult }>>([])
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const docxImportInputRef = useRef<HTMLInputElement | null>(null)
  const [raw, setRaw] = useState('')
  const [comment, setComment] = useState('')
  const [newCommentSeverity, setNewCommentSeverity] = useState<CommentSeverity>('minor')
  const [newCommentStandardRef, setNewCommentStandardRef] = useState('')
  const [commentAnchor, setCommentAnchor] = useState(selection)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedHistory, setSelectedHistory] = useState<DocumentHistoryEntry | null>(null)
  const [refresh, setRefresh] = useState(0)
  const panelEpoch = useRef(0)
  const runningEpoch = useRef<number | null>(null)
  const historyRevision = tool === 'history' ? saveRevision : 0
  useWriteDialogFocus(Boolean(tool), 'write-document-tools-title', () => setTool(null))

  useLayoutEffect(() => { panelEpoch.current += 1 }, [tool, path, workspaceRoot])
  useEffect(() => {
    setTool(null)
    setFocusedCommentId(null)
    setSelectedHistory(null)
    setError(null)
    setComment('')
    setNewCommentSeverity('minor')
    setNewCommentStandardRef('')
    setBusy(false)
    setImportedComments([])
    setLocalReviewOverlayById({})
    setConsistencyReport(null)
    setFigureReconciliations([])
    setStatusNotice(null)
  }, [path, workspaceRoot])

  // Load sidecar comments on document open (and perform one-time non-destructive legacy migration)
  // so inline CM6 comment highlights & gutter pins appear immediately without opening the drawer.
  useEffect(() => {
    if (typeof window.workwise?.listDocumentComments !== 'function') return
    let cancelled = false
    void window.workwise
      .listDocumentComments({ workspaceRoot, path })
      .then(async (rawList) => {
        if (cancelled) return
        const { comments: migrated } = await migrateLegacyLocalReviewComments({
          workspaceRoot,
          path,
          sidecarComments: rawList,
          updateComment:
            typeof window.workwise?.updateDocumentComment === 'function'
              ? (payload) => window.workwise.updateDocumentComment(payload)
              : undefined
        })
        if (!cancelled) setComments(migrated)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [path, workspaceRoot, refresh])

  // External request from CM6 gutter pin or highlight click: open Comments drawer & focus comment
  useEffect(() => {
    if (!focusedCommentRequest?.commentId) return
    setFocusedCommentId(focusedCommentRequest.commentId)
    setTool('comments')
  }, [focusedCommentRequest])

  useEffect(() => {
    if (!focusedToolRequest?.tool) return
    setTool(focusedToolRequest.tool)
  }, [focusedToolRequest])

  useEffect(() => {
    if (!tool || tool === 'ai') return
    let cancelled = false
    setBusy(true)
    setError(null)
    const load = async (): Promise<void> => {
      try {
        if (tool === 'properties' || tool === 'links') {
          const result = await window.workwise.getDocumentSemantics({ workspaceRoot, path, content })
          if (!cancelled) { setSemantics(result); setRaw(result.frontmatter.raw) }
        } else if (tool === 'history') {
          const result = await window.workwise.listDocumentHistory({ workspaceRoot, path })
          if (!cancelled) { setHistory(result.entries); setHistoryTotal(result.total) }
        } else {
          const result = await window.workwise.listDocumentComments({ workspaceRoot, path })
          if (!cancelled) {
            const { comments: migrated } = await migrateLegacyLocalReviewComments({
              workspaceRoot,
              path,
              sidecarComments: result,
              updateComment:
                typeof window.workwise?.updateDocumentComment === 'function'
                  ? (payload) => window.workwise.updateDocumentComment(payload)
                  : undefined
            })
            if (!cancelled) setComments(migrated)
          }
        }
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause))
      } finally { if (!cancelled) setBusy(false) }
    }
    void load()
    return () => { cancelled = true }
    // Loading properties again while typing would overwrite the YAML draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, path, workspaceRoot, historyRevision, refresh])

  const run = async (action: () => Promise<void>, closeOnSuccess = false): Promise<void> => {
    const epoch = panelEpoch.current
    if (runningEpoch.current === epoch) return
    runningEpoch.current = epoch
    setBusy(true); setError(null)
    try { await action(); if (closeOnSuccess && epoch === panelEpoch.current) setTool(null) }
    catch (cause) { if (epoch === panelEpoch.current) setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { if (epoch === panelEpoch.current) { runningEpoch.current = null; setBusy(false) } }
  }

  const applyFrontmatter = (): void => {
    try {
    const parsed = parseDocument(raw, { uniqueKeys: true })
    const data = parsed.toJS({ maxAliasCount: 50 })
    if (parsed.errors.length || (data !== null && (typeof data !== 'object' || Array.isArray(data)))) {
      setError(parsed.errors[0]?.message ?? label('属性必须是 YAML 字段对象。', 'Properties must be a YAML mapping.'))
      return
    }
    for (const key of ['title', 'status', 'stage']) {
      if (data?.[key] !== undefined && typeof data[key] !== 'string') {
        setError(label(`${key} 字段必须是文本。`, `${key} must be text.`)); return
      }
    }
    if (data?.tags !== undefined && (!Array.isArray(data.tags) || data.tags.some((tag: unknown) => typeof tag !== 'string'))) {
      setError(label('tags 必须是文本列表。', 'tags must be a list of text values.')); return
    }
    onChange(replaceDocumentFrontmatter(content, raw)); setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const tools: Array<{ id: Tool; name: string; icon: typeof History }> = [
    { id: 'properties', name: label('属性', 'Properties'), icon: FileSliders },
    { id: 'links', name: label('链接与关系', 'Links'), icon: Link2 },
    { id: 'history', name: label('历史', 'History'), icon: History },
    { id: 'comments', name: label('批注', 'Comments'), icon: MessageSquare },
    { id: 'citations', name: label('全文规范体检', 'Citation Audit'), icon: ShieldCheck },
    ...(aiActionsSlot ? [{ id: 'ai' as const, name: label('AI 快捷动作', 'AI Quick Actions'), icon: Sparkles }] : [])
  ]

  const updateReviewMeta = (commentId: string, patch: Partial<ReviewCommentMeta>): void => {
    setLocalReviewOverlayById((prev) => ({
      ...prev,
      [commentId]: { ...prev[commentId], ...patch }
    }))
    if (commentId.startsWith('docx-import-')) {
      setImportedComments((prev) =>
        prev.map((c) => (c.id === commentId ? { ...c, ...patch } : c))
      )
      return
    }
    setComments((prev) =>
      prev.map((c) => (c.id === commentId ? { ...c, ...patch } : c))
    )
    if (typeof window.workwise?.updateDocumentComment === 'function') {
      const current = comments.find((c) => c.id === commentId)
      void window.workwise
        .updateDocumentComment({
          workspaceRoot,
          path,
          id: commentId,
          status: current?.status ?? 'open',
          ...patch
        })
        .then((persisted) => {
          setComments((prev) => prev.map((c) => (c.id === persisted.id ? persisted : c)))
        })
        .catch(() => undefined)
    }
  }

  const runConsistencyCheck = (): void => {
    const baseReport = validateSchemeConsistency(content)
    setConsistencyReport(baseReport)
    setFigureReconciliations([])
    setStatusNotice(
      baseReport.ok
        ? label('方案一致性检查通过，未发现规范废止、测点合计或阈值冲突。', 'Consistency check passed with zero errors.')
        : label(`发现 ${baseReport.summary.errorCount} 项错误、${baseReport.summary.warningCount} 项提示，请逐项核查。`, `Found ${baseReport.summary.errorCount} errors and ${baseReport.summary.warningCount} warnings.`)
    )
    if (typeof window.workwise?.readFigurePointManifests !== 'function') return
    const epoch = panelEpoch.current
    void window.workwise
      .readFigurePointManifests({ documentPath: path, workspaceRoot, markdown: content })
      .then((entries) => {
        if (epoch !== panelEpoch.current || !entries.length) return
        const nextErrors = [...baseReport.errors]
        const nextWarnings = [...baseReport.warnings]
        const reconciledList: Array<{ manifestPath: string; manifest: SurveyPointManifestV1; result: SurveyManifestReconciliationResult }> = []
        for (const entry of entries) {
          if (entry.status !== 'loaded' || !entry.manifest) {
            if (entry.error) {
              nextWarnings.push({
                code: 'figure-manifest-unavailable',
                severity: 'warning',
                message: `${entry.manifestPath}: ${entry.error}`
              })
            }
            continue
          }
          const rec = reconcileManifestWithMarkdown(entry.manifest, content)
          reconciledList.push({ manifestPath: entry.manifestPath, manifest: entry.manifest, result: rec })
          if (entry.sha256Mismatch) {
            nextWarnings.push({
              code: 'figure-manifest-drifted',
              severity: 'warning',
              message: label(
                `布置图侧车 ${entry.manifestPath} 的 SHA-256 校验与文档标记不一致，建议重新导出布置图。`,
                `Figure point manifest ${entry.manifestPath} SHA-256 differs from document marker.`
              )
            })
          }
          if (rec.missingInText.length > 0) {
            nextErrors.push({
              code: 'figure-points-missing-in-text',
              severity: 'error',
              message: label(
                `布置图（${entry.manifestPath}）实布 ${rec.missingInText.length} 个测点未在方案正文提及：${rec.missingInText.slice(0, 8).join('、')}${rec.missingInText.length > 8 ? ' 等' : ''}`,
                `Drawing (${entry.manifestPath}) has ${rec.missingInText.length} points missing from text: ${rec.missingInText.slice(0, 8).join(', ')}`
              )
            })
          }
          if (rec.extraInText.length > 0) {
            nextWarnings.push({
              code: 'text-points-missing-in-figure',
              severity: 'warning',
              message: label(
                `方案正文提及但布置图（${entry.manifestPath}）未标出的测点：${rec.extraInText.slice(0, 8).join('、')}${rec.extraInText.length > 8 ? ' 等' : ''}`,
                `Text cites points absent from drawing (${entry.manifestPath}): ${rec.extraInText.slice(0, 8).join(', ')}`
              )
            })
          }
          for (const mismatch of rec.categoryCountMismatches) {
            nextErrors.push({
              code: 'figure-category-count-mismatch',
              severity: 'error',
              message: label(
                `布置图与方案表「${mismatch.category}」点数不一致：图面 ${mismatch.drawingCount} 点 vs 文本 ${mismatch.textCount} 点`,
                `Category "${mismatch.category}" mismatch: drawing ${mismatch.drawingCount} vs text ${mismatch.textCount}`
              )
            })
          }
        }
        setFigureReconciliations(reconciledList)
        const mergedReport: SchemeConsistencyReport = {
          ...baseReport,
          ok: nextErrors.length === 0,
          errors: nextErrors,
          warnings: nextWarnings,
          summary: {
            ...baseReport.summary,
            errorCount: nextErrors.length,
            warningCount: nextWarnings.length
          }
        }
        setConsistencyReport(mergedReport)
        setStatusNotice(
          mergedReport.ok
            ? label(
                `方案及 ${reconciledList.length} 份关联布置图测点一致性检查全部通过。`,
                `Scheme and ${reconciledList.length} linked figure manifest(s) passed consistency checks.`
              )
            : label(
                `发现 ${mergedReport.summary.errorCount} 项错误、${mergedReport.summary.warningCount} 项提示（含关联布置图测点核对）。`,
                `Found ${mergedReport.summary.errorCount} errors and ${mergedReport.summary.warningCount} warnings (including figure point reconciliation).`
              )
        )
      })
      .catch(() => undefined)
  }

  const handleExportFigureLedger = (manifest: SurveyPointManifestV1, manifestPath: string): void => {
    const ledger = manifestToInitialMonitoringLedger(manifest)
    const blob = new Blob([JSON.stringify({ sourceManifest: manifestPath, exportedAt: new Date().toISOString(), points: ledger }, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${manifest.sourceDesignDocumentId || 'survey'}-initial-point-ledger.json`
    a.click()
    URL.revokeObjectURL(url)
    setStatusNotice(label(`已导出 ${ledger.length} 个测点的内业初始监测台账 JSON。`, `Exported ${ledger.length}-point initial monitoring ledger JSON.`))
  }

  const mergedComments: EnrichedComment[] = [...comments, ...importedComments].map((item) =>
    localReviewOverlayById[item.id] ? { ...item, ...localReviewOverlayById[item.id] } : item
  )

  useEffect(() => {
    onCommentsChange?.(mergedComments)
  }, [comments, importedComments, localReviewOverlayById, onCommentsChange])

  const handleImportDocxComments = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    await run(async () => {
      const buffer = await file.arrayBuffer()
      // Prefer unified main-process IPC `write:import-docx-comments` when available
      if (typeof window.workwise?.importDocxComments === 'function' && !readOnly) {
        const bytes = new Uint8Array(buffer)
        let binary = ''
        for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!)
        const docxBase64 = btoa(binary)
        const ipcResult = await window.workwise.importDocxComments({
          workspaceRoot,
          path,
          docxBase64,
          reviewRound: 1
        })
        if (ipcResult.ok) {
          if (ipcResult.imported.length === 0) {
            setStatusNotice(label('该 Word 文档未包含批注（word/comments.xml 为空）。', 'No Word comments found in this .docx file.'))
            return
          }
          if (ipcResult.unanchored.length > 0) {
            const now = new Date().toISOString()
            setImportedComments((prev) => [
              ...prev,
              ...ipcResult.unanchored.map((entry) => ({
                id: `docx-import-${entry.commentId || crypto.randomUUID()}`,
                path,
                text: entry.text,
                anchor: { from: 0, to: Math.min(content.length, 1), text: entry.quotedText || content.slice(0, 1) },
                status: 'open' as const,
                createdAt: entry.date ?? now,
                updatedAt: now,
                reviewer: entry.author,
                reviewRound: entry.reviewRound ?? 1,
                severity: 'minor' as const,
                disposition: 'pending' as const
              }))
            ])
          }
          if (ipcResult.persisted.length > 0) {
            setRefresh((value) => value + 1)
          }
          setStatusNotice(
            label(
              `已导入 ${ipcResult.imported.length} 条 Word 评审批注（其中 ${ipcResult.persisted.length} 条已自动锚定写入侧车）。`,
              `Imported ${ipcResult.imported.length} Word comments (${ipcResult.persisted.length} anchored & saved).`
            )
          )
          return
        }
      }

      const parsed = await parseDocxCommentsInRenderer(buffer)
      if (!parsed.length) {
        setStatusNotice(label('该 Word 文档未包含批注（word/comments.xml 为空）。', 'No Word comments found in this .docx file.'))
        return
      }
      const now = new Date().toISOString()
      const nextImported: EnrichedComment[] = []
      let persistedCount = 0
      for (const entry of parsed) {
        const quoted = entry.quotedText ?? ''
        const idx = quoted ? content.indexOf(quoted) : -1
        const anchorFrom = idx >= 0 ? idx : 0
        const anchorTo = idx >= 0 ? idx + quoted.length : Math.min(content.length, 1)
        const anchorText = idx >= 0 ? quoted : (quoted || content.slice(0, anchorTo))
        const headingPath = extractHeadingPathClient(content, anchorFrom)
        if (idx >= 0 && typeof window.workwise?.createDocumentComment === 'function' && !readOnly) {
          try {
            await window.workwise.createDocumentComment({
              path,
              workspaceRoot,
              text: entry.text,
              anchor: { from: anchorFrom, to: anchorTo, text: anchorText },
              reviewer: entry.author,
              reviewRound: 1,
              severity: 'minor',
              disposition: 'pending',
              headingPath
            })
            persistedCount += 1
            continue
          } catch {
            // Fall back to in-session imported review item if baseline save is pending.
          }
        }
        nextImported.push({
          id: `docx-import-${entry.commentId || crypto.randomUUID()}`,
          path,
          text: entry.text,
          anchor: { from: anchorFrom, to: anchorTo, text: anchorText },
          status: 'open',
          createdAt: entry.date ?? now,
          updatedAt: now,
          reviewer: entry.author,
          reviewRound: 1,
          severity: 'minor',
          disposition: 'pending',
          headingPath
        })
      }
      if (nextImported.length > 0) {
        setImportedComments((prev) => [...prev, ...nextImported])
      }
      if (persistedCount > 0) {
        setRefresh((value) => value + 1)
      }
      setStatusNotice(
        label(
          `已导入 ${parsed.length} 条 Word 评审批注（其中 ${persistedCount} 条已自动锚定保存）。`,
          `Imported ${parsed.length} Word comments (${persistedCount} anchored and saved).`
        )
      )
    })
  }

  const handleExportResponseTable = async (): Promise<void> => {
    const docTitle = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || path.split(/[\\/]/).at(-1)?.replace(/\.[^.]+$/, '') || '工程方案'
    let markdown = buildReviewResponseTableMarkdown(mergedComments, docTitle)
    // Prefer authoritative main-process IPC `write:export-review-response-table` when available and no unpersisted overlay overrides exist
    if (
      typeof window.workwise?.exportReviewResponseTable === 'function' &&
      importedComments.length === 0 &&
      Object.keys(localReviewOverlayById).length === 0
    ) {
      try {
        const ipcExported = await window.workwise.exportReviewResponseTable({
          workspaceRoot,
          path,
          docTitle
        })
        if (ipcExported.ok && ipcExported.markdown) {
          markdown = ipcExported.markdown
        }
      } catch {
        // Fall back to renderer-assembled markdown table.
      }
    }
    const suggestedTitle = `${docTitle}-评审意见回复表`
    if (onExportReviewResponseTable) {
      await run(async () => {
        await onExportReviewResponseTable(markdown, suggestedTitle)
        setStatusNotice(label('已生成《内审/专家评审意见回复表》并打开草稿，可直接导出 DOCX/PDF。', 'Generated review response table draft.'))
      })
      return
    }
    try {
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${suggestedTitle}.md`
      link.click()
      URL.revokeObjectURL(url)
      setStatusNotice(label('已导出《评审意见回复表》Markdown 文件。', 'Exported review response table Markdown.'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const toggleTermPropagation = (enabled: boolean): void => {
    setAutoTermPropagation(enabled)
    try {
      if (enabled) localStorage.setItem('workwise.write.autoTermPropagation', '1')
      else localStorage.removeItem('workwise.write.autoTermPropagation')
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }

  return (
    <div className="relative flex h-full min-h-0 shrink-0 items-stretch border-l border-ds-border-muted bg-ds-card">
      {tool ? (
        <aside
          className="write-tools-drawer flex h-full min-h-0 w-[300px] shrink-0 flex-col border-r border-ds-border-muted bg-ds-card px-4 py-3"
          role="complementary"
          aria-labelledby="write-document-tools-title"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 id="write-document-tools-title" className="min-w-0 truncate text-[14px] font-semibold text-ds-ink">
              {tools.find((item) => item.id === tool)?.name}
            </h2>
            <button
              autoFocus
              type="button"
              className="shrink-0 rounded-lg p-1.5 text-ds-muted hover:bg-ds-hover hover:text-ds-ink"
              aria-label={t('close', { defaultValue: label('关闭', 'Close') })}
              onClick={() => setTool(null)}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div
            className="mt-0.5 truncate text-[11px] text-ds-faint"
            title={path}
          >
            {writeRelativeToWorkspace(workspaceRoot, path) || path}
          </div>
          <div className="mt-3 min-h-0 flex-1 overflow-auto pr-0.5">
            {busy ? <p role="status" className="py-3 text-[12px] text-ds-muted">{aiEditBusy ? label('正在生成修改建议…', 'Generating a suggestion…') : label('读取中…', 'Loading…')}</p> : null}
            {statusNotice ? <p role="status" className="mb-3 rounded-lg border border-emerald-300/60 bg-emerald-500/10 px-2.5 py-2 text-[11.5px] leading-5 text-emerald-800 dark:text-emerald-200">{statusNotice}</p> : null}
            {error ? <p role="alert" className="mb-3 whitespace-pre-wrap text-[12px] text-red-600 dark:text-red-300">{error}</p> : null}
            {tool === 'citations' ? (
              <WriteCitationAuditPanel
                content={content}
                readOnly={readOnly}
                onChange={onChange}
                onJumpToLine={onJumpToLine}
                onReportChange={onCitationAuditReportChange}
              />
            ) : null}
            {tool === 'ai' && aiActionsSlot ? (
              <div className="space-y-3">
                <p className="text-[12px] leading-5 text-ds-muted">
                  {label('快速对当前选区或全文发起 AI 润色、引用检索资料续写等写作动作。', 'Run quick AI edits or workspace-grounded drafting actions on your current selection or document.')}
                </p>
                <div className="flex flex-wrap gap-2">{aiActionsSlot}</div>
              </div>
            ) : null}
            {tool === 'properties' ? (
              <div className="space-y-3">
                <p className="text-[12px] leading-5 text-ds-muted">{label('属性保存在文档开头的 YAML 中。title、tags 和 stage 可用于整理写作流程。', 'Properties live in YAML at the start of the document. Use title, tags and stage to organize writing.')}</p>
                {semantics?.frontmatter.error ? <p className="text-[12px] text-amber-700 dark:text-amber-200">{semantics.frontmatter.error}</p> : null}
                <label className="flex items-center justify-between gap-2 rounded-lg border border-ds-border-muted bg-ds-main/40 px-2.5 py-2 text-[12px] text-ds-ink">
                  <span>{label('段内术语自动联动替换', 'Auto-propagate term edits in paragraph')}</span>
                  <input
                    type="checkbox"
                    checked={autoTermPropagation}
                    onChange={(event) => toggleTermPropagation(event.target.checked)}
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <select aria-label={label('文档模板', 'Document template')} className={`${buttonClass} min-w-0 max-w-full`} defaultValue="" disabled={readOnly} onChange={(event) => {
                    const template = event.target.value
                    if (!template) return
                    const title = content.match(/^#\s+(.+)$/m)?.[1] ?? label('未命名文档', 'Untitled')
                    setRaw(stringify({ title, tags: [], stage: 'research', type: template, date: new Date().toISOString().slice(0, 10) }))
                  }}>
                    <option value="">{label('选择属性模板', 'Choose a property template')}</option>
                    <option value="article">{label('文章', 'Article')}</option><option value="technical-report">{label('工程报告', 'Technical report')}</option><option value="research-notes">{label('研究笔记', 'Research notes')}</option>
                  </select>
                  <select aria-label={label('写作阶段', 'Writing stage')} className={`${buttonClass} min-w-0 max-w-full`} defaultValue="" disabled={readOnly} onChange={(event) => {
                    if (!event.target.value) return
                    try { const data = parseDocument(raw).toJS({ maxAliasCount: 50 }) ?? {}; setRaw(stringify({ ...data, stage: event.target.value })) }
                    catch (cause) { setError(String(cause)) }
                  }}>
                    <option value="">{label('设置写作阶段', 'Set writing stage')}</option>
                    <option value="research">{label('研究资料', 'Research')}</option><option value="draft">{label('草稿', 'Draft')}</option><option value="reviewed">{label('审定稿', 'Reviewed')}</option><option value="published">{label('发布稿', 'Published')}</option>
                  </select>
                </div>
                <textarea aria-label="YAML frontmatter" rows={10} value={raw} onChange={(event) => setRaw(event.target.value)} disabled={readOnly} className={`${fieldClass} font-mono leading-6`} spellCheck={false} />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={buttonClass} disabled={readOnly || busy} onClick={applyFrontmatter}>{label('应用属性', 'Apply properties')}</button>
                  <button type="button" data-testid="write-consistency-check-btn" className={buttonClass} disabled={busy} onClick={runConsistencyCheck}>
                    <ClipboardCheck className="mr-1 inline h-3.5 w-3.5" />{label('一致性检查', 'Consistency check')}
                  </button>
                </div>
                {consistencyReport ? (
                  <div data-testid="write-consistency-report" className="space-y-2 rounded-xl border border-ds-border-muted bg-ds-main/50 p-3 text-[11.5px]">
                    <div className={`flex items-center gap-1.5 font-semibold ${consistencyReport.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      {consistencyReport.ok
                        ? label('方案一致性校验通过', 'Consistency check passed')
                        : label(`发现 ${consistencyReport.summary.errorCount} 项错误 · ${consistencyReport.summary.warningCount} 项提示`, `${consistencyReport.summary.errorCount} errors · ${consistencyReport.summary.warningCount} warnings`)}
                    </div>
                    {consistencyReport.errors.map((issue, idx) => (
                      <div key={`err-${idx}`} className="rounded-lg border border-red-300/60 bg-red-50/70 p-2 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
                        <div className="font-medium">{issue.message}</div>
                        {issue.suggestion ? <div className="mt-0.5 text-[11px] opacity-85">{issue.suggestion}</div> : null}
                      </div>
                    ))}
                    {consistencyReport.warnings.map((issue, idx) => (
                      <div key={`warn-${idx}`} className="rounded-lg border border-amber-300/60 bg-amber-50/70 p-2 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                        <div className="font-medium">{issue.message}</div>
                        {issue.suggestion ? <div className="mt-0.5 text-[11px] opacity-85">{issue.suggestion}</div> : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
              {tool === 'links' && semantics ? (
                <div className="space-y-5 text-[12px]">
                  <div><h3 className="mb-2 font-semibold text-ds-ink">{label('文档链接', 'Outgoing links')}</h3>{semantics.outgoing.length ? semantics.outgoing.map((link, index) => (
                    <button key={index} type="button" disabled={link.status !== 'valid' || !link.resolvedPath} onClick={() => { if (link.resolvedPath) { onOpenFile(link.resolvedPath); setTool(null) } }} className="mb-1 flex w-full items-center justify-between gap-2 rounded-lg border border-ds-border-muted px-3 py-2 text-left text-ds-ink hover:bg-ds-hover disabled:text-ds-faint">
                      <span className="truncate">{link.label || link.target}<span className="ml-2 text-ds-faint">:{link.line}</span></span><span>{link.status === 'broken' ? label('断链', 'Missing') : link.status === 'unsafe' ? label('路径越界', 'Outside workspace') : <ArrowUpRight className="inline h-3 w-3" />}</span>
                    </button>
                  )) : <p className="text-ds-faint">{label('此文档没有本地链接。', 'No local links in this document.')}</p>}</div>
                  <div><h3 className="mb-2 font-semibold text-ds-ink">{label('反向链接', 'Backlinks')}</h3>{semantics.backlinks.length ? semantics.backlinks.map((link, index) => (
                    <button key={index} type="button" className="mb-1 block w-full truncate rounded-lg border border-ds-border-muted px-3 py-2 text-left text-ds-ink hover:bg-ds-hover" onClick={() => { onOpenFile(link.sourcePath); setTool(null) }}>{link.sourcePath.replace(`${workspaceRoot}/`, '')}:{link.line}</button>
                  )) : <p className="text-ds-faint">{label('尚无其他文档链接到这里。', 'No other documents link here yet.')}</p>}</div>
                  <div><h3 className="mb-2 font-semibold text-ds-ink">{label('工作区关系', 'Workspace relationships')}</h3>
                    <div className="max-h-48 overflow-auto rounded-xl border border-ds-border-muted p-2">{semantics.relations.edges.length ? semantics.relations.edges.map((edge, index) => <div key={index} className="flex items-center gap-2 border-b border-ds-border-muted px-1 py-2 last:border-0"><button type="button" className="min-w-0 flex-1 truncate text-left text-accent" onClick={() => { onOpenFile(edge.from); setTool(null) }}>{edge.from.replace(`${workspaceRoot}/`, '')}</button><span className="text-ds-faint">→</span><button type="button" className="min-w-0 flex-1 truncate text-left text-accent" onClick={() => { onOpenFile(edge.to); setTool(null) }}>{edge.to.replace(`${workspaceRoot}/`, '')}</button></div>) : <p className="p-2 text-ds-faint">{label('添加相对 Markdown 链接后即可查看文档关系。', 'Add relative Markdown links to build relationships.')}</p>}</div>
                    {semantics.relations.truncated ? <p className="mt-2 text-amber-700 dark:text-amber-200">{label('部分大型或超出扫描上限的文档未参与关系分析。', 'Some large documents or scan-limit results are omitted.')}</p> : null}
                  </div>
                </div>
              ) : null}
              {tool === 'history' ? (
                <div className="space-y-3">
                  <p className="text-[12px] text-ds-muted">{label('每次保存保留本地快照。恢复会新增历史记录，后续版本仍保留。', 'Saves keep local snapshots. Restoring adds a history entry and preserves later versions.')}</p>
                  <div className="max-h-40 space-y-1 overflow-auto">{history.length ? history.map((entry) => <button key={entry.id} type="button" disabled={busy} className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-[12px] ${selectedHistory?.id === entry.id ? 'border-accent text-accent' : 'border-ds-border-muted text-ds-ink hover:bg-ds-hover'}`} onClick={() => void run(async () => {
                    const epoch = panelEpoch.current
                    const selected = await window.workwise.getDocumentHistoryEntry({ workspaceRoot, path, id: entry.id })
                    if (epoch === panelEpoch.current && selected.path === path) setSelectedHistory(selected)
                  })}><span className="min-w-0 truncate">{new Date(entry.createdAt).toLocaleString()}</span><span className="shrink-0 whitespace-nowrap text-ds-faint">{entry.source} · {entry.revision.size} B</span></button>) : <p className="py-4 text-[12px] text-ds-faint">{label('首次保存后即可查看历史。', 'History appears after your first save.')}</p>}</div>
                  {historyTotal > history.length ? <p className="text-[11px] text-ds-faint">{label(`显示最近 ${history.length} 条，共 ${historyTotal} 条；全部记录均保留在本地。`, `Showing the latest ${history.length} of ${historyTotal} entries. All records remain on disk.`)}</p> : null}
                  {selectedHistory ? <>
                    <div className="max-h-60 overflow-auto rounded-xl border border-ds-border-muted p-3 font-mono text-[11px] leading-5">{diffLines(content, selectedHistory.content).map((part, index) => <pre key={index} className={`whitespace-pre-wrap break-words ${part.added ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-200' : part.removed ? 'bg-red-500/10 text-red-700 dark:text-red-200' : 'text-ds-muted'}`}>{part.added ? '+ ' : part.removed ? '− ' : '  '}{part.value}</pre>)}</div>
                    <button type="button" className={buttonClass} disabled={readOnly || busy} onClick={() => void run(async () => {
                      const epoch = panelEpoch.current
                      if (!await onRestoreHistory(selectedHistory.id, content, selectedHistory.content)) throw new Error(label('文档已变化或存在保存冲突，已保留当前内容，请重新查看历史。', 'The document changed or has a save conflict. Your content was kept. Review history again.'))
                      if (epoch === panelEpoch.current) { setSelectedHistory(null); setRefresh((value) => value + 1) }
                    })}>{label('恢复此版本', 'Restore this version')}</button>
                  </> : null}
                </div>
              ) : null}
              {tool === 'comments' ? (
                <div className="space-y-3">
                  <p className="text-[12px] leading-5 text-ds-muted">{label('批注仅保存在本地，不会写入 Markdown 正文。先选择文中内容可添加锚定批注。', 'Comments are local and kept outside Markdown. Select text first to anchor a comment.')}</p>
                  <div className="flex flex-wrap gap-1.5">
                    <input
                      ref={docxImportInputRef}
                      type="file"
                      accept=".docx"
                      aria-label={label('选择含批注的 Word 文件', 'Select Word document with comments')}
                      className="hidden"
                      onChange={(event) => void handleImportDocxComments(event)}
                    />
                    <button
                      type="button"
                      data-testid="write-import-docx-comments-btn"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => docxImportInputRef.current?.click()}
                    >
                      <Upload className="mr-1 inline h-3 w-3" />{label('导入 Word 批注', 'Import Word comments')}
                    </button>
                    <button
                      type="button"
                      data-testid="write-consistency-check-comments-btn"
                      className={buttonClass}
                      disabled={busy}
                      onClick={runConsistencyCheck}
                    >
                      <ClipboardCheck className="mr-1 inline h-3 w-3" />{label('一致性检查', 'Consistency check')}
                    </button>
                    <button
                      type="button"
                      data-testid="write-export-review-response-btn"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => void handleExportResponseTable()}
                    >
                      <FileDown className="mr-1 inline h-3 w-3" />{label('导出评审意见回复表', 'Export review response table')}
                    </button>
                  </div>
                  {consistencyReport ? (
                    <div data-testid="write-consistency-report" className="space-y-1.5 rounded-xl border border-ds-border-muted bg-ds-main/50 p-2.5 text-[11.5px]">
                      <div className={`font-semibold ${consistencyReport.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>
                        {consistencyReport.ok
                          ? label('方案一致性校验通过', 'Consistency check passed')
                          : label(`发现 ${consistencyReport.summary.errorCount} 项错误 · ${consistencyReport.summary.warningCount} 项提示`, `${consistencyReport.summary.errorCount} errors · ${consistencyReport.summary.warningCount} warnings`)}
                      </div>
                      {consistencyReport.errors.map((issue, idx) => (
                        <div key={`c-err-${idx}`} className="text-red-700 dark:text-red-300">• {issue.message}</div>
                      ))}
                      {consistencyReport.warnings.map((issue, idx) => (
                        <div key={`c-warn-${idx}`} className="text-amber-700 dark:text-amber-300">• {issue.message}</div>
                      ))}
                      {figureReconciliations.map((item) => (
                        <div key={item.manifestPath} className="mt-1.5 flex items-center justify-between gap-2 border-t border-ds-border-muted pt-1.5 text-[11px] text-ds-muted">
                          <span className="truncate">
                            {label(`关联布置图：${item.manifest.points.length} 点（匹配 ${item.result.matchedPoints.length}）`, `Linked drawing: ${item.manifest.points.length} pts (${item.result.matchedPoints.length} matched)`)}
                          </span>
                          <button
                            type="button"
                            className="shrink-0 rounded border border-ds-border-muted bg-ds-panel px-1.5 py-0.5 text-[10.5px] text-ds-ink hover:bg-ds-hover"
                            onClick={() => handleExportFigureLedger(item.manifest, item.manifestPath)}
                          >
                            {label('导出内业初始台账', 'Export survey ledger')}
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {commentAnchor.text ? <blockquote className="max-h-24 overflow-auto rounded-lg border-l-2 border-accent bg-accent/5 p-2 text-[12px] text-ds-muted">{commentAnchor.text}</blockquote> : null}
                  <textarea rows={3} aria-label={label('添加批注', 'Add a comment')} value={comment} onChange={(event) => setComment(event.target.value)} className={fieldClass} placeholder={label('输入审阅意见…', 'Write a review comment…')} />
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      aria-label={label('新增批注严重程度', 'New comment severity')}
                      value={newCommentSeverity}
                      onChange={(event) => setNewCommentSeverity(event.target.value as CommentSeverity)}
                      className="rounded-md border border-ds-border-muted bg-ds-panel px-2 py-1 text-[11px] text-ds-ink"
                    >
                      <option value="major">{label('严重/必改', 'Major')}</option>
                      <option value="minor">{label('一般', 'Minor')}</option>
                      <option value="suggestion">{label('建议', 'Suggestion')}</option>
                    </select>
                    <input
                      type="text"
                      aria-label={label('关联规范条文', 'Standard reference')}
                      value={newCommentStandardRef}
                      onChange={(event) => setNewCommentStandardRef(event.target.value)}
                      placeholder={label('规范条文 (如 GB 50911)', 'Standard ref (e.g. GB 50911)')}
                      className="rounded-md border border-ds-border-muted bg-ds-panel px-2 py-1 text-[11px] text-ds-ink outline-none focus:border-accent"
                    />
                  </div>
                  <button type="button" className={buttonClass} disabled={!comment.trim() || !commentAnchor.ranges.length || busy || readOnly} onClick={() => void run(async () => {
                    const range = commentAnchor.ranges[0]
                    if (!await onBeforeRestore()) throw new Error(label('请先解决当前文档的保存冲突。', 'Resolve the current save conflict first.'))
                    await window.workwise.createDocumentComment({
                      path,
                      workspaceRoot,
                      text: comment.trim(),
                      anchor: { from: range?.from ?? 0, to: range?.to ?? 0, text: range?.text ?? '' },
                      severity: newCommentSeverity,
                      ...(newCommentStandardRef.trim() ? { standardRef: newCommentStandardRef.trim() } : {})
                    })
                    setComment('')
                    setNewCommentStandardRef('')
                    setRefresh((value) => value + 1)
                  })}>{label('保存批注', 'Save comment')}</button>
                  {mergedComments.map((item) => {
                    const anchorState = commentAnchorStatus(content, item)
                    const isImportedOnly = item.id.startsWith('docx-import-')
                    const isFocused = focusedCommentId === item.id
                    return (
                    <article
                      key={item.id}
                      data-testid={`comment-card-${item.id}`}
                      className={`rounded-xl border p-3 transition ${
                        isFocused ? 'border-accent ring-1 ring-accent/40' : 'border-ds-border-muted'
                      } ${item.status === 'resolved' ? 'opacity-60' : ''}`}
                      onClick={() => {
                        setFocusedCommentId(item.id)
                        onFocusCommentAnchor?.(item)
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-ds-faint">
                        <span>{new Date(item.createdAt).toLocaleString()} · {item.status === 'resolved' ? label('已解决', 'Resolved') : label('待处理', 'Open')}</span>
                        <span className="flex items-center gap-1">
                          {item.standardRef ? <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 font-mono text-emerald-700 dark:text-emerald-300">{item.standardRef}</span> : null}
                          {item.reviewer ? <span className="rounded bg-ds-subtle px-1.5 py-0.5 text-ds-muted">{item.reviewer}</span> : null}
                        </span>
                      </div>
                      {item.anchor.text ? (
                        <blockquote className="mt-2 max-h-20 overflow-auto border-l-2 border-ds-border pl-2 text-[11px] text-ds-faint">
                          {item.anchor.text}
                          {anchorState === 'relocated' ? (
                            <span className="ml-2 text-emerald-700 dark:text-emerald-300">{label('已自动重定位', 'Re-anchored')}</span>
                          ) : anchorState === 'missing' ? (
                            <span className="ml-2 text-amber-700 dark:text-amber-200">{label('原文已变化', 'Anchor changed')}</span>
                          ) : null}
                        </blockquote>
                      ) : null}
                      <p className="mt-2 whitespace-pre-wrap text-[12px] leading-5 text-ds-ink">{item.text}</p>
                      <div className="mt-2 grid grid-cols-2 gap-1.5">
                        <select
                          aria-label={label('处理结论', 'Review disposition')}
                          data-testid={`comment-disposition-${item.id}`}
                          value={item.disposition ?? 'pending'}
                          onChange={(event) => updateReviewMeta(item.id, { disposition: event.target.value as CommentDisposition })}
                          className="rounded-md border border-ds-border-muted bg-ds-panel px-2 py-1 text-[11px] text-ds-ink"
                        >
                          <option value="pending">{label('待处理', 'Pending')}</option>
                          <option value="accepted">{label('已采纳', 'Accepted')}</option>
                          <option value="partially-accepted">{label('部分采纳', 'Partially accepted')}</option>
                          <option value="rejected">{label('未采纳', 'Rejected')}</option>
                        </select>
                        <select
                          aria-label={label('严重程度', 'Severity')}
                          data-testid={`comment-severity-${item.id}`}
                          value={item.severity ?? 'minor'}
                          onChange={(event) => updateReviewMeta(item.id, { severity: event.target.value as CommentSeverity })}
                          className="rounded-md border border-ds-border-muted bg-ds-panel px-2 py-1 text-[11px] text-ds-ink"
                        >
                          <option value="major">{label('严重/必改', 'Major')}</option>
                          <option value="minor">{label('一般', 'Minor')}</option>
                          <option value="suggestion">{label('建议', 'Suggestion')}</option>
                        </select>
                      </div>
                      <input
                        type="text"
                        aria-label={label('回复说明', 'Response note')}
                        value={item.responseNote ?? ''}
                        onChange={(event) => updateReviewMeta(item.id, { responseNote: event.target.value })}
                        placeholder={label('输入评审回复 / 修改说明…', 'Enter review response note…')}
                        className="mt-1.5 w-full rounded-md border border-ds-border-muted bg-ds-panel px-2 py-1 text-[11px] text-ds-ink outline-none focus:border-accent"
                      />
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="button" className={buttonClass} disabled={busy} onClick={() => void run(async () => {
                          if (isImportedOnly) {
                            setImportedComments((prev) => prev.map((c) => c.id === item.id ? { ...c, status: c.status === 'open' ? 'resolved' : 'open' } : c))
                            return
                          }
                          await window.workwise.updateDocumentComment({ path, workspaceRoot, id: item.id, status: item.status === 'open' ? 'resolved' : 'open' })
                          setRefresh((value) => value + 1)
                        })}>{item.status === 'open' ? label('解决', 'Resolve') : label('重新打开', 'Reopen')}</button>
                        <button type="button" className={buttonClass} disabled={busy || aiEditBusy || readOnly} onClick={() => void run(() => onReviewComment(item), true)}>{label('生成修改建议', 'Suggest changes')}</button>
                      </div>
                    </article>
                    )
                  })}
                </div>
              ) : null}
          </div>
        </aside>
      ) : null}
      <div className="flex w-9 shrink-0 flex-col items-center gap-1 py-2" role="toolbar" aria-label={label('文档检查器', 'Document inspector')}>
        {tools.map(({ id, name, icon: Icon }) => (
          <button
            key={id}
            type="button"
            data-testid={`write-tool-${id}`}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition hover:bg-ds-hover hover:text-ds-ink ${tool === id ? 'bg-accent/12 text-accent' : 'text-ds-faint'}`}
            title={name}
            aria-label={name}
            aria-expanded={tool === id}
            onClick={() => {
              if (id === 'comments') setCommentAnchor(selection)
              setTool((current) => current === id ? null : id)
            }}
          >
            <Icon className="h-3.5 w-3.5" strokeWidth={1.85} />
          </button>
        ))}
      </div>
    </div>
  )
}
