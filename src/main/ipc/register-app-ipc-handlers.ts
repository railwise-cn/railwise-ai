import { claimTaskNotification } from '../services/task-notification-service'
import { openDingTalkDesktop } from '../services/dingtalk-desktop-service'
import { reviewDocumentCandidate, decideDocumentCandidate } from '../services/document-candidate-service'
import { redactSecretText } from '../../shared/secret-redaction'
import { app, BrowserWindow, dialog, ipcMain as electronIpcMain, nativeImage, Notification, shell, type IpcMainInvokeEvent, type WebContents } from 'electron'
import brand from '../../shared/product-brand.json'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { startWorkspaceFileWatch, type WorkspaceFileWatch } from '../services/workspace-file-watch-service'
import { z } from 'zod'
import { BrowserOrigin } from '../../../kun/src/contracts/browser-skill.js'
import { CuaActivitySnapshotSchema, CuaAppGrantDecision, CuaDriverDeliveryPreferenceSchema, CuaDriverExecutionModeSchema, CuaDriverSourceSchema } from '../../../kun/src/contracts/cua-driver.js'
import { chunkAttachmentText } from '../../../kun/src/attachments/attachment-chunker.js'
import { getManagedBrowserSkillService, openBrowserExtensionStore } from '../services/managed-browser-skill-service'
import { getManagedCuaDriverService } from '../services/managed-cua-driver-service'
import { getCuaDragHelperService } from '../services/cua-drag-helper-service'
import { getCuaOverlayService } from '../services/cua-overlay-service'
import {
  type AppSettingsPatch,
  type AppSettingsV1,
  type ClawRunResult,
  type ClawTaskFromTextResult,
  type ClawRuntimeStatus,
  type ScheduleRunResult,
  type ScheduleRuntimeStatus,
  type ScheduleTaskFromTextResult
} from '../../shared/app-settings'
import type {
  ClawImInstallPollResult,
  ClawImInstallQrResult,
  DesktopCommand,
  RuntimeRequestResult,
  SystemNotificationResult,
  TurnCompleteNotificationPayload,
  UpstreamModelsResult,
  WorkspacePickResult
} from '../../shared/workwise-api'
import type { WorkspaceFileSaveAsResult } from '../../shared/workspace-file'
import type {
  GuiUpdateDownloadResult,
  GuiUpdateInfo,
  GuiUpdateInstallPreflight,
  GuiUpdateInstallResult,
  GuiUpdateState
} from '../../shared/gui-update'
import { isCandidateImProviderConnectionAllowed } from '../candidate-runtime'
import type { DesignAsset } from '../../shared/design-document'
import { canonicalizeContainmentRoot, isCanonicalPathContained, resolveContainedPath } from '../services/canonical-containment'
import {
  agentProfileListPayloadSchema,
  agentProfileSavePayloadSchema,
  clawMirrorPayloadSchema,
  clawImInstallPollPayloadSchema,
  confirmDialogPayloadSchema,
  clawTaskFromTextPayloadSchema,
  bundledAgentPackInstallPayloadSchema,
  cancelOperationPayloadSchema,
  bundledSkillInstallPayloadSchema,
  runtimeConfigContentSchema,
  desktopCommandSchema,
  documentEngineIdSchema,
  diagnosticsExportPayloadSchema,
  documentParsePayloadSchema,
  defaultPathSchema,
  gitBranchPayloadSchema,
  gitCheckpointCreatePayloadSchema,
  gitRollbackApplyPayloadSchema,
  gitRollbackPreviewPayloadSchema,
  githubSkillInstallPayloadSchema,
  githubSkillSyncPayloadSchema,
  guiUpdateChannelSchema,
  logErrorPayloadSchema,
  lspRequestPayloadSchema,
  managedToolIdSchema,
  catalogSourceCredentialPayloadSchema,
  catalogSourceIdPayloadSchema,
  catalogSourcePayloadSchema,
  pluginInstallPayloadSchema,
  pluginPackagePickerPayloadSchema,
  pluginPrepareCatalogPayloadSchema,
  pluginPreparedIdPayloadSchema,
  pluginPrepareImportPayloadSchema,
  pluginRollbackPayloadSchema,
  pluginPermissionsUpdatePayloadSchema,
  mcpServerActionPayloadSchema,
  mcpServerAuthorizationStatePayloadSchema,
  mcpServerAuthorizePayloadSchema,
  mcpServerCredentialPayloadSchema,
  mcpServerListPayloadSchema,
  mcpServerSavePayloadSchema,
  notificationPayloadSchema,
  openEditorPathPayloadSchema,
  rootPathSchema,
  repoMapBuildPayloadSchema,
  repoMapQueryPayloadSchema,
  runtimeRequestPayloadSchema,
  scheduleTaskFromTextPayloadSchema,
  shellOpenExternalUrlSchema,
  skillListPayloadSchema,
  skillRefreshPayloadSchema,
  skillSaveFilePayloadSchema,
  settingsSetPayloadSchema,
  streamIdSchema,
  workspaceDirectoryCreatePayloadSchema,
  workspaceClipboardImageSavePayloadSchema,
  workspaceDirectoryTargetPayloadSchema,
  workspaceEntryDeletePayloadSchema,
  workspaceEntryRenamePayloadSchema,
  workspaceFileCreatePayloadSchema,
  workspaceFileSaveAsPayloadSchema,
  workspaceFileTargetPayloadSchema,
  workspaceFileWatchPayloadSchema,
  workspaceFileWritePayloadSchema,
  documentReadPayloadSchema,
  documentCandidateReadPayloadSchema,
  documentCandidateDecisionPayloadSchema,
  documentSearchPayloadSchema,
  checkedDocumentWritePayloadSchema,
  documentHistoryPayloadSchema,
  documentRestorePayloadSchema,
  documentCommentCreatePayloadSchema,
  documentCommentUpdatePayloadSchema,
  writeImportDocxCommentsPayloadSchema,
  writeExportReviewResponseTablePayloadSchema,
  writeImportDocumentToMarkdownPayloadSchema,
  documentSemanticsPayloadSchema,
  workspacePreviewPayloadSchema,
  providerConnectionTestPayloadSchema,
  workspaceTrustGetPayloadSchema,
  workspaceTrustSetPayloadSchema,
  workspaceMigrationImportPayloadSchema,
  writeAgnesImageGenerationPayloadSchema,
  writeExportPayloadSchema,
  writeExportPreviewHtmlPayloadSchema,
  writeRichClipboardPayloadSchema,
  designExportPayloadSchema,
  designPptxBytesExportPayloadSchema,
  designDocumentCreatePptxPayloadSchema,
  designDocumentRenamePayloadSchema,
  designDocumentDuplicatePayloadSchema,
  designDocumentDeletePayloadSchema,
  designExportPathPickPayloadSchema,
  designPdfBytesExportPayloadSchema,
  designImageGeneratePayloadSchema,
  designDocumentListPayloadSchema,
  designDocumentLoadPayloadSchema,
  designDocumentSavePayloadSchema,
  designImageImportPayloadSchema,
  designAssetReadPayloadSchema,
  designPptxImportPayloadSchema,
  designPptxRevisionReadPayloadSchema,
  designPptxRevisionSavePayloadSchema,
  designPresetRenderSchema,
  designWriteAssetPayloadSchema,
  readFigurePointManifestsPayloadSchema,
  writeInfographicPayloadSchema,
  writeInlineCompletionCancelPayloadSchema,
  writeInlineCompletionPayloadSchema,
  writeKnowledgeSearchPayloadSchema,
  localKnowledgeListPayloadSchema,
  localKnowledgePickImportPayloadSchema,
  localKnowledgeImportFilesPayloadSchema,
  localKnowledgeUpdateMetaPayloadSchema,
  localKnowledgeDeletePayloadSchema,
  localKnowledgeSearchPayloadSchema,
  localKnowledgeDocChunksPayloadSchema,
  localKnowledgePageImagePayloadSchema,
  orgPackListPayloadSchema,
  orgPackImportPayloadSchema,
  orgPackTogglePayloadSchema,
  orgPackDeletePayloadSchema,
  orgPackExportPayloadSchema,
  workspaceRootSchema,
  pptMasterDeliverableVerifyPayloadSchema
} from './app-ipc-schemas'
import type { JsonSettingsStore } from '../settings-store'
import type { ClawRuntime } from '../claw-runtime'
import type { ScheduleRuntime } from '../schedule-runtime'
import { assertGitWorkspaceAllowed, createAndSwitchGitBranch, getGitBranches, switchGitBranch } from '../services/git-service'
import {
  createWorkspaceDirectory,
  createWorkspaceFile,
  deleteWorkspaceEntry,
  expandHomePath,
  listEditorsResult,
  listWorkspaceDirectory,
  normalizeSkillFolderName,
  openEditorPath,
  openPathWithShell,
  readClipboardImage,
  readWorkspaceImage,
  readWorkspaceFile,
  readWorkspacePptx,
  renameWorkspaceEntry,
  resolveOpenTargetPath,
  resolveWorkspaceFile,
  saveWorkspaceClipboardImage,
  saveWorkspacePptx,
  writeWorkspaceFile
} from '../services/workspace-service'
import {
  cancelWriteInlineCompletion,
  clearWriteInlineCompletionDebugEntries,
  listWriteInlineCompletionDebugEntries,
  requestWriteInlineCompletion
} from '../services/write-inline-completion-service'
import { requestWriteInfographic } from '../services/write-infographic-service'
import { verifyPptMasterDeliverable } from '../services/ppt-master-deliverable-verify'
import {
  ensurePptMasterPythonEnv,
  getPptMasterPythonEnvStatus
} from '../services/ppt-master-python-env'
import { probeWriteKnowledgeBaseStatus, refreshWriteKnowledgeBase, searchWriteKnowledge } from '../services/write-knowledge-service'
import { LocalKnowledgeService } from '../services/local-knowledge-service'
import {
  readDocumentSnapshot,
  searchWorkspaceDocuments,
  writeDocumentChecked,
  listDocumentHistory,
  getDocumentHistoryEntry,
  restoreDocumentHistory,
  listDocumentComments,
  createDocumentComment,
  updateDocumentComment,
  importDocxCommentsForDocument,
  exportReviewResponseTableForDocument,
  importDocumentToEditableMarkdown,
  getDocumentSemantics
} from '../services/write-document-service'
import {
  buildWriteExportPreviewHtml,
  copyWriteDocumentAsRichText,
  exportWriteDocument,
  pickWriteReferenceDocx
} from '../services/write-export-service'
import { renderWriteMermaidPreview } from '../services/write-mermaid-preview'
import { writeMermaidPreviewPayloadSchema } from './app-ipc-schemas'
import { exportDesignToPptx } from '../services/design-export-service'
import { importPptxToDesign } from '../services/design-import-service'
import { renderPresetShape, listPresetShapes } from '../services/design-preset-service'
import { readFigurePointManifestsForDocument, saveDesignAssetToWrite } from '../services/design-write-service'
import {
  createNativePptxDesignDocument,
  deleteDesignDocument,
  duplicateDesignDocument,
  exportDesignPptxRevisionBytes,
  findOrSyncBoundWorkspacePptxDocument,
  listDesignDocuments,
  loadDesignDocument,
  readDesignAsset,
  readDesignPptxRevision,
  readSafeDesignImageSource,
  renameDesignDocument,
  saveDesignPptxRevision,
  saveDesignDocument,
  storeDesignImageAsset,
  storeDesignSourcePptx
} from '../services/design-document-service'
import { normalizeDesignDocument } from '../../shared/design-document'
import { generateAgnesImage } from '../services/write-agnes-image-service'
import { testModelProviderConnection } from '../services/provider-connection-test'
import { resolveKunImageGenerationSettings } from '../../shared/app-settings'
import { createImageGenClient } from '../../../kun/src/adapters/tool/image-gen-tool-provider.js'
import {
  installBundledSkill,
  installGithubSkill,
  listGuiSkills,
  syncGithubManagedSkills
} from '../services/skill-service'
import { installBundledAgentPack } from '../services/agent-pack-service'
import {
  beginManagedLarkLogin,
  completeManagedLarkLogin,
  beginManagedLarkAppSetup,
  checkManagedLarkAppSetup,
  cancelManagedLarkAppSetup,
  diagnoseManagedTool,
  installManagedTool,
  listManagedTools,
  removeManagedTool,
  updateManagedTool
} from '../services/managed-tool-service'
import { diagnoseManagedDingTalk, installManagedDingTalk, beginManagedDingTalkLogin, checkManagedDingTalkLogin, cancelManagedDingTalkLogin } from '../services/managed-dws-service'
import { checkDingTalkTaskAccess, dwsTaskAccessFailure } from '../services/dws-connection-check'
import { appCancellationRegistry } from '../cancellation-registry'
import { runtimeThreadInterruptPath } from '../../shared/runtime-endpoints'
import { atomicWriteFile as durableWriteFile } from '../services/durable-file'
import { AgentProfileService } from '../services/agent-profile-service'
import { WorkspaceTrustService } from '../services/workspace-trust-service'
import { WorkspaceMigrationService } from '../services/workspace-migration-service'
import { DocumentEngineService } from '../services/document-engine-service'
import { ChatAttachmentImportService } from '../services/chat-attachment-import-service'
import { WorkspacePreviewService } from '../services/workspace-preview-service'
import { GitCheckpointService } from '../services/git-checkpoint-service'
import { RepoMapService } from '../services/repo-map-service'
import { McpConfigService } from '../services/mcp-config-service'
import { CatalogCredentialService } from '../services/catalog-credential-service'
import { activatePluginPackage } from '../services/plugin-activation-service'
import { openVerifiedTaskArtifact } from '../services/task-artifact-open'
import { openSpreadsheet, saveSpreadsheetFile, saveWorkbook } from '../services/workspace-sheet-service'
import { MAX_WORKBOOK_BYTES } from '../../shared/workspace-sheet'
import { TaskArtifactPreviewService } from '../services/task-artifact-preview-service'
import { MarketplaceCatalogService } from '../services/marketplace-catalog-service'
import { PluginManagementService } from '../services/plugin-management-service'
import type { CatalogSourceV1, InstalledPackageV1 } from '../../shared/marketplace'
import { MarketplaceInstallError } from '../../shared/marketplace-install-errors'
import {
  declaredMarketplaceSkills,
  marketplaceSkillReadiness,
  readMarketplaceSkillSnapshot
} from '../../shared/marketplace-skill-readiness'
import type { DocumentEngineId } from '../../shared/agent-workbench'
import {
  hasLegacyImChannelCredential,
  protectImChannelCredentials,
  sanitizeImChannelCredentials,
  type ImCredentialService
} from '../services/im-credential-service'
import type { ImDeliveryLedger } from '../services/im-delivery-ledger'
import type { ImHealthService } from '../services/im-health-service'

type GuiUpdaterModule = typeof import('../gui-updater')

function stableGitIpcError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : ''
  if (code === 'workspace_not_allowed' || /active workspace/i.test(message)) {
    return 'Git workspace must stay within the active workspace.'
  }
  return 'Git operation is temporarily unavailable.'
}

function stableGitIpcReason(error: unknown): 'workspace_not_allowed' | 'error' {
  const message = error instanceof Error ? error.message : String(error)
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : ''
  return code === 'workspace_not_allowed' || /active workspace/i.test(message)
    ? 'workspace_not_allowed'
    : 'error'
}

type WorkspaceFileWatchRecord = {
  watcher: WorkspaceFileWatch
  sender: WebContents
  path: string
  workspaceRoot: string
  timer: ReturnType<typeof setTimeout> | null
  changeVersion: number
  initializing: boolean
}

type RegisterAppIpcHandlersOptions = {
  workspaceMigrationService?: WorkspaceMigrationService
  store: JsonSettingsStore
  getMainWindow: () => BrowserWindow | null
  applySettingsPatch: (partial: AppSettingsPatch, expectedRevision?: number) => Promise<AppSettingsV1>
  runtimeRequest: (
    path: string,
    method?: string,
    body?: string
  ) => Promise<RuntimeRequestResult>
  runtimeFileRequest?: (path: string, filePath: string, headers: Record<string, string>) => Promise<RuntimeRequestResult>
  fetchUpstreamModels: () => Promise<UpstreamModelsResult>
  getClawRuntime: () => ClawRuntime | null
  getScheduleRuntime: () => ScheduleRuntime | null
  startFeishuInstallQrcode: (isLark: boolean) => Promise<ClawImInstallQrResult>
  pollFeishuInstall: (deviceCode: string) => Promise<ClawImInstallPollResult>
  startWeixinInstallQrcode: (weixinBridgeUrl?: string) => Promise<ClawImInstallQrResult>
  pollWeixinInstall: (deviceCode: string, weixinBridgeUrl?: string) => Promise<ClawImInstallPollResult>
  getWeixinBridgeAccountStatuses: (accountId?: string) => Promise<import('../../shared/workwise-api').WeixinBridgeAccountStatusV1[]>
  isWeixinBridgeAccountConfigured: (accountId: string) => Promise<boolean>
  getImHealthService?: () => ImHealthService | null
  getImCredentialService?: () => ImCredentialService | null
  getImDeliveryLedger?: () => ImDeliveryLedger | null
  getUserDataPath?: () => string
  resolveRuntimeConfigPath: () => string
  refreshManagedCapabilities?: (status: import('../../shared/workwise-api').ManagedToolStatus) => Promise<void>
  refreshManagedDingTalkCapabilities?: (status: import('../../shared/managed-dws').ManagedDwsStatus) => Promise<void | { enabled: boolean }>
  setManagedDingTalkEnabled?: (enabled: boolean) => Promise<import('../../shared/managed-dws').ManagedDwsResult>
  onMcpServersChanged?: (snapshot: import('../services/mcp-config-service').McpRuntimeSnapshotV1) => Promise<void>
  onSkillsChanged?: (options?: { enable: true }) => Promise<RuntimeRequestResult | void>
  refreshBrowserSkill?: (status: import('../../../kun/src/contracts/browser-skill.js').BrowserCapabilityConfig) => Promise<void>
  refreshCuaDriver?: (status: import('../../../kun/src/contracts/cua-driver.js').CuaDriverCapabilityConfig) => Promise<void>
  emergencyStopCuaDriver?: (threadId?: string) => Promise<import('../../shared/managed-cua-driver').CuaDriverEmergencyStopResult>
  onRuntimeMcpConfigWritten?: (path: string, content: string) => Promise<void> | void
  showTurnCompleteNotification: (
    payload: TurnCompleteNotificationPayload
  ) => Promise<SystemNotificationResult>
  getAppVersion: () => string
  guiUpdateRuntime?: {
    isPrepared: () => boolean
    readSnapshot?: () => Promise<RuntimeRequestResult | undefined>
    prepare: (confirmedSnapshotId?: string) => Promise<void>
    recover: () => Promise<void>
  }
  readGuiUpdateState: () => Promise<GuiUpdateState>
  loadGuiUpdaterModule: () => Promise<GuiUpdaterModule>
  resolveLogDirectory: () => string
  logError: (category: string, message: string, detail?: unknown) => void
  marketplaceCatalogService?: MarketplaceCatalogService
  catalogCredentialService?: CatalogCredentialService
  pluginManagementService?: PluginManagementService
  mcpConfigService?: McpConfigService
  localKnowledgeService?: LocalKnowledgeService
  workwiseHome?: string
}

function parseIpcPayload<T>(channel: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  throw new Error(`Invalid payload for ${channel}: ${issue?.message ?? 'Bad request.'}`)
}

function safeSaveAsFileName(input: string | undefined, fallback = 'generated-file'): string {
  const candidate = (input ?? '').trim().replace(/\0/g, '')
  const name = basename(candidate) || fallback
  if (name === '.' || name === '..') return fallback
  return name
}

async function collectGuiUpdateActiveWork(
  readSnapshot: () => Promise<RuntimeRequestResult | undefined>
): Promise<GuiUpdateInstallPreflight> {
  try {
    const response = await readSnapshot()
    if (!response) return { ok: true, activeWork: [] }
    if (!response.ok) throw new Error(runtimeResponseMessage(response))
    return z.object({
      ok: z.literal(true),
      snapshotId: z.string().regex(/^[a-f0-9]{64}$/),
      activeWork: z.array(z.object({
        kind: z.enum(['agent', 'flow', 'schedule']), id: z.string().min(1), label: z.string(),
        status: z.string(), recoverable: z.boolean()
      }).strict())
    }).strict().parse(JSON.parse(response.body))
  } catch (error) {
    return { ok: false, activeWork: [], message: error instanceof Error ? error.message : String(error) }
  }
}

function runtimeResponseMessage(result: RuntimeRequestResult): string {
  try { const value = JSON.parse(result.body) as { message?: unknown }; if (typeof value.message === 'string') return value.message } catch { /* use status */ }
  return `Runtime request failed (${result.status})`
}

export function buildAttachmentSections(attachmentId: string, text: string, document?: {
  headings: Array<{ text: string; page?: number }>
  tables: Array<{ markdown: string; page?: number }>
  sourceStructure?: { pageCount?: number; worksheets?: string[]; slideCount?: number }
}): Array<{
  id: string; attachmentId: string; ordinal: number; text: string; tokenEstimate: number;
  provenance: { heading?: string; page?: number; table?: string; worksheet?: string; slide?: number }; createdAt: string
}> {
  const pageMarkerPattern = /<!--\s*page\s*:\s*(\d+)\s*-->/gi
  const pageAnchors: Array<{ token: number; page: number }> = []
  let cleanText = ''
  let sourceOffset = 0
  for (const marker of text.matchAll(pageMarkerPattern)) {
    cleanText += text.slice(sourceOffset, marker.index)
    const page = Number(marker[1])
    if (Number.isSafeInteger(page) && page > 0 && page <= (document?.sourceStructure?.pageCount ?? 0)) {
      pageAnchors.push({ token: tokenizeAttachmentText(cleanText).length, page })
    }
    cleanText += ' '
    sourceOffset = marker.index + marker[0].length
  }
  cleanText += text.slice(sourceOffset)
  const tokens = tokenizeAttachmentText(cleanText)
  const tokenOffset = (characterOffset: number): number => tokenizeAttachmentText(cleanText.slice(0, characterOffset)).length
  type ProvenanceAnchor = { token: number; heading?: string; page?: number; worksheet?: string; slide?: number }
  const anchors: ProvenanceAnchor[] = [
    ...(document?.headings ?? []).flatMap((heading) => { const offset = cleanText.indexOf(heading.text); return offset < 0 ? [] : [{ token: tokenOffset(offset), heading: heading.text, page: heading.page }] }),
    ...(document?.sourceStructure?.worksheets ?? []).flatMap((worksheet) => { const offset = cleanText.indexOf(worksheet); return offset < 0 ? [] : [{ token: tokenOffset(offset), worksheet }] }),
    ...[...cleanText.matchAll(/(?:<!--\s*)?slide(?:\s+number)?\s*[:#-]?\s*(\d+)(?:\s*-->)?/gi)].map((match) => ({ token: tokenOffset(match.index), slide: Number(match[1]) }))
  ].sort((left, right) => left.token - right.token)
  const tableAnchors = (document?.tables ?? []).flatMap((table, index) => {
    const probes = [table.markdown, ...table.markdown.split(/[|\n]/)].map((value) => value.trim()).filter((value) => value && !/^[-:]+$/.test(value))
    const offset = probes.map((probe) => cleanText.indexOf(probe)).find((candidate) => candidate >= 0) ?? -1
    return offset < 0 ? [] : [{ token: tokenOffset(offset), table: `table-${index + 1}`, page: table.page }]
  })
  const sections: Array<{ id: string; attachmentId: string; ordinal: number; text: string; tokenEstimate: number; provenance: { heading?: string; page?: number; table?: string; worksheet?: string; slide?: number }; createdAt: string }> = []; const createdAt = new Date().toISOString(); const target = 1200; const stride = 1050
  let pageIndex = -1
  for (let cursor = 0; cursor < tokens.length;) {
    while (pageIndex + 1 < pageAnchors.length && pageAnchors[pageIndex + 1].token <= cursor) pageIndex += 1
    const pageAnchor = pageAnchors[pageIndex]
    const pageEnd = pageAnchors[pageIndex + 1]?.token ?? tokens.length
    const chunkEnd = Math.min(cursor + target, pageEnd)
    const chunk = tokens.slice(cursor, chunkEnd)
    const sectionText = chunk.join(' ')
    const ordinal: number = sections.length
    const activeAnchors = anchors.filter((item) => item.token <= chunkEnd &&
      (pageAnchors.length === 0 || (item.token >= (pageAnchor?.token ?? 0) && item.token < pageEnd)))
    const headingAnchor = [...activeAnchors].reverse().find((item) => item.heading)
    const worksheetAnchor = [...activeAnchors].reverse().find((item) => item.worksheet)
    const slideAnchor = [...activeAnchors].reverse().find((item) => item.slide)
    const table = tableAnchors.find((item) => item.token >= cursor && item.token < chunkEnd)
    const page = pageAnchor?.page ?? table?.page ?? headingAnchor?.page
    const provenance = {
      ...(headingAnchor?.heading ? { heading: headingAnchor.heading } : {}), ...(worksheetAnchor?.worksheet ? { worksheet: worksheetAnchor.worksheet } : {}),
      ...(slideAnchor?.slide ? { slide: slideAnchor.slide } : {}), ...(table?.table ? { table: table.table } : {}),
      ...(page ? { page } : {})
    }
    sections.push({ id: `sec_${createHash('sha256').update(`${attachmentId}\0${ordinal}\0${sectionText}`).digest('hex').slice(0, 24)}`, attachmentId, ordinal, text: sectionText, tokenEstimate: chunk.length, provenance, createdAt })
    cursor = chunkEnd === pageEnd ? pageEnd : cursor + stride
  }
  return sections
}

function tokenizeAttachmentText(text: string): string[] {
  return text.normalize('NFC').match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{1,4}/gu) ?? []
}

export function buildAttachmentParserProvenance(document: {
  engine: DocumentEngineId
  engineVersion: string
}): {
  engine: DocumentEngineId
  version: string
  local: boolean
  parsedAt: string
} {
  return {
    engine: document.engine,
    version: document.engineVersion,
    local: document.engine !== 'mineru-private',
    parsedAt: new Date().toISOString()
  }
}

function saveDialogFilters(fileName: string, mimeType: string | undefined, locale: AppSettingsV1['locale']): Electron.FileFilter[] {
  const ext = extname(fileName).replace(/^\./, '').trim()
  const mime = mimeType?.toLowerCase().trim() ?? ''
  const filters: Electron.FileFilter[] = []
  if (mime.startsWith('image/')) {
    filters.push({ name: locale === 'zh' ? '图片' : 'Images', extensions: ext ? [ext] : ['png', 'jpg', 'jpeg', 'webp', 'gif'] })
  } else if (mime.startsWith('video/')) {
    filters.push({ name: locale === 'zh' ? '视频' : 'Videos', extensions: ext ? [ext] : ['mp4', 'webm', 'mov', 'm4v'] })
  } else if (ext) {
    filters.push({ name: `${ext.toUpperCase()} ${locale === 'zh' ? '文件' : 'file'}`, extensions: [ext] })
  }
  filters.push({ name: locale === 'zh' ? '所有文件' : 'All Files', extensions: ['*'] })
  return filters
}

const cuaSetNextDialogPathsPayloadSchema = z.object({
  kind: z.enum(['open', 'save']).optional(),
  paths: z.array(z.string().trim().min(1).max(4096)).max(32).optional(),
  path: z.string().trim().min(1).max(4096).nullable().optional(),
  canceled: z.boolean().optional(),
  clear: z.boolean().optional()
}).strict()

type QueuedOpenDialogOverride = { canceled: boolean; filePaths: string[] }
type QueuedSaveDialogOverride = { canceled: boolean; filePath: string }

const candidateOpenDialogQueue: QueuedOpenDialogOverride[] = []
const candidateSaveDialogQueue: QueuedSaveDialogOverride[] = []

function isCandidateCuaDialogOverrideEnabled(): boolean {
  return process.env.WORKWISE_CANDIDATE === '1'
}

function consumeCandidateOpenDialogOverride(): QueuedOpenDialogOverride | null {
  if (!isCandidateCuaDialogOverrideEnabled()) {
    candidateOpenDialogQueue.length = 0
    return null
  }
  return candidateOpenDialogQueue.shift() ?? null
}

function consumeCandidateSaveDialogOverride(): QueuedSaveDialogOverride | null {
  if (!isCandidateCuaDialogOverrideEnabled()) {
    candidateSaveDialogQueue.length = 0
    return null
  }
  return candidateSaveDialogQueue.shift() ?? null
}

async function showOpenDialogManaged(
  mainWindow: BrowserWindow | null,
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  const override = consumeCandidateOpenDialogOverride()
  if (override) return override
  return mainWindow
    ? dialog.showOpenDialog(mainWindow, options)
    : dialog.showOpenDialog(options)
}

async function showSaveDialogManaged(
  mainWindow: BrowserWindow | null,
  options: Electron.SaveDialogOptions
): Promise<Electron.SaveDialogReturnValue> {
  const override = consumeCandidateSaveDialogOverride()
  if (override) return override
  return mainWindow
    ? dialog.showSaveDialog(mainWindow, options)
    : dialog.showSaveDialog(options)
}

async function saveWorkspaceFileAs(
  payload: unknown,
  getMainWindow: () => BrowserWindow | null,
  store: JsonSettingsStore
): Promise<WorkspaceFileSaveAsResult> {
  const request = parseIpcPayload('file:save-as', workspaceFileSaveAsPayloadSchema, payload)
  try {
    let sourcePath = ''
    if (request.sourcePath) {
      try {
        sourcePath = await resolveOpenTargetPath(request.sourcePath, request.workspaceRoot, {
          allowBasenameFallback: true
        })
      } catch (error) {
        if (!request.dataBase64) throw error
      }
    }
    const fileName = safeSaveAsFileName(request.suggestedName || (sourcePath ? basename(sourcePath) : undefined))
    const defaultPath = request.workspaceRoot?.trim()
      ? join(expandHomePath(request.workspaceRoot), fileName)
      : fileName
    const { locale } = await store.load()
    const options: Electron.SaveDialogOptions = {
      title: locale === 'zh' ? '保存生成的文件' : 'Save generated file',
      defaultPath,
      filters: saveDialogFilters(fileName, request.mimeType, locale)
    }
    const mainWindow = getMainWindow()
    const result = await showSaveDialogManaged(mainWindow, options)
    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true, message: 'Save cancelled.' }
    }

    const targetPath = resolve(result.filePath)
    await mkdir(dirname(targetPath), { recursive: true })
    if (sourcePath) {
      if (resolve(sourcePath) !== targetPath) {
        await durableWriteFile(targetPath, await readFile(sourcePath))
      }
    } else if (request.dataBase64) {
      await durableWriteFile(targetPath, Buffer.from(request.dataBase64, 'base64'))
    } else {
      return { ok: false, message: 'No file data was available to save.' }
    }
    return { ok: true, path: targetPath }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

function validateMcpConfigContent(content: string): void {
  const trimmed = content.trim()
  if (!trimmed) return
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed) as unknown
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`MCP config must be JSON: ${message}`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('MCP config must be a JSON object.')
  }
}

function runDesktopCommand(
  command: DesktopCommand,
  sender: WebContents,
  getMainWindow: () => BrowserWindow | null
): void {
  const mainWindow = getMainWindow()
  const contents = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : sender

  switch (command) {
    case 'undo':
      contents.undo()
      return
    case 'redo':
      contents.redo()
      return
    case 'cut':
      contents.cut()
      return
    case 'copy':
      contents.copy()
      return
    case 'paste':
      contents.paste()
      return
    case 'selectAll':
      contents.selectAll()
      return
    case 'reload':
      contents.reload()
      return
    case 'zoomIn':
      contents.setZoomLevel(contents.getZoomLevel() + 1)
      return
    case 'zoomOut':
      contents.setZoomLevel(contents.getZoomLevel() - 1)
      return
    case 'resetZoom':
      contents.setZoomLevel(0)
      return
    case 'toggleDevTools':
      contents.toggleDevTools()
      return
    case 'minimize':
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize()
      return
    case 'toggleMaximize':
      if (!mainWindow || mainWindow.isDestroyed()) return
      if (mainWindow.isMaximized()) {
        mainWindow.unmaximize()
      } else {
        mainWindow.maximize()
      }
      return
    case 'close':
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
      return
    case 'quit':
      app.quit()
      return
  }
}

export function isTrustedRendererFrameUrl(url: string, devRendererUrl?: string | null): boolean {
  if (!url) return false
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'file:' && parsed.pathname.replaceAll('\\', '/').includes('/renderer/index.html')) {
      return true
    }
    if (devRendererUrl) {
      const devParsed = new URL(devRendererUrl)
      if (parsed.origin === devParsed.origin) return true
    }
  } catch {
    return false
  }
  return false
}

export function assertTrustedIpcSender(
  event: IpcMainInvokeEvent | undefined,
  getMainWindow: () => BrowserWindow | null
): void {
  const senderFrame = event?.senderFrame
  if (!senderFrame) {
    // Allow synthetic Vitest handler calls that invoke callbacks without an Electron WebFrameMain.
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return
    const mainWin = getMainWindow()
    if (mainWin && !mainWin.isDestroyed()) {
      throw new Error('Rejected IPC request without a verified senderFrame.')
    }
    return
  }
  const frameUrl = typeof senderFrame.url === 'string' ? senderFrame.url : ''
  const devUrl = process.env.ELECTRON_RENDERER_URL?.trim() || null
  if (!isTrustedRendererFrameUrl(frameUrl, devUrl)) {
    throw new Error(`Rejected IPC request from untrusted senderFrame: ${frameUrl || 'unknown'}`)
  }
  const topFrame = senderFrame.top
  if (topFrame && topFrame !== senderFrame) {
    const topUrl = typeof topFrame.url === 'string' ? topFrame.url : ''
    if (!isTrustedRendererFrameUrl(topUrl, devUrl)) {
      throw new Error(`Rejected IPC request from untrusted top frame: ${topUrl || 'unknown'}`)
    }
  }
}

export function registerAppIpcHandlers(options: RegisterAppIpcHandlersOptions): void {
  const {
    store,
    getMainWindow,
    applySettingsPatch,
    runtimeRequest,
    runtimeFileRequest,
    fetchUpstreamModels,
    getClawRuntime,
    getScheduleRuntime,
    startFeishuInstallQrcode,
    pollFeishuInstall,
    startWeixinInstallQrcode,
    pollWeixinInstall,
    getWeixinBridgeAccountStatuses,
    isWeixinBridgeAccountConfigured,
    getImHealthService,
    getImCredentialService,
    getImDeliveryLedger,
    getUserDataPath,
    resolveRuntimeConfigPath,
    onRuntimeMcpConfigWritten,
    refreshManagedCapabilities,
    refreshManagedDingTalkCapabilities,
    setManagedDingTalkEnabled,
    showTurnCompleteNotification,
    getAppVersion,
    readGuiUpdateState,
    loadGuiUpdaterModule,
    resolveLogDirectory,
    logError
  } = options
  const ipcMain = {
    handle: (
      channel: string,
      listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown
    ): void => {
      electronIpcMain.handle(channel, (event, ...args) => {
        assertTrustedIpcSender(event, getMainWindow)
        return listener(event, ...args)
      })
    },
    on: (
      channel: string,
      listener: (event: Electron.IpcMainEvent, ...args: any[]) => void
    ): void => {
      if (typeof electronIpcMain.on !== 'function') return
      electronIpcMain.on(channel, (event, ...args) => {
        assertTrustedIpcSender(event as unknown as IpcMainInvokeEvent, getMainWindow)
        listener(event, ...args)
      })
    }
  }
  const taskArtifactPreview = new TaskArtifactPreviewService(runtimeRequest)
  app.once('before-quit', () => { void taskArtifactPreview.dispose() })
  const workspaceFileWatchers = new Map<string, WorkspaceFileWatchRecord>()
  const agentProfileService = new AgentProfileService()
  const workspaceTrustService = new WorkspaceTrustService()
  const workspaceMigrationService = options.workspaceMigrationService ?? new WorkspaceMigrationService()
  const documentEngineService = new DocumentEngineService({
    resourcesPath: process.resourcesPath,
    developmentRoot: process.cwd()
  })
  const workspacePreviewService = new WorkspacePreviewService(documentEngineService)
  const chatAttachmentImportService = new ChatAttachmentImportService({
    managedRoot: join(app.getPath('userData'), 'chat-attachments'),
    documentEngine: documentEngineService
  })
  const gitCheckpointService = new GitCheckpointService()
  const repoMapService = new RepoMapService()
  const mcpConfigService = options.mcpConfigService ?? new McpConfigService()
  const notifyMcpServersChanged = async (): Promise<void> => {
    if (options.onMcpServersChanged) await options.onMcpServersChanged(await mcpConfigService.runtimeSnapshot())
  }
  const catalogCredentialService = options.catalogCredentialService ?? new CatalogCredentialService()
  const marketplaceCatalogService = options.marketplaceCatalogService ?? new MarketplaceCatalogService({
    resolveWorkspaceRoot: async () => (await store.load()).workspaceRoot,
    resolveSecret: async (secretKey) => (await catalogCredentialService.resolve(secretKey)) ?? null
  })
  const pluginManagementService = options.pluginManagementService ?? new PluginManagementService()
  const localKnowledgeService = options.localKnowledgeService ?? new LocalKnowledgeService({
    workwiseHome: options.workwiseHome
  })
  ;(app as typeof app & { once?: typeof app.once }).once?.('before-quit', () => {
    mcpConfigService.dispose()
    localKnowledgeService.close()
  })
  let skillCatalogGeneration = 1

  const notifySkillsChanged = async (skillOptions?: { enable: true }): Promise<RuntimeRequestResult | void> => {
    try {
      return await options.onSkillsChanged?.(skillOptions)
    } finally {
      skillCatalogGeneration += 1
      getMainWindow()?.webContents.send('skills:changed', skillCatalogGeneration)
    }
  }

  const notifyPluginCapabilitiesChanged = async (mcpChanged: boolean, installed?: InstalledPackageV1, skillNames?: string[]) => {
    const [skills, mcp] = await Promise.allSettled([notifySkillsChanged(), mcpChanged ? notifyMcpServersChanged() : undefined])
    const errors = [
      ...(skills.status === 'rejected' && skillNames === undefined ? [skills.reason] : []),
      ...(mcp.status === 'rejected' ? [mcp.reason] : [])
    ]
    if (errors.length) {
      throw new MarketplaceInstallError('refresh-failed', 'The package was saved, but its capabilities could not be refreshed.',
        errors.length === 1 ? errors[0] : new AggregateError(errors))
    }
    if (installed && skillNames !== undefined) {
      if (skills.status !== 'fulfilled') return 'unavailable'
      const readReadiness = async (initialValue?: typeof skills.value) => {
        const snapshot = installed.workspaceRoot
          ? readMarketplaceSkillSnapshot(await runtimeRequest(
            `/v1/skills?${new URLSearchParams({ scope: 'available', workspace: installed.workspaceRoot })}`, 'GET'
          ).catch(() => undefined))
          : readMarketplaceSkillSnapshot(initialValue, 'state')
        return {
          snapshot,
          readiness: marketplaceSkillReadiness(snapshot, installed.artifact.location, skillNames)
        }
      }
      let current = await readReadiness(skills.value)
      const shadowedByDifferentRoot = Boolean(
        current.snapshot?.skills?.some(
          (entry) => skillNames.includes(entry.id) || skillNames.includes(entry.name)
        )
      )
      if (current.readiness === 'pending' && !shadowedByDifferentRoot) {
        for (const delayMs of [150, 350]) {
          await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs))
          const refreshed = await notifySkillsChanged().catch(() => undefined)
          current = await readReadiness(refreshed)
          if (current.readiness !== 'pending') break
        }
      }
      return current.readiness
    }
  }

  const loadSkillCatalog = async (workspaceRoot?: string) => {
    const settings = await store.load()
    const result = await listGuiSkills(settings, workspaceRoot)
    return result.ok ? { ...result, generation: skillCatalogGeneration } : result
  }

  const disposeWorkspaceFileWatch = (watchId: string): boolean => {
    const record = workspaceFileWatchers.get(watchId)
    if (!record) return false
    if (record.timer) clearTimeout(record.timer)
    try {
      record.watcher.close()
    } catch (error) {
      logError('workspace-watch', 'Failed to close workspace file watcher', {
        watchId,
        message: error instanceof Error ? error.message : String(error)
      })
    }
    workspaceFileWatchers.delete(watchId)
    return true
  }

  const disposeWorkspaceFileWatchesForSender = (sender: WebContents): void => {
    for (const [watchId, record] of workspaceFileWatchers) {
      if (record.sender.id === sender.id) {
        disposeWorkspaceFileWatch(watchId)
      }
    }
  }

  const emitWorkspaceFileChange = async (watchId: string): Promise<void> => {
    const record = workspaceFileWatchers.get(watchId)
    if (!record) return
    const changeVersion = record.changeVersion
    const changedAt = new Date().toISOString()
    try {
      const result = await readWorkspaceFile({
        path: record.path,
        workspaceRoot: record.workspaceRoot
      })
      const latest = workspaceFileWatchers.get(watchId)
      if (latest !== record || latest.changeVersion !== changeVersion || latest.sender.isDestroyed()) return
      if (result.ok) {
        latest.sender.send('file:workspace-changed', {
          ok: true,
          watchId,
          workspaceRoot: latest.workspaceRoot,
          path: result.path,
          content: result.content,
          size: result.size,
          truncated: result.truncated,
          changedAt
        })
        return
      }
      latest.sender.send('file:workspace-changed', {
        ok: false,
        watchId,
        workspaceRoot: latest.workspaceRoot,
        path: latest.path,
        message: result.message,
        changedAt
      })
    } catch (error) {
      const latest = workspaceFileWatchers.get(watchId)
      if (latest !== record || latest.changeVersion !== changeVersion || latest.sender.isDestroyed()) return
      latest.sender.send('file:workspace-changed', {
        ok: false,
        watchId,
        workspaceRoot: latest.workspaceRoot,
        path: latest.path,
        message: error instanceof Error ? error.message : String(error),
        changedAt
      })
    }
  }

  const scheduleWorkspaceFileChange = (watchId: string): void => {
    const record = workspaceFileWatchers.get(watchId)
    if (!record) return
    record.changeVersion += 1
    if (record.initializing) return
    if (record.timer) clearTimeout(record.timer)
    record.timer = setTimeout(() => {
      const latest = workspaceFileWatchers.get(watchId)
      if (!latest) return
      latest.timer = null
      void emitWorkspaceFileChange(watchId)
    }, 90)
  }

  ipcMain.handle('settings:get', async () => {
    const settings = await store.load()
    return {
      ...settings,
      claw: {
        ...settings.claw,
        // The main process retains legacy values only to retry a durable
        // migration. Renderer settings must never receive those secrets.
        im: { ...settings.claw.im, secret: '' },
        channels: sanitizeImChannelCredentials(settings.claw.channels)
      }
    }
  })
  ipcMain.handle('settings:set', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('settings:set', settingsSetPayloadSchema, payload)
    return parsed.expectedRevision === undefined
      ? applySettingsPatch(parsed.patch as AppSettingsPatch)
      : applySettingsPatch(parsed.patch as AppSettingsPatch, parsed.expectedRevision)
  })

  ipcMain.handle('runtime:request', async (_, payload: unknown) => {
    const request = parseIpcPayload('runtime:request', runtimeRequestPayloadSchema, payload)
    if (new URL(request.path, 'http://runtime').pathname === '/v1/runtime/mcp-config') throw new Error('MCP 配置仅能通过连接器设置更新。')
    const method = (request.method ?? 'GET').toUpperCase()
    const deleteThread = method === 'DELETE'
      ? /^\/v1\/threads\/([^/?]+)$/.exec(request.path)
      : null
    if (deleteThread?.[1]) {
      await appCancellationRegistry.cancel(
        { scope: 'thread', id: decodeURIComponent(deleteThread[1]) },
        'thread_deleted'
      )
    }
    const result = await runtimeRequest(request.path, request.method, request.body)
    const startMatch = method === 'POST'
      ? /^\/v1\/threads\/([^/?]+)\/(?:turns|review)$/.exec(request.path)
      : null
    if (result.ok && startMatch?.[1]) {
      try {
        const body = JSON.parse(result.body) as { threadId?: unknown; turnId?: unknown }
        const threadId = typeof body.threadId === 'string'
          ? body.threadId
          : decodeURIComponent(startMatch[1])
        const turnId = typeof body.turnId === 'string' ? body.turnId : ''
        if (threadId && turnId) {
          appCancellationRegistry.register(
            { scope: 'thread', id: threadId },
            { parent: { scope: 'app', id: 'app' } }
          )
          appCancellationRegistry.register(
            { scope: 'turn', id: turnId },
            {
              parent: { scope: 'thread', id: threadId },
              cleanup: async () => {
                await runtimeRequest(
                  runtimeThreadInterruptPath(threadId, turnId),
                  'POST',
                  JSON.stringify({ discard: false })
                ).catch(() => undefined)
              }
            }
          )
        }
      } catch {
        // Invalid successful responses are handled by the renderer contract parser.
      }
    }
    return result
  })
  ipcMain.handle('diagnostics:export-task', async (_, payload: unknown) => {
    const request = parseIpcPayload('diagnostics:export-task', diagnosticsExportPayloadSchema, payload)
    const response = await runtimeRequest(`/v1/tasks/${encodeURIComponent(request.taskId)}/diagnostics`, 'GET')
    if (!response.ok) {
      return { ok: false, message: `Unable to collect diagnostics (${response.status}).` }
    }
    let normalized: string
    try {
      normalized = `${JSON.stringify(JSON.parse(response.body), null, 2)}\n`
    } catch {
      return { ok: false, message: 'The runtime returned an invalid diagnostics response.' }
    }
    const { locale } = await store.load()
    const options: Electron.SaveDialogOptions = {
      title: locale === 'zh' ? `导出 ${brand.platform} 任务诊断包` : `Export ${brand.platform} task diagnostics`,
      defaultPath: `RailWise-AI-task-diagnostics-${request.taskId}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const mainWindow = getMainWindow()
    const result = await showSaveDialogManaged(mainWindow, options)
    if (result.canceled || !result.filePath) return { ok: false, canceled: true }
    await durableWriteFile(result.filePath, normalized)
    return { ok: true, path: result.filePath }
  })
  ipcMain.handle('operation:cancel', async (_, payload: unknown) => {
    const request = parseIpcPayload('operation:cancel', cancelOperationPayloadSchema, payload)
    const cancelled = await appCancellationRegistry.cancel(
      { scope: request.scope, id: request.id },
      request.reason
    )
    return { ok: true as const, cancelled }
  })

  ipcMain.handle('agent-profile:list', async (_, payload: unknown) => {
    const request = parseIpcPayload('agent-profile:list', agentProfileListPayloadSchema, payload)
    return agentProfileService.list(request.workspaceRoot)
  })
  ipcMain.handle('agent-profile:save', async (_, payload: unknown) => {
    const request = parseIpcPayload('agent-profile:save', agentProfileSavePayloadSchema, payload)
    return agentProfileService.save({
      scope: request.scope,
      workspaceRoot: request.workspaceRoot,
      profile: request.profile,
      expectedRevision: request.expectedRevision,
      idempotencyKey: request.idempotencyKey
    })
  })
  ipcMain.handle('workspace-trust:get', async (_, payload: unknown) => {
    const request = parseIpcPayload('workspace-trust:get', workspaceTrustGetPayloadSchema, payload)
    return workspaceTrustService.get(request.workspaceRoot)
  })
  ipcMain.handle('workspace-migration:scan', async () => workspaceMigrationService.scan())
  ipcMain.handle('workspace-migration:aliases', async () => workspaceMigrationService.aliases())
  ipcMain.handle('workspace-migration:import-snapshot', async (_, payload: unknown) => {
    const request = parseIpcPayload('workspace-migration:import-snapshot', workspaceMigrationImportPayloadSchema, payload)
    return workspaceMigrationService.importSnapshot(request)
  })
  ipcMain.handle('workspace-trust:set', async (_, payload: unknown) => {
    const request = parseIpcPayload('workspace-trust:set', workspaceTrustSetPayloadSchema, payload)
    return workspaceTrustService.set({
      workspaceRoot: request.workspaceRoot,
      level: request.level,
      expectedRevision: request.expectedRevision,
      confirmed: request.confirmed,
      idempotencyKey: request.idempotencyKey
    })
  })
  ipcMain.handle('mcp-server:list', async (_, payload: unknown) => {
    const request = parseIpcPayload('mcp-server:list', mcpServerListPayloadSchema, payload)
    return mcpConfigService.list(request.workspaceRoot)
  })
  ipcMain.handle('task-artifact:open', async (_, payload: unknown) => {
    const request = parseIpcPayload('task-artifact:open', z.object({ taskId: z.string().trim().min(1).max(256), artifactId: z.string().trim().min(1).max(256) }).strict(), payload)
    return openVerifiedTaskArtifact(request, { runtimeRequest, openPath: path => shell.openPath(path) })
  })
  const spreadsheetPath = z.object({ workspaceRoot: z.string().trim().min(1).max(4096), path: z.string().trim().min(1).max(4096) })
  const spreadsheetArtifact = z.object({ taskId: z.string().trim().min(1).max(256), artifactId: z.string().trim().min(1).max(256) }).strict()
  ipcMain.handle('spreadsheet:pick', async (_, payload: unknown): Promise<WorkspacePickResult> => {
    const request = parseIpcPayload('spreadsheet:pick', spreadsheetPath.pick({ workspaceRoot: true }).strict(), payload)
    const root = await canonicalizeContainmentRoot(request.workspaceRoot)
    const options: Electron.OpenDialogOptions = {
      defaultPath: root,
      properties: ['openFile'],
      filters: [{ name: 'RailWise / Excel', extensions: ['rwsheet', 'xlsx'] }]
    }
    const mainWindow = getMainWindow()
    const selection = await showOpenDialogManaged(mainWindow, options)
    if (selection.canceled || !selection.filePaths[0]) return { canceled: true, path: null }
    const path = await resolveContainedPath({
      root, target: selection.filePaths[0], expect: 'file', mustExist: true, rejectFinalLink: true
    })
    return { canceled: false, path }
  })
  ipcMain.handle('spreadsheet:open', async (_, payload: unknown) => {
    const request = parseIpcPayload('spreadsheet:open', z.union([spreadsheetPath.strict(), spreadsheetArtifact]), payload)
    return openSpreadsheet(request, runtimeRequest)
  })
  ipcMain.handle('spreadsheet:save', async (_, payload: unknown) => {
    const request = parseIpcPayload('spreadsheet:save', spreadsheetPath.extend({
      content: z.string().max(MAX_WORKBOOK_BYTES),
      expectedSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable()
    }).strict(), payload)
    return saveWorkbook(request)
  })
  ipcMain.handle('spreadsheet:save-file', async (_, payload: unknown) => {
    const request = parseIpcPayload('spreadsheet:save-file', spreadsheetPath.extend({
      sheets: z.array(z.object({
        name: z.string().min(1).max(255),
        cells: z.array(z.object({
          row: z.number().int().min(0).max(20_000),
          column: z.number().int().min(0).max(512),
          value: z.union([z.string().max(65_536), z.number().finite(), z.boolean()])
        }).strict()).max(100_000)
      }).strict()).min(1).max(64),
      expectedSha256: z.string().regex(/^[a-f0-9]{64}$/).nullable()
    }).strict(), payload)
    return saveSpreadsheetFile(request)
  })
  ipcMain.handle('task-artifact:preview', async (_, payload: unknown) => {
    const request = parseIpcPayload('task-artifact:preview', z.object({ taskId: z.string().trim().min(1).max(256), artifactId: z.string().trim().min(1).max(256) }).strict(), payload)
    try { return { ok: true, ...await taskArtifactPreview.open(request) } }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : '网页成果暂时无法预览。' } }
  })
  ipcMain.handle('mcp-server:save', async (_, payload: unknown) => {
    const request = parseIpcPayload('mcp-server:save', mcpServerSavePayloadSchema, payload)
    if (request.config.managedPreset === 'zotero-readonly') {
      const current = (await mcpConfigService.list(request.config.workspaceRoot)).find(item => item.id === request.config.id)
      if (current?.managedPreset !== 'zotero-readonly' || request.config.command !== current.command || JSON.stringify(request.config.args ?? []) !== JSON.stringify(current.args ?? [])) {
        throw new Error('Zotero 只读连接仅能通过已核验的插件安装创建，保留现有配置。')
      }
    }
    const saved = await mcpConfigService.save(request)
    await notifyMcpServersChanged()
    return saved
  })
  ipcMain.handle('mcp-server:test', async (_, payload: unknown) => {
    const request = parseIpcPayload('mcp-server:test', mcpServerActionPayloadSchema, payload)
    const result = await mcpConfigService.test(request.serverId, request.workspaceRoot)
    if (result.state === 'connected' && result.authorized) await notifyMcpServersChanged()
    return result
  })
  ipcMain.handle('mcp-server:authorize', async (_, payload: unknown) => {
    const request = parseIpcPayload('mcp-server:authorize', mcpServerAuthorizePayloadSchema, payload)
    const result = await mcpConfigService.authorize(request)
    if (result.authorized) await notifyMcpServersChanged()
    return result
  })
  ipcMain.handle('mcp-server:wait-authorization', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'mcp-server:wait-authorization',
      mcpServerAuthorizationStatePayloadSchema,
      payload
    )
    const result = await mcpConfigService.waitForAuthorization(request)
    if (result.authorized) await notifyMcpServersChanged()
    return result
  })
  ipcMain.handle('mcp-server:cancel-authorization', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'mcp-server:cancel-authorization',
      mcpServerAuthorizationStatePayloadSchema,
      payload
    )
    return mcpConfigService.cancelAuthorization(request)
  })
  ipcMain.handle('mcp-server:set-credential', async (_, payload: unknown) => {
    const request = parseIpcPayload('mcp-server:set-credential', mcpServerCredentialPayloadSchema, payload)
    const saved = await mcpConfigService.setCredential(request)
    await notifyMcpServersChanged()
    return saved
  })
  ipcMain.handle('catalog:list-sources', async () => marketplaceCatalogService.listSources())
  ipcMain.handle('catalog:list-packages', async () => marketplaceCatalogService.listPackages())
  ipcMain.handle('catalog:get-snapshot', async (_, payload: unknown) => {
    const request = parseIpcPayload('catalog:get-snapshot', catalogSourceIdPayloadSchema, payload)
    return marketplaceCatalogService.getSnapshot(request.sourceId)
  })
  ipcMain.handle('catalog:upsert-source', async (_, payload: unknown) => {
    const source = parseIpcPayload('catalog:upsert-source', catalogSourcePayloadSchema, payload)
    const previous = (await marketplaceCatalogService.listSources())
      .find((candidate) => candidate.id === source.id)
    const saved = await marketplaceCatalogService.upsertSource(source as CatalogSourceV1)
    if (previous?.auth.type === 'token' &&
        (saved.auth.type !== 'token' || saved.auth.secretKey !== previous.auth.secretKey)) {
      await catalogCredentialService.remove(previous.auth.secretKey)
    }
    return saved
  })
  ipcMain.handle('catalog:list-credential-statuses', async () => {
    const sources = await marketplaceCatalogService.listSources()
    return Promise.all(sources
      .filter((source) => source.auth.type === 'token')
      .map((source) => catalogCredentialService.status(source.id, source.auth.type === 'token'
        ? source.auth.secretKey
        : '')))
  })
  ipcMain.handle('catalog:set-credential', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'catalog:set-credential',
      catalogSourceCredentialPayloadSchema,
      payload
    )
    const source = (await marketplaceCatalogService.listSources())
      .find((candidate) => candidate.id === request.sourceId)
    if (!source) throw new Error('Catalog source was not found.')
    if (source.auth.type !== 'token') throw new Error('Catalog source does not use token authentication.')
    const storage = await catalogCredentialService.set(source.auth.secretKey, request.accessToken)
    return { sourceId: source.id, configured: true, storage }
  })
  ipcMain.handle('catalog:clear-credential', async (_, payload: unknown) => {
    const request = parseIpcPayload('catalog:clear-credential', catalogSourceIdPayloadSchema, payload)
    const source = (await marketplaceCatalogService.listSources())
      .find((candidate) => candidate.id === request.sourceId)
    if (!source) throw new Error('Catalog source was not found.')
    if (source.auth.type === 'token') await catalogCredentialService.remove(source.auth.secretKey)
    return { sourceId: source.id, configured: false }
  })
  ipcMain.handle('catalog:remove-source', async (_, payload: unknown) => {
    const request = parseIpcPayload('catalog:remove-source', catalogSourceIdPayloadSchema, payload)
    const source = (await marketplaceCatalogService.listSources())
      .find((candidate) => candidate.id === request.sourceId)
    await marketplaceCatalogService.removeSource(request.sourceId)
    if (source?.auth.type === 'token') await catalogCredentialService.remove(source.auth.secretKey)
  })
  ipcMain.handle('catalog:sync-source', async (_, payload: unknown) => {
    const request = parseIpcPayload('catalog:sync-source', catalogSourceIdPayloadSchema, payload)
    const source = (await marketplaceCatalogService.listSources()).find(item => item.id === request.sourceId)
    if (source?.auth.type === 'token') return catalogCredentialService.withProtectedStorageRetry(
      source.auth.secretKey, () => marketplaceCatalogService.syncSource(request.sourceId)
    )
    return marketplaceCatalogService.syncSource(request.sourceId)
  })
  ipcMain.handle('plugin:list-installed', async () => pluginManagementService.listInstalled())
  ipcMain.handle('plugin:list-update-diagnostics', async () => {
    const catalog = await marketplaceCatalogService.listPackages()
    return pluginManagementService.diagnoseUpdates(catalog.packages.map((entry) => entry.package))
  })
  ipcMain.handle('plugin:pick-package', async (_, payload: unknown): Promise<WorkspacePickResult> => {
    const request = parseIpcPayload('plugin:pick-package', pluginPackagePickerPayloadSchema, payload)
    const { locale } = await store.load()
    const options: Electron.OpenDialogOptions = request.mode === 'file'
      ? {
          title: locale === 'zh' ? `导入 ${brand.platform} 插件包` : `Import ${brand.platform} plugin package`,
          filters: [{ name: locale === 'zh' ? '插件包' : 'Plugin packages', extensions: ['rwplug', 'monitorpack', 'wwx', 'mcpb', 'zip'] }],
          properties: ['openFile', 'dontAddToRecent']
        }
      : {
          title: locale === 'zh' ? '导入 Codex 插件目录' : 'Import Codex plugin directory',
          properties: ['openDirectory', 'dontAddToRecent']
        }
    const mainWindow = getMainWindow()
    const result = await showOpenDialogManaged(mainWindow, options)
    return {
      canceled: result.canceled,
      path: result.canceled ? null : (result.filePaths[0] ?? null)
    }
  })
  ipcMain.handle('plugin:prepare-import', async (_, payload: unknown) => {
    const request = parseIpcPayload('plugin:prepare-import', pluginPrepareImportPayloadSchema, payload)
    return pluginManagementService.prepareImport(request)
  })
  ipcMain.handle('plugin:prepare-catalog', async (_, payload: unknown) => {
    const request = parseIpcPayload('plugin:prepare-catalog', pluginPrepareCatalogPayloadSchema, payload)
    const catalog = await marketplaceCatalogService.listPackages()
    const entry = catalog.packages.find((candidate) =>
      candidate.sourceId === request.sourceId && candidate.package.id === request.packageId
    )
    if (!entry) throw new MarketplaceInstallError('package-unavailable', 'Catalog package was not found.')
    return pluginManagementService.prepareCatalogPackage(entry.package)
  })
  ipcMain.handle('plugin:cancel-import', async (_, payload: unknown) => {
    const request = parseIpcPayload('plugin:cancel-import', pluginPreparedIdPayloadSchema, payload)
    return pluginManagementService.cancelPrepared(request.preparedId)
  })
  ipcMain.handle('plugin:install', async (_, payload: unknown) => {
    const request = parseIpcPayload('plugin:install', pluginInstallPayloadSchema, payload)
    let mcpChanged = false
    let skillNames: string[] | undefined
    const installed = await pluginManagementService.installPrepared(
      request,
      async (record, item) => {
        skillNames = declaredMarketplaceSkills(item.components, item)
        const applied = await activatePluginPackage({
          item,
          installed: record,
          workspaceRoot: record.workspaceRoot,
          mcpConfigService,
          idempotencyKey: request.idempotencyKey
        })
        mcpChanged = applied.mcpChanged
      }
    )
    const skillRuntime = await notifyPluginCapabilitiesChanged(mcpChanged, installed, skillNames)
    return skillRuntime ? { ...installed, skillRuntime } : installed
  })
  ipcMain.handle('plugin:rollback', async (_, payload: unknown) => {
    const request = parseIpcPayload('plugin:rollback', pluginRollbackPayloadSchema, payload)
    let mcpChanged = false
    let skillNames: string[] | undefined
    const installed = await pluginManagementService.rollback(
      request,
      async (record, item) => {
        skillNames = declaredMarketplaceSkills(item.components, item)
        const applied = await activatePluginPackage({
          item,
          installed: record,
          workspaceRoot: record.workspaceRoot,
          mcpConfigService,
          idempotencyKey: `${request.idempotencyKey}:activate`
        })
        mcpChanged = applied.mcpChanged
      }
    )
    const skillRuntime = await notifyPluginCapabilitiesChanged(mcpChanged, installed, skillNames)
    return skillRuntime ? { ...installed, skillRuntime } : installed
  })
  ipcMain.handle('plugin:update-permissions', async (_, payload: unknown) => {
    const request = parseIpcPayload('plugin:update-permissions', pluginPermissionsUpdatePayloadSchema, payload)
    const installed = (await pluginManagementService.listInstalled())
      .find((record) => record.packageId === request.packageId)
    if (!installed) throw new Error('Package is not installed.')
    const catalog = await marketplaceCatalogService.listPackages()
    const entry = catalog.packages.find((candidate) =>
      candidate.package.id === request.packageId && candidate.package.source.id === installed.source.id
    )
    if (!entry) throw new Error('Installed package is not available in the current catalog.')
    let mcpChanged = false
    const updated = await pluginManagementService.updatePermissions(
      entry.package,
      request,
      async (record, item) => {
        const applied = await activatePluginPackage({
          item,
          installed: record,
          workspaceRoot: record.workspaceRoot,
          mcpConfigService,
          idempotencyKey: `${request.idempotencyKey}:activate`
        })
        mcpChanged = applied.mcpChanged
      }
    )
    const skillNames = declaredMarketplaceSkills(entry.package.components, entry.package)
    await notifyPluginCapabilitiesChanged(mcpChanged, updated, skillNames)
    return updated
  })
  ipcMain.handle('document-engine:list', async () => {
    const settings = await store.load()
    return documentEngineService.listEngines(
      settings.documents.privateMineruServerUrl,
      settings.documents.unlimitedOcrServerUrl
    )
  })
  ipcMain.handle('document-engine:diagnose', async (_, payload: unknown) => {
    const id = parseIpcPayload('document-engine:diagnose', documentEngineIdSchema, payload)
    const settings = await store.load()
    const status = await documentEngineService.listEngines(
      settings.documents.privateMineruServerUrl,
      settings.documents.unlimitedOcrServerUrl
    )
    return status.find((entry) => entry.id === id)!
  })
  ipcMain.handle('document-engine:install', async (_, payload: unknown) => {
    const id = parseIpcPayload('document-engine:install', documentEngineIdSchema, payload)
    const settings = await store.load()
    const status = await documentEngineService.listEngines(
      settings.documents.privateMineruServerUrl,
      settings.documents.unlimitedOcrServerUrl
    )
    const current = status.find((entry) => entry.id === id)!
    if (id === 'mineru-local' && current.state === 'not_installed') {
      return documentEngineService.installMineru()
    }
    return current
  })
  ipcMain.handle('document-engine:parse', async (_, payload: unknown) => {
    const request = parseIpcPayload('document-engine:parse', documentParsePayloadSchema, payload)
    const settings = await store.load()
    const allowed = settings.documents.allowPrivateServerUploadByWorkspace[request.workspaceRoot] === true
    return documentEngineService.parse({
      ...request,
      unlimitedOcrServerUrl: settings.documents.unlimitedOcrServerUrl,
      allowPrivateServerUpload: request.allowPrivateServerUpload === true && allowed
    })
  })
  ipcMain.handle('document-engine:cancel', async (_, payload: unknown) => {
    const parseId = parseIpcPayload('document-engine:cancel', streamIdSchema, payload)
    const previewCancelled = workspacePreviewService.cancel(parseId)
    const documentCancelled = documentEngineService.cancel(parseId)
    return previewCancelled || documentCancelled
  })
  ipcMain.handle('attachment:import-file', async (_, payload: unknown) => {
    const request = parseIpcPayload('attachment:import-file', z.object({
      importId: z.string().min(1).optional(), sourcePath: z.string().min(1), declaredMimeType: z.string().optional(),
      threadId: z.string().min(1).optional(), workspace: z.string().min(1).optional()
    }).strict().refine((value) => Boolean(value.threadId || value.workspace), { message: 'threadId or workspace is required' }), payload)
    const staged = await chatAttachmentImportService.stage(request)
    try {
      if (!runtimeFileRequest) throw new Error('streamed Runtime attachment import is unavailable')
      const settings = await store.load()
      const parsed = await chatAttachmentImportService.parse(staged, {
        mode: settings.documents.parsingMode,
        unlimitedOcrServerUrl: settings.documents.unlimitedOcrServerUrl
      })
      const imported = await runtimeFileRequest('/v1/attachments/documents', staged.absolutePath, {
        'Content-Type': staged.mimeType,
        'X-Workwise-File-Name': encodeURIComponent(staged.originalFileName),
        'X-Workwise-Attachment-Kind': staged.kind,
        ...(request.threadId ? { 'X-Workwise-Thread-Id': request.threadId } : {}),
        ...(request.workspace ? { 'X-Workwise-Workspace': encodeURIComponent(request.workspace) } : {})
      })
      if (!imported.ok) throw new Error(runtimeResponseMessage(imported))
      const attachment = (JSON.parse(imported.body) as { attachment: { id: string; indexState?: string } }).attachment
      const parsedText = parsed.document?.markdown ?? parsed.text ?? ''
      const sections = parsed.pdfTextPages
        ? chunkAttachmentText({ attachmentId: attachment.id, blocks: parsed.pdfTextPages.map(({ page, text }) => ({ text, provenance: { page } })) })
        : buildAttachmentSections(attachment.id, parsedText, parsed.document)
      if (sections.length === 0 && parsed.pdfTextPages && attachment.indexState === 'ready') {
        return { attachment, managedPath: staged.absolutePath }
      }
      const parser = parsed.document ? buildAttachmentParserProvenance(parsed.document) : {
        engine: parsed.pdfTextPages ? 'document-engine' : 'safe-text',
        ...(parsed.pdfTextPages ? { version: 'PDF.js text layer' } : {}),
        local: true,
        parsedAt: new Date().toISOString()
      }
      const summary = parsed.pdfTextPages?.[0]?.text ?? parsedText
      for (let offset = 0; offset < sections.length || offset === 0; offset += 32) {
        const batch = sections.slice(offset, offset + 32)
        const final = offset + 32 >= sections.length
        const result = await runtimeRequest(`/v1/attachments/${encodeURIComponent(attachment.id)}/parsed`, 'POST', JSON.stringify({
          replace: offset === 0, sections: batch, final,
          ...(final ? { metadata: {
            state: parsed.state,
            parser,
            sourceStructure: parsed.sourceStructure ?? {},
            degradationReasons: parsed.degradationReasons, parserWarnings: parsed.warnings,
            summary: summary.replace(/\s+/g, ' ').slice(0, 1200)
          } } : {})
        }))
        if (!result.ok) throw new Error(runtimeResponseMessage(result))
        if (final) return { attachment: (JSON.parse(result.body) as { attachment: unknown }).attachment, managedPath: staged.absolutePath }
      }
      throw new Error('attachment parsing produced no final result')
    } catch (error) {
      await chatAttachmentImportService.remove(staged).catch(() => undefined)
      throw error
    }
  })
  ipcMain.handle('attachment:cancel-import', async (_, payload: unknown) => {
    const id = parseIpcPayload('attachment:cancel-import', z.string().min(1), payload)
    return chatAttachmentImportService.cancel(id) || documentEngineService.cancel(id)
  })
  ipcMain.handle('attachment:open-original', async (_, payload: unknown) => {
    const path = parseIpcPayload('attachment:open-original', z.string().min(1), payload)
    const root = await canonicalizeContainmentRoot(join(app.getPath('userData'), 'chat-attachments'))
    const target = await realpath(path)
    if (!isCanonicalPathContained(root, target)) throw new Error('attachment path is outside managed storage')
    shell.showItemInFolder(target)
  })
  ipcMain.handle('file:preview-workspace', async (_, payload: unknown) => {
    const request = parseIpcPayload('file:preview-workspace', workspacePreviewPayloadSchema, payload)
    const settings = await store.load()
    return workspacePreviewService.preview({
      ...request,
      parsingMode: request.parsingMode ?? settings.documents.parsingMode,
      unlimitedOcrServerUrl: settings.documents.unlimitedOcrServerUrl
    })
  })

  ipcMain.handle('upstream:models', async () => fetchUpstreamModels())
  ipcMain.handle('provider:test-connection', async (_, payload: unknown) =>
    testModelProviderConnection(
      parseIpcPayload('provider:test-connection', providerConnectionTestPayloadSchema, payload)
    )
  )

  ipcMain.handle('claw:status', async (): Promise<ClawRuntimeStatus> =>
    getClawRuntime()?.status() ?? {
      imServerRunning: false,
      imUrl: '',
      runningTaskIds: []
    }
  )

  ipcMain.handle('claw:task:run', async (_, taskId: unknown): Promise<ClawRunResult> => {
    const normalizedTaskId = parseIpcPayload('claw:task:run', streamIdSchema, taskId)
    const scheduleRuntime = getScheduleRuntime()
    if (!scheduleRuntime) {
      return { ok: false, reason: 'failed', message: 'Schedule runtime is not initialized.' }
    }
    const result = await scheduleRuntime.runTask(normalizedTaskId)
    return result.ok ? result : { ...result, reason: 'failed' }
  })

  ipcMain.handle('schedule:status', async (): Promise<ScheduleRuntimeStatus> =>
    getScheduleRuntime()?.status() ?? {
      internalServerRunning: false,
      internalUrl: '',
      runningTaskIds: [],
      powerSaveBlockerActive: false
    }
  )

  ipcMain.handle('schedule:task:run', async (_, taskId: unknown): Promise<ScheduleRunResult> => {
    const normalizedTaskId = parseIpcPayload('schedule:task:run', streamIdSchema, taskId)
    const scheduleRuntime = getScheduleRuntime()
    if (!scheduleRuntime) return { ok: false, message: 'Schedule runtime is not initialized.' }
    return scheduleRuntime.runTask(normalizedTaskId)
  })

  ipcMain.handle(
    'claw:channel:mirror',
    async (_, payload: unknown) => {
      const request = parseIpcPayload('claw:channel:mirror', clawMirrorPayloadSchema, payload)
      const clawRuntime = getClawRuntime()
      if (!clawRuntime) return { ok: false as const, message: 'Claw runtime is not initialized.' }
      return clawRuntime.mirrorThreadMessageToIm(
        request.threadId,
        request.text,
        request.direction,
        { turnId: request.turnId, requestText: request.requestText }
      )
    }
  )

  ipcMain.handle(
    'claw:channel:mirror-to-feishu',
    async (_, payload: unknown) => {
      const request = parseIpcPayload('claw:channel:mirror-to-feishu', clawMirrorPayloadSchema, payload)
      const clawRuntime = getClawRuntime()
      if (!clawRuntime) return { ok: false as const, message: 'Claw runtime is not initialized.' }
      return clawRuntime.mirrorThreadMessageToIm(
        request.threadId,
        request.text,
        request.direction,
        { turnId: request.turnId, requestText: request.requestText }
      )
    }
  )

  ipcMain.handle(
    'claw:task:create-from-text',
    async (_, payload: unknown): Promise<ClawTaskFromTextResult> => {
      const request = parseIpcPayload(
        'claw:task:create-from-text',
        clawTaskFromTextPayloadSchema,
        payload
      )
      const scheduleRuntime = getScheduleRuntime()
      if (!scheduleRuntime) return { kind: 'error', message: 'Schedule runtime is not initialized.' }
      const settings = await store.load()
      const channel = request.channelId
        ? settings.claw.channels.find((item) => item.id === request.channelId)
        : undefined
      return scheduleRuntime.createScheduledTaskFromText(request.text, {
        workspaceRoot: channel?.workspaceRoot || settings.schedule.defaultWorkspaceRoot || settings.workspaceRoot,
        modelHint: request.modelHint,
        mode: request.mode
      })
    }
  )

  ipcMain.handle(
    'schedule:task:create-from-text',
    async (_, payload: unknown): Promise<ScheduleTaskFromTextResult> => {
      const request = parseIpcPayload(
        'schedule:task:create-from-text',
        scheduleTaskFromTextPayloadSchema,
        payload
      )
      const scheduleRuntime = getScheduleRuntime()
      if (!scheduleRuntime) return { kind: 'error', message: 'Schedule runtime is not initialized.' }
      return scheduleRuntime.createScheduledTaskFromText(request.text, {
        workspaceRoot: request.workspaceRoot,
        modelHint: request.modelHint,
        mode: request.mode
      })
    }
  )

  ipcMain.handle(
    'claw:im-install:qrcode',
    async (_, payload: unknown) => {
      const request = parseIpcPayload(
        'claw:im-install:qrcode',
        z.object({ provider: z.enum(['feishu', 'weixin']), isLark: z.boolean().optional() }).strict(),
        payload
      )
      if (request.provider === 'weixin') {
        return startWeixinInstallQrcode()
      }
      return startFeishuInstallQrcode(request.isLark === true)
    }
  )

  ipcMain.handle(
    'claw:im-install:poll',
    async (_, payload: unknown) => {
      const request = parseIpcPayload('claw:im-install:poll', clawImInstallPollPayloadSchema, payload)
      if (request.provider === 'weixin') {
        return pollWeixinInstall(request.deviceCode)
      }
      return pollFeishuInstall(request.deviceCode)
    }
  )

  ipcMain.handle('claw:weixin-status', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'claw:weixin-status',
      z.object({ accountId: z.string().trim().max(512).optional() }).strict(),
      payload
    )
    return getWeixinBridgeAccountStatuses(request.accountId)
  })

  const imChannelIdSchema = z.object({ channelId: z.string().trim().max(512).optional() }).strict()
  const imLifecycleChannelIdSchema = z.object({ channelId: z.string().trim().min(1).max(512) }).strict()
  const resolveImHealth = (channelId?: string) => {
    const service = getImHealthService?.()
    if (!service) return []
    if (channelId) {
      const health = service.get(channelId)
      return health ? [health] : []
    }
    return service.list()
  }
  const resolveImChannel = async (channelId?: string) => {
    const settings = await store.load()
    return channelId
      ? settings.claw.channels.find((channel) => channel.id === channelId)
      : settings.claw.channels.find((channel) => channel.enabled)
  }
  const migrateLegacyImCredentials = async (): Promise<void> => {
    const credentialService = getImCredentialService?.()
    if (!credentialService) return
    const latest = await store.load()
    const migratableChannels = latest.claw.channels.filter((channel) =>
      process.env.WORKWISE_CANDIDATE !== '1' || isCandidateImProviderConnectionAllowed(channel.provider)
    )
    if (!migratableChannels.some(hasLegacyImChannelCredential)) return
    const migratedChannels = await protectImChannelCredentials(migratableChannels, credentialService, {
      requirePersistent: true
    })
    const migratedById = new Map(migratedChannels.map((channel) => [channel.id, channel]))
    const nextChannels = latest.claw.channels.map((channel) => migratedById.get(channel.id) ?? channel)
    if (nextChannels.some((item, index) => item !== latest.claw.channels[index])) {
      await applySettingsPatch({ claw: { channels: nextChannels } })
    }
  }
  const lifecycle = async (kind: 'start' | 'reconnect' | 'stop' | 'disconnect', channelId?: string) => {
    const service = getImHealthService?.()
    if (!service) return { ok: false as const, code: 'health_unavailable', message: 'IM health service is unavailable.' }
    let channel: Awaited<ReturnType<typeof resolveImChannel>>
    try {
      channel = await resolveImChannel(channelId)
    } catch {
      return { ok: false as const, code: 'settings_unavailable', message: 'IM settings are temporarily unavailable.' }
    }
    if (!channel) return { ok: false as const, code: 'channel_missing', message: 'IM channel was not found.' }
    const clawRuntime = getClawRuntime()
    if (!clawRuntime) {
      return {
        ok: false as const,
        code: 'runtime_unavailable',
        message: 'IM Runtime is unavailable.',
        health: service.get(channel.id)
      }
    }
    const credential = channel.platformCredential
    const accountId = credential?.kind === 'weixin' ? credential.accountId : credential?.kind === 'feishu' ? credential.appId : channel.id
    const stopHealth = (message?: string) => {
      const existing = service.stop(channel.id, message)
      if (existing) return existing
      service.start({
        channelId: channel.id,
        provider: channel.provider,
        accountId,
        credentialStorage: channel.credentialRef?.storage
      })
      return service.stop(channel.id, message)!
    }
    const persistChannelEnabled = async (enabled: boolean): Promise<void> => {
      const latest = await store.load()
      const current = latest.claw.channels.find((item) => item.id === channel.id)
      if (!current || current.enabled === enabled) return
      const updatedAt = new Date().toISOString()
      await applySettingsPatch({
        claw: {
          channels: latest.claw.channels.map((item) =>
            item.id === channel.id ? { ...item, enabled, updatedAt } : item
          )
        }
      })
    }
    try {
      if (kind === 'stop') {
        await clawRuntime.stopChannel(channel.id)
        await persistChannelEnabled(false)
        return { ok: true as const, health: stopHealth() }
      }
      if (kind === 'disconnect') {
        await clawRuntime.disconnectChannel(channel.id)
        if (channel.credentialRef) {
          await getImCredentialService?.()?.remove(channel.credentialRef).catch(() => undefined)
        }
        const latest = await store.load()
        await applySettingsPatch({
          claw: { channels: latest.claw.channels.filter((item) => item.id !== channel.id) }
        })
        return {
          ok: true as const,
          health: stopHealth('连接已断开，凭据已清除。')
        }
      }
      if (kind === 'reconnect') {
        await getImCredentialService?.()?.retryProtectedStorage()
        await migrateLegacyImCredentials()
        await persistChannelEnabled(true)
        await clawRuntime.reconnectChannel(channel.id)
      }
      else {
        await migrateLegacyImCredentials()
        await persistChannelEnabled(true)
        if (clawRuntime.startChannel) await clawRuntime.startChannel(channel.id)
        else clawRuntime.sync(await store.load())
      }
      const health = service.get(channel.id) ?? service.start({ channelId: channel.id, provider: channel.provider, accountId, credentialStorage: channel.credentialRef?.storage })
      return { ok: true as const, health }
    } catch (error) {
      return {
        ok: false as const,
        code: `${kind}_failed`,
        message: error instanceof Error ? error.message : `IM ${kind} failed.`,
        health: service.get(channel.id)
      }
    }
  }
  ipcMain.handle('claw:im:health', async (_, payload: unknown) => {
    const request = parseIpcPayload('claw:im:health', imChannelIdSchema, payload)
    return resolveImHealth(request.channelId)
  })
  for (const [channelName, kind] of [['claw:im:start', 'start'], ['claw:im:reconnect', 'reconnect'], ['claw:im:stop', 'stop'], ['claw:im:disconnect', 'disconnect'] ] as const) {
    ipcMain.handle(channelName, async (_, payload: unknown) => {
      const request = parseIpcPayload(channelName, imLifecycleChannelIdSchema, payload)
      return lifecycle(kind, request.channelId)
    })
  }
  ipcMain.handle('claw:im:self-check', async (_, payload: unknown) => {
    const request = parseIpcPayload('claw:im:self-check', z.object({ channelId: z.string().trim().min(1).max(512) }).strict(), payload)
    const service = getImHealthService?.()
    const health = service?.get(request.channelId)
    if (!service || !health) return { schema: 'workwise.im-self-check', version: 1, overall: 'FAIL', checkedAt: new Date().toISOString(), runId: '', checks: [{ id: 'channel', pass: false, code: 'channel_missing', summary: '未找到连接。' }] }
    if (health.status === 'stopped') {
      let runtimeAvailable = false
      try {
        runtimeAvailable = (await runtimeRequest('/health', 'GET')).ok
      } catch {
        runtimeAvailable = false
      }
      const ledgerHealthy = getImDeliveryLedger?.()?.integrityCheck() ?? false
      return {
        schema: 'workwise.im-self-check' as const,
        version: 1 as const,
        overall: runtimeAvailable && ledgerHealthy ? 'PASS' as const : 'FAIL' as const,
        checkedAt: new Date().toISOString(),
        runId: health.runId,
        checks: [
          { id: 'connection_state', pass: true, code: 'user_paused', summary: '连接已由用户暂停；未执行凭据、桥接和心跳在线检查。' },
          { id: 'runtime', pass: runtimeAvailable, code: runtimeAvailable ? 'runtime_available' : 'runtime_unavailable', summary: runtimeAvailable ? 'RailWise AI Runtime 可访问。' : 'RailWise AI Runtime 不可访问。' },
          { id: 'ledger', pass: ledgerHealthy, code: ledgerHealthy ? 'ledger_healthy' : 'ledger_unhealthy', summary: ledgerHealthy ? '通信账本完整性检查通过。' : '通信账本完整性检查失败。' }
        ]
      }
    }
    const channel = await resolveImChannel(request.channelId)
    const ref = channel?.credentialRef
    const platformCredential = channel?.platformCredential
    let credentialAvailable = false
    try {
      credentialAvailable = platformCredential?.kind === 'weixin'
        ? await isWeixinBridgeAccountConfigured(platformCredential.accountId)
        : ref
          ? Boolean(await getImCredentialService?.()?.resolve(ref))
          : false
    } catch {
      credentialAvailable = false
    }
    let bridgeAvailable = false
    try {
      bridgeAvailable = await getClawRuntime()?.isChannelBridgeAvailable?.(request.channelId) ?? false
    } catch {
      bridgeAvailable = false
    }
    let runtimeAvailable = false
    try {
      runtimeAvailable = (await runtimeRequest('/health', 'GET')).ok
    } catch {
      runtimeAvailable = false
    }
    return service.selfCheck({ runId: health.runId, channelId: request.channelId, credentialAvailable, bridgeAvailable, runtimeAvailable, ledgerHealthy: getImDeliveryLedger?.()?.integrityCheck() ?? false, userDataFingerprint: getUserDataPath?.() ?? '' })
  })
  ipcMain.handle('claw:im:diagnostics', async () => {
    const service = getImHealthService?.()
    return service?.diagnostics(getAppVersion(), getUserDataPath?.() ?? '') ?? { schema: 'workwise.im-diagnostics', version: 1, generatedAt: new Date().toISOString(), appVersion: getAppVersion(), userDataFingerprint: '', channels: [] }
  })

  ipcMain.handle('workspace:pick-directory', async (_, defaultPath: unknown): Promise<WorkspacePickResult> => {
    const normalizedDefaultPath = parseIpcPayload(
      'workspace:pick-directory',
      z.object({ defaultPath: defaultPathSchema }).strict(),
      { defaultPath }
    ).defaultPath
    const { locale } = await store.load()
    const options: Electron.OpenDialogOptions = {
      title: locale === 'zh' ? '选择工作目录' : 'Select working directory',
      defaultPath: normalizedDefaultPath,
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent']
    }
    const mainWindow = getMainWindow()
    const result = await showOpenDialogManaged(mainWindow, options)
    const pickedPath = result.canceled ? null : (result.filePaths[0] ?? null)
    if (pickedPath) {
      // Explicitly choosing a folder through the native OS picker authorizes
      // normal workspace read/write unless the user previously saved a stricter rule.
      try {
        const currentTrust = await workspaceTrustService.get(pickedPath)
        if (currentTrust.revision === 0 && currentTrust.level === 'read-only') {
          await workspaceTrustService.set({
            workspaceRoot: pickedPath,
            level: 'workspace-write',
            expectedRevision: 0,
            confirmed: true,
            source: 'user'
          })
        }
      } catch {
        // Keep picker result even if the trust manifest cannot be updated.
      }
    }
    return {
      canceled: result.canceled,
      path: pickedPath
    }
  })

  // Replaces window.confirm in the renderer: the synchronous native confirm
  // leaves the WebContents unable to focus inputs after it closes
  // (electron/electron#19977), which froze the composer after deleting threads.
  ipcMain.handle('dialog:confirm', async (_, payload: unknown): Promise<boolean> => {
    const request = parseIpcPayload('dialog:confirm', confirmDialogPayloadSchema, payload)
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      buttons: [request.confirmLabel ?? 'OK', request.cancelLabel ?? 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: request.message,
      detail: request.detail,
      noLink: true
    }
    const mainWindow = getMainWindow()
    const result = mainWindow
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options)
    return result.response === 0
  })

  ipcMain.handle(
    'skill:save-file',
    async (_, payload: unknown) => {
      const request = parseIpcPayload('skill:save-file', skillSaveFilePayloadSchema, payload)
      try {
        const rootPath = expandHomePath(request.rootPath)
        if (!rootPath) {
          return { ok: false as const, message: 'Skill directory is required.' }
        }
        const skillName = normalizeSkillFolderName(request.skillName)
        const skillDir = join(rootPath, skillName)
        const filePath = join(skillDir, 'SKILL.md')
        await mkdir(skillDir, { recursive: true })
        await durableWriteFile(filePath, request.content)
        await notifySkillsChanged()
        return { ok: true as const, path: filePath }
      } catch (error) {
        return {
          ok: false as const,
          message: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle('skill:list', async (_, payload: unknown) => {
    const request = parseIpcPayload('skill:list', skillListPayloadSchema, payload)
    return loadSkillCatalog(request.workspaceRoot)
  })

  ipcMain.handle('skill:refresh', async (_, payload: unknown) => {
    const request = parseIpcPayload('skill:refresh', skillRefreshPayloadSchema, payload)
    await notifySkillsChanged(request.enable ? { enable: true } : undefined)
    return loadSkillCatalog(request.workspaceRoot)
  })

  ipcMain.handle('skill:install-github', async (_, payload: unknown) => {
    const request = parseIpcPayload('skill:install-github', githubSkillInstallPayloadSchema, payload)
    const result = await installGithubSkill(request.rootPath, request.source)
    if (result.ok) await notifySkillsChanged()
    return result
  })

  ipcMain.handle('skill:install-bundled', async (_, payload: unknown) => {
    const request = parseIpcPayload('skill:install-bundled', bundledSkillInstallPayloadSchema, payload)
    const result = await installBundledSkill(request.rootPath, request.source)
    if (result.ok) await notifySkillsChanged()
    return result
  })

  ipcMain.handle('agent-pack:install-bundled', async (_, payload: unknown) => {
    const request = parseIpcPayload('agent-pack:install-bundled', bundledAgentPackInstallPayloadSchema, payload)
    return installBundledAgentPack(request.source)
  })

  ipcMain.handle('skill:sync-github', async (_, payload: unknown) => {
    const request = parseIpcPayload('skill:sync-github', githubSkillSyncPayloadSchema, payload)
    const settings = await store.load()
    const result = await syncGithubManagedSkills(settings, request.workspaceRoot)
    if (result.ok && result.updated > 0) await notifySkillsChanged()
    return result
  })

  ipcMain.handle('tool:list-managed', async () => listManagedTools())
  const refreshDingTalk = async (result: import('../../shared/managed-dws').ManagedDwsResult): Promise<import('../../shared/managed-dws').ManagedDwsResult> => {
    if (result.status) {
      try {
        const refreshed = await refreshManagedDingTalkCapabilities?.(result.status)
        if (refreshed) return { ...result, status: { ...result.status, enabled: refreshed.enabled } }
      } catch { return { ok: false, message: 'DingTalk state was checked, but Runtime capabilities could not refresh. Retry the connection check.' } }
    }
    return result
  }
  const refreshBrowser = async (result: import('../../shared/managed-browser-skill').ManagedBrowserSkillResult) => {
    const { ownedDaemon: _owned, skillInstalled: _skill, ...status } = result.status
    try { await options.refreshBrowserSkill?.(status) }
    catch { return { ...result, ok: false, message: '浏览器状态已保存，Runtime 刷新失败。请重新检查连接。' } }
    return result
  }
  ipcMain.handle('tool:browser-skill:diagnose', async () => refreshBrowser(await getManagedBrowserSkillService().diagnose()))
  ipcMain.handle('tool:browser-skill:connect', async () => refreshBrowser(await getManagedBrowserSkillService().connect()))
  ipcMain.handle('tool:browser-skill:configure', async (_, payload: unknown) => {
    const request = parseIpcPayload('tool:browser-skill:configure', z.object({
      enabled: z.boolean(), browserInstanceId: z.string().min(1).max(512).optional(),
      origins: z.array(BrowserOrigin).max(64), interaction: z.enum(['observe', 'interact']),
      expectedRevision: z.number().int().nonnegative()
    }).strict(), payload)
    return refreshBrowser(await getManagedBrowserSkillService().configure(request))
  })
  ipcMain.handle('tool:browser-skill:extension', async (_, payload: unknown) => {
    const browser = parseIpcPayload('tool:browser-skill:extension', z.enum(['chrome', 'edge']), payload)
    await openBrowserExtensionStore(browser, {
      openExternal: url => shell.openExternal(url)
    })
  })
  ipcMain.handle('tool:browser-skill:install', async () => {
    const result = await getManagedBrowserSkillService().install()
    if (!result.ok) return result
    let preparedId: string | null = null
    try {
      const installed = await pluginManagementService.listInstalled()
      if (!installed.some(item => item.packageId === 'browser-skill')) {
        const entry = (await marketplaceCatalogService.listPackages()).packages.find(item => item.package.id === 'browser-skill')
        if (!entry) {
          return {
            ...result,
            ok: false,
            message: 'BrowserSkill 技能来源当前不可用。CLI 已保留，可稍后重试安装配套技能。'
          }
        }
        const prepared = await pluginManagementService.prepareCatalogPackage(entry.package)
        preparedId = prepared.id
        await pluginManagementService.installPrepared({
          preparedId: prepared.id,
          reviewSha256: prepared.reviewSha256,
          expectedCurrentVersion: null,
          scope: 'user',
          permissions: [],
          idempotencyKey: 'browser-skill-companion-' + prepared.reviewSha256
        })
        preparedId = null
      }
      await notifySkillsChanged()
      return refreshBrowser({ ...result, status: { ...result.status, skillInstalled: true } })
    } catch (error) {
      if (preparedId) {
        await pluginManagementService.cancelPrepared(preparedId).catch(() => undefined)
      }
      const detail = error instanceof Error ? error.message : String(error)
      return {
        ...result,
        ok: false,
        message: `BrowserSkill 配套技能安装失败，CLI 已保留，可稍后重试。${detail ? `（${detail}）` : ''}`
      }
    }
  })

  const broadcastCuaStatus = (
    status: import('../../shared/managed-cua-driver').ManagedCuaDriverStatus,
    runtimeSynced: boolean
  ): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('tool:cua-driver:status-changed', { status, runtimeSynced })
      }
    }
  }
  const refreshCua = async (result: import('../../shared/managed-cua-driver').ManagedCuaDriverResult) => {
    const { permissions: _permissions, systemInstallation: _sys, ...status } = result.status
    getCuaOverlayService().setEnabled(status.enabled && status.showVisualOverlay)
    try {
      await options.refreshCuaDriver?.(status)
      broadcastCuaStatus(result.status, true)
      return { ...result, runtimeSynced: true }
    } catch (error) {
      logError('cua-driver', 'Failed to refresh CUA Driver in Runtime', {
        message: error instanceof Error ? error.message : String(error)
      })
      broadcastCuaStatus(result.status, false)
      return {
        ...result,
        ok: false,
        runtimeSynced: false,
        message: '电脑操控配置已保存，Runtime 刷新失败。请重新检查状态。'
      }
    }
  }
  ipcMain.handle('tool:cua-driver:diagnose', async () => refreshCua(await getManagedCuaDriverService().diagnose()))
  ipcMain.handle('tool:cua-driver:install', async () => refreshCua(await getManagedCuaDriverService().install()))
  ipcMain.handle('tool:cua-driver:configure', async (_, payload: unknown) => {
    const request = parseIpcPayload('tool:cua-driver:configure', z.object({
      enabled: z.boolean(),
      source: CuaDriverSourceSchema.optional(),
      executionMode: CuaDriverExecutionModeSchema,
      deliveryPreference: CuaDriverDeliveryPreferenceSchema,
      showVisualOverlay: z.boolean(),
      showLivePreview: z.boolean(),
      blockedAppIds: z.array(z.string().trim().min(1).max(512)).max(128),
      expectedRevision: z.number().int().nonnegative()
    }).strict(), payload)
    return refreshCua(await getManagedCuaDriverService().configure(request))
  })
  ipcMain.handle('tool:cua-driver:check-permissions', async (_, payload: unknown) => {
    const request = parseIpcPayload('tool:cua-driver:check-permissions', z.object({ prompt: z.boolean().optional() }).strict(), payload ?? {})
    return getManagedCuaDriverService().checkPermissions(request.prompt === true)
  })
  ipcMain.handle('tool:cua-driver:open-permission-settings', async (_, payload: unknown) => {
    const pane = parseIpcPayload('tool:cua-driver:open-permission-settings', z.enum(['accessibility', 'screen']), payload)
    await getManagedCuaDriverService().openPermissionSettings(pane)
  })
  ipcMain.handle('tool:cua-driver:request-permission', async (_, payload: unknown) => {
    const pane = parseIpcPayload('tool:cua-driver:request-permission', z.enum(['accessibility', 'screen']), payload)
    return getManagedCuaDriverService().requestPermission(pane)
  })
  ipcMain.handle('tool:cua-driver:reset-mac-permission', async (_, payload: unknown) => {
    const pane = parseIpcPayload('tool:cua-driver:reset-mac-permission', z.enum(['accessibility', 'screen']), payload)
    return getManagedCuaDriverService().resetMacPermission(pane)
  })
  ipcMain.on('tool:cua-driver:start-app-drag', (event) => {
    const payload = getManagedCuaDriverService().getDragPayloadSync()
    if (!payload) return
    try {
      event.sender.startDrag({ file: payload.file, icon: payload.icon })
    } catch (error) {
      logError('cua-driver', 'Native drag-to-System-Settings failed', error)
    }
  })
  ipcMain.handle('tool:cua-driver:set-guide-pinned', async (event, payload: unknown) => {
    const request = parseIpcPayload('tool:cua-driver:set-guide-pinned', z.object({ pinned: z.boolean() }).strict(), payload)
    const win = BrowserWindow.fromWebContents(event.sender) ?? getMainWindow()
    if (!win || win.isDestroyed()) return
    // Never pin the large main window over System Settings; only allow unpinning.
    if (!request.pinned) {
      win.setAlwaysOnTop(false)
    }
  })
  const dragHelper = getCuaDragHelperService({
    getCuaService: getManagedCuaDriverService,
    getMainWindow,
    getLocale: async () => ((await store.load()).locale === 'en' ? 'en' : 'zh'),
    onStatusUpdated: async (status) => {
      if (options.refreshCuaDriver) {
        await options.refreshCuaDriver(status).catch(() => undefined)
      }
    }
  })
  ipcMain.handle('tool:cua-driver:open-drag-helper', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'tool:cua-driver:open-drag-helper',
      z.object({ pane: z.enum(['accessibility', 'screen']).optional() }).strict(),
      payload ?? {}
    )
    await dragHelper.open(request.pane)
  })
  ipcMain.handle('tool:cua-driver:close-drag-helper', async () => {
    dragHelper.close()
  })
  ipcMain.handle('tool:cua-driver:reveal-app', async () => {
    await getManagedCuaDriverService().revealAppInFinder()
  })
  ipcMain.handle('tool:cua-driver:relaunch-for-permissions', async () => {
    const win = getMainWindow()
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(false)
    await getManagedCuaDriverService().relaunchForPermissions()
  })
  ipcMain.handle('tool:cua-driver:self-test', async () => {
    return getManagedCuaDriverService().runSelfTest()
  })
  ipcMain.handle('tool:cua-driver:complete-setup', async () => {
    return refreshCua(await getManagedCuaDriverService().completeSetup())
  })
  ipcMain.handle('tool:cua-driver:upsert-app-grant', async (_, payload: unknown) => {
    const request = parseIpcPayload('tool:cua-driver:upsert-app-grant', z.object({
      appId: z.string().trim().min(1).max(512),
      displayName: z.string().trim().min(1).max(240),
      executablePath: z.string().trim().min(1).max(1024).optional(),
      decision: CuaAppGrantDecision,
      expectedRevision: z.number().int().nonnegative().optional()
    }).strict(), payload)
    return refreshCua(await getManagedCuaDriverService().upsertAppGrant(request))
  })
  ipcMain.handle('tool:cua-driver:revoke-app-grant', async (_, payload: unknown) => {
    const request = parseIpcPayload('tool:cua-driver:revoke-app-grant', z.object({
      appId: z.string().trim().min(1).max(512),
      expectedRevision: z.number().int().nonnegative().optional()
    }).strict(), payload)
    return refreshCua(await getManagedCuaDriverService().revokeAppGrant(request))
  })
  ipcMain.handle('tool:cua-driver:app-icons', async (_, payload: unknown) => {
    const request = parseIpcPayload('tool:cua-driver:app-icons', z.object({
      paths: z.array(z.string().max(1024)).max(64)
    }).strict(), payload)
    return getManagedCuaDriverService().resolveAppIcons(request.paths)
  })
  getCuaOverlayService().setMainWindowBoundsProvider(() => {
    const win = getMainWindow()
    if (!win || win.isDestroyed() || !win.isVisible() || !win.isFocused()) return null
    return win.getBounds()
  })
  getCuaOverlayService().setMainWindowCoordinator({
    isVisible: () => {
      const win = getMainWindow()
      return Boolean(win && !win.isDestroyed() && win.isVisible())
    },
    isMinimized: () => {
      const win = getMainWindow()
      return Boolean(win && !win.isDestroyed() && win.isMinimized())
    },
    isFocused: () => {
      const win = getMainWindow()
      return Boolean(win && !win.isDestroyed() && win.isFocused())
    },
    hideForCua: () => {
      const win = getMainWindow()
      if (!win || win.isDestroyed() || win.isMinimized()) return
      win.minimize()
    },
    restoreAfterCua: () => {
      const win = getMainWindow()
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      if (!win.isVisible()) win.show()
      if (process.platform === 'darwin') {
        try { app.focus({ steal: true }) } catch { /* ignore */ }
      }
      win.focus()
    },
    setBackgroundThrottling: (throttled: boolean) => {
      const win = getMainWindow()
      if (!win || win.isDestroyed()) return
      try {
        win.webContents.setBackgroundThrottling(throttled)
      } catch { /* ignore */ }
    }
  })
  ipcMain.handle('tool:cua-driver:apply-overlay', async (_, payload: unknown) => {
    if (payload === null || payload === undefined) {
      getCuaOverlayService().clear()
      return
    }
    const snapshot = parseIpcPayload('tool:cua-driver:apply-overlay', CuaActivitySnapshotSchema, payload)
    await getCuaOverlayService().applyActivity(snapshot)
  })
  ipcMain.handle('tool:cua-driver:focus-target-app', async (_, payload: unknown) => {
    const request = parseIpcPayload('tool:cua-driver:focus-target-app', z.object({
      appId: z.string().trim().min(1).max(256).optional(),
      executablePath: z.string().trim().min(1).max(1024).optional()
    }).strict(), payload ?? {})
    return getManagedCuaDriverService().focusTargetApp(request)
  })
  ipcMain.handle('tool:cua-driver:read-preview', async (_, payload: unknown) => {
    const request = parseIpcPayload('tool:cua-driver:read-preview', z.object({
      filePath: z.string().min(1).max(1024)
    }).strict(), payload)
    const runtimeRoot = dirname(resolve(options.resolveRuntimeConfigPath()))
    const allowedRoot = resolve(join(runtimeRoot, 'tool-images'))
    const resolvedFile = resolve(request.filePath)
    const rel = relative(allowedRoot, resolvedFile)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
    try {
      const canonicalRoot = await realpath(allowedRoot)
      const canonicalFile = await realpath(resolvedFile)
      const canonicalRel = relative(canonicalRoot, canonicalFile)
      if (!canonicalRel || canonicalRel.startsWith('..') || isAbsolute(canonicalRel)) return null
      const bytes = await readFile(canonicalFile)
      if (!bytes.length || bytes.length > 6 * 1024 * 1024) return null
      const ext = extname(canonicalFile).toLowerCase()
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/png'
      return `data:${mime};base64,${bytes.toString('base64')}`
    } catch {
      return null
    }
  })
  ipcMain.handle('tool:cua-driver:emergency-stop', async (_, payload: unknown) => {
    const request = parseIpcPayload('tool:cua-driver:emergency-stop', z.object({
      threadId: z.string().min(1).max(256).optional()
    }).strict(), payload ?? {})
    getCuaOverlayService().clear({ threadId: request.threadId, markStopped: true })
    if (options.emergencyStopCuaDriver) {
      return options.emergencyStopCuaDriver(request.threadId)
    }
    return { ok: true, stopped: true }
  })
  getCuaOverlayService().setInterruptHandler(async ({ threadId, reason }) => {
    try {
      await options.emergencyStopCuaDriver?.(threadId)
    } finally {
      const win = getMainWindow()
      if (win && !win.isDestroyed()) {
        win.webContents.send('tool:cua-driver:interrupted', { threadId, reason })
      }
    }
  })
  ipcMain.handle('tool:dingtalk:diagnose', async () => refreshDingTalk(await diagnoseManagedDingTalk()))
  let taskAccessCheck: Promise<import('../../shared/managed-dws').ManagedDwsTaskAccessResult> | undefined
  ipcMain.handle('tool:dingtalk:check-task-access', async (_, payload: unknown) => {
    parseIpcPayload('tool:dingtalk:check-task-access', z.undefined(), payload)
    if (taskAccessCheck) return taskAccessCheck
    const check = async () => {
      const result = await refreshDingTalk(await diagnoseManagedDingTalk())
      if (!result.ok) return dwsTaskAccessFailure('connector_identity_unverified')
      return checkDingTalkTaskAccess(result.status)
    }
    taskAccessCheck = check()
    try { return await taskAccessCheck } finally { taskAccessCheck = undefined }
  })
  ipcMain.handle('tool:dingtalk:install', async () => refreshDingTalk(await installManagedDingTalk()))
  ipcMain.handle('tool:dingtalk:login-begin', async () => refreshDingTalk(await beginManagedDingTalkLogin()))
  ipcMain.handle('tool:dingtalk:login-check', async () => refreshDingTalk(await checkManagedDingTalkLogin()))
  ipcMain.handle('tool:dingtalk:login-cancel', async () => cancelManagedDingTalkLogin())
  ipcMain.handle('tool:dingtalk:set-enabled', async (_, payload: unknown) => {
    const enabled = parseIpcPayload('tool:dingtalk:set-enabled', z.boolean(), payload)
    if (!setManagedDingTalkEnabled) return { ok: false, message: 'DingTalk enablement is unavailable. No settings or tasks were changed.' }
    return setManagedDingTalkEnabled(enabled)
  })
  ipcMain.handle('tool:lark-login:begin', async (_event, input) => beginManagedLarkLogin(input))
  ipcMain.handle('tool:lark-app-setup:begin', async () => beginManagedLarkAppSetup())
  ipcMain.handle('tool:lark-app-setup:check', async () => checkManagedLarkAppSetup())
  ipcMain.handle('tool:lark-app-setup:cancel', async () => cancelManagedLarkAppSetup())
  ipcMain.handle('tool:lark-login:complete', async () => {
    const result = await completeManagedLarkLogin()
    if (result.ok) {
      await notifySkillsChanged()
      try { await refreshManagedCapabilities?.(result.status) } catch { return { ok: false, message: 'Account connected, but Runtime capabilities could not refresh. Retry the capability check.' } }
    }
    return result
  })

  ipcMain.handle('tool:install-managed', async (_, payload: unknown) => {
    const id = parseIpcPayload('tool:install-managed', managedToolIdSchema, payload)
    const result = await installManagedTool(id)
    if (result.ok) {
      await notifySkillsChanged()
      if (id === 'lark-cli') await refreshManagedCapabilities?.(result.status).catch(() => undefined)
    }
    return result
  })

  ipcMain.handle('tool:update-managed', async (_, payload: unknown) => {
    const id = parseIpcPayload('tool:update-managed', managedToolIdSchema, payload)
    const result = await updateManagedTool(id)
    if (result.ok) {
      await notifySkillsChanged()
      if (id === 'lark-cli') await refreshManagedCapabilities?.(result.status).catch(() => undefined)
    }
    return result
  })

  ipcMain.handle('tool:diagnose-managed', async (_, payload: unknown) => {
    const id = parseIpcPayload('tool:diagnose-managed', managedToolIdSchema, payload)
    const result = await diagnoseManagedTool(id)
    if (result.ok && id === 'lark-cli') {
      try { await refreshManagedCapabilities?.(result.status) } catch { return { ok: false, message: 'Runtime capabilities could not refresh. Retry the capability check.' } }
    }
    return result
  })

  ipcMain.handle('tool:remove-managed', async (_, payload: unknown) => {
    const id = parseIpcPayload('tool:remove-managed', managedToolIdSchema, payload)
    const result = await removeManagedTool(id)
    if (result.ok) {
      await notifySkillsChanged()
      if (id === 'lark-cli') await refreshManagedCapabilities?.(result.status).catch(() => undefined)
    }
    return result
  })

  ipcMain.handle('skill:open-root', async (_, rootPath: unknown) => {
    const normalizedRootPath = parseIpcPayload('skill:open-root', rootPathSchema, rootPath)
    try {
      const target = expandHomePath(normalizedRootPath)
      if (!target) {
        return { ok: false as const, message: 'Skill directory is required.' }
      }
      await mkdir(target, { recursive: true })
      return openPathWithShell(target)
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })

  ipcMain.handle('runtime:config:read', async () => {
    const path = resolveRuntimeConfigPath()
    try {
      const content = await readFile(path, 'utf8')
      return { path, content, exists: true as const }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { path, content: '', exists: false as const }
      }
      throw error
    }
  })

  ipcMain.handle('runtime:config:write', async (_, content: unknown) => {
    const validatedContent = parseIpcPayload(
      'runtime:config:write',
      runtimeConfigContentSchema,
      content
    )
    const path = resolveRuntimeConfigPath()
    validateMcpConfigContent(validatedContent)
    await mkdir(dirname(path), { recursive: true })
    await durableWriteFile(path, validatedContent)
    try {
      await onRuntimeMcpConfigWritten?.(path, validatedContent)
    } catch (error: unknown) {
      logError('mcp-config', 'Failed to apply MCP config change after write', {
        path,
        message: error instanceof Error ? error.message : String(error)
      })
    }
    return { ok: true as const, path }
  })

  ipcMain.handle('runtime:config:open-dir', async () => {
    try {
      const path = resolveRuntimeConfigPath()
      const dirPath = dirname(path)
      await mkdir(dirPath, { recursive: true })
      return openPathWithShell(dirPath)
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })

  ipcMain.handle('git:branches', async (_, workspaceRoot: unknown) => {
    const requestedRoot = parseIpcPayload('git:branches', workspaceRootSchema, workspaceRoot)
    try {
      const settings = await store.load()
      await assertGitWorkspaceAllowed(requestedRoot, settings.workspaceRoot)
      return await getGitBranches(requestedRoot)
    } catch (error) {
      return {
        ok: false as const,
        reason: stableGitIpcReason(error),
        message: stableGitIpcError(error)
      }
    }
  })
  ipcMain.handle(
    'git:switch-branch',
    async (_, payload: unknown) => {
        const request = parseIpcPayload('git:switch-branch', gitBranchPayloadSchema, payload)
      try {
        const settings = await store.load()
        return await switchGitBranch(request.workspaceRoot, request.branch, settings.workspaceRoot)
      } catch (error) {
        return {
          ok: false as const,
          reason: stableGitIpcReason(error),
          message: stableGitIpcError(error)
        }
      }
    }
  )
  ipcMain.handle(
    'git:create-and-switch-branch',
    async (_, payload: unknown) => {
      const request = parseIpcPayload(
        'git:create-and-switch-branch',
        gitBranchPayloadSchema,
        payload
      )
      try {
        const settings = await store.load()
        return await createAndSwitchGitBranch(request.workspaceRoot, request.branch, settings.workspaceRoot)
      } catch (error) {
        return {
          ok: false as const,
          reason: stableGitIpcReason(error),
          message: stableGitIpcError(error)
        }
      }
    }
  )
  ipcMain.handle('git:checkpoint:create', async (_, payload: unknown) => {
    const request = parseIpcPayload('git:checkpoint:create', gitCheckpointCreatePayloadSchema, payload)
    const settings = await store.load()
    await assertGitWorkspaceAllowed(request.workspaceRoot, settings.workspaceRoot)
    return gitCheckpointService.create(request, settings.workspaceRoot)
  })
  ipcMain.handle('git:rollback:preview', async (_, payload: unknown) => {
    const request = parseIpcPayload('git:rollback:preview', gitRollbackPreviewPayloadSchema, payload)
    const settings = await store.load()
    return gitCheckpointService.preview(request, settings.workspaceRoot)
  })
  ipcMain.handle('git:rollback:apply', async (_, payload: unknown) => {
    const request = parseIpcPayload('git:rollback:apply', gitRollbackApplyPayloadSchema, payload)
    const settings = await store.load()
    return gitCheckpointService.apply(request, settings.workspaceRoot)
  })
  ipcMain.handle('repo-map:build', async (_, payload: unknown) => {
    const request = parseIpcPayload('repo-map:build', repoMapBuildPayloadSchema, payload)
    return repoMapService.build(request)
  })
  ipcMain.handle('repo-map:query', async (_, payload: unknown) => {
    const request = parseIpcPayload('repo-map:query', repoMapQueryPayloadSchema, payload)
    return repoMapService.query(request)
  })
  ipcMain.handle('lsp:request', async (_, payload: unknown) => {
    const request = parseIpcPayload('lsp:request', lspRequestPayloadSchema, payload)
    return repoMapService.lsp(request)
  })

  ipcMain.handle('editor:list', async () => listEditorsResult())
  ipcMain.handle('editor:open-path', async (_, payload: unknown) =>
    openEditorPath(parseIpcPayload('editor:open-path', openEditorPathPayloadSchema, payload))
  )

  ipcMain.handle('file:resolve-workspace', async (_, payload: unknown) =>
    resolveWorkspaceFile(
      parseIpcPayload('file:resolve-workspace', workspaceFileTargetPayloadSchema, payload)
    )
  )
  ipcMain.handle('file:list-workspace-directory', async (_, payload: unknown) =>
    listWorkspaceDirectory(
      parseIpcPayload('file:list-workspace-directory', workspaceDirectoryTargetPayloadSchema, payload)
    )
  )
  ipcMain.handle('ppt:deliverable:verify', async (_, payload: unknown) =>
    verifyPptMasterDeliverable(
      parseIpcPayload('ppt:deliverable:verify', pptMasterDeliverableVerifyPayloadSchema, payload)
    )
  )
  ipcMain.handle('ppt:python-env:status', () => getPptMasterPythonEnvStatus())
  ipcMain.handle('ppt:python-env:ensure', async (event) =>
    ensurePptMasterPythonEnv({
      onProgress: (progress) => event.sender.send('ppt:python-env:progress', progress)
    })
  )
  ipcMain.handle('file:read-workspace', async (_, payload: unknown) =>
    readWorkspaceFile(
      parseIpcPayload('file:read-workspace', workspaceFileTargetPayloadSchema, payload)
    )
  )
  ipcMain.handle('file:read-workspace-pptx', async (_, payload: unknown) =>
    readWorkspacePptx(
      parseIpcPayload('file:read-workspace-pptx', z.object({
        workspaceRoot: z.string().trim().min(1).max(4096),
        path: z.string().trim().min(1).max(4096)
      }).strict(), payload)
    )
  )
  ipcMain.handle('file:save-workspace-pptx', async (_, payload: unknown) =>
    saveWorkspacePptx(
      parseIpcPayload('file:save-workspace-pptx', z.object({
        workspaceRoot: z.string().trim().min(1).max(4096),
        path: z.string().trim().min(1).max(4096),
        bytes: z.instanceof(Uint8Array),
        expectedSha256: z.string().regex(/^[a-f0-9]{64}$/)
      }).strict(), payload)
    )
  )
  ipcMain.handle('file:read-workspace-image', async (_, payload: unknown) =>
    readWorkspaceImage(
      parseIpcPayload('file:read-workspace-image', workspaceFileTargetPayloadSchema, payload)
    )
  )
  ipcMain.handle('file:open-workspace', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'file:open-workspace',
      workspaceFileTargetPayloadSchema,
      payload
    )
    try {
      const target = await resolveOpenTargetPath(request.path, request.workspaceRoot, {
        allowBasenameFallback: false
      })
      return openPathWithShell(target)
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })
  ipcMain.handle('file:reveal-workspace', async (_, payload: unknown) => {
    const request = parseIpcPayload(
      'file:reveal-workspace',
      workspaceFileTargetPayloadSchema,
      payload
    )
    try {
      const target = await resolveOpenTargetPath(request.path, request.workspaceRoot, {
        allowBasenameFallback: false
      })
      shell.showItemInFolder(target)
      return { ok: true as const }
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })
  ipcMain.handle('file:save-as', async (_, payload: unknown) =>
    saveWorkspaceFileAs(payload, getMainWindow, store)
  )
  ipcMain.handle('file:write-workspace', async (_, payload: unknown) =>
    writeWorkspaceFile(
      parseIpcPayload('file:write-workspace', workspaceFileWritePayloadSchema, payload)
    )
  )
  ipcMain.handle('file:read-document-snapshot', async (_, payload: unknown) => {
    const request = parseIpcPayload('file:read-document-snapshot', documentReadPayloadSchema, payload)
    return readDocumentSnapshot(request.path, request.workspaceRoot)
  })
  ipcMain.handle('write:read-candidate', async (_, payload: unknown) =>
    reviewDocumentCandidate(parseIpcPayload('write:read-candidate',documentCandidateReadPayloadSchema,payload)))
  ipcMain.handle('write:decide-candidate', async (_, payload: unknown) =>
    decideDocumentCandidate(parseIpcPayload('write:decide-candidate',documentCandidateDecisionPayloadSchema,payload)))
  ipcMain.handle('file:search-workspace-documents', async (_, payload: unknown) =>
    searchWorkspaceDocuments(
      parseIpcPayload('file:search-workspace-documents', documentSearchPayloadSchema, payload)
    )
  )
  ipcMain.handle('file:write-document-checked', async (_, payload: unknown) =>
    writeDocumentChecked(
      parseIpcPayload('file:write-document-checked', checkedDocumentWritePayloadSchema, payload)
    )
  )
  ipcMain.handle('file:list-document-history', async (_, payload: unknown) =>
    listDocumentHistory(parseIpcPayload('file:list-document-history', documentReadPayloadSchema, payload))
  )
  ipcMain.handle('file:get-document-history', async (_, payload: unknown) =>
    getDocumentHistoryEntry(parseIpcPayload('file:get-document-history', documentHistoryPayloadSchema, payload))
  )
  ipcMain.handle('file:restore-document-history', async (_, payload: unknown) =>
    restoreDocumentHistory(parseIpcPayload('file:restore-document-history', documentRestorePayloadSchema, payload))
  )
  ipcMain.handle('file:list-document-comments', async (_, payload: unknown) =>
    listDocumentComments(parseIpcPayload('file:list-document-comments', documentReadPayloadSchema, payload))
  )
  ipcMain.handle('file:create-document-comment', async (_, payload: unknown) =>
    createDocumentComment(parseIpcPayload('file:create-document-comment', documentCommentCreatePayloadSchema, payload))
  )
  ipcMain.handle('file:update-document-comment', async (_, payload: unknown) =>
    updateDocumentComment(parseIpcPayload('file:update-document-comment', documentCommentUpdatePayloadSchema, payload))
  )
  ipcMain.handle('write:import-docx-comments', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('write:import-docx-comments', writeImportDocxCommentsPayloadSchema, payload)
    if (!parsed.docxPath && !parsed.docxBase64) {
      const parentWindow = getMainWindow()
      const dialogOptions: Electron.OpenDialogOptions = {
        title: '选择含评审批注的 Word 文档 (.docx)',
        properties: ['openFile'],
        filters: [{ name: 'Word Document', extensions: ['docx'] }]
      }
      const picked = parentWindow
        ? await dialog.showOpenDialog(parentWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions)
      if (picked.canceled || !picked.filePaths[0]) {
        return { ok: false, canceled: true }
      }
      return importDocxCommentsForDocument({ ...parsed, docxPath: picked.filePaths[0] })
    }
    return importDocxCommentsForDocument(parsed)
  })
  ipcMain.handle('write:export-review-response-table', async (_, payload: unknown) =>
    exportReviewResponseTableForDocument(
      parseIpcPayload('write:export-review-response-table', writeExportReviewResponseTablePayloadSchema, payload)
    )
  )
  ipcMain.handle('write:import-document-to-markdown', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('write:import-document-to-markdown', writeImportDocumentToMarkdownPayloadSchema, payload)
    let sourcePath = parsed.sourcePath
    if (!sourcePath) {
      const parentWindow = getMainWindow()
      const dialogOptions: Electron.OpenDialogOptions = {
        title: '导入 Word / PDF 为可编辑 Markdown',
        properties: ['openFile'],
        filters: [{ name: 'Word / PDF', extensions: ['docx', 'pdf'] }]
      }
      const picked = parentWindow
        ? await dialog.showOpenDialog(parentWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions)
      if (picked.canceled || !picked.filePaths[0]) {
        return { ok: false, canceled: true }
      }
      sourcePath = picked.filePaths[0]
    }
    const settings = await store.load()
    return importDocumentToEditableMarkdown(
      { workspaceRoot: parsed.workspaceRoot, sourcePath },
      {
        documentEngineService,
        unlimitedOcrServerUrl: settings.documents.unlimitedOcrServerUrl
      }
    )
  })
  ipcMain.handle('file:get-document-semantics', async (_, payload: unknown) =>
    getDocumentSemantics(parseIpcPayload('file:get-document-semantics', documentSemanticsPayloadSchema, payload))
  )
  ipcMain.handle('file:create-workspace', async (_, payload: unknown) =>
    createWorkspaceFile(
      parseIpcPayload('file:create-workspace', workspaceFileCreatePayloadSchema, payload)
    )
  )
  ipcMain.handle('file:create-workspace-directory', async (_, payload: unknown) =>
    createWorkspaceDirectory(
      parseIpcPayload('file:create-workspace-directory', workspaceDirectoryCreatePayloadSchema, payload)
    )
  )
  ipcMain.handle('file:save-workspace-clipboard-image', async (_, payload: unknown) =>
    saveWorkspaceClipboardImage(
      parseIpcPayload(
        'file:save-workspace-clipboard-image',
        workspaceClipboardImageSavePayloadSchema,
        payload
      )
    )
  )
  ipcMain.handle('clipboard:read-image', async () => readClipboardImage())
  ipcMain.handle('file:rename-workspace-entry', async (_, payload: unknown) =>
    renameWorkspaceEntry(
      parseIpcPayload('file:rename-workspace-entry', workspaceEntryRenamePayloadSchema, payload)
    )
  )
  ipcMain.handle('file:delete-workspace-entry', async (_, payload: unknown) =>
    deleteWorkspaceEntry(
      parseIpcPayload('file:delete-workspace-entry', workspaceEntryDeletePayloadSchema, payload)
    )
  )
  ipcMain.handle('file:watch-workspace', async (event, payload: unknown) => {
    const request = parseIpcPayload('file:watch-workspace', workspaceFileWatchPayloadSchema, payload)
    const initial = await readWorkspaceFile(request)
    let watchedPath: string
    let initialContent: string
    let initialSize: number
    let initialTruncated: boolean
    let watchingImage = false
    if (initial.ok) {
      watchedPath = initial.path
      initialContent = initial.content
      initialSize = initial.size
      initialTruncated = initial.truncated
    } else {
      const initialImage = await readWorkspaceImage(request)
      if (!initialImage.ok) return initial
      watchedPath = initialImage.path
      initialContent = ''
      initialSize = initialImage.size
      initialTruncated = false
      watchingImage = true
    }

    const watchId = randomUUID()
    let earlyChanges = 0
    let registered = false
    try {
      const watcher = await startWorkspaceFileWatch({
        path: watchedPath,
        onChange: () => {
          if (!registered) earlyChanges += 1
          else scheduleWorkspaceFileChange(watchId)
        },
        onError: (error) => logError('workspace-watch', 'Native directory watcher unavailable; retaining pathname polling.', {
          watchId,
          message: error.message
        })
      })
      if (event.sender.isDestroyed()) { watcher.close(); return { ok: false as const, message: 'Window was closed.' } }
      const record: WorkspaceFileWatchRecord = {
        watcher,
        sender: event.sender,
        path: watchedPath,
        workspaceRoot: request.workspaceRoot,
        timer: null,
        changeVersion: earlyChanges,
        initializing: true
      }
      workspaceFileWatchers.set(watchId, record)
      registered = true
      event.sender.once('destroyed', () => disposeWorkspaceFileWatchesForSender(event.sender))
      // The first file read precedes async watcher setup. Re-read after registration
      // so a replacement that became the watcher's initial baseline is not lost.
      // Do not emit before the renderer receives its watchId; concurrent events
      // invalidate this read and require another authoritative snapshot instead.
      let initialized = false
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const changeVersion = record.changeVersion
        const current = watchingImage
          ? await readWorkspaceImage({ path: watchedPath, workspaceRoot: request.workspaceRoot })
          : await readWorkspaceFile({ path: watchedPath, workspaceRoot: request.workspaceRoot })
        if (workspaceFileWatchers.get(watchId) !== record || event.sender.isDestroyed()) {
          disposeWorkspaceFileWatch(watchId)
          return { ok: false as const, message: 'Window was closed.' }
        }
        if (record.changeVersion !== changeVersion) continue
        if (!current.ok) { disposeWorkspaceFileWatch(watchId); return current }
        if (current.path !== watchedPath) {
          disposeWorkspaceFileWatch(watchId)
          return { ok: false as const, message: 'File location changed while starting the watcher. Please reopen it.' }
        }
        initialContent = 'content' in current ? current.content : ''
        initialSize = current.size
        initialTruncated = 'truncated' in current ? current.truncated : false
        initialized = true
        break
      }
      if (!initialized) {
        disposeWorkspaceFileWatch(watchId)
        return { ok: false as const, message: 'File is changing while starting the watcher. Please retry.' }
      }
      record.initializing = false
      return {
        ok: true as const,
        watchId,
        path: watchedPath,
        content: initialContent,
        size: initialSize,
        truncated: initialTruncated,
        startedAt: new Date().toISOString()
      }
    } catch (error) {
      disposeWorkspaceFileWatch(watchId)
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })
  ipcMain.handle('file:unwatch-workspace', async (_, watchId: unknown) =>
    disposeWorkspaceFileWatch(parseIpcPayload('file:unwatch-workspace', streamIdSchema, watchId))
  )
  ipcMain.handle('write:export', async (_, payload: unknown) => {
    // 读取一次设置，把用户自定义模板和默认模板 id 传给导出服务
    const settings = await store.load()
    const parsedPayload = parseIpcPayload('write:export', writeExportPayloadSchema, payload)
    const exportOptions = {
      parentWindow: getMainWindow(),
      userExportTemplates: settings.write.exportTemplates,
      defaultExportTemplateId: settings.write.defaultExportTemplateId
    }
    if (isCandidateCuaDialogOverrideEnabled() && candidateSaveDialogQueue.length > 0) {
      const descriptor = Object.getOwnPropertyDescriptor(dialog, 'showSaveDialog')
      if (!descriptor || descriptor.writable !== false) {
        const originalShowSaveDialog = dialog.showSaveDialog.bind(dialog)
        ;(dialog as unknown as { showSaveDialog: typeof dialog.showSaveDialog }).showSaveDialog = (async (
          windowOrOptions: BrowserWindow | Electron.SaveDialogOptions,
          maybeOptions?: Electron.SaveDialogOptions
        ) => {
          const override = consumeCandidateSaveDialogOverride()
          if (override) return override
          return maybeOptions
            ? originalShowSaveDialog(windowOrOptions as BrowserWindow, maybeOptions)
            : originalShowSaveDialog(windowOrOptions as Electron.SaveDialogOptions)
        }) as typeof dialog.showSaveDialog
        try {
          return await exportWriteDocument(parsedPayload, exportOptions)
        } finally {
          ;(dialog as unknown as { showSaveDialog: typeof dialog.showSaveDialog }).showSaveDialog = originalShowSaveDialog
        }
      }
    }
    return exportWriteDocument(parsedPayload, exportOptions)
  })
  ipcMain.handle('write:export-preview-html', async (_, payload: unknown) => {
    const settings = await store.load()
    const parsedPayload = parseIpcPayload('write:export-preview-html', writeExportPreviewHtmlPayloadSchema, payload)
    return buildWriteExportPreviewHtml(parsedPayload, {
      userExportTemplates: settings.write.exportTemplates,
      defaultExportTemplateId: settings.write.defaultExportTemplateId
    })
  })
  ipcMain.handle('write:pick-reference-docx', async () => pickWriteReferenceDocx(getMainWindow()))
  ipcMain.handle('write:mermaid-preview', async (_, payload: unknown) =>
    renderWriteMermaidPreview(parseIpcPayload('write:mermaid-preview', writeMermaidPreviewPayloadSchema, payload))
  )
  ipcMain.handle('write:copy-rich-text', async (_, payload: unknown) =>
    copyWriteDocumentAsRichText(
      parseIpcPayload('write:copy-rich-text', writeRichClipboardPayloadSchema, payload)
    )
  )
  ipcMain.handle('design:export-pptx', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:export-pptx', designExportPayloadSchema, payload)
    const mainWindow = getMainWindow()
    const dialogOptions: Electron.SaveDialogOptions = {
      title: 'Export PPTX',
      defaultPath: `${parsed.name || 'design'}.pptx`,
      filters: [{ name: 'PowerPoint', extensions: ['pptx'] }]
    }
    const result = await showSaveDialogManaged(mainWindow, dialogOptions)
    if (result.canceled || !result.filePath) {
      return { ok: false, message: 'Export canceled.' }
    }
    const normalizedDoc = normalizeDesignDocument(parsed.document as Record<string, unknown>)
    if (!normalizedDoc) {
      return { ok: false, message: 'Invalid design document.' }
    }
    const assetDataUrls: Record<string, string> = {}
    if (parsed.workspaceRoot) {
      for (const asset of normalizedDoc.assets) {
        const assetResult = await readDesignAsset(parsed.workspaceRoot, normalizedDoc.id, asset)
        if (assetResult.ok && assetResult.dataUrl) assetDataUrls[asset.id] = assetResult.dataUrl
      }
    }
    return exportDesignToPptx(normalizedDoc, result.filePath, assetDataUrls)
  })
  ipcMain.handle('design:pick-export-path', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:pick-export-path', designExportPathPickPayloadSchema, payload)
    const mainWindow = getMainWindow()
    const ext = parsed.format === 'pdf' ? 'pdf' : 'pptx'
    const base = basename(parsed.name || `presentation.${ext}`)
    const defaultPath = base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`
    const dialogOptions: Electron.SaveDialogOptions = {
      title: parsed.format === 'pdf' ? 'Export PDF' : 'Export PPTX',
      defaultPath,
      filters: parsed.format === 'pdf'
        ? [{ name: 'PDF', extensions: ['pdf'] }]
        : [{ name: 'PowerPoint', extensions: ['pptx'] }]
    }
    const result = await showSaveDialogManaged(mainWindow, dialogOptions)
    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true }
    }
    return { ok: true, path: result.filePath }
  })
  ipcMain.handle('design:export-pptx-bytes', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:export-pptx-bytes', designPptxBytesExportPayloadSchema, payload)
    let outputPath = parsed.outputPath
    if (!outputPath) {
      const mainWindow = getMainWindow()
      const fileName = basename(parsed.name || 'presentation.pptx')
      const dialogOptions: Electron.SaveDialogOptions = {
        title: 'Export PPTX',
        defaultPath: fileName.toLowerCase().endsWith('.pptx') ? fileName : `${fileName}.pptx`,
        filters: [{ name: 'PowerPoint', extensions: ['pptx'] }]
      }
      const result = await showSaveDialogManaged(mainWindow, dialogOptions)
      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true, message: 'Export canceled.' }
      }
      outputPath = result.filePath
    }
    try {
      await exportDesignPptxRevisionBytes(parsed, outputPath)
      return { ok: true, path: outputPath }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('design:export-pdf-bytes', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:export-pdf-bytes', designPdfBytesExportPayloadSchema, payload)
    let outputPath = parsed.outputPath
    if (!outputPath) {
      const mainWindow = getMainWindow()
      const fileName = basename(parsed.name || 'presentation.pdf')
      const dialogOptions: Electron.SaveDialogOptions = {
        title: 'Export PDF',
        defaultPath: fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`,
        filters: [{ name: 'PDF', extensions: ['pdf'] }]
      }
      const result = await showSaveDialogManaged(mainWindow, dialogOptions)
      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true, message: 'Export canceled.' }
      }
      outputPath = result.filePath
    }
    try {
      const bytes = Buffer.from(parsed.bytes)
      if (bytes.length < 4 || bytes.subarray(0, 4).toString('ascii') !== '%PDF') {
        return { ok: false, message: 'Exported PDF bytes are invalid.' }
      }
      await durableWriteFile(outputPath, bytes)
      return { ok: true, path: outputPath }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('design:document:create-pptx', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:document:create-pptx', designDocumentCreatePptxPayloadSchema, payload)
    return createNativePptxDesignDocument(parsed)
  })
  ipcMain.handle('design:document:rename', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:document:rename', designDocumentRenamePayloadSchema, payload)
    return renameDesignDocument(parsed)
  })
  ipcMain.handle('design:document:duplicate', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:document:duplicate', designDocumentDuplicatePayloadSchema, payload)
    return duplicateDesignDocument(parsed)
  })
  ipcMain.handle('design:document:delete', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:document:delete', designDocumentDeletePayloadSchema, payload)
    return deleteDesignDocument(parsed)
  })
  ipcMain.handle('design:asset:generate-image', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:asset:generate-image', designImageGeneratePayloadSchema, payload)
    try {
      const settings = await store.load()
      const unified = resolveKunImageGenerationSettings(settings)
      if (!unified.enabled || !unified.apiKey.trim() || !unified.baseUrl.trim()) {
        return {
          ok: false,
          message: '请先在「设置 → 智能体 → 图像生成」中启用并配置图像生成服务。'
        }
      }
      const client = createImageGenClient(unified)
      const generated = await client.generate({
        prompt: parsed.prompt,
        model: parsed.model?.trim() || unified.model.trim(),
        ...(parsed.size?.trim() ? { size: parsed.size.trim() } : unified.defaultSize.trim() ? { size: unified.defaultSize.trim() } : {}),
        timeoutMs: unified.timeoutMs,
        signal: AbortSignal.timeout(unified.timeoutMs)
      })
      const native = nativeImage.createFromBuffer(generated.data)
      if (native.isEmpty()) {
        return { ok: false, message: '生成的图片无法解码。' }
      }
      const size = native.getSize()
      const mimeType = generated.mimeType === 'image/jpeg' || generated.mimeType === 'image/webp' || generated.mimeType === 'image/gif'
        ? generated.mimeType
        : 'image/png'
      if (parsed.documentId) {
        const stored = await storeDesignImageAsset({
          workspaceRoot: parsed.workspaceRoot,
          documentId: parsed.documentId,
          originalFilename: `ai-image-${Date.now()}.${mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png'}`,
          mimeType,
          width: size.width,
          height: size.height,
          bytes: generated.data
        })
        return { ok: true, asset: stored.asset, dataUrl: stored.dataUrl, mimeType, width: size.width, height: size.height }
      }
      return {
        ok: true,
        dataUrl: `data:${mimeType};base64,${generated.data.toString('base64')}`,
        mimeType,
        width: size.width,
        height: size.height
      }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('design:document:load', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:document:load', designDocumentLoadPayloadSchema, payload)
    return loadDesignDocument(parsed.workspaceRoot, parsed.documentId)
  })
  ipcMain.handle('design:document:list', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:document:list', designDocumentListPayloadSchema, payload)
    return listDesignDocuments(parsed.workspaceRoot)
  })
  ipcMain.handle('design:document:save', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:document:save', designDocumentSavePayloadSchema, payload)
    const normalized = normalizeDesignDocument(parsed.document as Record<string, unknown>)
    if (!normalized) {
      return { ok: false, code: 'invalid_document' as const, message: 'Invalid Design document.' }
    }
    return saveDesignDocument({
      workspaceRoot: parsed.workspaceRoot,
      document: normalized,
      activePageId: parsed.activePageId,
      expectedRevision: parsed.expectedRevision
    })
  })
  ipcMain.handle('design:asset:import-image', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:asset:import-image', designImageImportPayloadSchema, payload)
    const mainWindow = getMainWindow()
    const options: Electron.OpenDialogOptions = {
      title: 'Import image',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
      properties: ['openFile']
    }
    const result = await showOpenDialogManaged(mainWindow, options)
    if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true }
    try {
      const sourcePath = result.filePaths[0]
      const bytes = await readSafeDesignImageSource(sourcePath)
      const image = nativeImage.createFromBuffer(Buffer.from(bytes))
      if (image.isEmpty()) throw new Error('Selected image could not be decoded.')
      const size = image.getSize()
      const mimeType = (() => {
        const extension = extname(sourcePath).toLowerCase()
        if (extension === '.png') return 'image/png'
        if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg'
        if (extension === '.webp') return 'image/webp'
        if (extension === '.gif') return 'image/gif'
        return ''
      })()
      const stored = await storeDesignImageAsset({
        workspaceRoot: parsed.workspaceRoot,
        documentId: parsed.documentId,
        originalFilename: basename(sourcePath),
        mimeType,
        width: size.width,
        height: size.height,
        bytes
      })
      return { ok: true, ...stored }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('design:asset:read', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:asset:read', designAssetReadPayloadSchema, payload)
    return readDesignAsset(parsed.workspaceRoot, parsed.documentId, parsed.asset)
  })
  ipcMain.handle('design:pptx-revision:read', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:pptx-revision:read', designPptxRevisionReadPayloadSchema, payload)
    return readDesignPptxRevision(parsed)
  })
  ipcMain.handle('design:pptx-revision:save', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:pptx-revision:save', designPptxRevisionSavePayloadSchema, payload)
    return saveDesignPptxRevision(parsed)
  })
  ipcMain.handle('design:import-pptx', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:import-pptx', designPptxImportPayloadSchema, payload)
    let targetFilePath = ''
    if (parsed.sourcePath) {
      targetFilePath = await resolveOpenTargetPath(parsed.sourcePath, parsed.workspaceRoot, {
        allowBasenameFallback: false
      })
      if (!/\.pptx$/i.test(targetFilePath)) {
        return { ok: false, message: 'Only .pptx files can be imported into Design.' }
      }
    } else {
      const mainWindow = getMainWindow()
      const dialogOptions: Electron.OpenDialogOptions = {
        title: 'Import PPTX',
        filters: [{ name: 'PowerPoint', extensions: ['pptx'] }],
        properties: ['openFile']
      }
      const result = await showOpenDialogManaged(mainWindow, dialogOptions)
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, canceled: true, message: 'Import canceled.' }
      }
      targetFilePath = result.filePaths[0]
    }
    // Compute workspace-relative path when the PPTX lives inside the workspace root so we can
    // bind directly (reuse existing doc & atomically write back instead of cloning doc_<uuid>).
    let workspaceRelativePath: string | undefined
    try {
      const canonicalRoot = await realpath(parsed.workspaceRoot)
      const canonicalTarget = await realpath(targetFilePath)
      const rel = relative(canonicalRoot, canonicalTarget)
      if (rel && !rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith('.workwise/')) {
        workspaceRelativePath = rel.replaceAll('\\', '/')
      }
    } catch {
      // External PPTX outside workspace: import as managed copy
    }

    if (workspaceRelativePath) {
      try {
        const diskBytes = await readFile(targetFilePath)
        const existingBound = await findOrSyncBoundWorkspacePptxDocument(
          parsed.workspaceRoot,
          workspaceRelativePath,
          diskBytes
        )
        if (existingBound) {
          return {
            ok: true,
            document: existingBound.document,
            activePageId: existingBound.activePageId,
            persistedRevision: existingBound.document.revision,
            warnings: []
          }
        }
      } catch {
        // Fall through to fresh import if existing bound doc is unavailable
      }
    }

    const imported = await importPptxToDesign(targetFilePath)
    if (!imported.ok) return imported
    try {
      const source = await storeDesignSourcePptx({
        workspaceRoot: parsed.workspaceRoot,
        documentId: imported.document.id,
        bytes: imported.sourcePptxBytes
      })
      const document = {
        ...imported.document,
        documentKind: 'pptx' as const,
        schemaVersion: 'v2' as const,
        pptx: {
          ...(imported.document.pptx ?? {}),
          editorBackend: 'pptx-vanilla-viewer' as const,
          editorVersion: '4.18.2',
          source: {
            ...(workspaceRelativePath ? { path: workspaceRelativePath } : {}),
            bytes: source.byteSize,
            sha256: source.sha256,
            cachedFilename: source.filename
          }
        },
        importReport: imported.importReport,
        assets: []
      }
      return {
        ok: true,
        document,
        activePageId: document.pages[0]?.id,
        warnings: imported.warnings,
        importReport: imported.importReport
      }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })
  ipcMain.handle('design:save-to-write', async (_, payload: unknown) =>
    saveDesignAssetToWrite(
      parseIpcPayload('design:save-to-write', designWriteAssetPayloadSchema, payload)
    )
  )
  ipcMain.handle('write:read-figure-point-manifests', async (_, payload: unknown) => {
    const parsed = parseIpcPayload(
      'write:read-figure-point-manifests',
      readFigurePointManifestsPayloadSchema,
      payload
    )
    return readFigurePointManifestsForDocument(parsed.documentPath, parsed.workspaceRoot, parsed.markdown)
  })
  ipcMain.handle('design:render-preset', async (_, payload: unknown) => {
    const parsed = parseIpcPayload('design:render-preset', designPresetRenderSchema, payload)
    return renderPresetShape(parsed.presetName, {
      x: parsed.x, y: parsed.y, w: parsed.w, h: parsed.h
    }, parsed.fill ?? '#1E3A5F')
  })
  ipcMain.handle('design:list-presets', async () => listPresetShapes())
  ipcMain.handle('write:agnes-image-generate', async (_, payload: unknown) =>
    generateAgnesImage(
      await store.load(),
      parseIpcPayload('write:agnes-image-generate', writeAgnesImageGenerationPayloadSchema, payload)
    )
  )
  ipcMain.handle('write:inline-completion', async (_, payload: unknown) =>
    requestWriteInlineCompletion(
      await store.load(),
      parseIpcPayload('write:inline-completion', writeInlineCompletionPayloadSchema, payload)
    )
  )
  ipcMain.handle('write:inline-completion:cancel', async (_, payload: unknown) => {
    const { requestId } = parseIpcPayload(
      'write:inline-completion:cancel',
      writeInlineCompletionCancelPayloadSchema,
      payload
    )
    return cancelWriteInlineCompletion(requestId)
  })
  ipcMain.handle('write:generate-infographic', async (_, payload: unknown) =>
    requestWriteInfographic(
      await store.load(),
      parseIpcPayload('write:generate-infographic', writeInfographicPayloadSchema, payload)
    )
  )
  ipcMain.handle('write:inline-completion-debug:list', async () => listWriteInlineCompletionDebugEntries())
  ipcMain.handle('write:inline-completion-debug:clear', async () => {
    clearWriteInlineCompletionDebugEntries()
    return true
  })
  ipcMain.handle('write:knowledge-base:status', async () => {
    const settings = await store.load()
    return probeWriteKnowledgeBaseStatus(settings.write.knowledgeBase)
  })
  ipcMain.handle('write:knowledge-base:refresh', async () => {
    const settings = await store.load()
    return refreshWriteKnowledgeBase(settings.write.knowledgeBase)
  })
  ipcMain.handle('write:knowledge-base:search', async (_, payload: unknown) => {
    const settings = await store.load()
    const { query } = parseIpcPayload('write:knowledge-base:search', writeKnowledgeSearchPayloadSchema, payload)
    return searchWriteKnowledge(query, settings.write.knowledgeBase)
  })
  ipcMain.handle('knowledge:local:list', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:list', localKnowledgeListPayloadSchema, payload ?? {})
    return localKnowledgeService.listDocs(req)
  })
  ipcMain.handle('knowledge:local:pick-import', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:pick-import', localKnowledgePickImportPayloadSchema, payload)
    return localKnowledgeService.pickAndImport({
      ...req,
      ownerWindow: getMainWindow(),
      showOpenDialog: (dialogOptions) => showOpenDialogManaged(getMainWindow(), dialogOptions)
    })
  })
  ipcMain.handle('knowledge:local:import-files', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:import-files', localKnowledgeImportFilesPayloadSchema, payload)
    return localKnowledgeService.importFiles(req)
  })
  ipcMain.handle('knowledge:local:update-meta', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:update-meta', localKnowledgeUpdateMetaPayloadSchema, payload)
    return localKnowledgeService.updateDocMeta(req)
  })
  ipcMain.handle('knowledge:local:delete', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:delete', localKnowledgeDeletePayloadSchema, payload)
    return localKnowledgeService.deleteDoc(req.docId, req.projectId)
  })
  ipcMain.handle('knowledge:local:search', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:search', localKnowledgeSearchPayloadSchema, payload)
    return localKnowledgeService.search(req)
  })
  ipcMain.handle('knowledge:local:doc-chunks', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:doc-chunks', localKnowledgeDocChunksPayloadSchema, payload)
    return localKnowledgeService.getDocChunks(req)
  })
  ipcMain.handle('knowledge:local:page-image', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:page-image', localKnowledgePageImagePayloadSchema, payload)
    return localKnowledgeService.getPageImage(req)
  })
  ipcMain.handle('knowledge:local:embedding:status', async () => {
    return localKnowledgeService.getEmbeddingStatus()
  })
  ipcMain.handle('knowledge:local:org-packs:list', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:org-packs:list', orgPackListPayloadSchema, payload ?? {})
    return localKnowledgeService.listOrgPacks(req.projectId)
  })
  ipcMain.handle('knowledge:local:org-packs:pick-import', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:org-packs:pick-import', orgPackListPayloadSchema, payload ?? {})
    return localKnowledgeService.pickAndImportOrgPack({
      projectId: req.projectId,
      ownerWindow: getMainWindow(),
      showOpenDialog: (dialogOptions) => showOpenDialogManaged(getMainWindow(), dialogOptions)
    })
  })
  ipcMain.handle('knowledge:local:org-packs:import', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:org-packs:import', orgPackImportPayloadSchema, payload)
    return localKnowledgeService.importOrgPack(req)
  })
  ipcMain.handle('knowledge:local:org-packs:toggle', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:org-packs:toggle', orgPackTogglePayloadSchema, payload)
    return localKnowledgeService.setOrgPackEnabled(req)
  })
  ipcMain.handle('knowledge:local:org-packs:delete', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:org-packs:delete', orgPackDeletePayloadSchema, payload)
    return localKnowledgeService.deleteOrgPack(req.packId, req.projectId)
  })
  ipcMain.handle('knowledge:local:org-packs:export', async (_, payload: unknown) => {
    const req = parseIpcPayload('knowledge:local:org-packs:export', orgPackExportPayloadSchema, payload)
    return localKnowledgeService.exportOrgPack(req)
  })
  ipcMain.handle('desktop:command', async (event, command: unknown) => {
    runDesktopCommand(
      parseIpcPayload('desktop:command', desktopCommandSchema, command),
      event.sender,
      getMainWindow
    )
  })
  ipcMain.handle('shell:open-external', async (_, url: unknown) => {
    const validatedUrl = parseIpcPayload('shell:open-external', shellOpenExternalUrlSchema, url)
    await shell.openExternal(validatedUrl)
  })
  ipcMain.handle('shell:open-dingtalk-desktop', async (_, payload: unknown) => {
    parseIpcPayload('shell:open-dingtalk-desktop', z.undefined(), payload)
    return openDingTalkDesktop()
  })
  ipcMain.handle('notification:task', async (_, payload: unknown) => {
    const data=z.object({key:z.string().min(1).max(512),taskId:z.string().min(1).max(256).optional(),flowId:z.string().min(1).max(256).optional(),flowRunId:z.string().min(1).max(256).optional(),kind:z.enum(['attention','artifact']),title:z.string().max(160),body:z.string().max(500)}).strict().refine(value=>Boolean(value.taskId || value.flowRunId),'A task or Flow destination is required.').parse(payload)
    const settings=await store.load()
    if(!settings.notifications.turnComplete || !Notification.isSupported()) return {shown:false}
    if(!await claimTaskNotification(join(app.getPath('userData'),'task-notification-ledger.json'),data.key))return {shown:false}
    const safeTitle=redactSecretText(data.title).replace(/\/Users\/[^/\s]+/g,'~').replace(/[A-Za-z]:\\Users\\[^\\\s]+/g,'~')
    const safeBody=redactSecretText(data.body).replace(/\/Users\/[^/\s]+/g,'~').replace(/[A-Za-z]:\\Users\\[^\\\s]+/g,'~')
    const notification=new Notification({title:safeTitle,body:safeBody})
    notification.on('click',()=>{const win=getMainWindow();if(!win)return;if(win.isMinimized())win.restore();win.show();win.focus();if(data.taskId)win.webContents.send('notification:open-task',data.taskId);else win.webContents.send('notification:open-flow',{flowId:data.flowId,flowRunId:data.flowRunId})})
    notification.show()
    return {shown:true}
  })
  ipcMain.handle('notification:turn-complete', async (_, payload: unknown) =>
    showTurnCompleteNotification(
      parseIpcPayload('notification:turn-complete', notificationPayloadSchema, payload)
    )
  )
  ipcMain.handle('app:version', async () => getAppVersion())
  ipcMain.handle('gui:update-state', async () => readGuiUpdateState())
  ipcMain.handle('gui:update-check', async (_, channel: unknown): Promise<GuiUpdateInfo> => {
    const module = await loadGuiUpdaterModule()
    return module.checkGuiUpdate(
      parseIpcPayload(
        'gui:update-check',
        z.object({ channel: guiUpdateChannelSchema }).strict(),
        { channel }
      ).channel
    )
  })
  ipcMain.handle('gui:update-download', async (_, channel: unknown): Promise<GuiUpdateDownloadResult> => {
    const module = await loadGuiUpdaterModule()
    return module.downloadGuiUpdate(
      parseIpcPayload(
        'gui:update-download',
        z.object({ channel: guiUpdateChannelSchema }).strict(),
        { channel }
      ).channel
    )
  })
  let installRequest: Promise<GuiUpdateInstallResult> | undefined
  ipcMain.handle('gui:update-install-preflight', async (): Promise<GuiUpdateInstallPreflight> =>
    options.guiUpdateRuntime?.isPrepared() ? { ok: true, activeWork: [] } : collectGuiUpdateActiveWork(
      options.guiUpdateRuntime?.readSnapshot ?? (() => runtimeRequest('/v1/runtime/update', 'GET'))
    )
  )
  ipcMain.handle('gui:update-install', async (_, payload: unknown): Promise<GuiUpdateInstallResult> => {
    const request = parseIpcPayload(
      'gui:update-install',
      z.object({ confirmActiveWork: z.boolean().optional(), confirmedSnapshotId: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict(),
      payload ?? {}
    )
    if (installRequest) return installRequest
    installRequest = (async (): Promise<GuiUpdateInstallResult> => {
      try {
        const module = await loadGuiUpdaterModule()
        const state = module.getGuiUpdateState()
        if (!(state.info?.ok && state.info.downloaded) && state.status !== 'downloaded') {
          return { ok: false, currentVersion: getAppVersion(), code: 'install_failed', message: '更新包尚未下载完成。' }
        }
        const confirmedSnapshotId = request.confirmActiveWork ? request.confirmedSnapshotId : undefined
        if (options.guiUpdateRuntime) {
          await options.guiUpdateRuntime.prepare(confirmedSnapshotId)
        } else {
          const prepared = await runtimeRequest('/v1/runtime/update/prepare', 'POST', JSON.stringify({ confirmedSnapshotId }))
          if (!prepared.ok) throw new Error(runtimeResponseMessage(prepared))
          const result = JSON.parse(prepared.body) as { ok?: unknown }
          if (result.ok !== true) throw new Error('Runtime 未确认安全停止，应用仍保持打开。')
        }
        return await module.installGuiUpdate()
      } catch (error) {
        await options.guiUpdateRuntime?.recover().catch(recoveryError => {
          logError('updater', 'Could not release the Runtime update handoff.', recoveryError)
        })
        return { ok: false, currentVersion: getAppVersion(), code: 'install_failed', message: error instanceof Error ? error.message : String(error) }
      }
    })().finally(() => { installRequest = undefined })
    return installRequest
  })

  ipcMain.handle('log:error', async (_, payload: unknown) => {
    const request = parseIpcPayload('log:error', logErrorPayloadSchema, payload)
    logError(request.category, request.message, request.detail)
  })
  ipcMain.handle('log:get-path', async () => resolveLogDirectory())
  ipcMain.handle('log:open-dir', async () => {
    const dir = resolveLogDirectory()
    try {
      await mkdir(dir, { recursive: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, message }
    }
    const error = await shell.openPath(dir)
    if (error) return { ok: false, message: error }
    return { ok: true }
  })

  // Strictly gated CUA automation hook: NEVER active in production sessions.
  ipcMain.handle('cua:set-next-dialog-paths', async (_, payload: unknown) => {
    if (!isCandidateCuaDialogOverrideEnabled()) {
      return { ok: false as const, error: 'disabled' as const }
    }
    const request = parseIpcPayload('cua:set-next-dialog-paths', cuaSetNextDialogPathsPayloadSchema, payload ?? {})
    if (request.clear) {
      candidateOpenDialogQueue.length = 0
      candidateSaveDialogQueue.length = 0
      return { ok: true as const, queuedOpen: 0, queuedSave: 0 }
    }
    const normalizedPaths = (request.paths ?? []).map((entry) => resolve(entry))
    const normalizedSavePath = request.path ? resolve(request.path) : undefined
    if (request.kind === 'open' || (!request.kind && normalizedPaths.length > 0)) {
      const filePaths = normalizedPaths.length > 0
        ? normalizedPaths
        : normalizedSavePath
          ? [normalizedSavePath]
          : []
      candidateOpenDialogQueue.push({
        canceled: Boolean(request.canceled || filePaths.length === 0),
        filePaths
      })
    }
    if (request.kind === 'save' || (!request.kind && normalizedSavePath && normalizedPaths.length === 0)) {
      const filePath = normalizedSavePath ?? normalizedPaths[0] ?? ''
      candidateSaveDialogQueue.push({
        canceled: Boolean(request.canceled || !filePath),
        filePath
      })
    }
    return {
      ok: true as const,
      queuedOpen: candidateOpenDialogQueue.length,
      queuedSave: candidateSaveDialogQueue.length
    }
  })
}
