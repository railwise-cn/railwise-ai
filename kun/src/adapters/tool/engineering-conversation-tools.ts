import { EngineeringEvidenceSelectionV1, EngineeringPlanParametersV1, EngineeringPlanParameterBindingV1, EngineeringProjectSuggestionRequestV1 } from '../../contracts/engineering-ai.js'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import type { ThreadStore } from '../../ports/thread-store.js'
import type { EngineeringAiOrchestrator } from '../../engineering/engineering-ai-orchestrator.js'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import { engineeringPlanToolRisks } from '../../engineering/engineering-plan-tools.js'
import { SurveyEvidenceReferenceV1 } from '../../contracts/survey-evidence-reference.js'
import {
  SurveyBridgeTrigTransferRequestV1,
  SurveyDualProjectionZoneRequestV1,
  SurveyHeightGradePresetSchema,
  SurveyPlaneGradePresetSchema,
  SurveyReportProfileRequestV1,
  SurveyStationMeteoRequestV1
} from '../../contracts/survey.js'
import type { SurveyEvidenceReader } from '../../engineering/survey-evidence-reader.js'
import type { SurveyService } from '../../engineering/survey-service.js'
import type { EngineeringService } from '../../engineering/engineering-service.js'
import {
  applyHeightPlane,
  applyHelmert7,
  applySimilarity2d,
  fitHeightPlane,
  fitHelmert7,
  fitSimilarity2d,
  gaussKrugerForward,
  gaussKrugerInverse,
  resolveEllipsoid
} from '../../engineering/survey-coordinate-transform.js'
import { FieldMappingV1 } from '../../contracts/engineering.js'
import { planToolParameterSchema } from '../../engineering/engineering-plan-execution.js'

const operationRisks = engineeringPlanToolRisks
const operationNames = Object.keys(operationRisks) as [keyof typeof operationRisks, ...Array<keyof typeof operationRisks>]
const selectionSchema = EngineeringEvidenceSelectionV1
const draftSchema = z.object({
  goal: z.string().trim().min(1).max(4_000),
  steps: z.array(z.object({ tool: z.enum(operationNames), title: z.string().min(1).max(200), parameters: EngineeringPlanParametersV1.optional(), parameterBindings: z.array(EngineeringPlanParameterBindingV1).max(32).optional() }).strict()).min(1).max(32)
}).strict()

const draftInputSchema = z.toJSONSchema(draftSchema)
// Parameters may be supplied as literals or bindings; actual required-field
// checks run after compilation. Unknown literal fields remain disallowed.
const planStepSchema = (draftInputSchema.properties!.steps as { items: Record<string, unknown> }).items
;(draftInputSchema.properties!.steps as { items: unknown }).items = {
  anyOf: operationNames.map(tool => ({ ...planStepSchema, properties: {
    ...(planStepSchema.properties as Record<string, unknown>), tool: { type: 'string', const: tool }, parameters: planToolParameterSchema(tool)
  } }))
}

function draftFingerprint(value: unknown): string {
  const canonical = (item: unknown): unknown => Array.isArray(item) ? item.map(canonical) : item && typeof item === 'object'
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)])) : item
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

const configureControlPackageToolSchema = z.object({
  folderName: z.string().trim().min(1).max(200).optional(),
  planeGradePreset: SurveyPlaneGradePresetSchema.optional(),
  heightGradePreset: SurveyHeightGradePresetSchema.optional(),
  activeDomain: z.enum(['plane', 'height']).optional(),
  datumMode: z.enum(['known-points', 'assumed-minimal']).optional(),
  planeDatumMode: z.enum(['fixed', 'minimum-constraint', 'free']).optional(),
  heightDatumMode: z.enum(['fixed', 'minimum-constraint', 'free']).optional(),
  heightWeightingMode: z.enum(['route-length-km', 'station-count', 'prior-sigma']).optional(),
  enableHvce: z.boolean().optional(),
  enableRobustIgg3: z.boolean().optional(),
  projectionReduction: z.object({
    enabled: z.boolean(),
    ellipsoid: z.enum(['CGCS2000', 'WGS84', 'Xian80', 'Beijing54']).default('CGCS2000'),
    projectionSurfaceHeightM: z.number().finite().default(0),
    meanLatitudeDeg: z.number().finite().min(-89).max(89).default(31),
    falseEastingM: z.number().finite().default(500_000),
    defaultGroundHeightM: z.number().finite().default(0)
  }).strict().optional(),
  coordinateSystem: z.string().trim().min(1).max(256).optional(),
  verticalDatum: z.string().trim().min(1).max(256).optional(),
  companionKnownPointsText: z.string().max(200_000).optional(),
  knownPoints: z.array(
    z.object({
      id: z.string().trim().min(1).max(200),
      x: z.number().finite().optional(),
      y: z.number().finite().optional(),
      height: z.number().finite().optional()
    }).strict()
  ).max(2_000).optional(),
  heightBenchmarks: z.array(
    z.object({
      id: z.string().trim().min(1).max(200),
      height: z.number().finite()
    }).strict()
  ).max(2_000).optional(),
  disabledObservationIds: z.array(z.string().min(1).max(200)).max(10_000).optional(),
  relaxedKnownPointIds: z.array(z.string().min(1).max(200)).max(500).optional(),
  reportProfile: SurveyReportProfileRequestV1.optional(),
  referenceComparisonText: z.string().max(400_000).optional(),
  clearReferenceComparison: z.boolean().optional(),
  stationMeteorology: z.array(SurveyStationMeteoRequestV1).max(500).optional(),
  bridgeTrigTransfers: z.array(SurveyBridgeTrigTransferRequestV1).max(100).optional(),
  previousSectionOverlapText: z.string().max(400_000).optional(),
  clearSectionOverlap: z.boolean().optional(),
  overlapTiePairCount: z.number().int().min(1).max(3).optional(),
  applySectionOverlapTie: z.boolean().optional(),
  dualProjectionZone: SurveyDualProjectionZoneRequestV1.optional(),
  applyHomogeneousRemeasureUpdate: z.boolean().optional()
}).strict()

const coordTransformToolSchema = z.object({
  mode: z.enum(['similarity-2d', 'helmert-7', 'height-fit', 'gauss-kruger-forward', 'gauss-kruger-inverse']),
  ellipsoid: z.enum(['CGCS2000', 'WGS84', 'Xian80', 'Beijing54']).default('CGCS2000'),
  centralMeridianDeg: z.number().finite().min(-180).max(180).optional(),
  zoneWidth: z.union([z.literal(3), z.literal(6)]).default(3),
  falseEasting: z.boolean().default(true),
  zonePrefix: z.boolean().default(false),
  controls: z.array(z.object({
    id: z.string().optional(),
    sourceX: z.number().finite(),
    sourceY: z.number().finite(),
    sourceZ: z.number().finite().optional(),
    targetX: z.number().finite().optional(),
    targetY: z.number().finite().optional(),
    targetZ: z.number().finite().optional(),
    sigma: z.number().positive().default(0.01)
  }).strict()).max(500).optional(),
  points: z.array(z.object({
    id: z.string().min(1).max(120),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    z: z.number().finite().optional(),
    latitude: z.number().finite().optional(),
    longitude: z.number().finite().optional()
  }).strict()).min(1).max(2000)
}).strict()

const specialAnalysisToolSchema = z.object({
  mode: z.enum(['settlement', 'tunnel-saa', 'slab-track']),
  settlementStandard: z.enum(['building-jgj8', 'pit-gb50497', 'highway-jtg', 'hsr-tb10601']).optional(),
  tunnelStandard: z.enum(['highway-jtg', 'metro-gb50308', 'railway-75']).optional(),
  trackStandard: z.enum(['hsr-tb10601', 'metro-gb50308']).optional(),
  structureType: z.enum(['bridge-pier', 'subgrade', 'tunnel', 'transition-zone']).optional(),
  preferredModel: z.enum(['auto-best', 'load-time-exponential', 'hyperbolic', 'exponential', 'hoshino']).optional(),
  datasetId: z.string().min(1).optional(),
  sectionName: z.string().min(1).max(200).optional(),
  segmentLengthM: z.number().positive().optional(),
  baselineAnglesDeg: z.array(z.number().finite()).max(500).optional(),
  currentAnglesDeg: z.array(z.number().finite()).max(500).optional(),
  epochLabel: z.string().max(120).optional(),
  ultimateAllowanceMm: z.number().positive().optional(),
  dsmsSamples: z.array(z.object({ day: z.number().finite(), chordLengthM: z.number().positive() }).strict()).max(500).optional(),
  rows: z.array(z.object({
    mileageM: z.number().finite(),
    gaugeDevMm: z.number().finite(),
    crossLevelDevMm: z.number().finite(),
    profileDevMm: z.number().finite(),
    alignmentDevMm: z.number().finite()
  }).strict()).max(5000).optional()
}).strict()

const monitoringRemapToolSchema = z.object({
  datasetId: z.string().min(1),
  expectedRevision: z.number().int().nonnegative().default(0),
  fieldMapping: FieldMappingV1,
  syncProjectUnit: z.boolean().default(true),
  thresholds: z.record(z.string(), z.number().finite()).optional(),
  acceptWarningFindingIds: z.array(z.string().min(1)).max(200).optional(),
  runAnalysis: z.boolean().default(true)
}).strict()

const finalizeDeliverableToolSchema = z.object({
  datasetId: z.string().min(1).optional(),
  analysisId: z.string().min(1).optional(),
  adjustmentIds: z.array(z.string().min(1)).max(50).optional(),
  deformationIds: z.array(z.string().min(1)).max(50).optional(),
  segmentComparisonIds: z.array(z.string().min(1)).max(50).optional()
}).strict()

export function buildEngineeringConversationTools(
  threadStore: ThreadStore,
  getOrchestrator: () => EngineeringAiOrchestrator,
  evidenceReader?: SurveyEvidenceReader,
  surveyService?: Pick<SurveyService, 'configureControlPackage'>,
  engineeringService?: Pick<
    EngineeringService,
    | 'runHsrSpecialAnalysis'
    | 'remapDataset'
    | 'validateDataset'
    | 'createAnalysis'
    | 'getProject'
    | 'updateProject'
    | 'getProjectOverview'
    | 'acceptWarningFinding'
    | 'previewReport'
  >
): CapabilityToolProvider {
  const projectForThread = async (threadId: string): Promise<string> => {
    const thread = await threadStore.get(threadId)
    if (thread?.domain !== 'engineering' || !thread.projectId) throw new Error('an engineering project thread is required')
    return thread.projectId
  }
  return {
    id: 'engineering-conversation', kind: 'gui', enabled: true, available: true,
    tools: [
      ...(evidenceReader ? [LocalToolHost.defineTool({
        name: 'survey_read_evidence',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_read_evidence') === true,
        description: 'Read the exact selected typed Survey evidence reference. Copy its kind, IDs, revisions, hashes and selector. No latest fallback, new calculation, write, verification attempt or approval. Existing strict readers may replay saved calculations for integrity. Professional review distinguishes observed route closures from fitted residual norms, coordinate corrections from movement, and prior from posterior precision; not-evaluated checks and unsigned drafts never mean standards conformity or professional acceptance. Nested selectors use exact own JSON fields and array indices; object rows require identity fields. Output-limit returns selector-required, never a partial result. Trial and caller-declared evidence remain unauthenticated; receipt reads are historical, not fresh verification.',
        // Zod emits a bare oneOf for this object-only union. Model providers
        // require an explicit object root even though each branch has one.
        inputSchema: { ...z.toJSONSchema(SurveyEvidenceReferenceV1), type: 'object' }, policy: 'auto',
        execute: async (args, context) => {
          const thread = await threadStore.get(context.threadId)
          if (thread?.domain !== 'engineering' || !thread.projectId) throw new Error('an engineering project thread is required')
          if (thread.workspace && thread.workspace !== context.workspace) throw new Error('thread workspace does not match the tool workspace')
          return { output: evidenceReader.read(args, { projectId: thread.projectId, workspace: context.workspace }) }
        }
      })] : []),
      LocalToolHost.defineTool({
        name: 'survey_read_context',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_read_context') === true,
        description: 'Read the current Survey project summary and existing deterministic results, residuals, precision, units and evidence. Does not calculate, import or write anything. Results are bounded and project-scoped. Pass exact IDs from selected evidence; revision and hash selectors reject stale evidence. observationId and sourceRecordId read a specific record even beyond the first 20 rows. manifestId or runId plus outputSha256 reads recorded artifact metadata, not a new file-integrity check.',
        inputSchema: z.toJSONSchema(selectionSchema),
        policy: 'auto',
        execute: async (args, context) => ({ output: await getOrchestrator().readConversationContext(context.threadId, await projectForThread(context.threadId), selectionSchema.parse(args)) })
      }),
      LocalToolHost.defineTool({
        name: 'survey_request_plan',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_request_plan') === true,
        description: 'Propose a typed Survey execution plan ONLY for requested computation, analysis or deliverables. Use the per-tool parameter fields below, with exact IDs and revisions from survey_read_context. For existing height data needing a declared starting point/datum, survey_network_reimport creates a new source-bound network after approval; use only user-declared knownPointId/knownPointHeight/verticalDatum and bind successor networkId/expectedRevision to its network.id/network.revision. Required values can be literals or bindings. Steps get IDs step-1, step-2, etc.; bind expectedRevision to validation network.revision, or adjustmentIds to calculation run.id with asArray:true. report_export or excel_export produces all three draft files (DOCX, PDF, XLSX) in one step; neither accepts format or draft. The manifest is created separately in the human Review UI, not by an export step. Include only requested operations in dependency order. Runtime fixes risk, outputs and reversibility. If parameterIssues are returned, correct them and request a new draft in this turn; the previous draft remains blocked. No work executes until UI approval. Never request or return approval tokens.',
        inputSchema: draftInputSchema,
        policy: 'auto',
        execute: async (args, context) => {
          const draft = draftSchema.parse(args)
          const projectId = await projectForThread(context.threadId)
          const { plan } = await getOrchestrator().createPlan({
            threadId: context.threadId, projectId, goal: draft.goal,
            steps: draft.steps.map((step, index) => ({
              id: `step-${index + 1}`, title: step.title, tool: step.tool, risk: operationRisks[step.tool],
              parameters: step.parameters, parameterBindings: step.parameterBindings,
              dependsOn: index ? [`step-${index}`] : [], inputHash: 'server-resolved', approval: 'pending'
            })),
            idempotencyKey: `survey-conversation-plan:${context.turnId}:${draftFingerprint(draft)}`
          }, { conversationTurnId: context.turnId })
          const parameterIssues = getOrchestrator().getPlan(plan.id)!.parameterIssues
          return { output: { plan, parameterIssues, readyForApproval: parameterIssues.length === 0, executed: false, approvalRequired: true }, ...(parameterIssues.length ? { isError: true } : {}) }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_propose_project_change',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_propose_project_change') === true,
        description: 'Propose requested project metadata or parameter changes for explicit human confirmation. Show the reason. Does not apply changes, calculate results or transform coordinates. Nested objects replace their corresponding project settings; include fields that must be retained. Existing observations and results remain unchanged. Never request confirmation tokens.',
        inputSchema: z.toJSONSchema(EngineeringProjectSuggestionRequestV1),
        policy: 'auto',
        execute: async (args, context) => ({ output: { suggestion: await getOrchestrator().proposeProjectChange(context.threadId, context.turnId, args), applied: false, confirmationRequired: true } })
      }),
      ...(surveyService
        ? [
            LocalToolHost.defineTool({
              name: 'survey_configure_control_package',
              shouldAdvertise: (context) =>
                context.engineeringConversationEnabled === true ||
                context.allowedToolNames?.includes('survey_configure_control_package') === true,
              description:
                'Configure and deterministically re-solve the project Control-Network Adjustment Package (plane + height/leveling rigorous least-squares adjustment) and sync its 5-folder workspace deliverables (.dxf, .png network diagram, .in2/.ou2, .in1/.ou1, .cor/.our, structured .docx/.pdf/.md report, .xlsx). Supports switching reportProfile (surveyStage: initial-build vs re-measurement; reportRole: survey-unit 测量单位技术总结报告 vs assessment-unit 评估单位第三方独立评估报告) and importing previous-epoch or submitted coordinates via referenceComparisonText (.cor/.our/.csv/.txt) for ΔX/ΔY/ΔH & adjacent relative discrepancy evaluation. Raw fieldbook files remain strictly read-only.',
              inputSchema: z.toJSONSchema(configureControlPackageToolSchema),
              policy: 'auto',
              execute: async (args, context) => {
                const parsed = configureControlPackageToolSchema.parse(args)
                const projectId = await projectForThread(context.threadId)
                const configured = await surveyService.configureControlPackage({
                  projectId,
                  expectedRevision: 0,
                  idempotencyKey: `ai-pkg-cfg:${context.turnId}:${draftFingerprint(parsed)}`.slice(0, 200),
                  ...parsed,
                  ...(parsed.datumMode ? { datumMode: parsed.datumMode } : {}),
                  autoAdjust: true
                })
                const pkg = configured.package
                return {
                  output: {
                    projectFolderName: pkg.projectFolderName,
                    archiveRootRelativePath: pkg.archiveRootRelativePath,
                    archiveFileCount: pkg.archiveFiles.length,
                    reportProfile: pkg.reportProfile ?? null,
                    reportVerdict: pkg.reportVerdict ?? null,
                    comparisonSummary: pkg.comparisonSummary
                      ? {
                          mode: pkg.comparisonSummary.mode,
                          matchedPlanarCount: pkg.comparisonSummary.matchedPlanarCount,
                          matchedHeightCount: pkg.comparisonSummary.matchedHeightCount,
                          maxAbsDxMm: pkg.comparisonSummary.maxAbsDxMm,
                          maxAbsDyMm: pkg.comparisonSummary.maxAbsDyMm,
                          maxAdjacentPlanarMm: pkg.comparisonSummary.maxAdjacentPlanarMm,
                          maxAbsDhMm: pkg.comparisonSummary.maxAbsDhMm,
                          exceededPointCount: pkg.comparisonSummary.exceededPointCount,
                          exceededAdjacentCount: pkg.comparisonSummary.exceededAdjacentCount,
                          passed: pkg.comparisonSummary.passed,
                          conclusionZh: pkg.comparisonSummary.conclusionZh
                        }
                      : null,
                    planeSummary: pkg.planeSolution
                      ? {
                          datumMode: pkg.planeSolution.datumMode,
                          observationCount: pkg.planeSolution.observationCount,
                          degreesOfFreedom: pkg.planeSolution.degreesOfFreedom,
                          sigma0: pkg.planeSolution.sigma0,
                          weakestPoint: pkg.planeSolution.weakestPoint,
                          weakestRelativeEdge: pkg.planeSolution.weakestRelativeEdge,
                          outlierCount: pkg.planeSolution.outlierCount
                        }
                      : null,
                    heightSummary: pkg.heightSolution
                      ? {
                          datumMode: pkg.heightSolution.datumMode,
                          observationCount: pkg.heightSolution.observationCount,
                          degreesOfFreedom: pkg.heightSolution.degreesOfFreedom,
                          unitWeightMuMm: pkg.heightSolution.unitWeightMuMm,
                          unitWeightLabel: pkg.heightSolution.unitWeightLabel,
                          weakestPoint: pkg.heightSolution.weakestPoint,
                          outlierCount: pkg.heightSolution.outlierCount
                        }
                      : null,
                    smartDiagnostics: pkg.smartDiagnostics ?? null
                  }
                }
              }
            })
          ]
        : []),
      LocalToolHost.defineTool({
        name: 'survey_coord_transform',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_coord_transform') === true,
        description: 'Run deterministic geodetic coordinate transformation: 2D 4-parameter similarity (similarity-2d), centroid-shifted 3D 7-parameter Bursa-Wolf Helmert (helmert-7), height plane fit (height-fit), or Gauss-Kruger 3-deg/6-deg forward/inverse projection (gauss-kruger-forward / gauss-kruger-inverse). Pure computation, zero file mutation.',
        inputSchema: z.toJSONSchema(coordTransformToolSchema),
        policy: 'auto',
        execute: async (args) => {
          const req = coordTransformToolSchema.parse(args)
          if (req.mode === 'similarity-2d') {
            const controls = (req.controls ?? []).filter((c) => c.targetX !== undefined && c.targetY !== undefined).map((c) => ({
              sourceX: c.sourceX, sourceY: c.sourceY, targetX: c.targetX!, targetY: c.targetY!, sigma: c.sigma
            }))
            const fitted = fitSimilarity2d(controls)
            if (!fitted) return { isError: true, output: { error: 'Need at least 2 non-collinear control points for similarity-2d.' } }
            return {
              output: {
                mode: req.mode,
                parameters: fitted.parameters,
                dof: fitted.adjustment.dof,
                unitWeightStdDev: fitted.adjustment.unitWeightStdDev,
                points: req.points.map((p) => ({ id: p.id, ...applySimilarity2d(p.x ?? 0, p.y ?? 0, fitted.parameters) }))
              }
            }
          }
          if (req.mode === 'helmert-7') {
            const controls = (req.controls ?? []).filter((c) => c.sourceZ !== undefined && c.targetX !== undefined && c.targetY !== undefined && c.targetZ !== undefined).map((c) => ({
              sourceX: c.sourceX, sourceY: c.sourceY, sourceZ: c.sourceZ!, targetX: c.targetX!, targetY: c.targetY!, targetZ: c.targetZ!, sigma: c.sigma
            }))
            const fitted = fitHelmert7(controls)
            if (!fitted) return { isError: true, output: { error: 'Need at least 3 non-collinear 3D control points for helmert-7.' } }
            return {
              output: {
                mode: req.mode,
                parameters: fitted.parameters,
                dof: fitted.adjustment.dof,
                unitWeightStdDev: fitted.adjustment.unitWeightStdDev,
                points: req.points.map((p) => ({ id: p.id, ...applyHelmert7(p.x ?? 0, p.y ?? 0, p.z ?? 0, fitted.parameters) }))
              }
            }
          }
          if (req.mode === 'height-fit') {
            const controls = (req.controls ?? []).filter((c) => c.sourceZ !== undefined && c.targetZ !== undefined).map((c) => ({
              x: c.sourceX, y: c.sourceY, sourceHeight: c.sourceZ!, targetHeight: c.targetZ!, sigma: c.sigma
            }))
            const fitted = fitHeightPlane(controls)
            if (!fitted) return { isError: true, output: { error: 'Need at least 3 control points for height-fit.' } }
            return {
              output: {
                mode: req.mode,
                parameters: fitted.parameters,
                dof: fitted.adjustment.dof,
                points: req.points.map((p) => ({ id: p.id, height: applyHeightPlane(p.x ?? 0, p.y ?? 0, p.z ?? 0, fitted.parameters) }))
              }
            }
          }
          const ellipsoid = resolveEllipsoid(req.ellipsoid)
          if (!ellipsoid || req.centralMeridianDeg === undefined) {
            return { isError: true, output: { error: 'centralMeridianDeg and valid ellipsoid are required for Gauss-Kruger.' } }
          }
          const zone = req.zoneWidth === 6
            ? Math.round((req.centralMeridianDeg + 3) / 6)
            : Math.round(req.centralMeridianDeg / 3)
          const points = req.points.map((p) => {
            if (req.mode === 'gauss-kruger-forward') {
              const out = gaussKrugerForward(p.latitude ?? 0, p.longitude ?? 0, req.centralMeridianDeg!, ellipsoid)
              const y = out.y + (req.falseEasting ? 500_000 : 0) + (req.zonePrefix ? zone * 1_000_000 : 0)
              return { id: p.id, x: out.x, y }
            }
            let y = p.y ?? 0
            if (req.zonePrefix) y %= 1_000_000
            if (req.falseEasting) y -= 500_000
            return { id: p.id, ...gaussKrugerInverse(p.x ?? 0, y, req.centralMeridianDeg!, ellipsoid) }
          })
          return { output: { mode: req.mode, ellipsoid: req.ellipsoid, centralMeridianDeg: req.centralMeridianDeg, zone, points } }
        }
      }),
      ...(engineeringService
        ? [
            LocalToolHost.defineTool({
              name: 'engineering_run_special_analysis',
              shouldAdvertise: (context) =>
                context.engineeringConversationEnabled === true ||
                context.allowedToolNames?.includes('engineering_run_special_analysis') === true,
              description: 'Run deterministic special construction analysis for the active engineering project: 4-model post-construction settlement prediction (settlement), tunnel SAA arch reconstruction + DSMS chord convergence (tunnel-saa), or slab track 10m/30m/300m chord versine QC (slab-track).',
              inputSchema: z.toJSONSchema(specialAnalysisToolSchema),
              policy: 'auto',
              execute: async (args, context) => {
                const parsed = specialAnalysisToolSchema.parse(args)
                const projectId = await projectForThread(context.threadId)
                return { output: engineeringService.runHsrSpecialAnalysis(projectId, parsed) }
              }
            }),
            ...(['monitoring_remap_and_analyze', 'monitoring_remap_and_configure'] as const).map((toolName) =>
              LocalToolHost.defineTool({
                name: toolName,
                shouldAdvertise: (context) =>
                  context.engineeringConversationEnabled === true ||
                  context.allowedToolNames?.includes(toolName) === true,
                description: 'Remap monitoring dataset columns (point, timestamp, value, periodDelta, initialValue, cumulative, rate, unit, monitoringItem, controlThreshold), optionally update project thresholds, sync project unit, accept non-blocking warning findings, validate, and run deterministic monitoring analysis in one step.',
                inputSchema: z.toJSONSchema(monitoringRemapToolSchema),
                policy: 'auto',
                execute: async (args, context) => {
                  const parsed = monitoringRemapToolSchema.parse(args)
                  const projectId = await projectForThread(context.threadId)
                  const key = `ai-mon-cfg:${toolName}:${context.turnId}:${draftFingerprint(parsed)}`.slice(0, 180)
                  if (parsed.thresholds && Object.keys(parsed.thresholds).length > 0 && engineeringService.getProject && engineeringService.updateProject) {
                    const currentProject = engineeringService.getProject(projectId)
                    if (currentProject) {
                      engineeringService.updateProject(projectId, {
                        thresholds: { ...currentProject.thresholds, ...parsed.thresholds },
                        expectedRevision: currentProject.revision,
                        idempotencyKey: `${key}:thr`.slice(0, 200)
                      })
                    }
                  }
                  const remapped = await engineeringService.remapDataset({
                    datasetId: parsed.datasetId,
                    expectedRevision: parsed.expectedRevision,
                    fieldMapping: parsed.fieldMapping,
                    syncProjectUnit: parsed.syncProjectUnit,
                    idempotencyKey: key
                  })
                  let currentDataset = remapped.dataset
                  if (parsed.acceptWarningFindingIds?.length && engineeringService.acceptWarningFinding) {
                    for (const [idx, findingId] of parsed.acceptWarningFindingIds.entries()) {
                      const target = currentDataset.findings.find((f) => f.id === findingId && f.severity !== 'blocking')
                      if (!target) continue
                      currentDataset = engineeringService.acceptWarningFinding({
                        datasetId: currentDataset.id,
                        findingId,
                        expectedRevision: currentDataset.revision,
                        idempotencyKey: `${key}:acc:${idx}`.slice(0, 200)
                      })
                    }
                  }
                  const analysis = parsed.runAnalysis
                    ? engineeringService.createAnalysis({
                        projectId,
                        datasetId: currentDataset.id,
                        expectedRevision: currentDataset.revision,
                        idempotencyKey: `${key}:an`.slice(0, 200)
                      })
                    : null
                  return {
                    output: {
                      datasetId: currentDataset.id,
                      revision: currentDataset.revision,
                      observationCount: currentDataset.observationCount,
                      projectUnit: remapped.project.unit,
                      thresholds: remapped.project.thresholds,
                      openBlockingFindings: currentDataset.findings.filter((f) => f.status === 'open' && f.severity === 'blocking').length,
                      openWarningFindings: currentDataset.findings.filter((f) => f.status === 'open' && f.severity === 'warning').length,
                      analysisSummary: analysis
                        ? {
                            analysisId: analysis.id,
                            pointCount: analysis.results.length,
                            alarmPoints: analysis.results.filter((r) => r.thresholdStatus === 'alarm').map((r) => r.point),
                            warningPoints: analysis.results.filter((r) => r.thresholdStatus === 'warning').map((r) => r.point)
                          }
                        : null
                    }
                  }
                }
              })
            ),
            LocalToolHost.defineTool({
              name: 'engineering_finalize_deliverable',
              shouldAdvertise: (context) =>
                context.engineeringConversationEnabled === true ||
                context.allowedToolNames?.includes('engineering_finalize_deliverable') === true,
              description: 'Generate the deterministic engineering deliverable draft bundle (DOCX & PDF with embedded monitoring deformation trend charts, evidence.xlsx, professional.xlsx, professional-review.json, and SHA-256 digest list) for human engineer review and sign-off. Never fakes human approval or signs off on behalf of a licensed engineer.',
              inputSchema: z.toJSONSchema(finalizeDeliverableToolSchema),
              policy: 'auto',
              execute: async (args, context) => {
                const parsed = finalizeDeliverableToolSchema.parse(args)
                const projectId = await projectForThread(context.threadId)
                const overview = engineeringService.getProjectOverview(projectId)
                const datasetId = parsed.datasetId ?? overview.datasets[0]?.id
                const dataset = datasetId ? overview.datasets.find((d) => d.id === datasetId) : undefined
                const analysisId = parsed.analysisId ?? (dataset ? overview.analyses.find((a) => a.datasetId === dataset.id)?.id : undefined)
                const expectedRevision = dataset ? dataset.revision : overview.project.revision
                const key = `ai-deliverable:${context.turnId}:${draftFingerprint({ projectId, datasetId, analysisId, ...parsed })}`.slice(0, 200)
                const preview = await engineeringService.previewReport({
                  projectId,
                  ...(datasetId ? { datasetId } : {}),
                  ...(analysisId ? { analysisId } : {}),
                  ...(parsed.adjustmentIds?.length ? { adjustmentIds: parsed.adjustmentIds } : {}),
                  ...(parsed.deformationIds?.length ? { deformationIds: parsed.deformationIds } : {}),
                  ...(parsed.segmentComparisonIds?.length ? { segmentComparisonIds: parsed.segmentComparisonIds } : {}),
                  expectedRevision,
                  idempotencyKey: key
                })
                return {
                  output: {
                    runId: preview.run.id,
                    status: 'draft',
                    reviewRequired: true,
                    files: preview.files.map((f) => ({
                      path: f.path,
                      mediaType: f.mediaType,
                      sha256: f.sha256,
                      sizeBytes: f.sizeBytes
                    })),
                    message: '已生成待审查正式成果草稿包（含嵌入式监测趋势图 DOCX/PDF/XLSX 及完整 SHA-256 哈希），请由专业工程师复核签认后归档。'
                  }
                }
              }
            })
          ]
        : [])
    ]
  }
}
