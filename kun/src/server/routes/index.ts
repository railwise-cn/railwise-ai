import { registerRuntimeUpdateRoutes } from './runtime-update.js'
import { registerRuntimeMcpRoutes } from './runtime-mcp.js'
import { listCallableCapabilities } from './callable-capabilities.js'
import { recordImDelivery } from './im-delivery.js'
import { randomUUID } from 'node:crypto'
import { StartTurnRequest } from '../../contracts/turns.js'
import { taskFeedResponse } from '../../services/task-view-service.js'
import { taskCommand } from './task-commands.js'
import { registerSurveyCollaborationRoutes } from './survey-collaboration.js'
import { registerSurveyQualityAssessmentRoutes } from './survey-quality-assessment.js'
import { registerSurveyContextMcpRoutes } from './survey-context-mcp.js'
import { registerSurveyStandardBasisRoutes } from './survey-standard-basis.js'
import { registerSurveyQualityScoringWorkspaceRoutes } from './survey-quality-scoring-workspace.js'
import { Router } from '../router.js'
import { jsonResponse } from '../response.js'
import { readJsonBody } from '../read-json-body.js'
import { registerSurveyMonitoringRoutes } from './survey-monitoring.js'
import { getStatisticalDiagnostics } from './survey-statistics.js'
import * as freeLevelingRoutes from './survey-free-leveling.js'
import { registerSurveyAdvancedTrialsWorkspaceRoutes } from './survey-advanced-trials-workspace.js'
import { registerSurveySamplingWorkspaceRoutes } from './survey-sampling-workspace.js'
import { registerSurveyQualityWorkspaceRoutes } from './survey-quality-workspace.js'
import { registerSurveyQualityWorkflowRoutes } from './survey-quality-workflow.js'
import { registerSurveyAdjustmentV070Routes } from './survey-v070-adjustment.js'
import { registerSurveyFieldCalcRoutes } from './survey-v070-field-calc.js'
import { registerMonitoringAdvancedRoutes } from './monitoring-v070-advanced.js'
import { registerKnowledgeRoutes } from './knowledge.js'
import { registerEngineeringReportHostRoutes } from './engineering-report-host.js'
import { registerEngineeringPluginRoutes } from './engineering-plugins.js'
import { registerEngineeringCadRoutes } from './engineering-cad.js'
import { registerLicensingAndVisionRoutes } from './licensing.js'
import { healthJsonResponse } from './health.js'
import {
  buildWorkspaceStatusResponse,
  searchWorkspaceReferences,
  searchWorkspaceReferencesForWorkspace
} from './workspace.js'
import {
  createThread,
  clearThreadGoal,
  clearThreadTodos,
  deleteThread,
  forkThread,
  getThreadGoal,
  getThreadTodos,
  getThread,
  listThreads,
  setThreadGoal,
  setThreadAgent,
  setThreadTodos,
  updateThread
} from './threads.js'
import {
  compactTurn,
  getTurn,
  interruptTurn,
  startTurn,
  steerTurn
} from './turns.js'
import { startReview } from './review.js'
import { buildEventStreamResponse } from './events.js'
import { buildTaskEventStreamResponse } from './task-events.js'
import { decideApproval } from './approvals.js'
import { resolveUserInput } from './user-inputs.js'
import { resumeSession } from './sessions.js'
import { usageJsonResponse } from './usage.js'
import { runtimeInfoJsonResponse, runtimeToolDiagnosticsJsonResponse } from './runtime-info.js'
import { listSkills } from './skills.js'
import {
  attachmentDiagnostics,
  getAttachmentContent,
  getAttachmentMetadata,
  importDocumentAttachment,
  ingestParsedAttachmentBatch,
  listAttachmentSections,
  readAttachmentSection,
  searchAttachmentSections,
  uploadAttachment
} from './attachments.js'
import {
  createMemory,
  deleteMemory,
  listMemories,
  memoryDiagnostics,
  updateMemory
} from './memory.js'
import { flowRoutes } from './flows.js'
import { isAuthorized, bearerToken } from '../auth.js'
import { ERRORS } from './runtime-error.js'
import type { ServerRuntime } from './server-runtime.js'
import { revokeTaskPublicQueryRecovery,getTaskPublicQueryRecovery,prepareTaskPublicQueryRecovery,taskBrowserBinding, appendTaskInput, cancelTask, getTask, getTaskArtifactProof, getTaskDiagnostics, getTaskEvents, getTaskInputs, getTaskPermissions, confirmTaskPermissions, revokeTaskPermissions, getTaskOperationReceipts, verifyTaskOperationReceipt, confirmBrowserOperationReceipt, getTaskInbox, getTaskSubscriptions, subscribeTaskSource, listTasks, pauseTask, extendTaskBudget, revalidateTaskArtifacts, resumeTask, retryTask } from './tasks.js'
import { externalProviderAmbiguity } from '../../services/external-task-capability.js'
import { classifyTaskInput } from '../../services/task-coordinator.js'
import { listShellSessions, terminateShellSession } from './shell-sessions.js'
import { startUiAction } from './ui-actions.js'
import * as engineeringRoutes from './engineering.js'
import * as engineeringAiRoutes from './engineering-ai.js'
import { registerTaskDeliveryRoutes } from './task-delivery.js'

/**
 * Build the full router used by the HTTP server. The router exposes:
 * - `GET /health` (unauthenticated)
 * - `GET /v1/runtime/info` (auth)
 * - `GET /v1/runtime/tools` (auth)
 * - `GET /v1/skills` (auth)
 * - `POST /v1/attachments` (auth)
 * - `GET /v1/attachments/diagnostics` (auth)
 * - `GET /v1/attachments/{id}` and `{id}/content` (auth)
 * - `GET/POST /v1/memory`, `PATCH/DELETE /v1/memory/{id}`, diagnostics (auth)
 * - `GET /v1/workspace/status` (auth)
 * - `GET/POST /v1/threads` (auth)
 * - `GET/PATCH/DELETE /v1/threads/{id}` (auth)
 * - `POST /v1/threads/{id}/fork` (auth)
 * - `POST /v1/threads/{id}/agent` (auth)
 * - `GET/POST/DELETE /v1/threads/{id}/goal` (auth)
 * - `GET/POST/DELETE /v1/threads/{id}/todos` (auth)
 * - `POST /v1/threads/{id}/turns` (auth)
 * - `POST /v1/threads/{id}/ui-actions` (auth)
 * - `POST /v1/threads/{id}/review` (auth)
 * - `GET /v1/threads/{id}/turns/{turnId}` (auth)
 * - `POST /v1/threads/{id}/turns/{turnId}/steer` (auth)
 * - `POST /v1/threads/{id}/turns/{turnId}/interrupt` (auth)
 * - `POST /v1/threads/{id}/compact` (auth)
 * - `GET /v1/threads/{id}/events` (auth)
 * - `POST /v1/approvals/{id}` (auth)
 * - `POST /v1/user-inputs/{id}` and `/v1/user-input/{id}` (auth)
 * - `POST /v1/sessions/{id}/resume-thread` (auth)
 * - `GET /v1/usage` (auth)
 */
export function buildRouter(runtime: ServerRuntime): Router {
  const router = new Router(request => {
    if (runtime.updateLifecycle?.isSuspended() && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)
      && !['/v1/runtime/update/prepare', '/v1/runtime/update/cancel'].includes(new URL(request.url).pathname)) {
      return ERRORS.unavailable('应用正在准备升级，已停止接收新的执行。')
    }
    return undefined
  })
  registerRuntimeUpdateRoutes(router, runtime, request => authorize(request, runtime))
  registerRuntimeMcpRoutes(router, runtime, request => authorize(request, runtime))
  router.add('POST', '/v1/capabilities/callable', request => authorize(request, runtime)
    ? listCallableCapabilities(runtime, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/threads/:id/delivery-observations', (request, ctx) => authorize(request, runtime)
    ? recordImDelivery(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  registerTaskDeliveryRoutes(router, runtime, request => authorize(request, runtime))
  registerSurveyContextMcpRoutes(router, {
    getHost: () => runtime.surveyContextMcp,
    runtimeToken: runtime.runtimeToken,
    secureLoopback: !runtime.insecure && typeof runtime.info === 'function'
      && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(runtime.info().host)
  })
  registerSurveyMonitoringRoutes(router, { getService: () => runtime.surveyService, authorize: request => authorize(request, runtime) })
  registerSurveyQualityWorkflowRoutes(router, { getService: () => runtime.surveyQualityWorkflowService, authorize: request => authorize(request, runtime) })
  registerSurveyStandardBasisRoutes(router, { authorize: request => authorize(request, runtime) })
  registerSurveyQualityAssessmentRoutes(router, { getService: () => runtime.surveyQualityAssessmentService, authorize: request => authorize(request, runtime) })
  registerSurveyCollaborationRoutes(router, { getService: () => runtime.surveyCollaborationService, getFlow: () => runtime.flowService, authorize: request => authorize(request, runtime) })
  registerSurveyQualityWorkspaceRoutes(router, {
    getService: () => runtime.surveyQualityWorkspaceService,
    authorize: (request) => authorize(request, runtime)
  })
  registerSurveyQualityScoringWorkspaceRoutes(router, {
    getService: () => runtime.surveyQualityScoringWorkspaceService,
    authorize: (request) => authorize(request, runtime)
  })
  registerSurveyAdvancedTrialsWorkspaceRoutes(router, {
    getService: () => runtime.surveyAdvancedTrialsWorkspaceService,
    authorize: (request) => authorize(request, runtime)
  })
  registerSurveySamplingWorkspaceRoutes(router, {
    getService: () => runtime.surveySamplingWorkspaceService,
    authorize: (request) => authorize(request, runtime)
  })
  registerSurveyAdjustmentV070Routes(router, runtime)
  registerSurveyFieldCalcRoutes(router, runtime)
  registerMonitoringAdvancedRoutes(router, runtime)
  router.add('GET', '/health', () => healthJsonResponse())
  router.add('GET', '/v1/runtime/info', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return runtimeInfoJsonResponse(runtime)
  })
  router.add('GET', '/v1/runtime/tools', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return runtimeToolDiagnosticsJsonResponse(runtime)
  })
  router.add('POST', '/v1/connectors/dingtalk/configure', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.configureDingTalk) return ERRORS.unavailable('managed DingTalk connector configuration is unavailable')
    try { return jsonResponse(await runtime.configureDingTalk(await request.json())) }
    catch (error) { return jsonResponse({ code: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'connector_configuration_invalid', message: '钉钉应用配置未保存，请检查输入和本机安全存储。' }, 400) }
  })
  router.add('POST', '/v1/connectors/dingtalk/oauth/start', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.beginDingTalkOAuth) return ERRORS.unavailable('managed DingTalk OAuth is unavailable')
    if (request.body) return ERRORS.validation('DingTalk OAuth start does not accept a request body')
    try { return jsonResponse(await runtime.beginDingTalkOAuth()) }
    catch (error) { return jsonResponse({ code: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'connector_oauth_failed', message: '无法开始钉钉授权，请检查应用配置和加密凭据。' }, 409) }
  })
  router.add('POST', '/v1/connectors/dingtalk/oauth/complete', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.completeDingTalkOAuth) return ERRORS.unavailable('managed DingTalk OAuth completion is unavailable')
    try {
      const body = await request.json() as { callbackUrl?: unknown }
      if (typeof body?.callbackUrl !== 'string') return ERRORS.validation('callbackUrl is required')
      return jsonResponse(await runtime.completeDingTalkOAuth(body.callbackUrl))
    } catch (error) { return jsonResponse({ code: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'connector_oauth_failed', message: '钉钉授权结果未能验证，请重新开始授权。' }, 409) }
  })
  router.add('POST', '/v1/connectors/dingtalk/workflow/authorize', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.authorizeDingTalkWorkflow) return ERRORS.unavailable('managed DingTalk workflow authorization is unavailable')
    try { return jsonResponse(await runtime.authorizeDingTalkWorkflow(await request.json())) }
    catch (error) { return jsonResponse({ code: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'connector_authorization_failed', message: '企业审批应用授权未完成，请确认管理员授权信息和权限范围。' }, 409) }
  })
  router.add('POST', '/v1/connectors/dingtalk/refresh', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.refreshDingTalk) return ERRORS.unavailable('managed DingTalk connector refresh is unavailable')
    if (request.headers.get('content-length') && Number(request.headers.get('content-length')) !== 0) {
      return ERRORS.validation('DingTalk refresh does not accept a request body')
    }
    if (request.body) return ERRORS.validation('DingTalk refresh does not accept a request body')
    try { return jsonResponse(await runtime.refreshDingTalk()) }
    catch { return jsonResponse({ code: 'connector_refresh_failed', message: '无法读取或验证钉钉连接器配置，请检查本机配置和加密凭据后重试。' }, 409) }
  })
  router.add('POST','/v1/connectors/dws/refresh',async(request)=>{
    if(!authorize(request,runtime))return ERRORS.unauthorized()
    if(!runtime.refreshDws)return ERRORS.unavailable('managed DingTalk CLI refresh is unavailable')
    if(request.body||Number(request.headers.get('content-length')||0)!==0)return ERRORS.validation('DingTalk CLI refresh does not accept a request body')
    try{return jsonResponse(await runtime.refreshDws())}catch{return jsonResponse({code:'connector_refresh_failed',message:'无法读取钉钉连接状态，请重新诊断后继续。'},409)}
  })
  for (const [path, refresh] of [
    ['/v1/connectors/browser-skill/refresh', runtime.refreshBrowserSkill],
    ['/v1/connectors/cua-driver/refresh', runtime.refreshCuaDriver],
    ['/v1/runtime/skills/refresh', runtime.refreshSkills]
  ] as const) {
    router.add('POST', path, async request => {
      if (!authorize(request, runtime)) return ERRORS.unauthorized()
      if (!refresh) return ERRORS.unavailable('Runtime refresh is unavailable')
      if (request.body || Number(request.headers.get('content-length') || 0) !== 0) return ERRORS.validation('Refresh does not accept a request body')
      try { return jsonResponse({ ok: true, state: await refresh() }) }
      catch { return jsonResponse({ code: 'runtime_refresh_failed', message: '配置已保存，Runtime 刷新失败。请重试检查。' }, 409) }
    })
  }
  router.add('GET', '/v1/connectors/cua-driver/activity', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return jsonResponse({ activity: runtime.cuaDriverActivity?.() ?? null })
  })
  router.add('POST', '/v1/connectors/cua-driver/emergency-stop', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.emergencyStopCuaDriver) return ERRORS.unavailable('CUA Driver emergency stop is unavailable')
    let threadId: string | undefined
    if (request.body) {
      try {
        const parsed = await request.json() as { threadId?: unknown }
        if (typeof parsed?.threadId === 'string' && parsed.threadId.trim()) threadId = parsed.threadId.trim()
      } catch { /* ignore empty/non-json */ }
    }
    const result = await runtime.emergencyStopCuaDriver(threadId)
    if (result.clearedTurnId) {
      runtime.turnService.abortTurn(result.clearedTurnId, 'cua_emergency_stop')
    } else if (threadId) {
      const thread = await runtime.threadService.get(threadId)
      const running = thread?.turns.find((turn) => turn.status === 'running')
      if (running) runtime.turnService.abortTurn(running.id, 'cua_emergency_stop')
    }
    return jsonResponse({ ok: true, ...result })
  })
  router.add('POST', '/v1/connectors/lark/refresh', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.refreshLark) return ERRORS.unavailable('managed Lark connector refresh is unavailable')
    if (request.headers.get('content-length') && Number(request.headers.get('content-length')) !== 0) {
      return ERRORS.validation('Lark refresh does not accept a request body')
    }
    if (request.body) return ERRORS.validation('Lark refresh does not accept a request body')
    try { return jsonResponse(await runtime.refreshLark()) }
    catch { return jsonResponse({ code: 'connector_refresh_failed', message: '无法读取飞书连接器配置，请检查本机配置后重试。' }, 409) }
  })
  router.add('GET', '/v1/engineering/projects', async (request) => authorize(request, runtime) ? engineeringRoutes.listProjects(runtime.engineeringService) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/projects', async (request) => authorize(request, runtime) ? engineeringRoutes.createProject(runtime.engineeringService, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/projects/:id/overview', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.getProjectOverview(runtime.engineeringService, ctx.params.id) : ERRORS.unauthorized())
  router.add('PATCH', '/v1/engineering/projects/:id', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.updateProject(runtime.engineeringService, ctx.params.id, request, runtime.threadService) : ERRORS.unauthorized())
  router.add('DELETE', '/v1/engineering/projects/:id', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.deleteProject(runtime.engineeringService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/datasets/import', async (request) => authorize(request, runtime) ? engineeringRoutes.importDataset(runtime.engineeringService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/datasets/merge', async (request) => authorize(request, runtime) ? engineeringRoutes.mergeDatasets(runtime.engineeringService, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/datasets/:id/series', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.getDatasetSeries(runtime.engineeringService, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/datasets/:id/remap', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.remapDataset(runtime.engineeringService, request, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/datasets/:id/validate', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.validateDataset(runtime.engineeringService, request, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/datasets/:id/findings/:findingId/accept', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.acceptWarningFinding(runtime.engineeringService, request, ctx.params.id, ctx.params.findingId) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/analyses', async (request) => authorize(request, runtime) ? engineeringRoutes.createAnalysis(runtime.engineeringService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/charts', async (request) => authorize(request, runtime) ? engineeringRoutes.createChart(runtime.engineeringService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/reports/preview', async (request) => authorize(request, runtime) ? engineeringRoutes.previewReport(runtime.engineeringService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/projects/:id/manifests/:manifestId/verify', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.verifyDeliverable(runtime.engineeringService, ctx.params.id, ctx.params.manifestId) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/projects/:id/manifests/:manifestId/monitoring-replay', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.replayMonitoringDeliverable(runtime.engineeringService, request, ctx.params.id, ctx.params.manifestId) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/projects/:id/hsr-special-analysis', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.listHsrSpecialAnalysisRuns(runtime.engineeringService, request, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/projects/:id/hsr-special-analysis', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.runHsrSpecialAnalysis(runtime.engineeringService, request, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/deliverables/finalize', async (request) => authorize(request, runtime) ? engineeringRoutes.finalizeDeliverable(runtime.engineeringService, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/runs/:id', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.getRun(runtime.engineeringService, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/runs/:id/cancel', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.cancelRun(runtime.engineeringService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/runs/:id/resume', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.resumeRun(runtime.engineeringService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/ai/context/:projectId', async (request, ctx) => authorize(request, runtime) ? engineeringAiRoutes.context(runtime, ctx.params.projectId) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/ai/evidence/:projectId', async (request, ctx) => authorize(request, runtime) ? engineeringAiRoutes.evidence(runtime, ctx.params.projectId) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/ai/watch-drafts', async (request) => authorize(request, runtime) ? engineeringAiRoutes.createWatchDraft(runtime, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/ai/plans', async (request) => authorize(request, runtime) ? engineeringAiRoutes.createPlan(runtime, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/ai/plans', async (request) => authorize(request, runtime) ? engineeringAiRoutes.latestPlan(runtime, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/ai/project-suggestions', async (request) => authorize(request, runtime) ? engineeringAiRoutes.projectSuggestions(runtime, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/ai/project-suggestions/:id/decision', async (request, ctx) => authorize(request, runtime) ? engineeringAiRoutes.decideProjectChange(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/ai/plans/:id', async (request, ctx) => authorize(request, runtime) ? engineeringAiRoutes.getPlan(runtime, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/ai/plans/:id/validate', async (request, ctx) => authorize(request, runtime) ? engineeringAiRoutes.validatePlan(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/ai/plans/:id/approve', async (request, ctx) => authorize(request, runtime) ? engineeringAiRoutes.approvePlan(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/ai/plans/:id/start', async (request, ctx) => authorize(request, runtime) ? engineeringAiRoutes.startPlan(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/ai/plans/:id/cancel', async (request, ctx) => authorize(request, runtime) ? engineeringAiRoutes.cancelPlan(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/ai/plans/:id/resume', async (request, ctx) => authorize(request, runtime) ? engineeringAiRoutes.resumePlan(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/capabilities', async (request) => authorize(request, runtime) ? engineeringRoutes.engineeringCapabilities(runtime.surveyService) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/skills/catalog', async (request) => authorize(request, runtime) ? engineeringRoutes.skillsCatalog() : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/survey/source-groups/cosa/inspect', async (request) => authorize(request, runtime) ? engineeringRoutes.inspectCosaSurveyFileGroups(request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/survey/networks/import', async (request) => authorize(request, runtime) ? engineeringRoutes.importSurveyNetwork(runtime.surveyService, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/survey/networks', async (request) => authorize(request, runtime) ? engineeringRoutes.listSurveyNetworks(runtime.surveyService, new URL(request.url).searchParams.get('projectId') ?? undefined) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/survey/networks/:id/validate', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.validateSurveyNetwork(runtime.surveyService, request, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/survey/networks/:id/redeclare', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.redeclareSurveyNetwork(runtime.surveyService, request, ctx.params.id) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/survey/projects/:projectId/package', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.getSurveyControlPackage(runtime.surveyService, ctx.params.projectId) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/survey/projects/:projectId/package/import', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.importSurveyControlPackage(runtime.surveyService, request, ctx.params.projectId) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/survey/projects/:projectId/package/configure', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.configureSurveyControlPackage(runtime.surveyService, request, ctx.params.projectId) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/survey/projects/:projectId/package/archive', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.exportSurveyControlPackageArchive(runtime.surveyService, request, ctx.params.projectId) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/survey/networks/:id/corrections/replay', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.replaySurveyDerivedCorrections(runtime.surveyService, ctx.params.id, new URL(request.url).searchParams.get('head') ?? undefined) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/survey/networks/:id/corrections', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.getSurveyDerivedCorrections(runtime.surveyService, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/adjustments', async (request) => authorize(request, runtime) ? engineeringRoutes.createAdjustment(runtime.surveyService, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/adjustments', async (request) => authorize(request, runtime) ? engineeringRoutes.listAdjustments(runtime.surveyService, new URL(request.url).searchParams.get('projectId') ?? undefined) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/adjustments/:id', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.getAdjustment(runtime.surveyService, ctx.params.id) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/adjustments/:id/professional-review', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.getSurveyProfessionalReview(runtime.surveyService, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/survey/tabular/probe', async (request) => authorize(request, runtime) ? engineeringRoutes.probeSurveyTabular(runtime.surveyService, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/projects/:projectId/adjustments/:id/statistical-diagnostics', async (request, ctx) => authorize(request, runtime) ? getStatisticalDiagnostics(runtime.surveyService, ctx.params.projectId, ctx.params.id, new URL(request.url).searchParams.get('download') === '1') : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/projects/:projectId/networks/:networkId/free-leveling-trials', async (request, ctx) => authorize(request, runtime) ? freeLevelingRoutes.createFreeLevelingTrial(runtime.surveyService, request, ctx.params.projectId, ctx.params.networkId) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/projects/:projectId/networks/:networkId/free-leveling-trials', async (request, ctx) => authorize(request, runtime) ? freeLevelingRoutes.listFreeLevelingTrials(runtime.surveyService, request, ctx.params.projectId, ctx.params.networkId) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/projects/:projectId/networks/:networkId/free-leveling-trials/:trialId', async (request, ctx) => authorize(request, runtime) ? freeLevelingRoutes.getFreeLevelingTrial(runtime.surveyService, request, ctx.params.projectId, ctx.params.networkId, ctx.params.trialId) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/adjustments/:id/cancel', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.cancelAdjustment(runtime.surveyService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/adjustments/:id/resume', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.resumeAdjustment(runtime.surveyService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/adjustments/:id/preview', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.previewAdjustment(runtime.surveyService, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/engineering/deformations', async (request) => authorize(request, runtime) ? engineeringRoutes.compareDeformation(runtime.surveyService, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/deformations', async (request) => authorize(request, runtime) ? engineeringRoutes.listDeformations(runtime.surveyService, new URL(request.url).searchParams.get('projectId') ?? undefined) : ERRORS.unauthorized())
  router.add('GET', '/v1/engineering/deformations/:id', async (request, ctx) => authorize(request, runtime) ? engineeringRoutes.getDeformation(runtime.surveyService, ctx.params.id) : ERRORS.unauthorized())
  router.add('GET', '/v1/skills', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return listSkills(runtime, request)
  })
  router.add('POST', '/v1/attachments', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return uploadAttachment(runtime.attachmentStore, request)
  })
  router.add('POST', '/v1/attachments/documents', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return importDocumentAttachment(runtime.attachmentStore, request)
  })
  router.add('GET', '/v1/attachments/diagnostics', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return attachmentDiagnostics(runtime.attachmentStore)
  })
  router.add('GET', '/v1/attachments/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return getAttachmentMetadata(runtime.attachmentStore, ctx.params.id, request)
  })
  router.add('GET', '/v1/attachments/:id/content', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return getAttachmentContent(runtime.attachmentStore, ctx.params.id, request)
  })
  router.add('GET', '/v1/attachments/:id/sections', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return listAttachmentSections(runtime.attachmentStore, ctx.params.id, request)
  })
  router.add('GET', '/v1/attachments/:id/sections/search', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return searchAttachmentSections(runtime.attachmentStore, ctx.params.id, request)
  })
  router.add('GET', '/v1/attachments/:id/sections/:sectionId', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return readAttachmentSection(runtime.attachmentStore, ctx.params.id, ctx.params.sectionId, request)
  })
  router.add('POST', '/v1/attachments/:id/parsed', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return ingestParsedAttachmentBatch(runtime.attachmentStore, ctx.params.id, request)
  })
  router.add('POST', '/v1/flow-webhooks/:id', async (request, ctx) => flowRoutes.webhook(runtime.flowService, ctx.params.id, request))
  router.add('GET', '/v1/flows', async (request) => authorize(request, runtime) ? flowRoutes.list(runtime.flowService) : ERRORS.unauthorized())
  router.add('POST', '/v1/flows', async (request) => authorize(request, runtime) ? flowRoutes.create(runtime.flowService, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/flows/:id', async (request, ctx) => authorize(request, runtime) ? flowRoutes.get(runtime.flowService, ctx.params.id) : ERRORS.unauthorized())
  router.add('DELETE', '/v1/flows/:id', async (request, ctx) => authorize(request, runtime) ? flowRoutes.archive(runtime.flowService, ctx.params.id) : ERRORS.unauthorized())
  router.add('GET', '/v1/flows/:id/versions', async (request, ctx) => authorize(request, runtime) ? flowRoutes.versions(runtime.flowService, ctx.params.id) : ERRORS.unauthorized())
  router.add('PUT', '/v1/flows/:id', async (request) => authorize(request, runtime) ? flowRoutes.update(runtime.flowService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/flows/validate', async (request) => authorize(request, runtime) ? flowRoutes.validate(runtime.flowService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/flows/publish', async (request) => authorize(request, runtime) ? flowRoutes.publish(runtime.flowService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/flows/run', async (request) => authorize(request, runtime) ? flowRoutes.run(runtime.flowService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/flows/test-node', async (request) => authorize(request, runtime) ? flowRoutes.testNode(runtime.flowService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/flows/migrations/schedules', async (request) => authorize(request, runtime) ? flowRoutes.migrateSchedules(runtime.flowService, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/flows/migrations/schedules/rollback', async (request) => authorize(request, runtime) ? flowRoutes.rollbackScheduleMigration(runtime.flowService) : ERRORS.unauthorized())
  router.add('GET', '/v1/legacy-schedules', async (request) => authorize(request, runtime) ? flowRoutes.listLegacySchedules(runtime.flowService) : ERRORS.unauthorized())
  router.add('GET', '/v1/task-schedules', async (request) => authorize(request, runtime) ? flowRoutes.listTaskSchedules(runtime.taskScheduleService) : ERRORS.unauthorized())
  router.add('PATCH', '/v1/task-schedules/:id', async (request, ctx) => authorize(request, runtime) ? flowRoutes.toggleTaskSchedule(runtime.taskScheduleService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('DELETE', '/v1/task-schedules/:id', async (request, ctx) => authorize(request, runtime) ? flowRoutes.deleteTaskSchedule(runtime.taskScheduleService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/task-schedules/:id/run', async (request, ctx) => authorize(request, runtime) ? flowRoutes.runTaskScheduleNow(runtime.taskScheduleService, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/legacy-schedules', async (request) => authorize(request, runtime) ? flowRoutes.createLegacySchedule(runtime.flowService, request) : ERRORS.unauthorized())
  router.add('PUT', '/v1/legacy-schedules/:id', async (request, ctx) => authorize(request, runtime) ? flowRoutes.updateLegacySchedule(runtime.flowService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/legacy-schedules/:id/run', async (request, ctx) => authorize(request, runtime) ? flowRoutes.runLegacySchedule(runtime.flowService, ctx.params.id) : ERRORS.unauthorized())
  router.add('DELETE', '/v1/legacy-schedules/:id', async (request, ctx) => authorize(request, runtime) ? flowRoutes.archiveLegacySchedule(runtime.flowService, ctx.params.id) : ERRORS.unauthorized())
  router.add('GET', '/v1/flows/:id/history', async (request, ctx) => authorize(request, runtime) ? flowRoutes.history(runtime.flowService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/flow-runs/:id', async (request, ctx) => authorize(request, runtime) ? flowRoutes.runDetails(runtime.flowService, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/flow-runs/:id/cancel', async (request, ctx) => authorize(request, runtime) ? flowRoutes.action(runtime.flowService, ctx.params.id, 'cancel', request) : ERRORS.unauthorized())
  router.add('POST', '/v1/flow-runs/:id/resume', async (request, ctx) => authorize(request, runtime) ? flowRoutes.action(runtime.flowService, ctx.params.id, 'resume', request) : ERRORS.unauthorized())
  router.add('POST', '/v1/flow-runs/:id/retry', async (request, ctx) => authorize(request, runtime) ? flowRoutes.action(runtime.flowService, ctx.params.id, 'retry', request) : ERRORS.unauthorized())
  router.add('POST', '/v1/flow-runs/decision', async (request) => authorize(request, runtime) ? flowRoutes.decide(runtime.flowService, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/flows/:id/export', async (request, ctx) => authorize(request, runtime) ? flowRoutes.export(runtime.flowService, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/flows/:id/webhooks', async (request, ctx) => authorize(request, runtime) ? flowRoutes.provisionWebhook(runtime.flowService, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/memory', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return listMemories(runtime.memoryStore, request)
  })
  router.add('POST', '/v1/memory', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return createMemory(runtime.memoryStore, request)
  })
  router.add('GET', '/v1/memory/diagnostics', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return memoryDiagnostics(runtime.memoryStore)
  })
  router.add('PATCH', '/v1/memory/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return updateMemory(runtime.memoryStore, ctx.params.id, request)
  })
  router.add('DELETE', '/v1/memory/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return deleteMemory(runtime.memoryStore, ctx.params.id)
  })
  router.add('GET', '/v1/workspace/status', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const url = new URL(request.url)
    const path = url.searchParams.get('path')
    return buildWorkspaceStatusResponse({ inspector: runtime.workspaceInspector, path })
  })
  router.add('POST', '/v1/workspace/references/search', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return searchWorkspaceReferencesForWorkspace({
      service: runtime.workspaceReferenceService,
      request
    })
  })
  router.add('POST', '/v1/threads/:id/workspace/references/search', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return searchWorkspaceReferences({
      service: runtime.workspaceReferenceService,
      threads: runtime.threadService,
      threadId: ctx.params.id,
      request
    })
  })
  router.add('GET', '/v1/threads', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return listThreads(runtime.threadService, request)
  })
  router.add('GET', '/v1/tasks', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return listTasks(runtime, request)
  })
  router.add('GET', '/v1/inbox', async request => authorize(request, runtime) ? getTaskInbox(runtime, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/tasks/:id/events', async (request, ctx) => authorize(request, runtime) ? getTaskEvents(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/tasks/:id/receipts', async (request, ctx) => authorize(request, runtime) ? getTaskOperationReceipts(runtime, ctx.params.id) : ERRORS.unauthorized())
  router.add('GET', '/v1/tasks/:id/artifacts/:artifact/proof', async (request, ctx) => authorize(request, runtime) ? getTaskArtifactProof(runtime, ctx.params.id, ctx.params.artifact) : ERRORS.unauthorized())
  for (const method of ['GET', 'POST']) router.add(method, '/v1/tasks/:id/browser-binding', async (request, ctx) => authorize(request, runtime) ? taskBrowserBinding(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/tasks/:id/public-query-recovery', async(request,ctx)=>authorize(request,runtime)?getTaskPublicQueryRecovery(runtime,ctx.params.id):ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/prepare-public-query-recovery', async(request,ctx)=>authorize(request,runtime)?prepareTaskPublicQueryRecovery(runtime,ctx.params.id,request):ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/revoke-public-query-recovery', async(request,ctx)=>authorize(request,runtime)?revokeTaskPublicQueryRecovery(runtime,ctx.params.id,request):ERRORS.unauthorized())
  router.add('GET', '/v1/tasks/:id/permissions', async (request, ctx) => authorize(request, runtime) ? getTaskPermissions(runtime, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/permissions', async (request, ctx) => authorize(request, runtime) ? confirmTaskPermissions(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('DELETE', '/v1/tasks/:id/permissions', async (request, ctx) => authorize(request, runtime) ? revokeTaskPermissions(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/receipts/:receipt/verify', async (request, ctx) => authorize(request, runtime) ? verifyTaskOperationReceipt(runtime, ctx.params.id, ctx.params.receipt, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/receipts/:receipt/browser-confirm', async (request, ctx) => authorize(request, runtime) ? confirmBrowserOperationReceipt(runtime, ctx.params.id, ctx.params.receipt, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/tasks/:id/stream', (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.taskRepository?.get(ctx.params.id)) return ERRORS.notFound('task not found')
    return buildTaskEventStreamResponse({ request, taskId: ctx.params.id, repository: runtime.taskRepository })
  })
  router.add('GET', '/v1/tasks/:id/inputs', async (request, ctx) => authorize(request, runtime) ? getTaskInputs(runtime, ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/inputs', async (request, ctx) => authorize(request, runtime) ? appendTaskInput(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/tasks/:id/subscriptions', async (request, ctx) => authorize(request, runtime) ? getTaskSubscriptions(runtime,ctx.params.id) : ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/subscriptions', async (request, ctx) => authorize(request, runtime) ? subscribeTaskSource(runtime,ctx.params.id,request) : ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/budget', async (request, ctx) => authorize(request, runtime) ? extendTaskBudget(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/revalidate-artifacts', async (request, ctx) => authorize(request, runtime) ? revalidateTaskArtifacts(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('POST', '/v1/tasks/:id/pause', async (request, ctx) => authorize(request, runtime) ? pauseTask(runtime, ctx.params.id, request) : ERRORS.unauthorized())
  router.add('GET', '/v1/tasks/stream', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return runtime.taskViewService ? taskFeedResponse(runtime.taskViewService, request) : ERRORS.unavailable('task feed unavailable')
  })
  router.add('GET', '/v1/tasks/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return getTask(runtime, ctx.params.id)
  })
  router.add('GET', '/v1/tasks/:id/diagnostics', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return getTaskDiagnostics(runtime, ctx.params.id)
  })
  router.add('POST', '/v1/tasks/:id/resume', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return resumeTask(runtime, ctx.params.id, request)
  })
  router.add('POST', '/v1/tasks/:id/retry', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return retryTask(runtime, ctx.params.id, request)
  })
  router.add('POST', '/v1/tasks/:id/cancel', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return cancelTask(runtime, ctx.params.id, request)
  })
  router.add('GET', '/v1/shell-sessions', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return listShellSessions(runtime, request)
  })
  router.add('POST', '/v1/shell-sessions/:id/terminate', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return terminateShellSession(runtime, ctx.params.id, request)
  })
  router.add('POST', '/v1/threads', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return createThread(runtime.threadService, request)
  })
  router.add('GET', '/v1/threads/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return getThread(runtime.threadService, ctx.params.id, runtime.sessionStore, runtime.taskController)
  })
  router.add('PATCH', '/v1/threads/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return updateThread(runtime.threadService, ctx.params.id, request)
  })
  router.add('DELETE', '/v1/threads/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return deleteThread(runtime.threadService, ctx.params.id)
  })
  router.add('POST', '/v1/threads/:id/fork', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return forkThread(runtime.threadService, ctx.params.id, request)
  })
  router.add('POST', '/v1/threads/:id/agent', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return setThreadAgent(runtime.threadService, ctx.params.id, request)
  })
  router.add('GET', '/v1/threads/:id/goal', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return getThreadGoal(runtime.threadService, ctx.params.id)
  })
  router.add('POST', '/v1/threads/:id/goal', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return setThreadGoal(runtime.threadService, ctx.params.id, request)
  })
  router.add('DELETE', '/v1/threads/:id/goal', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return clearThreadGoal(runtime.threadService, ctx.params.id)
  })
  router.add('GET', '/v1/threads/:id/todos', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return getThreadTodos(runtime.threadService, ctx.params.id)
  })
  router.add('POST', '/v1/threads/:id/todos', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return setThreadTodos(runtime.threadService, ctx.params.id, request)
  })
  router.add('DELETE', '/v1/threads/:id/todos', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return clearThreadTodos(runtime.threadService, ctx.params.id)
  })
  router.add('POST', '/v1/task-commands', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return taskCommand(runtime, request)
  })
  router.add('POST', '/v1/threads/:id/turns', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await request.clone().json().catch(() => undefined)
    const parsed = StartTurnRequest.safeParse(body)
    if (parsed.success) {
      const prompt = parsed.data.displayText ?? parsed.data.prompt
      const statusQuery = classifyTaskInput(prompt, false) === 'status'
      const capability = statusQuery ? null : await runtime.preflightExternalTask?.(prompt)
      const byThread = runtime.taskRepository?.findActiveByThread(ctx.params.id)
      const activeTask = runtime.taskRepository?.findActiveByOrigin(ctx.params.id)
        ?? (byThread && byThread.visibility !== 'chat' && byThread.visibility !== 'internal' ? byThread : null)
      const recoverableContinuation = !activeTask && classifyTaskInput(prompt, false) === 'resume'
        ? runtime.taskRepository?.findLatestRecoverableByOrigin(ctx.params.id)
        : null
      const explicitTaskCommand = parsed.data.taskIntent === 'new' || parsed.data.taskIntent === 'supplement'
      if (statusQuery || capability || activeTask || recoverableContinuation || explicitTaskCommand || externalProviderAmbiguity(prompt)) {
        if (!runtime.taskCoordinator) return ERRORS.unavailable('task coordinator is unavailable for external work')
        const result = await runtime.taskCoordinator.command({
          threadId: ctx.params.id,
          intent: statusQuery ? 'status' : parsed.data.taskIntent === 'new' || parsed.data.taskIntent === 'supplement' ? parsed.data.taskIntent : 'auto',
          idempotencyKey: parsed.data.idempotencyKey ?? randomUUID(),
          request: parsed.data
        }).catch((error: unknown) => {
          const code = (error as { code?: unknown })?.code
          if (code === 'skill_unavailable' || code === 'capability_reference_unavailable' || code === 'external_effect_retry_blocked') {
            return { kind: 'selection_unavailable' as const, code, message: (error as Error).message }
          }
          throw error
        })
        if (result.kind === 'selection_unavailable') return jsonResponse({ code: result.code, message: result.message }, 409)
        if (result.kind === 'task_started' || result.kind === 'chat_started') return jsonResponse(result.turn, 202)
        if (result.kind === 'capability_required') return jsonResponse({
          code: 'capability_required', message: result.message, taskId: result.task?.id,
          attentionId: result.attentionId, capability: result.capability
        }, 409)
        const message = result.kind === 'snapshot'
          ? result.task ? `${result.task.goal}\n${result.task.waitingReason ?? result.task.stalledReason ?? result.task.status}` : '当前没有进行中的任务。'
          : result.kind === 'input_queued' ? result.task.status === 'paused' ? '补充已保存，将在你继续任务后送达。' : '补充已保存，将送达当前任务。'
            : result.kind === 'task_updated' ? result.action === 'pause' ? '任务已暂停。' : '任务已取消。'
              : 'message' in result ? result.message : '已接收任务。'
        return jsonResponse({ kind: result.kind, message, taskId: result.task?.id, attentionId: result.kind === 'attention_required' ? result.attentionId : undefined }, result.kind === 'snapshot' ? 200 : 202)
      }
    }
    return startTurn(runtime.turnService, ctx.params.id, request, ({ threadId, turnId }) => {
      runtime.runTurn(threadId, turnId)
    })
  })
  router.add('POST', '/v1/threads/:id/ui-actions', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.uiActionService) return ERRORS.unavailable('UI actions are not available')
    return startUiAction(runtime.uiActionService, ctx.params.id, request, ({ threadId, turnId }) => {
      runtime.runTurn(threadId, turnId)
    })
  })
  router.add('POST', '/v1/threads/:id/review', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    if (!runtime.reviewService || !runtime.runReview) {
      return ERRORS.unavailable('review is not available')
    }
    return startReview(
      runtime.turnService,
      ctx.params.id,
      request,
      ({ threadId, turnId, reviewItemId }, target, model) => {
        runtime.runReview?.({ threadId, turnId, reviewItemId, target, model })
      }
    )
  })
  router.add('GET', '/v1/threads/:id/turns/:turnId', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return getTurn(runtime.turnService, ctx.params.id, ctx.params.turnId)
  })
  router.add('POST', '/v1/threads/:id/turns/:turnId/steer', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return steerTurn(runtime.turnService, ctx.params.id, ctx.params.turnId, request)
  })
  router.add('POST', '/v1/threads/:id/turns/:turnId/interrupt', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return interruptTurn(runtime.turnService, ctx.params.id, ctx.params.turnId, request)
  })
  router.add('POST', '/v1/threads/:id/compact', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return compactTurn(runtime.turnService, ctx.params.id, request)
  })
  router.add('GET', '/v1/threads/:id/events', (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return buildEventStreamResponse({
      request,
      threadId: ctx.params.id,
      eventBus: runtime.eventBus,
      sessionStore: runtime.sessionStore
    })
  })
  router.add('POST', '/v1/approvals/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return decideApproval({
      approvalId: ctx.params.id,
      request,
      gate: runtime.approvalGate,
      events: runtime.events,
      continueDetachedApproval: approval => runtime.taskControlService?.continueDetachedApproval(approval) ?? Promise.resolve()
    })
  })
  router.add('GET', '/v1/threads/:id/session-approvals', (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return jsonResponse({
      threadId: ctx.params.id,
      allowAll: runtime.approvalGate.isSessionAllowAll?.(ctx.params.id) ?? false
    })
  })
  router.add('POST', '/v1/threads/:id/session-approvals', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    const body = await readJsonBody(request)
    if (!body.ok) return body.response
    const raw = body.value && typeof body.value === 'object' ? body.value as Record<string, unknown> : {}
    if (typeof raw.allowAll !== 'boolean') {
      return ERRORS.validation('allowAll boolean is required')
    }
    const detachedIds = new Set(
      runtime.approvalGate.pending()
        .filter((item) => runtime.approvalGate.hasLiveResolver?.(item.id) === false)
        .map((item) => item.id)
    )
    const resolved = runtime.approvalGate.setSessionAllowAll?.(ctx.params.id, raw.allowAll) ?? []
    for (const approval of resolved) {
      await runtime.events.record({
        kind: 'approval_resolved',
        threadId: approval.threadId,
        turnId: approval.turnId,
        itemId: undefined,
        approvalId: approval.id,
        requestHash: approval.requestHash,
        toolName: approval.toolName,
        status: 'allowed',
        summary: approval.summary
      })
      if (detachedIds.has(approval.id)) {
        await runtime.taskControlService?.continueDetachedApproval(approval)
      }
    }
    return jsonResponse({
      threadId: ctx.params.id,
      allowAll: runtime.approvalGate.isSessionAllowAll?.(ctx.params.id) ?? raw.allowAll,
      resolvedApprovalIds: resolved.map((approval) => approval.id)
    })
  })
  router.add('POST', '/v1/user-inputs/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return resolveUserInput({
      inputId: ctx.params.id,
      request,
      gate: runtime.userInputGate,
      events: runtime.events,
      submitTaskUserInputAnswer: (inputId, answers) => runtime.taskCoordinator?.submitTaskUserInputAnswer(inputId, answers) ?? Promise.resolve('not_applicable')
    })
  })
  router.add('POST', '/v1/user-input/:id', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return resolveUserInput({
      inputId: ctx.params.id,
      request,
      gate: runtime.userInputGate,
      events: runtime.events,
      submitTaskUserInputAnswer: (inputId, answers) => runtime.taskCoordinator?.submitTaskUserInputAnswer(inputId, answers) ?? Promise.resolve('not_applicable')
    })
  })
  router.add('POST', '/v1/sessions/:id/resume-thread', async (request, ctx) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return resumeSession(runtime.threadService, ctx.params.id, request)
  })
  router.add('GET', '/v1/usage', async (request) => {
    if (!authorize(request, runtime)) return ERRORS.unauthorized()
    return usageJsonResponse(request, runtime)
  })
  registerKnowledgeRoutes(router, runtime)
  registerEngineeringReportHostRoutes(router, runtime)
  registerEngineeringPluginRoutes(router, runtime)
  registerEngineeringCadRoutes(router, runtime)
  registerLicensingAndVisionRoutes(router, runtime)
  return router
}

function authorize(request: Request, runtime: ServerRuntime): boolean {
  return isAuthorized(request.headers, runtime.runtimeToken, runtime.insecure)
}

void bearerToken
