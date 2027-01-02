import { beginEngineeringJourney, leaveEngineeringJourney, recordEngineeringJourneyFailure, recordEngineeringUsage } from './engineering-usage'
import { EngineeringDrawer } from './EngineeringDrawer'
import { SidebarTitlebarToggleButton } from '../sidebar/SidebarPrimitives'
import { CapabilityGlyph } from '../ui/CapabilityGlyph'
import { SurveyCollaborationPanel } from './SurveyCollaborationPanel'
import { engineeringImportKind, type EngineeringImportKind } from './engineering-import'
import {
  extractDroppedFilesAndFolderName,
  inferEngineeringProjectNameFromFiles,
  shouldImportAsControlNetworkPackage
} from './engineering-folder-import'
import { ControlNetworkGuidedWorkbench, type ControlPackageView } from './ControlNetworkGuidedWorkbench'
import { SurveyPreDesignWorkbench, type SchemeWriteHandoffPayload } from './SurveyPreDesignWorkbench'
import { SurveyFieldGuidancePanel } from './SurveyFieldGuidancePanel'
import { SurveyFieldCalcWorkbench } from './SurveyFieldCalcWorkbench'
import { SurveyCoordinateWorkbench } from './SurveyCoordinateWorkbench'
import { HsrSpecialAnalysisPanel } from './HsrSpecialAnalysisPanel'
import { MonitoringAdvancedWorkbench } from './MonitoringAdvancedWorkbench'
import { CrossingExpressPanel } from './CrossingExpressPanel'
import { MonitoringAlarmCenter } from './MonitoringAlarmCenter'
import { useWriteWorkspaceStore } from '../../write/write-workspace-store'
import { SURVEY_FILE_ACCEPT } from './survey-file-selection'
import { openGeneratedWorkspaceFile, saveGeneratedWorkspaceFileAs } from '../../lib/generated-file-actions'
import { previewWorkspaceFile } from '../../lib/workspace-file-preview'
import { sanitizeWriteMermaidSvg } from '@shared/write-mermaid-policy'
import { MonitoringFieldMappingBar } from './MonitoringFieldMappingBar'
import { SurveyQualityAssessmentWorkspace } from './SurveyQualityAssessmentWorkspace'
import { SurveyQualityScoringWorkspace } from './SurveyQualityScoringWorkspace'
import { SurveyQualitySamplingWorkspace } from './SurveyQualitySamplingWorkspace'
import { SurveyAdvancedModelWorkspace } from './SurveyAdvancedModelWorkspace'
import { SurveyQualityWorkspace } from './SurveyQualityWorkspace'
import './engineering-review.css'
import { focusEvidenceElement, navigationTargetIsCurrent, type EngineeringEvidenceNavigationTarget, type EngineeringNavigationContext } from './engineering-evidence-navigation'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Compass,
  Database,
  ExternalLink,
  FileCheck2,
  FileSearch,
  FileOutput,
  FolderKanban,
  FolderOpen,
  Info,
  LineChart,
  Loader2,
  LocateFixed,
  PanelRightOpen,
  Plus,
  Save,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Upload,
  XCircle
} from 'lucide-react'
import { readBrowserStorageItem, writeBrowserStorageItem } from '../../lib/browser-storage'
import { surveyDiagnosticText, surveyRuntimeErrorText } from './survey-diagnostic-text'
import { surveyDatumLabel, surveyNetworkReferencesReady } from './survey-summary'
import appI18n from '../../i18n'
import { ENGINEERING_TREND_RENDERER_VERSION, ENGINEERING_ANALYSIS_ALGORITHM_VERSION } from '@shared/engineering-chart'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { useChatStore } from '../../store/chat-store'
import { EngineeringAiCommandCenter } from './EngineeringAiCommandCenter'
import { InteractiveMonitoringTrendChart } from './InteractiveMonitoringTrendChart'
import { SurveyAdjustmentPanel } from './SurveyAdjustmentPanel'
import { SurveySegmentComparisonV1 } from '@shared/survey-monitoring'
import { selectSurveyClosureKey, surveyReadiness, surveyMeasurementNumber } from './survey-summary'
import { engineeringTaskTypes, engineeringTaskLabel, surveyNetworkTypeLabel } from './engineering-task-types'
import {
  prepareEngineeringQuestion,
  useEngineeringConversationDrafts,
  type EngineeringEvidenceReference,
  type LiveProjectViewState
} from './engineering-conversation-drafts'
import { EngineeringEvidenceQuestion, EngineeringEvidenceQuestions } from './EngineeringEvidenceQuestion'
import { EngineeringSkillsPanel } from './EngineeringSkillsPanel'
import { professionalCitationDisplay, professionalCitationLocator, professionalCitationSource } from './engineering-citation-text'
import { ThresholdFields, parseThresholds } from './ThresholdFields'
import { EngineeringManifestVerification } from './EngineeringManifestVerification'
import { EngineeringReportGuardrailPanel } from './EngineeringReportGuardrailPanel'
import { validEngineeringReportPeriod } from './engineering-report-period'
import { surveySourceFormatLabel } from './survey-source-format-labels'
import {
  ENGINEERING_SCENARIOS,
  ENGINEERING_SURVEY_TIERS,
  resolveClientEngineeringScenario,
  type EngineeringScenarioId,
  type EngineeringSurveyTierId
} from './engineering-scenario-catalog'
import {
  activeEngineeringProjectId,
  chooseEngineeringProjectId,
  consumeRequestedEngineeringProject,
  ENGINEERING_PROJECT_TEMPLATES,
  setActiveEngineeringProject,
  type EngineeringProjectTemplatePreset
} from './engineering-project-navigation'

type Project = {
  id: string
  name: string
  taskContext?: Partial<Record<'surveyTier' | 'scenarioId' | 'industryDomain' | 'networkType' | 'coordinateSystem' | 'verticalDatum' | 'measurementGrade' | 'standard' | 'standardVersion' | 'standardClause', string>>
  taskType?: string
  monitoringType: string
  unit: string
  signConvention: string
  thresholds: Record<string, number>
  reportPeriod: { start?: string; end?: string }
  workspace: string
  archived?: boolean
  revision: number
  updatedAt: string
}

type Finding = {
  id: string
  code: string
  severity: 'blocking' | 'warning' | 'info'
  message: string
  suggestion: string
  status: 'open' | 'resolved' | 'accepted'
  row?: number
}

type Dataset = {
  id: string
  sourceFileName: string
  sourceFileHash: string
  fieldMapping: Record<string, string | undefined>
  unknownColumns: string[]
  rowCount: number
  columnCount: number
  observationCount: number
  timeRange: { start?: string; end?: string }
  status: 'imported' | 'validated' | 'failed' | 'cancelled'
  revision: number
  findings: Finding[]
  updatedAt: string
}

type AnalysisResult = {
  monitoringItem: string
  point: string
  currentValue?: number
  previousValue?: number
  cumulativeChange?: number
  changeRate?: number
  trend: 'rising' | 'falling' | 'stable' | 'unknown'
  anomaly: boolean
  thresholdStatus: 'normal' | 'warning' | 'alarm' | 'control' | 'unresolved'
  unit?: string
  unitStatus?: 'aligned' | 'source-differs' | 'conflict'
}

type Analysis = {
  id: string
  datasetId: string
  inputHash: string
  algorithmVersion: string
  results: AnalysisResult[]
  createdAt: string
}

type Output = { path: string; mediaType: string; sha256: string; sizeBytes: number }
// Internal review records remain in the manifest for traceability, but belong
// in the advanced archive view rather than the ordinary delivery list.
function isInternalDeliveryOutput(output: Output): boolean {
  const name = output.path.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  return name === 'professional-review.json'
    || name === 'evidence.xlsx'
    || name.endsWith('.sha256')
    || name.endsWith('.hash')
}
type Chart = { id: string; chartType: string; relativePath: string; sha256: string; validation: string }
type Citation = { id: string; sourceType: 'attachment' | 'knowledge-base' | 'standard' | 'other'; source: string; locator?: string }
type Run = { id: string; datasetId?: string; analysisId?: string; status: string; revision: number; createdAt: string; updatedAt: string; error?: string }
type Manifest = { id: string; runId: string; reviewStatus: string; outputs: Output[]; citations: Citation[]; adjustments?: Array<{ id: string; runId: string; networkId: string; validation: string }>; deformations?: Array<{ id: string; referenceEpoch: string; currentEpoch: string; points: Array<{ pointId: string }> }>; segmentComparisons?: SurveySegmentComparisonV1[]; validation: { valid: boolean; errors: string[]; warnings: string[] }; finalizedAt?: string }
type ReportPreview = { run: Run; files: Output[]; charts: Chart[]; citations: Citation[]; adjustments?: Array<{ id: string; runId: string; networkId: string; validation: string; displacements?: Array<{ pointId: string; dX?: number; dY?: number; dH?: number; magnitude: number }> }>; deformations?: Array<{ id: string; referenceEpoch: string; currentEpoch: string; points: Array<{ pointId: string }> }>; segmentComparisons?: SurveySegmentComparisonV1[] }
type Overview = { project: Project; datasets: Dataset[]; analyses: Analysis[]; runs: Run[]; manifests: Manifest[]; latestPreview?: Pick<ReportPreview, 'run' | 'files' | 'adjustments' | 'segmentComparisons' | 'citations'>; latestPreviewUnavailable?: boolean }
type SurveyNetworkSummary = {
  id: string
  revision: number
  networkType: string
  coordinateSystem?: string
  verticalDatum?: string
  knownPoints?: Array<{ id: string }>
  unknownPoints?: Array<{ id: string }>
  observations?: Array<{ station?: string; from?: string; to?: string; type?: string; targetHeight?: number }>
  qualityStatus?: string
  sourceFile?: {
    name: string
    sha256?: string
    disposition: 'adjustment-ready' | 'gnss-processing-required' | 'converter-required' | 'archive-only'
    detection?: { format?: string }
    summary?: { pointCount?: number; stationCount?: number; observationCount?: number }
  }
}
type SurveyAdjustmentSummary = {
  run: { id: string; networkId: string; status: string; updatedAt?: string }
  result?: {
    id?: string
    observationCount?: number
    closure?: Record<string, number>
    closureUnits?: Record<string, string>
    precision?: { maxPointStdDev?: number; relativePrecision?: number; passed?: boolean }
    validation?: string
  }
  sourceEligibility?: { eligible: boolean }
}
type SurveySummarySnapshot = {
  scope: string
  networks: SurveyNetworkSummary[]
  adjustments: SurveyAdjustmentSummary[]
}
type TabId = 'ai-command' | 'design' | 'field' | 'dashboard' | 'project' | 'data' | 'quality' | 'source' | 'survey' | 'advanced-models' | 'precision' | 'analysis' | 'deliverables' | 'review' | 'skills'
type PrimaryView = 'design' | 'field' | 'overview' | 'process' | 'results' | 'delivery'
const ADVANCED_TABS: readonly TabId[] = ['project', 'advanced-models', 'skills']
type Notice = { tone: 'success' | 'warning' | 'error' | 'info'; message: string }
type ProjectDraft = Pick<Project, 'name' | 'taskContext' | 'taskType' | 'monitoringType' | 'unit' | 'signConvention' | 'reportPeriod'> & { thresholdsText: string }

type TabDefinition = { id: TabId; labelKey: string; shortLabelKey: string; icon: typeof FolderKanban; group: 'agent' | 'compute' | 'delivery' }
const TABS: ReadonlyArray<TabDefinition> = [
  { id: 'ai-command', labelKey: 'engineeringTabAi', shortLabelKey: 'engineeringTabAiShort', icon: Sparkles, group: 'agent' },
  { id: 'design', labelKey: 'engineeringTabDesign', shortLabelKey: 'engineeringTabDesignShort', icon: Compass, group: 'agent' },
  { id: 'field', labelKey: 'engineeringTabField', shortLabelKey: 'engineeringTabFieldShort', icon: ShieldCheck, group: 'agent' },
  { id: 'dashboard', labelKey: 'engineeringTabDashboard', shortLabelKey: 'engineeringTabDashboardShort', icon: Activity, group: 'agent' },
  { id: 'project', labelKey: 'engineeringTabProject', shortLabelKey: 'engineeringTabProjectShort', icon: FolderKanban, group: 'compute' },
  { id: 'data', labelKey: 'engineeringTabData', shortLabelKey: 'engineeringTabDataShort', icon: Database, group: 'compute' },
  { id: 'quality', labelKey: 'engineeringTabQuality', shortLabelKey: 'engineeringTabQualityShort', icon: ShieldCheck, group: 'compute' },
  { id: 'source', labelKey: 'engineeringTabSource', shortLabelKey: 'engineeringTabSource', icon: Upload, group: 'compute' },
  { id: 'precision', labelKey: 'engineeringTabPrecision', shortLabelKey: 'engineeringTabPrecision', icon: LineChart, group: 'compute' },
  { id: 'survey', labelKey: 'engineeringTabSurvey', shortLabelKey: 'engineeringTabSurveyShort', icon: Calculator, group: 'compute' },
  { id: 'advanced-models', labelKey: 'advancedTitle', shortLabelKey: 'advancedTitle', icon: SlidersHorizontal, group: 'compute' },
  { id: 'analysis', labelKey: 'engineeringTabAnalysis', shortLabelKey: 'engineeringTabAnalysisShort', icon: LineChart, group: 'compute' },
  { id: 'deliverables', labelKey: 'engineeringTabDeliverables', shortLabelKey: 'engineeringTabDeliverablesShort', icon: FileOutput, group: 'delivery' },
  { id: 'review', labelKey: 'engineeringTabReview', shortLabelKey: 'engineeringTabReviewShort', icon: ClipboardCheck, group: 'delivery' },
  { id: 'skills', labelKey: 'engineeringTabSkills', shortLabelKey: 'engineeringTabSkillsShort', icon: BookOpen, group: 'delivery' }
]
// The old tab ids remain valid for deep links and persisted sessions. The visible
// navigation is intentionally stage-oriented so operators follow the production
// chain instead of having to understand the implementation's former ten tabs.
type StageDefinition = { id: 'import' | 'adjustment' | 'analysis' | 'delivery'; labelKey: string; icon: typeof FolderKanban; tabs: readonly TabId[] }
const STAGES: ReadonlyArray<StageDefinition> = [
  { id: 'import', labelKey: 'engineeringStageImport', icon: Upload, tabs: ['source', 'project', 'data', 'quality'] },
  { id: 'adjustment', labelKey: 'engineeringStageAdjustment', icon: Calculator, tabs: ['survey', 'advanced-models'] },
  { id: 'analysis', labelKey: 'engineeringStageAnalysis', icon: LineChart, tabs: ['precision', 'analysis'] },
  { id: 'delivery', labelKey: 'engineeringStageDelivery', icon: FileOutput, tabs: ['deliverables', 'review', 'dashboard', 'skills'] }
]

function stageForTab(tab: TabId): StageDefinition {
  return STAGES.find((stage) => stage.tabs.includes(tab)) ?? STAGES[0]
}

function primaryViewForTab(tab: TabId): PrimaryView {
  if (tab === 'design') return 'design'
  if (tab === 'field') return 'field'
  if (tab === 'dashboard') return 'overview'
  if (tab === 'precision' || tab === 'analysis') return 'results'
  if (tab === 'deliverables' || tab === 'review') return 'delivery'
  return 'process'
}

function tabForPrimaryView(view: PrimaryView, monitoringWorkflow: boolean, hasOutputs: boolean): TabId {
  if (view === 'design') return 'design'
  if (view === 'overview') return 'dashboard'
  if (view === 'process') return monitoringWorkflow ? 'data' : 'source'
  if (view === 'results') return monitoringWorkflow ? 'analysis' : 'precision'
  return hasOutputs ? 'review' : 'deliverables'
}

const findingTone: Record<Finding['severity'], string> = {
  blocking: 'border-rose-200/80 bg-rose-500/10 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200',
  warning: 'border-amber-200/80 bg-amber-500/10 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200',
  info: 'border-sky-200/80 bg-sky-500/10 text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/15 dark:text-sky-200'
}

const thresholdTone: Record<AnalysisResult['thresholdStatus'], string> = {
  normal: 'bg-emerald-500/12 text-emerald-700 ring-1 ring-inset ring-emerald-500/25 dark:bg-emerald-500/15 dark:text-emerald-300',
  warning: 'bg-amber-500/12 text-amber-800 ring-1 ring-inset ring-amber-500/25 dark:bg-amber-500/15 dark:text-amber-300',
  alarm: 'bg-orange-500/12 text-orange-800 ring-1 ring-inset ring-orange-500/25 dark:bg-orange-500/15 dark:text-orange-300',
  control: 'bg-rose-500/12 text-rose-700 ring-1 ring-inset ring-rose-500/25 dark:bg-rose-500/15 dark:text-rose-300',
  unresolved: 'bg-slate-500/10 text-slate-600 ring-1 ring-inset ring-slate-500/20 dark:bg-white/10 dark:text-slate-300'
}

async function runtimeRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await rendererRuntimeClient.runtimeRequest(path, method, body === undefined ? undefined : JSON.stringify(body))
  if (!response.ok) {
    throw new Error(surveyRuntimeErrorText(response.body || `Runtime request failed (${response.status})`, appI18n.language))
  }
  return JSON.parse(response.body) as T
}

/** Keep service failures professional at the point they enter UI state.
 *
 * Notices are filtered again at render time for compatibility with older
 * persisted state, but normalizing here also protects alternate surfaces and
 * tests that inspect the notice payload directly. Internal routes, error
 * codes, hashes and stack details never become user-facing copy.
 */
function engineeringUserError(error: unknown, language: string): string {
  const raw = error instanceof Error ? error.message : String(error)
  return surveyRuntimeErrorText(raw, language)
}

function projectToDraft(project: Project): ProjectDraft {
  return {
    name: project.name,
    taskType: project.taskType,
    taskContext: project.taskContext,
    monitoringType: project.monitoringType,
    unit: project.unit,
    signConvention: project.signConvention,
    reportPeriod: project.reportPeriod,
    thresholdsText: Object.entries(project.thresholds).map(([name, value]) => `${name} = ${value}`).join('\n')
  }
}

type Translate = (key: string, options?: Record<string, unknown>) => string


function formatNumber(value: number | undefined, locale: string): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString(locale, { maximumFractionDigits: 4 }) : '—'
}

function MonitoringResultValue({ value, unit, perDay = false, locale, t }: { value?: number; unit?: string; perDay?: boolean; locale: string; t: Translate }): ReactElement {
  if (typeof value !== 'number' || !Number.isFinite(value)) return <>—</>
  const sourceUnit = unit?.trim()
  const label = sourceUnit ? perDay ? `${sourceUnit}/d` : sourceUnit : t('engineeringMonitoringUnitUnrecorded')
  return <>{formatNumber(value, locale)} <span className="whitespace-nowrap text-[11px] font-normal text-ds-faint">{label}</span></>
}

function monitoringThresholdStatus(result: AnalysisResult): AnalysisResult['thresholdStatus'] {
  return result.unit?.trim() && result.unitStatus === 'aligned' ? result.thresholdStatus : 'unresolved'
}

function formatDate(value: string | undefined, locale: string): string {
  if (!value) return '—'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString(locale, { hour12: false })
}

function formatShortEpoch(value: string | undefined): string {
  if (!value) return '—'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  const y = parsed.getFullYear()
  const m = String(parsed.getMonth() + 1).padStart(2, '0')
  const d = String(parsed.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatBytes(value: number, locale: string): string {
  if (value < 1024) return `${value.toLocaleString(locale)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} KB`
  return `${(value / (1024 * 1024)).toLocaleString(locale, { maximumFractionDigits: 1 })} MB`
}

function fileToBase64(file: File, translate: Translate): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error(translate('engineeringFileReadError')))
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const separator = result.indexOf(',')
      if (separator < 0) {
        reject(new Error(translate('engineeringFileEncodeError')))
        return
      }
      resolve(result.slice(separator + 1))
    }
    reader.readAsDataURL(file)
  })
}

function monitoringFieldLabel(field: string, translate: Translate): string {
  const key = ({ project: 'engineeringFieldProject', period: 'engineeringFieldPeriod', monitoringItem: 'engineeringFieldMonitoringItem',
    point: 'engineeringFieldPoint', timestamp: 'engineeringFieldTimestamp', value: 'engineeringFieldValue',
    periodDelta: 'engineeringFieldPeriodDelta', initialValue: 'engineeringFieldInitialValue',
    unit: 'engineeringFieldUnit',
    cumulative: 'engineeringFieldCumulative', rate: 'engineeringFieldRate', warningThreshold: 'engineeringFieldWarningThreshold',
    alarmThreshold: 'engineeringFieldAlarmThreshold', controlThreshold: 'engineeringFieldControlThreshold', valid: 'engineeringFieldValid',
    note: 'engineeringFieldNote' } as Record<string, string>)[field]
  if (field === 'periodDelta') return translate(key, { defaultValue: '本次变化量' })
  if (field === 'initialValue') return translate(key, { defaultValue: '初始值' })
  return translate(key ?? 'engineeringFieldOther')
}

function monitoringTypeDisplayLabel(
  monitoringType: string | undefined,
  locale: string,
  translate: Translate
): string {
  const raw = (monitoringType ?? '').trim()
  const isZh = locale.startsWith('zh')
  if (!raw) return isZh ? '请选择任务类型' : 'Select task type'
  const normalized = raw.toLowerCase()
  if (engineeringTaskTypes.includes(normalized as (typeof engineeringTaskTypes)[number])) {
    return engineeringTaskLabel(normalized, translate)
  }
  const labels: Record<string, [string, string]> = {
    settlement: ['沉降监测', 'Settlement monitoring'],
    displacement: ['位移监测', 'Displacement monitoring'],
    convergence: ['收敛监测', 'Convergence monitoring'],
    alignment: ['轨道平顺性 / 线路几何', 'Track alignment'],
    inclination: ['倾斜 / 测斜监测', 'Inclination monitoring'],
    leveling: ['水准测量', 'Leveling']
  }
  const matched = labels[normalized]
  if (matched) return isZh ? matched[0] : matched[1]
  return raw
}

function controlPackageScenarioHints(pkg: ControlPackageView | null | undefined): {
  hasPlaneObservations?: boolean
  hasHeightObservations?: boolean
  controlDomain?: 'plane' | 'height' | 'dual'
} {
  if (!pkg) return {}
  const hasPlaneObservations =
    pkg.hasPlaneNetwork !== undefined
      ? pkg.hasPlaneNetwork
      : (pkg.planeObservations?.length ?? 0) > 0 || pkg.stationChecks.length > 0
  const hasHeightObservations =
    pkg.hasHeightNetwork !== undefined
      ? pkg.hasHeightNetwork
      : (pkg.heightObservations?.length ?? 0) > 0 || (pkg.levelingFileChecks?.length ?? 0) > 0
  const controlDomain: 'plane' | 'height' | 'dual' | undefined =
    hasPlaneObservations && hasHeightObservations
      ? 'dual'
      : hasHeightObservations && !hasPlaneObservations
        ? 'height'
        : hasPlaneObservations
          ? 'plane'
          : undefined
  return {
    hasPlaneObservations,
    hasHeightObservations,
    ...(controlDomain ? { controlDomain } : {})
  }
}

function statusLabel(status: string, translate: Translate): string {
  const key = ({
    normal: 'engineeringStatusNormal', warning: 'engineeringStatusWarning', alarm: 'engineeringStatusAlarm', control: 'engineeringStatusControl',
    unresolved: 'engineeringStatusUnresolved', rising: 'engineeringStatusRising', falling: 'engineeringStatusFalling', stable: 'engineeringStatusStable',
    unknown: 'engineeringStatusUnknown', imported: 'engineeringStatusImported', validated: 'engineeringStatusValidated', valid: 'engineeringStatusValidated',
    invalid: 'surveyProfessionalFailed', blocked: 'engineeringStatusBlocked', failed: 'engineeringStatusFailed',
    queued: 'engineeringStatusQueued', running: 'engineeringStatusRunning', retrying: 'engineeringStatusRetrying',
    waiting_user: 'engineeringStatusWaitingUser', waiting_approval: 'engineeringStatusWaitingApproval', stalled: 'engineeringStatusStalled',
    needs_attention: 'engineeringStatusNeedsAttention', 'needs-attention': 'engineeringStatusNeedsAttention', stale: 'engineeringStatusStale',
    completed: 'engineeringStatusCompleted', cancelled: 'engineeringStatusCancelled', draft: 'engineeringStatusDraft',
    approved: 'engineeringStatusApproved', archived: 'engineeringStatusArchived'
  } as Record<string, string>)[status]
  return translate(key ?? 'engineeringStatusUnknown')
}

function PanelHeading({ title, description, action }: { title: string; description: string; action?: ReactElement }): ReactElement {
  return <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted/80 px-5 py-3.5">
    <div className="min-w-0"><h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ds-ink">{title}</h2><p className="mt-0.5 text-[12px] leading-5 text-ds-muted">{description}</p></div>
    {action}
  </div>
}

function EmptyState({ title, detail, action }: { title: string; detail: string; action?: ReactElement }): ReactElement {
  return <div className="flex min-h-[280px] flex-col items-center justify-center px-6 py-8 text-center">
    <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-ds-border-muted bg-ds-card shadow-2xs">
      <FileSearch className="h-5 w-5 text-ds-muted" strokeWidth={1.65} />
    </span>
    <h3 className="mt-3.5 text-[15px] font-semibold tracking-[-0.01em] text-ds-ink">{title}</h3>
    <p className="mt-1 max-w-md text-[12.5px] leading-5 text-ds-muted">{detail}</p>
    {action ? <div className="mt-5 w-full flex justify-center">{action}</div> : null}
  </div>
}

function Metric({ label, value, detail, tone = 'neutral' }: { label: string; value: string | number; detail: string; tone?: 'neutral' | 'success' | 'warning' | 'danger' }): ReactElement {
  const toneClass = tone === 'success' ? 'text-emerald-700 dark:text-emerald-300' : tone === 'warning' ? 'text-amber-700 dark:text-amber-300' : tone === 'danger' ? 'text-rose-700 dark:text-rose-300' : 'text-ds-ink'
  const dotClass = tone === 'success' ? 'bg-emerald-500' : tone === 'warning' ? 'bg-amber-500' : tone === 'danger' ? 'bg-rose-500' : 'bg-slate-400 dark:bg-slate-500'
  return <div className="engineering-studio-card px-3.5 py-3">
    <div className="flex items-center gap-1.5">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} />
      <p className="truncate text-[11px] font-medium text-ds-muted">{label}</p>
    </div>
    <p className={`mt-1.5 tabular-nums text-[22px] font-semibold tracking-[-0.02em] leading-7 ${toneClass}`}>{value}</p>
    <p className="mt-1 truncate text-[11px] text-ds-faint">{detail}</p>
  </div>
}

export function EngineeringWorkspaceView({
  workspaceRoot,
  runtimeReady,
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  rightInspectorOpen,
  activePreviewFilePath = null
}: {
  workspaceRoot: string
  runtimeReady: boolean
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
  rightInspectorOpen?: boolean
  activePreviewFilePath?: string | null
}): ReactElement {
  const { t, i18n } = useTranslation('common')
  const locale = i18n.language.startsWith('zh') ? 'zh-CN' : 'en-US'
  const ensureEngineeringThread = useChatStore((state) => state.ensureEngineeringThread)
  const openWrite = useChatStore((state) => state.openWrite)
  const setRoute = useChatStore((state) => state.setRoute)
  const chatThreads = useChatStore((state) => state.threads) ?? []
  const [projects, setProjects] = useState<Project[]>([])
  const [selectedProjectId, setSelectedProjectId] = useState(() => activeEngineeringProjectId())
  const [loadedOverview, setOverview] = useState<Overview | null>(null)
  const overview = loadedOverview?.project.id === selectedProjectId && loadedOverview.project.workspace === workspaceRoot ? loadedOverview : null
  const requestScope = useRef({ workspaceRoot, runtimeReady, projectId: selectedProjectId })
  const overviewRequest = useRef(0)
  const summaryRequest = useRef(0)
  const projectsRequest = useRef(0)
  const invalidateProjectReads = useCallback((): void => {
    requestScope.current = { ...requestScope.current }
    overviewRequest.current++
    summaryRequest.current++
  }, [])
  const invalidateProjectList = useCallback((): void => { projectsRequest.current++ }, [])
  const [surveyNetworks, setSurveyNetworks] = useState<SurveyNetworkSummary[]>([])
  const [surveyAdjustments, setSurveyAdjustments] = useState<SurveyAdjustmentSummary[]>([])
  // Runtime reconnects can briefly return an empty survey read model even
  // though the project still has an admitted source and completed result.
  // Keep the last project-scoped non-empty snapshot so the UI does not lose
  // its source or delivery inputs during that transient window.
  const surveySummarySnapshot = useRef<SurveySummarySnapshot | null>(null)
  const [surveyRefreshToken, setSurveyRefreshToken] = useState(0)
  const [selectedSurveyNetworkId, setSelectedSurveyNetworkId] = useState('')
  const [selectedDatasetId, setSelectedDatasetId] = useState('')
  const [selectedAnalysisId, setSelectedAnalysisId] = useState('')
  const [requestedSurveyAdjustmentIds, setSurveyAdjustmentIds] = useState<string[]>([])
  const [surveyDeformationIds, setSurveyDeformationIds] = useState<string[]>([])
  const stageScope = JSON.stringify([workspaceRoot, selectedProjectId])
  const [tabsByScope, setTabsByScope] = useState<Record<string, TabId>>({})
  const savedTab = readBrowserStorageItem(`workwise.survey.stage.v1:${stageScope}`)
  const tab: TabId = tabsByScope[stageScope] ?? (TABS.some((item) => item.id === savedTab) ? savedTab as TabId : 'dashboard')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [backgroundTab, setBackgroundTab] = useState<TabId>('dashboard')
  const [sourceModes, setSourceModes] = useState<Record<string, 'monitoring' | 'survey'>>({})
  const savedSourceMode = readBrowserStorageItem(`workwise.survey.source-kind.v1:${stageScope}`)
  const sourceMode = sourceModes[stageScope] ?? (savedSourceMode === 'survey' || savedSourceMode === 'monitoring' ? savedSourceMode : ['source', 'survey', 'precision'].includes(tab) ? 'survey' : 'auto')
  const setTab = useCallback((next: TabId, selectedSourceMode?: 'monitoring' | 'survey'): void => {
    setNotice((current) => current && (current.tone === 'success' || current.tone === 'info') ? null : current)
    if (!ADVANCED_TABS.includes(next)) { setBackgroundTab(next); setAdvancedOpen(false) }
    // Generic quality navigation inspects the current task without selecting
    // another source. Imports and exact dataset evidence select monitoring explicitly.
    const mode = selectedSourceMode ?? (['source', 'survey', 'precision'].includes(next) ? 'survey' : ['data', 'analysis'].includes(next) ? 'monitoring' : null) ?? (sourceMode === 'survey' || sourceMode === 'monitoring' ? sourceMode : null)
    if (mode) {
      setSourceModes(current => ({ ...current, [stageScope]: mode }))
      writeBrowserStorageItem(`workwise.survey.source-kind.v1:${stageScope}`, mode)
    }
    setTabsByScope((current) => ({ ...current, [stageScope]: next }))
    writeBrowserStorageItem(`workwise.survey.stage.v1:${stageScope}`, next)
  }, [sourceMode, stageScope])
  const [pendingSurveyFiles, setPendingSurveyFiles] = useState<Record<string, File[]>>({})
  const surveyFileScope = JSON.stringify([workspaceRoot, selectedProjectId])
  const [projectDraft, setProjectDraft] = useState<ProjectDraft | null>(null)
  const [citations, setCitations] = useState<Citation[]>([])
  const [citationSource, setCitationSource] = useState('')
  const [citationType, setCitationType] = useState<Citation['sourceType']>('standard')
  const [citationLocator, setCitationLocator] = useState('')
  const [preview, setPreview] = useState<ReportPreview | null>(null)
  const [discardedPreviewRunId, setDiscardedPreviewRunId] = useState<string | null>(null)
  const [comparisonPreviewBinding, setComparisonPreviewBinding] = useState<{ runId: string; scope: string } | null>(null)
  const [chart, setChart] = useState<Chart | null>(null)
  const [inlineChartSvg, setInlineChartSvg] = useState<string | null>(null)
  const [resultFilter, setResultFilter] = useState<'all' | 'warn-alarm' | 'anomaly'>('all')
  const [fieldSubTab, setFieldSubTab] = useState<'guidance' | 'field-calc' | 'coordinate'>('guidance')
  const [analysisSubTab, setAnalysisSubTab] = useState<'overview' | 'advanced' | 'crossing' | 'alarms'>('overview')
  const [emptyTierFilter, setEmptyTierFilter] = useState<'all' | EngineeringSurveyTierId>('all')
  const [dropActive, setDropActive] = useState(false)
  const [projectParamsOpen, setProjectParamsOpen] = useState(false)
  const [metricsOpen, setMetricsOpen] = useState(false)
  const [advancedQaOpen, setAdvancedQaOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [workbenchBusy, setWorkbenchBusy] = useState(false)
  const isBusy = busy || workbenchBusy
  const [notice, setNotice] = useState<Notice | null>(null)
  const [aiOpen, setAiOpen] = useState(true)
  const aiTriggerRef = useRef<HTMLButtonElement>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const folderImportInputRef = useRef<HTMLInputElement>(null)
  const appendEpochInputRef = useRef<HTMLInputElement>(null)
  const folderImportTargetsCurrentRef = useRef(false)
  const [controlPackageInfo, setControlPackageInfo] = useState<{
    package: ControlPackageView | null
    unmergedStationFileCount: number
    unmergedStationNames: string[]
  } | null>(null)
  const [forceLegacySingleSurvey, setForceLegacySingleSurvey] = useState(false)
  const [guidedActiveStep, setGuidedActiveStep] = useState<1 | 2 | 3 | 4 | 5>(1)
  const [guidedStepRequest, setGuidedStepRequest] = useState<{ step: 1 | 2 | 3 | 4 | 5; nonce: number } | null>(null)
  const importingRef = useRef(false)
  const [importKind, setImportKind] = useState<EngineeringImportKind>('auto')
  const creatingProject = useRef(false)
  const [selectedSurveyNetworkRevision, setSelectedSurveyNetworkRevision] = useState<number | undefined>()
  const workspaceElement = useRef<HTMLDivElement>(null)
  const focusedEvidence = useRef<EngineeringEvidenceNavigationTarget | null>(null)
  const [evidenceNavigation, setEvidenceNavigation] = useState<EngineeringEvidenceNavigationTarget | null>(null)
  const navigationContext = useMemo<EngineeringNavigationContext | null>(() => overview ? { workspaceRoot, project: overview.project, networks: surveyNetworks, adjustments: surveyAdjustments, datasets: overview.datasets, analyses: overview.analyses, manifests: overview.manifests } : null, [overview, workspaceRoot, surveyNetworks, surveyAdjustments])
  const openEvidence = (target: EngineeringEvidenceNavigationTarget): void => {
    if (!navigationContext || !navigationTargetIsCurrent(navigationContext, target)) {
      setNotice({ tone: 'warning', message: t('engineeringEvidenceUnavailable') })
      return
    }
    setEvidenceNavigation({ ...target })
    if (target.kind === 'survey') setTab(target.section === 'result' ? 'precision' : 'source')
    else if (target.kind === 'dataset') { setSelectedDatasetId(target.datasetId); setTab(target.findingId ? 'quality' : 'data', 'monitoring') }
    else if (target.kind === 'analysis') { setSelectedDatasetId(target.datasetId); setSelectedAnalysisId(target.analysisId); setTab('analysis') }
    else setTab('review')
  }
  const selectMonitoringDataset = useCallback((datasetId: string): void => {
    setSelectedDatasetId(datasetId)
    setSourceModes(current => ({ ...current, [stageScope]: 'monitoring' }))
    writeBrowserStorageItem(`workwise.survey.source-kind.v1:${stageScope}`, 'monitoring')
  }, [stageScope])
  useEffect(() => {
    if (!evidenceNavigation || evidenceNavigation.kind === 'survey' || !workspaceElement.current) return
    if (!navigationContext || !navigationTargetIsCurrent(navigationContext, evidenceNavigation)) {
      setEvidenceNavigation(null)
      setNotice({ tone: 'warning', message: t('engineeringEvidenceUnavailable') })
      return
    }
    if (focusedEvidence.current === evidenceNavigation) return
    const key = evidenceNavigation.kind === 'dataset'
      ? JSON.stringify([evidenceNavigation.findingId ? 'finding' : 'dataset', evidenceNavigation.findingId ?? evidenceNavigation.datasetId])
      : evidenceNavigation.kind === 'analysis' ? JSON.stringify(['analysis', evidenceNavigation.analysisId]) : JSON.stringify(['artifact', evidenceNavigation.manifestId, evidenceNavigation.outputPath])
    if (focusEvidenceElement(workspaceElement.current, key)) focusedEvidence.current = evidenceNavigation
  }, [evidenceNavigation, navigationContext, tab, t])
  const handleSurveyNetworkSelected = useCallback((id: string | null, revision?: number): void => {
    setSelectedSurveyNetworkRevision(revision)
    setSelectedSurveyNetworkId(id ?? '')
  }, [])

  const selectProject = useCallback((projectId: string): void => {
    // Reopening a thread in the current task must not erase its loaded summary
    // or preview: no project-id change will trigger a reload in that case.
    if (projectId === selectedProjectId) return
    leaveEngineeringJourney()
    overviewRequest.current++
    summaryRequest.current++
    requestScope.current = { ...requestScope.current, projectId }
    setSelectedProjectId(projectId)
    setOverview(null)
    setProjectDraft(null)
    setSelectedDatasetId('')
    setSelectedAnalysisId('')
    setSelectedSurveyNetworkRevision(undefined)
    setNotice(null)
    setEvidenceNavigation(null)
    setSurveyAdjustmentIds([])
    setSurveyDeformationIds([])
    setSurveyNetworks([])
    setSurveyAdjustments([])
    setControlPackageInfo(null)
    setForceLegacySingleSurvey(false)
    setSelectedSurveyNetworkId('')
    setPreview(null)
    setDiscardedPreviewRunId(null)
    setComparisonPreviewBinding(null)
    setChart(null)
    setProjectParamsOpen(false)
  }, [selectedProjectId])

  useEffect(() => {
    if (!selectedProjectId) return
    setActiveEngineeringProject(selectedProjectId)
    window.dispatchEvent(new CustomEvent('workwise:engineering-active-project-changed'))
  }, [selectedProjectId])

  useLayoutEffect(() => {
    requestScope.current = { workspaceRoot, runtimeReady, projectId: selectedProjectId }
    // Invalidate even A -> B -> A requests before passive loads can complete.
    invalidateProjectReads()
    creatingProject.current = false
    setBusy(false)
    return invalidateProjectReads
  }, [workspaceRoot, runtimeReady, selectedProjectId, invalidateProjectReads])

  useLayoutEffect(() => {
    surveySummarySnapshot.current = null
    setSurveyNetworks([])
    setSurveyAdjustments([])
    setControlPackageInfo(null)
    setForceLegacySingleSurvey(false)
    setSelectedSurveyNetworkId('')
    setSelectedSurveyNetworkRevision(undefined)
    setEvidenceNavigation(null)
  }, [workspaceRoot, selectedProjectId])

  useLayoutEffect(() => {
    invalidateProjectList()
    return invalidateProjectList
  }, [workspaceRoot, runtimeReady, invalidateProjectList])

  useLayoutEffect(() => {
    setProjects([])
    setSelectedProjectId(activeEngineeringProjectId())
    setOverview(null)
    setSurveyNetworks([])
    setSurveyAdjustments([])
    setControlPackageInfo(null)
    setForceLegacySingleSurvey(false)
    setSelectedSurveyNetworkId('')
    setProjectDraft(null)
    setSelectedDatasetId('')
    setSelectedAnalysisId('')
    setSurveyAdjustmentIds([])
    setSurveyDeformationIds([])
    setPreview(null)
    setDiscardedPreviewRunId(null)
    setComparisonPreviewBinding(null)
    setChart(null)
    setNotice(null)
  }, [workspaceRoot])

  const loadOverview = useCallback(async (projectId: string, preserveDraft = false): Promise<Overview | undefined> => {
    if (!runtimeReady || !projectId || requestScope.current.workspaceRoot !== workspaceRoot || !requestScope.current.runtimeReady || requestScope.current.projectId !== projectId) return
    const token = ++overviewRequest.current
    try {
      const next = await runtimeRequest<Overview>(`/v1/engineering/projects/${projectId}/overview`)
      if (token !== overviewRequest.current || !next?.project || next.project.id !== projectId || next.project.workspace !== workspaceRoot) return
      setOverview(next)
      if (!preserveDraft) setProjectDraft(projectToDraft(next.project))
      setSelectedDatasetId((current) => next.datasets.some((dataset) => dataset.id === current) ? current : next.datasets[0]?.id ?? '')
      setSelectedAnalysisId((current) => next.analyses.some((analysis) => analysis.id === current) ? current : next.analyses.find((analysis) => analysis.algorithmVersion === ENGINEERING_ANALYSIS_ALGORITHM_VERSION)?.id ?? '')
      return next
    } catch (error) {
      if (token !== overviewRequest.current) return
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    }
  }, [locale, runtimeReady, workspaceRoot])

  const loadSurveySummary = useCallback(async (projectId: string): Promise<void> => {
    if (!runtimeReady || !projectId || requestScope.current.workspaceRoot !== workspaceRoot || !requestScope.current.runtimeReady || requestScope.current.projectId !== projectId) return
    const token = ++summaryRequest.current
    try {
      const [networkResult, adjustmentResult, packageResult] = await Promise.all([
        runtimeRequest<{ networks: SurveyNetworkSummary[] }>(`/v1/engineering/survey/networks?projectId=${encodeURIComponent(projectId)}`),
        runtimeRequest<{ adjustments: SurveyAdjustmentSummary[] }>(`/v1/engineering/adjustments?projectId=${encodeURIComponent(projectId)}`),
        runtimeRequest<{
          package: ControlPackageView | null
          unmergedStationFileCount: number
          unmergedStationNames: string[]
        }>(`/v1/engineering/survey/projects/${encodeURIComponent(projectId)}/package`).catch(() => null)
      ])
      if (token !== summaryRequest.current) return
      if (packageResult) setControlPackageInfo(packageResult)
      const scope = JSON.stringify([workspaceRoot, projectId])
      const returnedNetworks = Array.isArray(networkResult.networks) ? networkResult.networks : []
      const returnedAdjustments = Array.isArray(adjustmentResult.adjustments) ? adjustmentResult.adjustments : []
      const previous = surveySummarySnapshot.current?.scope === scope ? surveySummarySnapshot.current : null
      // An empty successful response is not authoritative during reconnect:
      // retain each part of the most recent valid snapshot independently so a
      // delayed network or adjustment read cannot erase delivery readiness.
      const networks = returnedNetworks.length || !previous ? returnedNetworks : previous.networks
      const adjustments = returnedAdjustments.length || !previous ? returnedAdjustments : previous.adjustments
      if (networks.length || adjustments.length) surveySummarySnapshot.current = { scope, networks, adjustments }
      setSurveyNetworks(networks)
      setSurveyAdjustments(adjustments)
      setSelectedSurveyNetworkId((current) => networks.some((network) => network.id === current) ? current : networks[0]?.id ?? '')
    } catch (error) {
      if (token !== summaryRequest.current) return
      // Survey is an optional companion to the monitoring chain. Keep the
      // existing overview usable when its read model is unavailable. The
      // previous successful snapshot must remain visible: clearing it here
      // makes a transient read failure look like a brand-new task while the
      // overview and delivery records still show a completed result.
    }
  }, [runtimeReady, workspaceRoot])

  const loadProjects = useCallback(async (): Promise<void> => {
    if (!runtimeReady || !requestScope.current.runtimeReady || requestScope.current.workspaceRoot !== workspaceRoot) return
    const token = ++projectsRequest.current
    try {
      const result = await runtimeRequest<{ projects: Project[] }>('/v1/engineering/projects')
      if (token !== projectsRequest.current) return
      const workspaceProjects = result.projects.filter(
        (project) => project.workspace === workspaceRoot && project.archived !== true
      )
      setProjects(workspaceProjects)
      setSelectedProjectId((current) => chooseEngineeringProjectId(current, workspaceProjects, activeEngineeringProjectId()))
    } catch (error) {
      if (token !== projectsRequest.current) return
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    }
  }, [locale, runtimeReady, workspaceRoot])

  useEffect(() => { void loadProjects() }, [loadProjects])
  useEffect(() => { void loadOverview(selectedProjectId) }, [loadOverview, selectedProjectId])
  useEffect(() => { void loadSurveySummary(selectedProjectId) }, [loadSurveySummary, selectedProjectId])
  // A Survey panel can import or switch a network without changing the
  // classic route. Refresh the compact read model so the summary strip never
  // renders stale metadata for the newly selected network.
  useEffect(() => {
    if (!selectedSurveyNetworkId || !selectedProjectId) return
    void loadSurveySummary(selectedProjectId)
  }, [loadSurveySummary, selectedProjectId, selectedSurveyNetworkId, selectedSurveyNetworkRevision])
  useEffect(() => {
    if (!runtimeReady || !selectedProjectId) return
    const selectedProject = projects.find((project) => project.id === selectedProjectId)
    if (!selectedProject) return
    const pkgCreatedAt =
      controlPackageInfo?.package?.projectId === selectedProject.id
        ? controlPackageInfo.package.createdAt
        : undefined
    if (pkgCreatedAt) {
      void ensureEngineeringThread(selectedProject.id, workspaceRoot, `Survey AI · ${selectedProject.name}`, {
        freshAfterIso: pkgCreatedAt,
        projectName: selectedProject.name
      })
    } else {
      void ensureEngineeringThread(selectedProject.id, workspaceRoot, `Survey AI · ${selectedProject.name}`)
    }
  }, [controlPackageInfo?.package?.createdAt, controlPackageInfo?.package?.projectId, ensureEngineeringThread, projects, runtimeReady, selectedProjectId, workspaceRoot])
  useEffect(() => {
    const openRequestedProject = (): void => {
      const projectId = consumeRequestedEngineeringProject()
      if (!projectId) return
      selectProject(projectId)
    }
    window.addEventListener('workwise:engineering-open-project', openRequestedProject)
    const openAiCommand = (): void => {
      setAiOpen(true)
      setTab('dashboard')
    }
    window.addEventListener('workwise:engineering-open-ai', openAiCommand)
    openRequestedProject()
    return () => {
      window.removeEventListener('workwise:engineering-open-project', openRequestedProject)
      window.removeEventListener('workwise:engineering-open-ai', openAiCommand)
    }
  }, [selectProject, setTab])

  const activeDataset = useMemo(
    () => sourceMode === 'survey' ? null : overview?.datasets.find((dataset) => dataset.id === selectedDatasetId) ?? overview?.datasets[0] ?? null,
    [overview?.datasets, selectedDatasetId, sourceMode]
  )
  const activeAnalysis = useMemo(
    () => overview?.analyses.find((analysis) => analysis.id === selectedAnalysisId && analysis.datasetId === activeDataset?.id)
      ?? overview?.analyses.find((analysis) => analysis.datasetId === activeDataset?.id && analysis.algorithmVersion === ENGINEERING_ANALYSIS_ALGORITHM_VERSION)
      ?? null,
    [activeDataset?.id, overview?.analyses, selectedAnalysisId]
  )
  const openFindings = activeDataset?.findings.filter((finding) => finding.status === 'open') ?? []
  const blockingFindings = openFindings.filter((finding) => finding.severity === 'blocking')
  const warningFindings = openFindings.filter((finding) => finding.severity === 'warning')
  const acceptedWarnings = activeDataset?.findings.filter((finding) => finding.severity === 'warning' && finding.status === 'accepted').length ?? 0
  const analysisCounts = useMemo(() => {
    const initial: Record<AnalysisResult['thresholdStatus'], number> = { normal: 0, warning: 0, alarm: 0, control: 0, unresolved: 0 }
    for (const result of activeAnalysis?.results ?? []) initial[monitoringThresholdStatus(result)] += 1
    return initial
  }, [activeAnalysis])
  const latestManifest = overview?.manifests[0] ?? null
  const latestRun = overview?.runs[0] ?? null
  const supersededNetworkIdSet = useMemo(
    () => new Set(controlPackageInfo?.package?.supersededNetworkIds ?? []),
    [controlPackageInfo?.package?.supersededNetworkIds]
  )
  const visibleSurveyNetworks = useMemo(
    () => (supersededNetworkIdSet.size ? surveyNetworks.filter((item) => !supersededNetworkIdSet.has(item.id)) : surveyNetworks),
    [supersededNetworkIdSet, surveyNetworks]
  )
  const activeSurveyNetwork = sourceMode === 'monitoring' ? null : controlPackageInfo?.package?.activeNetworkId
    ? surveyNetworks.find((network) => network.id === controlPackageInfo.package!.activeNetworkId) ?? visibleSurveyNetworks[0] ?? null
    : selectedSurveyNetworkId
      ? visibleSurveyNetworks.find((network) => network.id === selectedSurveyNetworkId) ?? visibleSurveyNetworks[0] ?? null
      : visibleSurveyNetworks[0] ?? null
  const useGuidedControlWorkbench = Boolean(
    !forceLegacySingleSurvey &&
    controlPackageInfo !== null &&
    'package' in controlPackageInfo &&
    (Boolean(controlPackageInfo.package) ||
      (controlPackageInfo.unmergedStationFileCount ?? 0) > 0 ||
      (surveyNetworks.length === 0 && overview?.project.taskType !== 'deformation'))
  )
  const activeSurveyNetworkReferencesReady = activeSurveyNetwork ? surveyNetworkReferencesReady(activeSurveyNetwork) : false
  const surveyAdjustmentIsAdmitted = (item: SurveyAdjustmentSummary): boolean => {
    const network = surveyNetworks.find((candidate) => candidate.id === item.run.networkId)
    return Boolean(network && item.run.status === 'completed' && item.result?.validation === 'valid' && item.sourceEligibility?.eligible === true && surveyNetworkReferencesReady(network))
  }
  // A project's saved datum describes the task until a network exists. Once
  // selected, the network's own missing datum must remain visibly unresolved.
  const surveySummaryDatum = activeSurveyNetwork ?? overview?.project.taskContext
  const latestSurveyAdjustment = surveyAdjustments.find((item) => item.run.networkId === activeSurveyNetwork?.id) ?? null
  // Restore a completed one-off result after remount/restart. Admission comes
  // from the current Runtime read model; missing or revoked admission fails closed.
  const surveyAdjustmentIds = surveyAdjustments.filter((item) =>
    (requestedSurveyAdjustmentIds.includes(item.run.id) || item === latestSurveyAdjustment)
    && surveyAdjustmentIsAdmitted(item)
  ).map((item) => item.run.id)
  const hasSurveyDeliveryInputs = surveyAdjustmentIds.length > 0 || surveyDeformationIds.length > 0
  const hasDeliveryInputs = Boolean(activeDataset || hasSurveyDeliveryInputs)
  const hasDeliveryAnalysis = Boolean(activeDataset ? activeAnalysis : hasSurveyDeliveryInputs)
  const comparisonInputScope = JSON.stringify([workspaceRoot, overview?.project, surveyNetworks, surveyAdjustments])
  const liveComparisonInputScope = useRef(comparisonInputScope)
  liveComparisonInputScope.current = comparisonInputScope
  const displayedPreview = preview ?? (overview?.latestPreview?.run.status === 'completed' && overview.latestPreview.run.id !== latestManifest?.runId && overview.latestPreview.run.id !== discardedPreviewRunId ? overview.latestPreview : null)
  const previewComparisons = displayedPreview?.segmentComparisons ?? []
  const comparisonAdjustmentIds = [...new Set(previewComparisons.flatMap(item => [item.referenceAdjustmentId, item.currentAdjustmentId]))]
  const comparisonInputsAdmitted = previewComparisons.length > 0
    && previewComparisons.every(item => item.projectId === overview?.project.id && item.referenceAdjustmentId !== item.currentAdjustmentId)
    && comparisonAdjustmentIds.every(id => surveyAdjustments.some(item => item.run.id === id && surveyAdjustmentIsAdmitted(item)))
    && Boolean(displayedPreview?.adjustments && comparisonAdjustmentIds.length === displayedPreview.adjustments.length
      && displayedPreview.adjustments.every(item => comparisonAdjustmentIds.includes(item.runId) && item.validation === 'valid')
      && new Set(displayedPreview.adjustments.map(item => item.runId)).size === comparisonAdjustmentIds.length)
  const comparisonPreviewCurrent = comparisonInputsAdmitted && comparisonPreviewBinding !== null && comparisonPreviewBinding.runId === displayedPreview?.run.id && comparisonPreviewBinding.scope === comparisonInputScope
  const comparisonPreviewStale = previewComparisons.length > 0 && !comparisonPreviewCurrent
  useEffect(() => {
    if (!preview && displayedPreview && comparisonInputsAdmitted && comparisonPreviewBinding?.runId !== displayedPreview.run.id) {
      setComparisonPreviewBinding({ runId: displayedPreview.run.id, scope: comparisonInputScope })
    }
  }, [preview, displayedPreview, comparisonInputsAdmitted, comparisonPreviewBinding?.runId, comparisonInputScope])
  const surveySourceDisposition = activeSurveyNetwork?.sourceFile?.disposition
  const surveyPointCount = activeSurveyNetwork?.knownPoints && activeSurveyNetwork?.unknownPoints
    ? new Set([...activeSurveyNetwork.knownPoints, ...activeSurveyNetwork.unknownPoints].map((point) => point.id)).size
    : activeSurveyNetwork?.sourceFile?.summary?.pointCount
  const surveyStationCount = activeSurveyNetwork?.sourceFile?.summary?.stationCount
    ?? (activeSurveyNetwork?.observations?.length
      ? new Set(activeSurveyNetwork.observations.map((item) => item.station ?? item.from).filter(Boolean)).size
      : undefined)
  const surveyObservationCount = activeSurveyNetwork?.sourceFile?.summary?.observationCount
    ?? activeSurveyNetwork?.observations?.length
  const surveyClosure = latestSurveyAdjustment?.result?.closure
  const surveyClosureKey = selectSurveyClosureKey(activeSurveyNetwork?.networkType, surveyClosure)
  const surveyClosureValue = surveyClosureKey ? surveyClosure?.[surveyClosureKey] : undefined
  const surveyClosureUnit = surveyClosureKey ? latestSurveyAdjustment?.result?.closureUnits?.[surveyClosureKey] : undefined
  const surveyPrecision = latestSurveyAdjustment?.result?.precision
  const surveyHasBlockingAdmission = latestSurveyAdjustment?.sourceEligibility?.eligible === false
    || Boolean(activeSurveyNetwork && !activeSurveyNetworkReferencesReady)
    || latestSurveyAdjustment?.result?.validation === 'invalid' || latestSurveyAdjustment?.run.status === 'failed'
  const surveyDatumGateBlocked = Boolean(activeSurveyNetwork && !activeSurveyNetworkReferencesReady)
  const surveyHistoricalResultAvailable = Boolean(latestSurveyAdjustment?.run.status === 'completed' && latestSurveyAdjustment.result?.validation === 'valid')

  const refreshCurrent = async (preserveDraft = false): Promise<void> => {
    const operationScope = requestScope.current
    if (selectedProjectId) {
      await Promise.all([loadProjects(), loadOverview(selectedProjectId, preserveDraft), loadSurveySummary(selectedProjectId)])
    }
    else await loadProjects()
    if (operationScope !== requestScope.current) return
    setSurveyRefreshToken((value) => value + 1)
    window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
    if (!preserveDraft) setNotice({ tone: 'info', message: t('engineeringNoticeRefreshed') })
  }

  const createProject = useCallback(async (preset?: EngineeringProjectTemplatePreset | null): Promise<void> => {
    if (!runtimeReady || busy || creatingProject.current) return
    creatingProject.current = true
    const operationScope = requestScope.current
    setBusy(true)
    try {
      const effectiveTaskType = preset?.taskType ?? 'deformation'
      const effectiveMonitoringType = preset?.monitoringType ?? 'settlement'
      const effectiveUnit = preset?.unit ?? 'mm'
      const thresholds: Record<string, number> = {}
      if (preset?.warningThreshold !== undefined) thresholds.warning = preset.warningThreshold
      else if (!preset) thresholds.warning = 10
      if (preset?.alarmThreshold !== undefined) thresholds.alarm = preset.alarmThreshold
      else if (!preset) thresholds.alarm = 20
      const taskContext =
        preset?.scenarioId || preset?.surveyTier || preset?.standardCode
          ? {
              ...(preset.surveyTier ? { surveyTier: preset.surveyTier } : {}),
              ...(preset.scenarioId ? { scenarioId: preset.scenarioId } : {}),
              ...(preset.standardCode ? { standard: preset.standardCode } : {}),
              ...(preset.defaultPlaneGrade ? { measurementGrade: preset.defaultPlaneGrade } : {})
            }
          : undefined
      const result = await runtimeRequest<{ project: Project }>('/v1/engineering/projects', 'POST', {
        name: preset?.name ?? t('engineeringDefaultJobName'),
        taskType: effectiveTaskType,
        ...(taskContext ? { taskContext } : {}),
        monitoringType: effectiveMonitoringType,
        unit: effectiveUnit,
        signConvention: 'positive',
        ...(Object.keys(thresholds).length ? { thresholds } : {}),
        workspace: workspaceRoot,
        expectedRevision: 0,
        idempotencyKey: `engineering-project-${Date.now()}`
      })
      if (operationScope !== requestScope.current) return
      if (result.project.workspace !== workspaceRoot) return
      projectsRequest.current++
      setProjects((current) => [result.project, ...current.filter((project) => project.id !== result.project.id)])
      creatingProject.current = false
      setBusy(false)
      selectProject(result.project.id)
      beginEngineeringJourney()
      setOverview({ project: result.project, datasets: [], analyses: [], runs: [], manifests: [] })
      setProjectDraft(projectToDraft(result.project))
      setPreview(null)
      setChart(null)
      setInlineChartSvg(null)
      const createdScope = JSON.stringify([workspaceRoot, result.project.id])
      const initialTab: TabId = 'dashboard'
      const initialSourceMode: 'monitoring' | 'survey' = result.project.taskType === 'deformation' ? 'monitoring' : 'survey'
      setSourceModes((current) => ({ ...current, [createdScope]: initialSourceMode }))
      writeBrowserStorageItem(`workwise.survey.source-kind.v1:${createdScope}`, initialSourceMode)
      setTabsByScope((current) => ({ ...current, [createdScope]: initialTab }))
      writeBrowserStorageItem(`workwise.survey.stage.v1:${createdScope}`, initialTab)
      setAiOpen(true)
      window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
      setNotice({ tone: 'success', message: t('engineeringNoticeJobCreated') })
    } catch (error) {
      if (operationScope !== requestScope.current) return
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally { if (operationScope === requestScope.current) { creatingProject.current = false; setBusy(false) } }
  }, [locale, runtimeReady, busy, selectProject, t, workspaceRoot])

  useEffect(() => {
    // Creation is an event, not persistent state replayed when the selected
    // project, language or Runtime readiness changes.
    const requestCreateProject = (event: Event): void => {
      const detail = (event as CustomEvent<EngineeringProjectTemplatePreset | null>).detail
      void createProject(detail ?? null)
    }
    window.addEventListener('workwise:engineering-create-project', requestCreateProject)
    return () => window.removeEventListener('workwise:engineering-create-project', requestCreateProject)
  }, [createProject])

  const saveProject = async (): Promise<void> => {
    if (!runtimeReady || !overview || !projectDraft) return
    if (!validEngineeringReportPeriod(projectDraft.reportPeriod)) {
      setNotice({ tone: 'error', message: t('engineeringReportPeriodInvalid') })
      return
    }
    const operationScope = requestScope.current
    setBusy(true)
    try {
      const project = await runtimeRequest<{ project: Project }>(`/v1/engineering/projects/${overview.project.id}`, 'PATCH', {
        ...(projectDraft.taskContext ? { taskContext: projectDraft.taskContext } : {}),
        name: projectDraft.name.trim(), ...(projectDraft.taskType ? { taskType: projectDraft.taskType } : {}), monitoringType: projectDraft.monitoringType.trim(), unit: projectDraft.unit.trim(), signConvention: projectDraft.signConvention.trim(),
        thresholds: parseThresholds(projectDraft.thresholdsText, t), reportPeriod: projectDraft.reportPeriod,
        expectedRevision: overview.project.revision, idempotencyKey: `engineering-project-save-${overview.project.id}-${overview.project.revision}`
      })
      if (operationScope !== requestScope.current) return
      if (project.project.id !== overview.project.id || project.project.workspace !== workspaceRoot) return
      overviewRequest.current++
      projectsRequest.current++
      setOverview((current) => current?.project.id === project.project.id ? { ...current, project: project.project } : current)
      setProjects((current) => current.map((item) => item.id === project.project.id ? project.project : item))
      setProjectDraft(projectToDraft(project.project))
      setProjectParamsOpen(false)
      window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
      setNotice({ tone: 'success', message: t('engineeringNoticeProjectSaved') })
    } catch (error) {
      if (operationScope !== requestScope.current) return
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally { if (operationScope === requestScope.current) setBusy(false) }
  }

  const importDataset = async (file: File): Promise<boolean> => {
    if (!runtimeReady || !overview) return false
    const operationScope = requestScope.current
    setBusy(true)
    try {
      const dataBase64 = await fileToBase64(file, t)
      if (operationScope !== requestScope.current) return false
      const result = await runtimeRequest<{ dataset: Dataset }>('/v1/engineering/datasets/import', 'POST', {
        projectId: overview.project.id, name: file.name, dataBase64,
        expectedRevision: overview.project.revision, idempotencyKey: `engineering-import-${overview.project.id}-${overview.project.revision}-${file.name}-${file.size}-${file.lastModified}`
      })
      if (operationScope !== requestScope.current) return false
      setSelectedDatasetId(result.dataset.id)
      // Preserve the imported record even when preflight fails; retry is safe.
      setTab('quality', 'monitoring')
      const refreshed = await loadOverview(overview.project.id)
      if (operationScope !== requestScope.current) return false
      // An idempotent import may return its original revision even after
      // later checks. Validate the current record from the refreshed overview.
      const imported = refreshed?.datasets.find(dataset => dataset.id === result.dataset.id) ?? result.dataset
      const checked = await runtimeRequest<{ dataset: Dataset }>(`/v1/engineering/datasets/${imported.id}/validate`, 'POST', { expectedRevision: imported.revision, idempotencyKey: `engineering-validate-${imported.id}-${imported.revision}` })
      if (operationScope !== requestScope.current) return false
      replaceDataset(checked.dataset)
      setNotice({ tone: checked.dataset.findings.some(finding => finding.severity === 'blocking' && finding.status === 'open') ? 'warning' : 'success', message: t('engineeringNoticeDatasetImported', { name: file.name, count: result.dataset.observationCount }) })
      return true
    } catch (error) {
      if (operationScope !== requestScope.current) return false
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
      return false
    } finally { if (operationScope === requestScope.current) setBusy(false) }
  }

  const mergeMonitoringEpochFiles = async (
    files: File[],
    targetProject?: Project,
    baseDatasetIds?: string[]
  ): Promise<boolean> => {
    const project = targetProject ?? overview?.project
    if (!runtimeReady || !project) return false
    const operationScope = requestScope.current
    setBusy(true)
    try {
      const encodedFiles = await Promise.all(
        files.map(async (f) => ({
          name: f.name,
          dataBase64: await fileToBase64(f, t)
        }))
      )
      if (operationScope !== requestScope.current) return false
      const totalCount = (baseDatasetIds?.length ?? 0) + encodedFiles.length
      const result = await runtimeRequest<{ dataset: Dataset }>('/v1/engineering/datasets/merge', 'POST', {
        projectId: project.id,
        name: `merged-${totalCount}-epochs.json`,
        ...(baseDatasetIds?.length ? { datasetIds: baseDatasetIds } : {}),
        ...(encodedFiles.length ? { files: encodedFiles } : {}),
        expectedRevision: project.revision,
        idempotencyKey: `engineering-merge-${project.id}-${Date.now()}`
      })
      if (operationScope !== requestScope.current) return false
      setSelectedDatasetId(result.dataset.id)
      setTab('quality', 'monitoring')
      await loadOverview(project.id)
      if (operationScope !== requestScope.current) return false
      setNotice({
        tone: result.dataset.findings.some((finding) => finding.severity === 'blocking' && finding.status === 'open') ? 'warning' : 'success',
        message: locale.startsWith('zh')
          ? `已合并 ${totalCount} 份监测期次台账，生成 ${result.dataset.observationCount} 条按时间排序的观测记录。`
          : `Merged ${totalCount} monitoring epoch sources (${result.dataset.observationCount} sorted observations).`
      })
      return true
    } catch (error) {
      if (operationScope !== requestScope.current) return false
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
      return false
    } finally {
      if (operationScope === requestScope.current) setBusy(false)
    }
  }

  const replaceDataset = (dataset: Dataset): void => {
    setOverview((current) => current ? { ...current, datasets: current.datasets.map((item) => item.id === dataset.id ? dataset : item) } : current)
  }

  const validateDataset = async (): Promise<void> => {
    if (!runtimeReady || !activeDataset) return
    const operationScope = requestScope.current
    setBusy(true)
    try {
      const result = await runtimeRequest<{ dataset: Dataset }>(`/v1/engineering/datasets/${activeDataset.id}/validate`, 'POST', {
        expectedRevision: activeDataset.revision, idempotencyKey: `engineering-validate-${activeDataset.id}-${activeDataset.revision}`
      })
      if (operationScope !== requestScope.current) return
      replaceDataset(result.dataset)
      setNotice({ tone: result.dataset.findings.some((finding) => finding.status === 'open' && finding.severity === 'blocking') ? 'warning' : 'success', message: t('engineeringNoticeValidationComplete') })
    } catch (error) {
      if (operationScope !== requestScope.current) return
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally { if (operationScope === requestScope.current) setBusy(false) }
  }

  const acceptWarnings = async (): Promise<void> => {
    if (!runtimeReady || busy || !activeDataset || blockingFindings.length) return
    const operationScope = requestScope.current
    let dataset = activeDataset
    recordEngineeringUsage('primaryActions')
    setBusy(true)
    try {
      // Use each returned revision, so partial completion can be retried safely.
      for (const finding of warningFindings) {
        const result = await runtimeRequest<{ dataset: Dataset }>(`/v1/engineering/datasets/${dataset.id}/findings/${finding.id}/accept`, 'POST', {
          expectedRevision: dataset.revision, idempotencyKey: `engineering-accept-${dataset.id}-${finding.id}-${dataset.revision}`
        })
        if (operationScope !== requestScope.current) return
        dataset = result.dataset
        replaceDataset(dataset)
      }
      setNotice({ tone: 'success', message: t('engineeringNoticeWarningAccepted') })
    } catch (error) {
      if (operationScope === requestScope.current) { recordEngineeringJourneyFailure(); setNotice({ tone: 'error', message: engineeringUserError(error, locale) }) }
    } finally { if (operationScope === requestScope.current) setBusy(false) }
  }

  const importFiles = async (
    files: File[],
    importOptions?: { folderName?: string; isFolderImport?: boolean; targetCurrentProject?: boolean }
  ): Promise<void> => {
    if (!overview || !runtimeReady || busy || importingRef.current) return
    importingRef.current = true
    const importStarted = performance.now()
    recordEngineeringUsage('primaryActions')
    const operationScope = requestScope.current
    const surveyFiles: File[] = []
    const monitoringFiles: File[] = []
    let importedMonitoring = 0
    let activeProject = overview.project
    try {
      const folderLooksLikeControlPackage = shouldImportAsControlNetworkPackage(files, importOptions?.isFolderImport)
      const activeProjectHasAiHistory = chatThreads.some(
        (th) =>
          th.domain === 'engineering' &&
          th.projectId === activeProject.id &&
          th.archived !== true &&
          (th.messageCount ?? 0) > 0
      )
      const shouldSpawnDedicatedProjectForFolder =
        Boolean(importOptions?.isFolderImport) &&
        !importOptions?.targetCurrentProject &&
        folderLooksLikeControlPackage &&
        (overview.datasets.length > 0 ||
          surveyNetworks.length > 0 ||
          Boolean(controlPackageInfo?.package) ||
          activeProject.taskType === 'deformation' ||
          activeProjectHasAiHistory)
      if (shouldSpawnDedicatedProjectForFolder) {
        const inferredFolderName =
          inferEngineeringProjectNameFromFiles(files, importOptions?.folderName) ||
          importOptions?.folderName?.trim() ||
          (locale.startsWith('zh') ? '轨道控制网工程' : 'Control Network Project')
        const created = await runtimeRequest<{ project: Project }>('/v1/engineering/projects', 'POST', {
          name: inferredFolderName,
          taskType: 'control-network',
          monitoringType: 'control-network',
          unit: 'm',
          signConvention: 'positive',
          workspace: workspaceRoot,
          expectedRevision: 0,
          idempotencyKey: `engineering-folder-project-${Date.now()}`
        })
        if (operationScope !== requestScope.current) return
        if (created.project.workspace === workspaceRoot) {
          activeProject = created.project
          projectsRequest.current++
          setProjects((current) => [created.project, ...current.filter((p) => p.id !== created.project.id)])
          selectProject(created.project.id)
          setOverview({ project: created.project, datasets: [], analyses: [], runs: [], manifests: [] })
          setProjectDraft(projectToDraft(created.project))
          window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
        }
      }
      for (const file of files) {
        if (/^(?:\.DS_Store|Thumbs\.db|desktop\.ini|~\$.*)$/i.test(file.name) || file.name.startsWith('._')) continue
        const kind = await engineeringImportKind(file, importKind, activeProject.taskType)
        if (operationScope !== requestScope.current) return
        if (kind === 'monitoring' && !shouldImportAsControlNetworkPackage(files, importOptions?.isFolderImport)) {
          monitoringFiles.push(file)
        } else {
          surveyFiles.push(file)
        }
      }
      if (monitoringFiles.length === 1) {
        if (await importDataset(monitoringFiles[0]!)) importedMonitoring++
      } else if (monitoringFiles.length >= 2) {
        if (await mergeMonitoringEpochFiles(monitoringFiles, activeProject)) {
          importedMonitoring += monitoringFiles.length
        }
      }
      if (operationScope !== requestScope.current) return
      const defaultNames = [t('engineeringDefaultJobName', { lng: 'zh' }), t('engineeringDefaultJobName', { lng: 'en' })]
      const shouldAutoName = defaultNames.includes(activeProject.name.trim())
      if (files[0] && (importedMonitoring || surveyFiles.length) && shouldAutoName) {
        const inferredName = inferEngineeringProjectNameFromFiles(files, importOptions?.folderName)
        if (inferredName) {
          try {
            const renamed = await runtimeRequest<{ project: Project }>(`/v1/engineering/projects/${activeProject.id}`, 'PATCH', {
              name: inferredName,
              expectedRevision: activeProject.revision,
              idempotencyKey: `engineering-name-${activeProject.id}-${activeProject.revision}`
            })
            if (operationScope !== requestScope.current) return
            if (renamed.project.id === activeProject.id && renamed.project.workspace === workspaceRoot) {
              activeProject = renamed.project
              setOverview((current) => (current?.project.id === renamed.project.id ? { ...current, project: renamed.project } : current))
              setProjectDraft(projectToDraft(renamed.project))
              setProjects((current) => current.map((item) => (item.id === renamed.project.id ? renamed.project : item)))
              window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
            }
          } catch {
            /* Naming is optional. Import evidence and the existing task remain intact. */
          }
        }
      }
      if (operationScope !== requestScope.current) return
      if (surveyFiles.length) {
        if (
          shouldImportAsControlNetworkPackage(surveyFiles, importOptions?.isFolderImport) ||
          (controlPackageInfo !== null &&
            (importKind === 'survey' ||
              activeProject.taskType === 'control-network' ||
              activeProject.taskType === 'leveling'))
        ) {
          setBusy(true)
          try {
            const encodedFiles = await Promise.all(
              surveyFiles.map(async (f) => ({
                name: f.name,
                relativePath: (f as File & { webkitRelativePath?: string }).webkitRelativePath || undefined,
                dataBase64: await fileToBase64(f, t)
              }))
            )
            if (operationScope !== requestScope.current) return
            const activeImportScenario = resolveClientEngineeringScenario({
              name: activeProject.name,
              taskType: activeProject.taskType,
              monitoringType: activeProject.monitoringType,
              taskContext: activeProject.taskContext,
              hasControlPackage: true,
              ...controlPackageScenarioHints(
                controlPackageInfo?.package?.projectId === activeProject.id ? controlPackageInfo.package : null
              )
            })
            const hasExplicitScenario = Boolean(activeProject.taskContext?.scenarioId)
            await runtimeRequest(`/v1/engineering/survey/projects/${encodeURIComponent(activeProject.id)}/package/import`, 'POST', {
              expectedRevision: 0,
              idempotencyKey: `pkg-import-${activeProject.id}-${Date.now()}`,
              folderName: activeProject.name,
              ...(hasExplicitScenario && activeImportScenario.defaultPlaneGrade
                ? { planeGradePreset: activeImportScenario.defaultPlaneGrade }
                : {}),
              ...(hasExplicitScenario && activeImportScenario.defaultHeightGrade
                ? { heightGradePreset: activeImportScenario.defaultHeightGrade }
                : {}),
              files: encodedFiles
            })
            if (operationScope !== requestScope.current) return
            recordEngineeringUsage('firstImportMs', performance.now() - importStarted)
            setForceLegacySingleSurvey(false)
            await Promise.all([loadOverview(activeProject.id), loadSurveySummary(activeProject.id)])
            setSurveyRefreshToken((v) => v + 1)
            setTab('source', 'survey')
            setNotice({
              tone: 'success',
              message: locale.startsWith('zh')
                ? `已识别工程「${activeProject.name}」，完成 ${surveyFiles.length} 个文件的联合预检与工程目录分类归档。`
                : `Imported control-network project "${activeProject.name}" (${surveyFiles.length} files).`
            })
          } finally {
            if (operationScope === requestScope.current) setBusy(false)
          }
        } else {
          setPendingSurveyFiles((current) => ({
            ...current,
            [surveyFileScope]: [...(current[surveyFileScope] ?? []), ...surveyFiles]
          }))
          setTab('source')
        }
      }
      if (importedMonitoring) recordEngineeringUsage('firstImportMs', performance.now() - importStarted)
    } catch (error) {
      if (operationScope === requestScope.current) setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally {
      importingRef.current = false
    }
  }

  const exportOutput = async (output: Output, open = false): Promise<void> => {
    const operationScope = requestScope.current
    const result = open
      ? await openGeneratedWorkspaceFile({ workspaceRoot, path: output.path })
      : await saveGeneratedWorkspaceFileAs({ workspaceRoot, sourcePath: output.path, suggestedName: output.path.split(/[\\/]/).pop(), mimeType: output.mediaType })
    if (operationScope !== requestScope.current || (!result.ok && 'canceled' in result && result.canceled)) return
    setNotice({ tone: result.ok ? 'success' : 'error', message: result.ok ? t(open ? 'engineeringOutputOpened' : 'engineeringOutputSaved') : result.message ?? t('engineeringFileActionFailed') })
  }

  const acceptWarningsAndRunAnalysis = async (): Promise<void> => {
    if (!runtimeReady || busy || !overview || !activeDataset || blockingFindings.length > 0) return
    const operationScope = requestScope.current
    let dataset = activeDataset
    recordEngineeringUsage('primaryActions')
    setBusy(true)
    try {
      for (const finding of warningFindings) {
        const accepted = await runtimeRequest<{ dataset: Dataset }>(`/v1/engineering/datasets/${dataset.id}/findings/${finding.id}/accept`, 'POST', {
          expectedRevision: dataset.revision,
          idempotencyKey: `engineering-accept-${dataset.id}-${finding.id}-${dataset.revision}`
        })
        if (operationScope !== requestScope.current) return
        dataset = accepted.dataset
        replaceDataset(dataset)
      }
      const result = await runtimeRequest<{ analysis: Analysis }>('/v1/engineering/analyses', 'POST', {
        projectId: overview.project.id,
        datasetId: dataset.id,
        expectedRevision: dataset.revision,
        idempotencyKey: `engineering-analysis-${ENGINEERING_ANALYSIS_ALGORITHM_VERSION}-${dataset.id}-${dataset.revision}`
      })
      if (operationScope !== requestScope.current) return
      recordEngineeringUsage('resultsReached')
      setSelectedAnalysisId(result.analysis.id)
      await loadOverview(overview.project.id)
      if (operationScope !== requestScope.current) return
      setTab('analysis')
      setNotice({ tone: 'success', message: t('engineeringNoticeAnalysisComplete', { count: result.analysis.results.length }) })
    } catch (error) {
      if (operationScope === requestScope.current) {
        recordEngineeringJourneyFailure()
        setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
      }
    } finally {
      if (operationScope === requestScope.current) setBusy(false)
    }
  }

  const runAnalysis = async (): Promise<void> => {
    if (!runtimeReady || busy || !overview || !activeDataset || activeDataset.status !== 'validated' || blockingFindings.length || warningFindings.length) return
    const operationScope = requestScope.current
    setBusy(true)
    try {
      recordEngineeringUsage('primaryActions')
      const result = await runtimeRequest<{ analysis: Analysis }>('/v1/engineering/analyses', 'POST', {
        projectId: overview.project.id, datasetId: activeDataset.id, expectedRevision: activeDataset.revision,
        idempotencyKey: `engineering-analysis-${ENGINEERING_ANALYSIS_ALGORITHM_VERSION}-${activeDataset.id}-${activeDataset.revision}`
      })
      if (operationScope !== requestScope.current) return
      recordEngineeringUsage('resultsReached')
      setSelectedAnalysisId(result.analysis.id)
      await loadOverview(overview.project.id)
      if (operationScope !== requestScope.current) return
      setTab('analysis')
      setNotice({ tone: 'success', message: t('engineeringNoticeAnalysisComplete', { count: result.analysis.results.length }) })
    } catch (error) {
      if (operationScope !== requestScope.current) return
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally { if (operationScope === requestScope.current) setBusy(false) }
  }

  const createChart = async (): Promise<void> => {
    if (!runtimeReady || !activeAnalysis) return
    const operationScope = requestScope.current
    setBusy(true)
    try {
      const result = await runtimeRequest<{ chart: Chart }>('/v1/engineering/charts', 'POST', {
        analysisId: activeAnalysis.id, chartType: 'trend', expectedRevision: 0, idempotencyKey: `engineering-chart-${ENGINEERING_TREND_RENDERER_VERSION}-${activeAnalysis.id}`
      })
      if (operationScope !== requestScope.current) return
      setChart(result.chart)
      setNotice({ tone: 'success', message: t('engineeringNoticeChartCreated') })
    } catch (error) {
      if (operationScope !== requestScope.current) return
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally { if (operationScope === requestScope.current) setBusy(false) }
  }

  const previewDeliverables = async (): Promise<void> => {
    if (!runtimeReady || busy || !overview || !hasDeliveryInputs) return
    const operationScope = requestScope.current
    setDiscardedPreviewRunId(displayedPreview?.run.id ?? null)
    setPreview(null)
    setComparisonPreviewBinding(null)
    setNotice(null)
    setBusy(true)
    try {
      const result = await runtimeRequest<ReportPreview>('/v1/engineering/reports/preview', 'POST', {
        projectId: overview.project.id, datasetId: activeDataset?.id, analysisId: activeDataset ? activeAnalysis?.id : undefined, adjustmentIds: surveyAdjustmentIds, deformationIds: surveyDeformationIds, segmentComparisonIds: [], citations,
        expectedRevision: activeDataset?.revision ?? overview.project.revision, idempotencyKey: `engineering-preview-${overview.project.id}-${Date.now()}`
      })
      if (operationScope !== requestScope.current) return
      if (result.segmentComparisons?.length) throw new Error(t('surveyPeriodExportMismatch'))
      setPreview(result)
      setChart(result.charts[0] ?? chart)
      const primaryDeliverable =
        result.files.find((item) => !isInternalDeliveryOutput(item) && /\.(?:docx|pdf|xlsx|pptx|svg)$/i.test(item.path)) ??
        result.files.find((item) => !isInternalDeliveryOutput(item))
      if (primaryDeliverable) {
        previewWorkspaceFile({ workspaceRoot, path: primaryDeliverable.path })
      }
      await loadOverview(overview.project.id)
      if (operationScope !== requestScope.current) return
      setTab('deliverables')
      setNotice({ tone: 'success', message: t('engineeringNoticePreviewCreated') })
    } catch (error) {
      if (operationScope !== requestScope.current) return
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally { if (operationScope === requestScope.current) setBusy(false) }
  }

  const previewComparison = async (comparison: SurveySegmentComparisonV1): Promise<void> => {
    const parsed = SurveySegmentComparisonV1.parse(comparison)
    const adjustmentIds = [parsed.referenceAdjustmentId, parsed.currentAdjustmentId]
    if (!runtimeReady || busy || !overview || parsed.projectId !== overview.project.id || adjustmentIds[0] === adjustmentIds[1]
      || !adjustmentIds.every(id => surveyAdjustments.some(item => item.run.id === id && surveyAdjustmentIsAdmitted(item)))) {
      throw new Error(t('surveyPeriodExportStale'))
    }
    const operationScope = requestScope.current
    const inputScope = comparisonInputScope
    setBusy(true)
    setNotice(null)
    try {
      const result = await runtimeRequest<ReportPreview>('/v1/engineering/reports/preview', 'POST', {
        projectId: overview.project.id, adjustmentIds, deformationIds: [], segmentComparisonIds: [parsed.id], citations,
        expectedRevision: overview.project.revision, idempotencyKey: `engineering-comparison-preview-${crypto.randomUUID()}`
      })
      if (operationScope !== requestScope.current || liveComparisonInputScope.current !== inputScope) throw new Error(t('surveyPeriodExportStale'))
      const returnedComparison = SurveySegmentComparisonV1.safeParse(result.segmentComparisons?.[0])
      if (result.segmentComparisons?.length !== 1 || !returnedComparison.success || JSON.stringify(returnedComparison.data) !== JSON.stringify(parsed)
        || result.adjustments?.length !== 2 || !result.adjustments.every(item => adjustmentIds.includes(item.runId) && item.validation === 'valid')
        || new Set(result.adjustments.map(item => item.runId)).size !== 2 || result.deformations?.length) throw new Error(t('surveyPeriodExportMismatch'))
      setPreview(result)
      setComparisonPreviewBinding({ runId: result.run.id, scope: inputScope })
      setDiscardedPreviewRunId(null)
      setTab('deliverables')
      setNotice({ tone: 'success', message: t('surveyPeriodExportCreated') })
      window.requestAnimationFrame(() => workspaceElement.current?.querySelector<HTMLElement>('[data-comparison-delivery]')?.focus())
      void loadOverview(overview.project.id)
    } catch (error) {
      if (operationScope === requestScope.current) setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
      throw error
    } finally { if (operationScope === requestScope.current) setBusy(false) }
  }

  const finalizeDeliverables = async (): Promise<void> => {
    if (!runtimeReady || busy || !overview || (previewComparisons.length ? !comparisonPreviewCurrent : !hasDeliveryInputs || (activeDataset && !activeAnalysis))) return
    const operationScope = requestScope.current
    const inputScope = comparisonInputScope
    setBusy(true)
    try {
      const result = await runtimeRequest<{ manifest: Manifest }>('/v1/engineering/deliverables/finalize', 'POST', {
        projectId: overview.project.id,
        datasetId: previewComparisons.length ? undefined : activeDataset?.id,
        analysisId: !previewComparisons.length && activeDataset ? activeAnalysis?.id : undefined,
        adjustmentIds: previewComparisons.length ? comparisonAdjustmentIds : surveyAdjustmentIds,
        deformationIds: previewComparisons.length ? [] : surveyDeformationIds,
        segmentComparisonIds: previewComparisons.map(item => item.id), citations: previewComparisons.length ? preview?.citations ?? citations : citations,
        acknowledgeWarnings: false, expectedRevision: previewComparisons.length ? overview.project.revision : activeDataset?.revision ?? overview.project.revision,
        idempotencyKey: `engineering-finalize-${overview.project.id}-${Date.now()}`
      })
      if (operationScope !== requestScope.current) return
      if (previewComparisons.length && liveComparisonInputScope.current !== inputScope) throw new Error(t('surveyPeriodExportStale'))
      if (previewComparisons.length && (JSON.stringify(result.manifest.segmentComparisons) !== JSON.stringify(previewComparisons)
        || result.manifest.adjustments?.length !== comparisonAdjustmentIds.length
        || !result.manifest.adjustments.every(item => comparisonAdjustmentIds.includes(item.runId))
        || new Set(result.manifest.adjustments.map(item => item.runId)).size !== comparisonAdjustmentIds.length
        || result.manifest.deformations?.length)) throw new Error(t('surveyPeriodExportMismatch'))
      await loadOverview(overview.project.id)
      if (operationScope !== requestScope.current) return
      setPreview(null)
      setNotice({ tone: 'success', message: t('engineeringNoticeManifestCreated') })
    } catch (error) {
      if (operationScope !== requestScope.current) return
      setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally { if (operationScope === requestScope.current) setBusy(false) }
  }

  const addCitation = (): void => {
    const source = citationSource.trim()
    if (!source) {
      setNotice({ tone: 'warning', message: t('engineeringNoticeCitationRequired') })
      return
    }
    setCitations((current) => [...current, { id: `citation-${Date.now()}`, sourceType: citationType, source, ...(citationLocator.trim() ? { locator: citationLocator.trim() } : {}) }])
    setCitationSource('')
    setCitationLocator('')
  }

  const finalizationBlocked = previewComparisons.length ? !comparisonPreviewCurrent : !hasDeliveryInputs || !hasDeliveryAnalysis || blockingFindings.length > 0 || warningFindings.length > 0
  const isProjectDraftDirty = useMemo(() => {
    if (!overview || !projectDraft) return false
    const clean = projectToDraft(overview.project)
    return (
      projectDraft.name !== clean.name ||
      projectDraft.taskType !== clean.taskType ||
      projectDraft.taskContext?.scenarioId !== clean.taskContext?.scenarioId ||
      projectDraft.taskContext?.surveyTier !== clean.taskContext?.surveyTier ||
      projectDraft.taskContext?.standard !== clean.taskContext?.standard ||
      projectDraft.monitoringType !== clean.monitoringType ||
      projectDraft.unit !== clean.unit ||
      projectDraft.signConvention !== clean.signConvention ||
      projectDraft.thresholdsText !== clean.thresholdsText ||
      projectDraft.reportPeriod.start !== clean.reportPeriod.start ||
      projectDraft.reportPeriod.end !== clean.reportPeriod.end
    )
  }, [overview, projectDraft])

  const alignProjectUnitAndRevalidate = async (targetUnit: string): Promise<void> => {
    if (!runtimeReady || busy || !overview) return
    const operationScope = requestScope.current
    setBusy(true)
    try {
      const updated = await runtimeRequest<{ project: Project }>(`/v1/engineering/projects/${overview.project.id}`, 'PATCH', {
        name: overview.project.name,
        ...(overview.project.taskType ? { taskType: overview.project.taskType } : {}),
        monitoringType: overview.project.monitoringType,
        unit: targetUnit,
        signConvention: overview.project.signConvention,
        thresholds: overview.project.thresholds,
        reportPeriod: overview.project.reportPeriod,
        expectedRevision: overview.project.revision,
        idempotencyKey: `engineering-align-unit-${overview.project.id}-${overview.project.revision}-${targetUnit}`
      })
      if (operationScope !== requestScope.current) return
      overviewRequest.current++
      projectsRequest.current++
      setOverview((current) => (current?.project.id === updated.project.id ? { ...current, project: updated.project } : current))
      setProjects((current) => current.map((item) => (item.id === updated.project.id ? updated.project : item)))
      setProjectDraft(projectToDraft(updated.project))
      window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
      if (activeDataset) {
        const checked = await runtimeRequest<{ dataset: Dataset }>(`/v1/engineering/datasets/${activeDataset.id}/validate`, 'POST', {
          expectedRevision: activeDataset.revision,
          idempotencyKey: `engineering-validate-align-${activeDataset.id}-${activeDataset.revision}-${Date.now()}`
        })
        if (operationScope !== requestScope.current) return
        replaceDataset(checked.dataset)
      }
      setNotice({
        tone: 'success',
        message: locale.startsWith('zh') ? `已将项目计量单位同步为 ${targetUnit} 并完成重新校核。` : `Aligned project unit to ${targetUnit} and revalidated.`
      })
    } catch (error) {
      if (operationScope === requestScope.current) setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally {
      if (operationScope === requestScope.current) setBusy(false)
    }
  }

  const previewAndFinalizeDeliverables = async (): Promise<void> => {
    if (!runtimeReady || busy || !overview || !hasDeliveryInputs) return
    const operationScope = requestScope.current
    setDiscardedPreviewRunId(displayedPreview?.run.id ?? null)
    setPreview(null)
    setComparisonPreviewBinding(null)
    setNotice(null)
    setBusy(true)
    try {
      const previewResult = await runtimeRequest<ReportPreview>('/v1/engineering/reports/preview', 'POST', {
        projectId: overview.project.id,
        datasetId: activeDataset?.id,
        analysisId: activeDataset ? activeAnalysis?.id : undefined,
        adjustmentIds: surveyAdjustmentIds,
        deformationIds: surveyDeformationIds,
        segmentComparisonIds: [],
        citations,
        expectedRevision: activeDataset?.revision ?? overview.project.revision,
        idempotencyKey: `engineering-preview-finalize-${overview.project.id}-${Date.now()}`
      })
      if (operationScope !== requestScope.current) return
      setPreview(previewResult)
      setChart(previewResult.charts[0] ?? chart)
      const primaryDeliverable =
        previewResult.files.find((item) => !isInternalDeliveryOutput(item) && /\.(?:docx|pdf|xlsx|pptx|svg)$/i.test(item.path)) ??
        previewResult.files.find((item) => !isInternalDeliveryOutput(item))
      if (primaryDeliverable) {
        previewWorkspaceFile({ workspaceRoot, path: primaryDeliverable.path })
      }
      if (!finalizationBlocked) {
        await runtimeRequest<{ manifest: Manifest }>('/v1/engineering/deliverables/finalize', 'POST', {
          projectId: overview.project.id,
          datasetId: activeDataset?.id,
          analysisId: activeDataset ? activeAnalysis?.id : undefined,
          adjustmentIds: surveyAdjustmentIds,
          deformationIds: surveyDeformationIds,
          segmentComparisonIds: [],
          citations: previewResult.citations ?? citations,
          acknowledgeWarnings: false,
          expectedRevision: activeDataset?.revision ?? overview.project.revision,
          idempotencyKey: `engineering-finalize-auto-${overview.project.id}-${Date.now()}`
        })
        if (operationScope !== requestScope.current) return
        setPreview(null)
      }
      await loadOverview(overview.project.id)
      if (operationScope !== requestScope.current) return
      setTab('deliverables')
      setNotice({
        tone: 'success',
        message: !finalizationBlocked ? t('engineeringNoticeManifestCreated') : t('engineeringNoticePreviewCreated')
      })
    } catch (error) {
      if (operationScope === requestScope.current) setNotice({ tone: 'error', message: engineeringUserError(error, locale) })
    } finally {
      if (operationScope === requestScope.current) setBusy(false)
    }
  }
  const askAboutDelivery = (label: string, evidence: EngineeringEvidenceReference): void => {
    if (!overview) return
    prepareEngineeringQuestion(overview.project.workspace, overview.project.id,
      t('surveyExplainEvidence', { label }), { projectId: overview.project.id, projectRevision: overview.project.revision, ...evidence })
    setAiOpen(true)
    window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.engineering-persistent-chat textarea')?.focus())
  }

  const manifestOutputs = displayedPreview?.files ?? latestManifest?.outputs ?? []
  const professionalOutputs = manifestOutputs.filter((output) => !isInternalDeliveryOutput(output))
  const internalOutputs = manifestOutputs.filter(isInternalDeliveryOutput)
  const chartPath = useMemo(() => {
    if (chart?.relativePath) return chart.relativePath
    const svgOutput = professionalOutputs.find((item) => /\.svg$/i.test(item.path))
    return svgOutput?.path ?? null
  }, [chart?.relativePath, professionalOutputs])

  useEffect(() => {
    let cancelled = false
    if (!chartPath || typeof window === 'undefined' || typeof window.workwise?.readWorkspaceFile !== 'function') {
      setInlineChartSvg(null)
      return
    }
    void window.workwise
      .readWorkspaceFile({ workspaceRoot, path: chartPath })
      .then((fileData) => {
        if (cancelled) return
        if (fileData?.ok && fileData.content.includes('<svg')) {
          try {
            setInlineChartSvg(sanitizeWriteMermaidSvg(fileData.content))
          } catch {
            setInlineChartSvg(null)
          }
        } else {
          setInlineChartSvg(null)
        }
      })
      .catch(() => {
        if (!cancelled) setInlineChartSvg(null)
      })
    return () => {
      cancelled = true
    }
  }, [chartPath, workspaceRoot])

  const filteredAnalysisResults = useMemo(() => {
    const rows = activeAnalysis?.results ?? []
    if (resultFilter === 'warn-alarm') {
      return rows.filter((row) => ['warning', 'alarm', 'control'].includes(monitoringThresholdStatus(row)))
    }
    if (resultFilter === 'anomaly') {
      return rows.filter((row) => row.anomaly)
    }
    return rows
  }, [activeAnalysis?.results, resultFilter])
  const deliveryCitations = displayedPreview?.citations ?? latestManifest?.citations ?? citations
  const displayTab = ADVANCED_TABS.includes(tab) ? backgroundTab : tab
  const currentStage = stageForTab(displayTab)
  const primaryView = primaryViewForTab(displayTab)
  const aiVisible = (aiOpen && overview !== null) || tab === 'ai-command'
  const closeAdvanced = (): void => { setAdvancedOpen(false); if (ADVANCED_TABS.includes(tab)) setTab(backgroundTab) }
  const closeAi = (): void => { setAiOpen(false); if (tab === 'ai-command') setTab('dashboard') }
  const detectedFormat = activeSurveyNetwork?.sourceFile?.detection?.format
  const sourceFormatValue = detectedFormat ?? activeDataset?.sourceFileName.split('.').pop()
  const sourceFormat = sourceFormatValue ? surveySourceFormatLabel(t, sourceFormatValue, locale) : '—'
  const activeControlPkg =
    controlPackageInfo?.package && controlPackageInfo.package.projectId === overview?.project.id
      ? controlPackageInfo.package
      : null
  const hasControlPkgSource = Boolean(
    activeControlPkg &&
      (activeControlPkg.stationFiles.length > 0 ||
        (activeControlPkg.planeObservations?.length ?? 0) > 0 ||
        (activeControlPkg.heightObservations?.length ?? 0) > 0)
  )
  const hasControlPkgResult = Boolean(
    activeControlPkg?.planeSolution || activeControlPkg?.heightSolution
  )
  const hasControlPkgOutputs = Boolean((activeControlPkg?.archiveFiles?.length ?? 0) > 0)
  const readiness = warningFindings.length && !blockingFindings.length ? 'needs-confirmation' : surveyReadiness({
    blocked: surveyHasBlockingAdmission || blockingFindings.length > 0,
    disposition: surveySourceDisposition,
    networkValidated:
      (activeSurveyNetwork?.qualityStatus === 'validated' && activeSurveyNetworkReferencesReady) ||
      hasControlPkgResult,
    datasetValidated: activeDataset?.status === 'validated',
    hasSource: Boolean(activeSurveyNetwork || activeDataset || hasControlPkgSource),
    hasResult: Boolean(
      activeAnalysis ||
        hasControlPkgResult ||
        (latestSurveyAdjustment && surveyAdjustmentIds.includes(latestSurveyAdjustment.run.id))
    ),
    hasOutputs: professionalOutputs.length > 0 || hasControlPkgOutputs,
    reviewStatus: latestManifest?.reviewStatus,
    manifestValid: latestManifest?.validation.valid === true
  })
  const readinessLabel = t(`engineeringReadiness.${readiness}`, { defaultValue: readiness })
  const monitoringWorkflow = Boolean(activeDataset) || overview?.project.taskType === 'deformation'
  const pureGuidedPackage = Boolean(
    useGuidedControlWorkbench &&
      activeControlPkg &&
      overview !== null &&
      overview.datasets.length === 0 &&
      manifestOutputs.length === 0
  )
  const handleSendSchemeToWrite = useCallback(async (payload: SchemeWriteHandoffPayload): Promise<void> => {
    const writeStore = useWriteWorkspaceStore.getState()
    const targetWorkspace = writeStore.workspaceRoot || workspaceRoot
    if (!targetWorkspace) {
      setNotice({
        tone: 'warning',
        message: locale.startsWith('zh') ? '当前未选择工作区，无法创建实施方案文件。' : 'No active workspace selected.'
      })
      return
    }
    let createdPath: string | null = null
    if (typeof window !== 'undefined' && typeof window.workwise?.createWorkspaceFile === 'function') {
      const res = await window.workwise.createWorkspaceFile({
        workspaceRoot: targetWorkspace,
        path: payload.fileName,
        content: payload.markdown
      })
      if (res.ok) {
        createdPath = res.path
      } else {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        const uniqueName = payload.fileName.replace(/\.md$/i, `_${stamp}.md`)
        const retry = await window.workwise.createWorkspaceFile({
          workspaceRoot: targetWorkspace,
          path: uniqueName,
          content: payload.markdown
        })
        if (!retry.ok) {
          throw new Error(retry.message || res.message)
        }
        createdPath = retry.path
      }
    } else if (typeof window !== 'undefined' && typeof window.workwise?.writeWorkspaceFile === 'function') {
      const res = await window.workwise.writeWorkspaceFile({
        workspaceRoot: targetWorkspace,
        path: payload.fileName,
        content: payload.markdown
      })
      if (!res.ok) throw new Error(res.message)
      createdPath = res.path ?? payload.fileName
    } else {
      throw new Error(locale.startsWith('zh') ? '工作区文件写入接口暂不可用。' : 'Workspace file creation API unavailable.')
    }

    if (createdPath) {
      try {
        if (typeof writeStore.refreshWorkspace === 'function') {
          await writeStore.refreshWorkspace(targetWorkspace)
        }
        if (typeof writeStore.openFile === 'function') {
          await writeStore.openFile(targetWorkspace, createdPath)
        }
      } catch {
        // Non-fatal when Write workspace store is uninitialized in isolated DOM tests
      }
      if (typeof openWrite === 'function') {
        await openWrite()
      } else if (typeof setRoute === 'function') {
        setRoute('write')
      }
      setNotice({
        tone: 'success',
        message: locale.startsWith('zh')
          ? `已生成实施方案并发送至写作台：${createdPath}`
          : `Generated scheme and sent to Write: ${createdPath}`
      })
    }
  }, [locale, openWrite, setRoute, workspaceRoot])

  const handleSendMonitoringReportToWrite = useCallback(async (payload: {
    fileName: string
    markdown: string
    projectName: string
    reportType?: string
  }): Promise<void> => {
    const writeStore = useWriteWorkspaceStore.getState()
    const targetWorkspace = writeStore.workspaceRoot || workspaceRoot
    if (!targetWorkspace) {
      setNotice({
        tone: 'warning',
        message: locale.startsWith('zh') ? '当前未选择工作区，无法发送至写作台。' : 'No active workspace selected.'
      })
      return
    }
    let createdPath: string | null = null
    if (typeof window !== 'undefined' && typeof window.workwise?.createWorkspaceFile === 'function') {
      const res = await window.workwise.createWorkspaceFile({
        workspaceRoot: targetWorkspace,
        path: payload.fileName,
        content: payload.markdown
      })
      if (res.ok) {
        createdPath = res.path
      } else {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        const uniqueName = payload.fileName.replace(/\.md$/i, `_${stamp}.md`)
        const retry = await window.workwise.createWorkspaceFile({
          workspaceRoot: targetWorkspace,
          path: uniqueName,
          content: payload.markdown
        })
        if (!retry.ok) {
          throw new Error(retry.message || res.message)
        }
        createdPath = retry.path
      }
    } else if (typeof window !== 'undefined' && typeof window.workwise?.writeWorkspaceFile === 'function') {
      const res = await window.workwise.writeWorkspaceFile({
        workspaceRoot: targetWorkspace,
        path: payload.fileName,
        content: payload.markdown
      })
      if (!res.ok) throw new Error(res.message)
      createdPath = res.path ?? payload.fileName
    } else {
      throw new Error(locale.startsWith('zh') ? '工作区文件写入接口暂不可用。' : 'Workspace file creation API unavailable.')
    }
    if (createdPath) {
      try {
        if (typeof writeStore.refreshWorkspace === 'function') {
          await writeStore.refreshWorkspace(targetWorkspace)
        }
        if (typeof writeStore.openFile === 'function') {
          await writeStore.openFile(targetWorkspace, createdPath)
        }
      } catch {
        // Non-fatal in isolated DOM tests
      }
      if (typeof openWrite === 'function') {
        await openWrite()
      } else if (typeof setRoute === 'function') {
        setRoute('write')
      }
      setNotice({
        tone: 'success',
        message: locale.startsWith('zh')
          ? `已生成监测成果文档并发送至写作台：${createdPath}`
          : `Sent monitoring report to Write: ${createdPath}`
      })
    }
  }, [locale, openWrite, setRoute, workspaceRoot])

  const activePrimaryView: PrimaryView = displayTab === 'design'
    ? 'design'
    : displayTab === 'field'
      ? 'field'
      : pureGuidedPackage
        ? guidedActiveStep === 1
          ? 'overview'
          : guidedActiveStep === 2 || guidedActiveStep === 3
            ? 'process'
            : guidedActiveStep === 4
              ? 'results'
              : 'delivery'
        : primaryView
  const activePrimaryStageLabel = activePrimaryView === 'design'
    ? (locale.startsWith('zh') ? '方案与设计' : 'Scheme & Design')
    : activePrimaryView === 'field'
      ? (locale.startsWith('zh') ? '现场指导' : 'Field Guidance')
      : t(`engineeringPrimary${activePrimaryView[0].toUpperCase()}${activePrimaryView.slice(1)}`)
  const liveViewState = useMemo<LiveProjectViewState | null>(() => {
    if (!overview) return null
    const proj = overview.project
    const pkg = controlPackageInfo?.package?.projectId === proj.id ? controlPackageInfo.package : null
    const scenario = resolveClientEngineeringScenario({
      name: proj.name,
      taskType: proj.taskType,
      monitoringType: proj.monitoringType,
      taskContext: proj.taskContext,
      hasControlPackage: Boolean(pkg),
      hasDatasets: Boolean(activeDataset),
      planeGradePreset: pkg?.planeGradePreset ?? pkg?.tolerancePreset ?? null,
      heightGradePreset: pkg?.heightGradePreset ?? null,
      ...controlPackageScenarioHints(pkg)
    })
    const guidedStepLabels: Record<1 | 2 | 3 | 4 | 5, string> = locale.startsWith('zh')
      ? {
          1: '第 1 步：工程目录与导入',
          2: '第 2 步：测站与平差前几何检核',
          3: '第 3 步：起算基准、两化改正与搭接',
          4: scenario.enableHsrCpiiiTables ? '第 4 步：严密平差与 TSDI 相对精度诊断' : '第 4 步：严密平差与精度/粗差诊断',
          5: scenario.enableHsrCpiiiTables ? '第 5 步：CAD 网图、铁路局四表与标准报告' : '第 5 步：CAD 网图、成果表与标准报告'
        }
      : {
          1: 'Step 1: Folder & Fieldbook Import',
          2: 'Step 2: Multi-Round & Pre-Adjustment QC',
          3: 'Step 3: Datum, Reduction & Overlap',
          4: 'Step 4: Rigorous Adjustment & Precision Diagnostics',
          5: 'Step 5: CAD Network, Standard Reports & Archive'
        }
    const isGuided = Boolean(useGuidedControlWorkbench && pkg)
    const activeDomain: LiveProjectViewState['activeDomain'] = pkg
      ? (pkg.activeDomain ?? (pkg.hasPlaneNetwork === false && pkg.hasHeightNetwork ? 'height' : 'plane'))
      : monitoringWorkflow
        ? 'monitoring'
        : 'plane'
    const stageLabel = activePrimaryStageLabel
    const summaryBadge = pkg
      ? [
          `${pkg.stationFiles.length}手簿`,
          pkg.planeSolution ? `σ₀=±${pkg.planeSolution.sigma0.toFixed(3)}` : null,
          pkg.thirdSideCheck && pkg.thirdSideCheck.exceededPairCount > 0
            ? `第三边超限${pkg.thirdSideCheck.exceededPairCount}对`
            : null,
          pkg.heightSolution ? `μ=±${pkg.heightSolution.unitWeightMuMm.toFixed(2)}` : null
        ]
          .filter(Boolean)
          .join(' · ')
      : activeDataset
        ? `${activeDataset.sourceFileName} · ${activeDataset.observationCount}条观测`
        : undefined
    return {
      projectId: proj.id,
      projectName: proj.name,
      taskType: pkg ? 'control-network' : (proj.taskType ?? proj.monitoringType),
      scenarioId: scenario.id,
      scenarioName: locale.startsWith('zh') ? scenario.nameZh : scenario.nameEn,
      standardCode: scenario.standardCode,
      stageLabel,
      ...(isGuided ? { activeStep: guidedActiveStep, activeStepLabel: guidedStepLabels[guidedActiveStep] } : {}),
      activeDomain,
      activeDatasetId: activeDataset?.id ?? null,
      activePreviewFilePath: activePreviewFilePath ?? null,
      summaryBadge
    }
  }, [activeDataset, activePreviewFilePath, activePrimaryStageLabel, controlPackageInfo?.package, guidedActiveStep, locale, monitoringWorkflow, overview, useGuidedControlWorkbench])

  useEffect(() => {
    if (!liveViewState || !workspaceRoot) return
    const scope = JSON.stringify([workspaceRoot, liveViewState.projectId])
    useEngineeringConversationDrafts.getState().update(scope, (draft) => {
      const prevPath = draft.liveViewState?.activePreviewFilePath ?? null
      const nextPath = liveViewState.activePreviewFilePath ?? null
      const includePreviewFileInContext =
        nextPath === null
          ? false
          : nextPath !== prevPath
            ? true
            : (draft.liveViewState?.includePreviewFileInContext ?? true)
      const nextState: LiveProjectViewState = {
        ...liveViewState,
        includePreviewFileInContext
      }
      if (JSON.stringify(draft.liveViewState) === JSON.stringify(nextState)) return draft
      return { ...draft, liveViewState: nextState }
    })
  }, [liveViewState, workspaceRoot])

  const surveyResultCurrent = Boolean(latestSurveyAdjustment && surveyAdjustmentIds.includes(latestSurveyAdjustment.run.id))
  const overviewSource = activeDataset?.sourceFileName ?? activeSurveyNetwork?.sourceFile?.name
  const renderDeliveryOutput = (output: Output): ReactElement => {
    const outputName = output.path.split(/[\\/]/).pop() ?? output.path
    const outputFormat = outputName.includes('.') ? outputName.split('.').pop()?.toUpperCase() ?? '' : output.mediaType.split('/').pop()?.toUpperCase() ?? ''
    const isZh = locale.startsWith('zh')
    return (
      <div key={output.path + output.sha256} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-3 py-3">
        <div className="min-w-0">
          <p className="break-all text-[13px] font-medium text-ds-ink">{outputName}</p>
          <p className="mt-1 text-[11px] text-ds-muted">{outputFormat} · {formatBytes(output.sizeBytes, locale)}</p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={!runtimeReady}
              onClick={() => previewWorkspaceFile({ workspaceRoot, path: output.path })}
              className="inline-flex min-h-9 items-center gap-1 text-[12px] font-medium text-accent hover:underline disabled:opacity-50"
            >
              <PanelRightOpen className="h-3.5 w-3.5" />
              {t('engineeringPreviewFile')}
            </button>
            <button
              type="button"
              disabled={!runtimeReady}
              onClick={() => void exportOutput(output)}
              className="min-h-9 text-[12px] text-accent hover:underline disabled:opacity-50"
            >
              {t('engineeringExportFile', { format: outputFormat })}
            </button>
            <button
              type="button"
              disabled={!runtimeReady}
              onClick={() => void exportOutput(output, true)}
              className="inline-flex min-h-9 items-center gap-1 text-[11.5px] text-ds-muted hover:text-ds-ink disabled:opacity-50"
            >
              <ExternalLink className="h-3 w-3" />
              {isZh ? '系统打开' : 'Open externally'}
            </button>
          </div>
          <button
            type="button"
            aria-label={t('surveyAskEvidence', { label: outputName })}
            onClick={() => askAboutDelivery(outputName, { section: 'deliverables', runId: displayedPreview?.run.id ?? latestManifest?.runId, manifestId: displayedPreview ? undefined : latestManifest?.id, outputPath: output.path, outputSha256: output.sha256 })}
            className="mt-1 text-[11px] text-accent"
          >
            {t('surveyAskAgent')}
          </button>
        </div>
      </div>
    )
  }

  return <EngineeringEvidenceQuestions scope={overview ? { workspace: overview.project.workspace, projectId: overview.project.id, projectRevision: overview.project.revision, ready: runtimeReady, focus: () => { setAiOpen(true); window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.engineering-persistent-chat textarea')?.focus()) } } : null}><div ref={workspaceElement} aria-busy={isBusy} className={`engineering-workspace ds-no-drag flex min-h-0 flex-1 flex-col text-ds-ink ${tab === 'ai-command' ? 'engineering-agent-route' : 'engineering-classic-route'}`}>
    <header className={`engineering-workspace-header ds-drag flex min-h-12 shrink-0 flex-nowrap items-center gap-2.5 overflow-x-auto border-b border-ds-border-muted bg-ds-card px-3.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${leftSidebarCollapsed ? 'ds-window-controls-safe-inset' : ''}`} data-testid="engineering-workspace-header">
      {onToggleLeftSidebar && leftSidebarCollapsed ? <SidebarTitlebarToggleButton onClick={onToggleLeftSidebar} title={t('sidebarExpand')} ariaLabel={t('sidebarExpand')} /> : null}
      <div className="mr-auto flex min-w-0 items-center gap-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
          <Compass className="h-3.5 w-3.5" />
        </span>
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate whitespace-nowrap text-[13.5px] font-semibold tracking-[-0.01em] text-ds-ink">{t('engineeringWorkbenchTitle')}</h1>
          <span className="engineering-header-subtitle inline-block h-3.5 w-px shrink-0 bg-ds-border-muted" aria-hidden="true" />
          <p className="engineering-header-subtitle truncate whitespace-nowrap text-[12px] text-ds-muted">{t('engineeringWorkbenchSubtitle')}</p>
        </div>
      </div>
      <div className={!leftSidebarCollapsed || rightInspectorOpen || (projects.length === 0 && overview === null) ? 'sr-only' : 'engineering-header-task-controls ds-no-drag flex min-w-0 shrink-0 items-center rounded-lg border border-ds-border-muted bg-ds-card shadow-2xs'}>
        <label className="sr-only" htmlFor="engineering-project-select">{t('engineeringCurrentTask')}</label>
        <select id="engineering-project-select" value={selectedProjectId} disabled={!runtimeReady || busy} onChange={(event) => selectProject(event.target.value)} className="h-8 min-w-0 max-w-[180px] border-0 bg-transparent px-2.5 text-[12px] font-medium text-ds-ink outline-none">
          <option value="">{t('engineeringNoProject')}</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
        <button type="button" data-testid={overview !== null ? 'eng-new-task-btn' : undefined} onClick={() => void createProject()} disabled={!runtimeReady || busy} title={t('engineeringNewProject')} aria-label={t('engineeringNewProject')} className="flex h-8 w-8 shrink-0 items-center justify-center border-l border-ds-border-muted text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50"><Plus className="h-3.5 w-3.5" /></button>
      </div>
      {overview !== null ? (
        <nav aria-label={t('engineeringViewLabel')} className="engineering-primary-nav ds-no-drag flex h-8 shrink-0 items-center gap-0.5 rounded-lg border border-ds-border-muted bg-ds-subtle/80 p-0.5">
          <button
            type="button"
            data-testid="eng-stage-design"
            data-step-index="00"
            aria-current={activePrimaryView === 'design' ? 'step' : undefined}
            onClick={() => {
              recordEngineeringUsage('primaryActions')
              setTab('design')
            }}
            className={`engineering-step-pill inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-[6px] px-2.5 text-[12px] font-medium transition ${activePrimaryView === 'design' ? 'bg-ds-card text-ds-ink shadow-[0_1px_2px_rgba(15,23,42,0.06)]' : 'text-ds-muted hover:text-ds-ink'}`}
          >
            {locale.startsWith('zh') ? '方案与设计' : 'Scheme & Design'}
          </button>
          <button
            type="button"
            data-testid="eng-stage-field"
            data-step-index="00F"
            aria-current={activePrimaryView === 'field' ? 'step' : undefined}
            onClick={() => {
              recordEngineeringUsage('primaryActions')
              setTab('field')
            }}
            className={`engineering-step-pill inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-[6px] px-2.5 text-[12px] font-medium transition ${activePrimaryView === 'field' ? 'bg-ds-card text-ds-ink shadow-[0_1px_2px_rgba(15,23,42,0.06)]' : 'text-ds-muted hover:text-ds-ink'}`}
          >
            {locale.startsWith('zh') ? '现场指导' : 'Field Guidance'}
          </button>
          {(['overview', 'process', 'results', 'delivery'] as PrimaryView[]).map((view, index) => {
            const labelKey = `engineeringPrimary${view[0].toUpperCase()}${view.slice(1)}`
            const active = activePrimaryView === view
            return (
              <button
                key={view}
                type="button"
                data-testid={`eng-stage-${view}`}
                data-step-index={`0${index + 1}`}
                aria-current={active ? 'step' : undefined}
                onClick={() => {
                  recordEngineeringUsage('primaryActions')
                  if (['overview', 'process', 'results', 'delivery'].indexOf(view) < ['overview', 'process', 'results', 'delivery'].indexOf(primaryView)) {
                    recordEngineeringUsage('returnNavigation')
                  }
                  if (pureGuidedPackage) {
                    const targetStep = view === 'overview' ? 1 : view === 'process' ? 2 : view === 'results' ? 4 : 5
                    setGuidedStepRequest({ step: targetStep, nonce: Date.now() })
                    setTab(view === 'results' ? 'precision' : view === 'delivery' ? 'deliverables' : 'source', 'survey')
                    return
                  }
                  setTab(tabForPrimaryView(view, monitoringWorkflow, manifestOutputs.length > 0))
                }}
                className={`engineering-step-pill inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-[6px] px-2.5 text-[12px] font-medium transition ${active ? 'bg-ds-card text-ds-ink shadow-[0_1px_2px_rgba(15,23,42,0.06)]' : 'text-ds-muted hover:text-ds-ink'}`}
              >
                {t(labelKey)}
              </button>
            )
          })}
        </nav>
      ) : null}
      <label hidden aria-hidden="true" className="hidden" htmlFor="engineering-view-select">{t('engineeringViewLabel')}</label>
      <select id="engineering-view-select" hidden aria-hidden="true" tabIndex={-1} value={currentStage.id} onChange={(event) => {
        const next = event.target.value as StageDefinition['id']
        if (next === 'import') setTab(monitoringWorkflow ? 'data' : 'source')
        else if (next === 'adjustment') setTab('survey')
        else if (next === 'analysis') setTab(monitoringWorkflow ? 'analysis' : 'precision')
        else setTab(manifestOutputs.length ? 'review' : 'deliverables')
      }} className="hidden">
        {STAGES.map((stage) => <option key={stage.id} value={stage.id}>{t(stage.labelKey, { defaultValue: stage.id })}</option>)}
      </select>
      <div className="ds-no-drag flex shrink-0 items-center gap-1.5">
        {overview !== null && tab !== 'ai-command' ? <button ref={aiTriggerRef} type="button" data-testid="eng-ai-toggle" onClick={() => setAiOpen((value) => !value)} className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-[12px] font-medium transition ${aiVisible ? 'border-accent/35 bg-accent/10 text-accent' : 'border-ds-border-muted bg-ds-card text-ds-muted hover:border-ds-border hover:text-ds-ink'}`} aria-label={t('engineeringOpenAi')} aria-expanded={aiVisible} aria-controls="engineering-ai-drawer"><Sparkles className="h-3.5 w-3.5" />{aiVisible && locale.startsWith('zh') ? 'AI 助手' : t('engineeringOpenAi')}</button> : null}
        {overview !== null ? <button type="button" data-testid="eng-advanced-toggle" onClick={() => { recordEngineeringUsage('advancedOpens'); setAdvancedOpen(true) }} className="engineering-advanced-trigger inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-transparent px-2.5 text-[12px] font-medium text-ds-muted transition hover:border-ds-border-muted hover:bg-ds-card hover:text-ds-ink"><SlidersHorizontal className="h-3.5 w-3.5" />{t('engineeringAdvancedNavigation')}</button> : null}
      </div>
    </header>

    <div className={`engineering-continuous-shell relative flex min-h-0 flex-1 overflow-hidden ${tab === 'ai-command' ? 'engineering-legacy-ai-route' : ''}`}>
      <aside
        id="engineering-ai-drawer"
        aria-label={t('engineeringOpenAi')}
        hidden={!aiVisible}
        className={`engineering-persistent-chat h-full min-h-0 ${
          !aiVisible
            ? 'hidden'
            : tab === 'ai-command'
              ? 'flex w-full flex-1 flex-col bg-ds-card'
              : rightInspectorOpen
                ? 'order-2 flex w-[340px] shrink-0 flex-col border-l border-ds-border-muted bg-ds-card xl:w-[360px]'
                : 'order-2 flex w-[368px] shrink-0 flex-col border-l border-ds-border-muted bg-ds-card xl:w-[404px]'
        }`}
        data-testid="engineering-persistent-chat"
      >
        <EngineeringAiCommandCenter
          workspaceRoot={workspaceRoot}
          runtimeReady={runtimeReady}
          project={overview?.project.id === selectedProjectId ? overview.project : null}
          dataset={activeDataset}
          analysis={activeAnalysis}
          controlPackage={controlPackageInfo?.package ?? null}
          liveViewState={liveViewState}
          latestRun={latestRun}
          compact
          onCreateProject={() => void createProject()}
          onImportData={() => { if (overview) setTab(monitoringWorkflow ? 'data' : 'source'); else void createProject() }}
          onSurveyFiles={(files) => void importFiles(files)}
          onOpenTab={(nextTab) => { setTab(nextTab) }}
          onRefresh={() => void refreshCurrent()}
          onExecutionSettled={() => void refreshCurrent(true)}
          onCollapse={tab !== 'ai-command' ? closeAi : undefined}
          navigationContext={navigationContext}
          onNavigateEvidence={openEvidence}
        />
      </aside>
      {tab !== 'ai-command' ? <div className="engineering-classic-shell order-1 flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-testid="engineering-classic-shell">
        {!runtimeReady ? <div className="shrink-0 border-b border-amber-300/40 bg-amber-50 px-5 py-2 text-[12px] text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">{t('engineeringRuntimeOfflineNotice')}</div> : null}

        {overview ? <div className="engineering-command-strip shrink-0 border-b border-ds-border-muted bg-ds-card text-[12px]" data-testid="engineering-summary-strip">
          <div className="flex min-h-[40px] flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-5 py-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden whitespace-nowrap">
              <span className="inline-flex shrink-0 items-center gap-1.5 font-medium" role="status">
                <span className={`h-2 w-2 shrink-0 rounded-full ${readiness === 'blocked' ? 'bg-rose-500' : readiness === 'adjustment-ready' || readiness === 'reviewed' ? 'bg-emerald-500' : readiness === 'candidate' ? 'bg-blue-500' : readiness === 'needs-confirmation' ? 'bg-amber-500' : 'bg-slate-400'}`} />
                <span className="sr-only">{t('engineeringCurrentStatus')}: </span>
                <strong className={`font-semibold ${readiness === 'blocked' ? 'text-rose-700 dark:text-rose-300' : readiness === 'adjustment-ready' ? 'text-emerald-700 dark:text-emerald-300' : 'text-ds-ink'}`}>{readinessLabel}</strong>
              </span>
              <span className="shrink-0 text-ds-border-strong/50" aria-hidden="true">·</span>
              <span className="inline-flex min-w-0 items-center gap-1.5 overflow-hidden text-ds-muted">
                <span className="shrink-0 text-ds-faint">{t('engineeringCurrentSource')}:</span>
                <strong className="truncate font-medium text-ds-ink">
                  {useGuidedControlWorkbench && controlPackageInfo?.package?.stationFiles?.length
                    ? controlPackageInfo.package.stationFiles.map((f) => f.fileName).slice(0, 3).join(' · ')
                    : activeSurveyNetwork?.sourceFile?.name ?? activeDataset?.sourceFileName ?? t('engineeringSummaryNoDataset')}
                </strong>
              </span>
              <span className="hidden shrink-0 text-ds-border-strong/50 md:inline" aria-hidden="true">·</span>
              <span className="hidden min-w-0 shrink-0 items-center gap-1.5 text-ds-muted md:inline-flex">
                <span className="text-ds-faint">{t('engineeringLatestResult')}:</span>
                <strong className="max-w-[240px] truncate font-medium text-ds-ink">
                  {useGuidedControlWorkbench && (controlPackageInfo?.package?.planeSolution || controlPackageInfo?.package?.heightSolution)
                    ? [
                        controlPackageInfo.package.planeSolution ? `σ₀=±${controlPackageInfo.package.planeSolution.sigma0.toFixed(3)}` : null,
                        controlPackageInfo.package.heightSolution ? `μ=±${controlPackageInfo.package.heightSolution.unitWeightMuMm.toFixed(2)}mm/√km` : null
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : activeAnalysis
                      ? t('engineeringSummaryResults', { count: activeAnalysis.results.length })
                      : manifestOutputs.length
                        ? t('engineeringSummaryCandidate')
                        : surveyResultCurrent
                          ? t('engineeringReviewSurveyAnalysis')
                          : surveyHistoricalResultAvailable
                            ? t('engineeringSurveyHistoricalResult')
                            : '—'}
                </strong>
              </span>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2 gap-y-1.5">
              <button
                type="button"
                data-testid="engineering-jump-special-analysis"
                onClick={() => {
                  setTab('analysis', 'monitoring')
                  window.requestAnimationFrame(() => {
                    document
                      .querySelector('[data-testid="hsr-special-analysis-panel"]')
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                  })
                }}
                className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-blue-200/80 bg-blue-50/80 px-2.5 text-[11.5px] font-semibold text-blue-700 transition hover:bg-blue-100 dark:border-blue-400/30 dark:bg-blue-500/15 dark:text-blue-200 dark:hover:bg-blue-500/25"
              >
                <Activity className="h-3 w-3 shrink-0" />
                <span>{locale.startsWith('zh') ? '专项核算（沉降/隧道/轨道）' : 'Special Analysis'}</span>
              </button>
              {overview.datasets.length > 0 && surveyNetworks.length > 0 ? (
                <div className="inline-flex min-h-7 max-w-full flex-wrap items-center rounded-lg border border-ds-border-muted bg-ds-subtle/80 p-0.5" data-testid="engineering-dual-source-switcher">
                  <span className="sr-only">{locale.startsWith('zh') ? '当前活跃数据源：' : 'Active data source:'}</span>
                  <button
                    type="button"
                    onClick={() => setTab(primaryView === 'results' ? 'analysis' : 'data', 'monitoring')}
                    className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11.5px] font-medium transition ${
                      sourceMode !== 'survey'
                        ? 'bg-ds-card text-ds-ink shadow-2xs'
                        : 'text-ds-muted hover:text-ds-ink'
                    }`}
                  >
                    {locale.startsWith('zh') ? `监测台账 (${overview.datasets.length})` : `Monitoring (${overview.datasets.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab(primaryView === 'results' ? 'precision' : 'source', 'survey')}
                    className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11.5px] font-medium transition ${
                      sourceMode === 'survey'
                        ? 'bg-ds-card text-ds-ink shadow-2xs'
                        : 'text-ds-muted hover:text-ds-ink'
                    }`}
                  >
                    {locale.startsWith('zh') ? `控制网平差 (${visibleSurveyNetworks.length})` : `Survey (${visibleSurveyNetworks.length})`}
                  </button>
                </div>
              ) : null}
              <button
                type="button"
                aria-expanded={metricsOpen}
                onClick={() => setMetricsOpen((open) => !open)}
                className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition ${
                  metricsOpen
                    ? 'bg-ds-subtle text-ds-ink'
                    : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                }`}
              >
                <span>{t('engineeringMoreMetrics')}</span>
                <ChevronDown className={`h-3 w-3 shrink-0 transition ${metricsOpen ? 'rotate-180' : ''}`} />
              </button>
            </div>
          </div>
          {surveyDatumGateBlocked ? <p role="note" data-testid="engineering-survey-datum-gate" className="border-t border-amber-200/80 bg-amber-50/90 px-5 py-2 text-[11.5px] leading-4 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">{t('engineeringSurveyDatumGate')}</p> : null}
          <details open={metricsOpen || undefined} onToggle={(event) => setMetricsOpen((event.currentTarget as HTMLDetailsElement).open)} className="engineering-advanced-metrics">
            <summary className="sr-only">{t('engineeringMoreMetrics')}</summary>
            <div className="mx-5 mb-2.5 mt-0.5 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-ds-border-muted bg-ds-border-muted sm:grid-cols-4">
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryTask')}</span><strong className="mt-0.5 block truncate text-ds-ink">{overview.project.name}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryStage')}</span><strong className="mt-0.5 block truncate text-ds-ink">{activePrimaryStageLabel}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummarySource')}</span><strong className="mt-0.5 block truncate text-ds-ink">{sourceFormat}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryDatum')}</span><strong className="mt-0.5 block truncate text-ds-ink">{surveyDatumLabel(surveySummaryDatum?.verticalDatum, t)} · {surveyDatumLabel(surveySummaryDatum?.coordinateSystem, t)}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryPoints')}</span><strong className="mt-0.5 block truncate tabular-nums text-ds-ink">{surveyPointCount?.toLocaleString(locale) ?? '—'}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryStations')}</span><strong className="mt-0.5 block truncate tabular-nums text-ds-ink">{surveyStationCount?.toLocaleString(locale) ?? '—'}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryObservations')}</span><strong className="mt-0.5 block truncate tabular-nums text-ds-ink">{(surveyObservationCount ?? activeDataset?.observationCount)?.toLocaleString(locale) ?? '—'}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryClosure')}</span><strong className="mt-0.5 block truncate tabular-nums text-ds-ink">{surveyClosureValue === undefined ? '—' : `${surveyMeasurementNumber(surveyClosureValue, locale)}${surveyClosureUnit ? ` ${surveyClosureUnit}` : ''}`}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryPrecision')}</span><strong className="mt-0.5 block truncate tabular-nums text-ds-ink">{surveyPrecision ? `${surveyMeasurementNumber(surveyPrecision.maxPointStdDev, locale)} m` : activeAnalysis ? t('engineeringSummaryComputed') : '—'}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryDeliverable')}</span><strong className="mt-0.5 block truncate text-ds-ink">{manifestOutputs.length ? t('engineeringSummaryCandidate') : '—'}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryNetwork')}</span><strong className="mt-0.5 block truncate text-ds-ink">{surveyNetworkTypeLabel(activeSurveyNetwork?.networkType ?? overview.project.taskContext?.networkType, t)}</strong></div>
              <div className="bg-ds-card px-3 py-2"><span className="block text-[11px] text-ds-faint">{t('engineeringSummaryReview')}</span><strong className="mt-0.5 block truncate text-ds-ink">{latestManifest ? statusLabel(latestManifest.reviewStatus, t) : '—'}</strong></div>
            </div>
          </details>
        </div> : null}

        {notice ? <div role={notice.tone === 'error' ? 'alert' : 'status'} aria-live={notice.tone === 'error' ? 'assertive' : 'polite'} className={`mx-5 mt-3 flex shrink-0 items-center gap-2 rounded-xl border px-3.5 py-2 text-[12px] shadow-2xs ${notice.tone === 'error' ? 'border-rose-200/80 bg-rose-50/90 text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200' : notice.tone === 'warning' ? 'border-amber-200/80 bg-amber-50/90 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200' : notice.tone === 'success' ? 'border-emerald-200/80 bg-emerald-50/90 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200' : 'border-sky-200/80 bg-sky-50/90 text-sky-800 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200'}`}><Info className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 flex-1">{surveyRuntimeErrorText(notice.message, locale)}</span><button type="button" onClick={() => setNotice(null)} className="rounded p-0.5 text-current/70 transition hover:bg-black/5 hover:text-current dark:hover:bg-white/10" aria-label={t('engineeringCloseNotice')}>×</button></div> : null}

        <main className="min-h-0 flex-1 overflow-y-auto">
          {/* Keep the legacy dashboard label discoverable for deep-link and
              keyboard automation callers while the visible nav says Overview. */}
          <button type="button" className="sr-only" aria-hidden="true" tabIndex={-1} onClick={() => setTab('dashboard')}>{t('engineeringTabDashboard')}</button>
          {overview === null ? (
            <div className="mx-auto flex min-h-full max-w-5xl flex-col justify-center px-6 py-8">
              <div className="mx-auto max-w-2xl text-center">
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-accent/20 bg-accent/8 px-3 py-1 text-[11.5px] font-semibold text-accent">
                  <Compass className="h-3.5 w-3.5" strokeWidth={1.9} />
                  <span>{locale.startsWith('zh') ? '全行业工程测量与变形监测数字内业台' : 'Universal Engineering Survey & Monitoring Studio'}</span>
                </span>
                <h2 className="mt-3.5 text-[20px] font-semibold tracking-[-0.02em] text-ds-ink">
                  {t('engineeringEmptyTitle')}
                </h2>
                <p className="mx-auto mt-1.5 max-w-xl text-[13px] leading-6 text-ds-muted">
                  {locale.startsWith('zh')
                    ? '按「控制测量与基准网 / 施工断面与专项 / 变形与安全监测」三大层级分类覆盖全行业工程测量场景，自动匹配规范限差、平差引擎、成果模板与 AI 上下文。'
                    : t('engineeringEmptyDetail')}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    data-testid="eng-new-task-btn"
                    onClick={() => void createProject()}
                    disabled={!runtimeReady || busy}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" />
                    {t('engineeringNewProject')}
                  </button>
                </div>
              </div>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-1.5" data-testid="engineering-empty-tier-tabs">
                {(
                  [
                    ['all', locale.startsWith('zh') ? `全部工程场景 (${ENGINEERING_PROJECT_TEMPLATES.length})` : `All Scenarios (${ENGINEERING_PROJECT_TEMPLATES.length})`],
                    ...ENGINEERING_SURVEY_TIERS.map((tier) => [tier.id, locale.startsWith('zh') ? tier.titleZh : tier.shortEn] as const)
                  ] as const
                ).map(([tierId, tierLabel]) => (
                  <button
                    key={tierId}
                    type="button"
                    onClick={() => setEmptyTierFilter(tierId)}
                    className={`inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border px-3 text-[12px] font-medium transition ${
                      emptyTierFilter === tierId
                        ? 'border-accent bg-accent text-white shadow-2xs hover:brightness-105'
                        : 'border-ds-border-muted bg-ds-card text-ds-muted hover:border-accent/40 hover:text-ds-ink'
                    }`}
                  >
                    {tierLabel}
                  </button>
                ))}
              </div>

              <div className="mt-5 space-y-5">
                {ENGINEERING_SURVEY_TIERS.filter(
                  (tier) => emptyTierFilter === 'all' || emptyTierFilter === tier.id
                ).map((tier) => {
                  const isZh = locale.startsWith('zh')
                  const tierTemplates = ENGINEERING_PROJECT_TEMPLATES.filter((tpl) => tpl.surveyTier === tier.id)
                  return (
                    <section key={tier.id} data-testid={`engineering-tier-section-${tier.id}`}>
                      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
                        <h3 className="text-[13px] font-semibold text-ds-ink">
                          {isZh ? tier.titleZh : tier.titleEn}
                        </h3>
                        <span className="text-[11.5px] text-ds-faint">
                          {isZh ? tier.descZh : tier.descEn}
                        </span>
                      </div>
                      <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {tierTemplates.map((tpl) => {
                          const badge = isZh
                            ? (tpl.badgeZh ?? tpl.standardCode ?? tpl.unit)
                            : (tpl.badgeEn ?? tpl.standardCode ?? tpl.unit)
                          const subtitle = isZh ? (tpl.subtitleZh ?? '') : (tpl.subtitleEn ?? '')
                          const glyphId = tpl.scenarioId ?? tpl.id
                          return (
                            <button
                              key={tpl.id}
                              type="button"
                              disabled={!runtimeReady || busy}
                              onClick={() => void createProject(tpl)}
                              className="engineering-studio-card group flex items-start gap-3 p-3.5 text-left transition hover:-translate-y-0.5 hover:border-accent/40 disabled:opacity-50"
                            >
                              <CapabilityGlyph
                                id={glyphId}
                                size="md"
                                className="mt-0.5"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="flex items-start justify-between gap-1.5">
                                  <span className="line-clamp-1 text-[12.5px] font-semibold text-ds-ink group-hover:text-accent">
                                    {isZh ? tpl.name : (tpl.nameEn ?? tpl.name)}
                                  </span>
                                </span>
                                <span className="mt-1 inline-block rounded-md border border-ds-border-muted bg-ds-subtle px-1.5 py-0.5 text-[11px] font-medium text-accent">
                                  {badge}
                                </span>
                                <span className="mt-1.5 line-clamp-2 block text-[11.5px] leading-[1.45] text-ds-muted">
                                  {subtitle}
                                </span>
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    </section>
                  )
                })}
              </div>
            </div>
          ) : <>
            <input
              ref={importInputRef}
              type="file"
              data-testid="eng-upload-input"
              multiple
              hidden
              accept={SURVEY_FILE_ACCEPT}
              aria-label={t('engineeringUnifiedImport')}
              disabled={!runtimeReady || busy}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? [])
                event.target.value = ''
                if (files.length) void importFiles(files)
              }}
            />
            <input
              ref={appendEpochInputRef}
              type="file"
              multiple
              hidden
              accept=".csv,.xlsx,.json"
              aria-label={locale.startsWith('zh') ? '追加监测期次文件并合并' : 'Append monitoring epoch files'}
              disabled={!runtimeReady || busy || !activeDataset}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? [])
                event.target.value = ''
                if (files.length && activeDataset) {
                  void mergeMonitoringEpochFiles(files, overview?.project, [activeDataset.id])
                }
              }}
            />
            <input
              ref={folderImportInputRef}
              type="file"
              multiple
              hidden
              {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
              aria-label={locale.startsWith('zh') ? '导入工程文件夹' : 'Import Project Folder'}
              disabled={!runtimeReady || busy}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? [])
                event.target.value = ''
                const targetCurrentProject = folderImportTargetsCurrentRef.current
                folderImportTargetsCurrentRef.current = false
                if (files.length) void importFiles(files, { isFolderImport: true, targetCurrentProject })
              }}
            />

            {displayTab === 'design' ? (
              <SurveyPreDesignWorkbench
                defaultProjectName={overview.project.name}
                locale={locale}
                onSendSchemeToWrite={handleSendSchemeToWrite}
              />
            ) : null}

            {displayTab === 'field' ? (
              <div className="space-y-4 p-4 sm:p-5">
                <div
                  data-testid="eng-field-subtabs"
                  role="tablist"
                  aria-label={locale.startsWith('zh') ? '现场与外业计算工具切换' : 'Field & Survey Calculation Tools'}
                  className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-ds-border-muted bg-ds-subtle p-1"
                >
                  {([
                    ['guidance', locale.startsWith('zh') ? '现场指导与离线作业' : 'Field Guidance'],
                    ['field-calc', locale.startsWith('zh') ? '外业计算与三维放样' : 'Field Calc & 3D Alignment'],
                    ['coordinate', locale.startsWith('zh') ? '坐标与高程转换' : 'Coordinate Workbench']
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={fieldSubTab === key}
                      data-testid={`eng-field-subtab-${key}`}
                      onClick={() => setFieldSubTab(key)}
                      className={`inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg px-3 text-[12px] font-medium transition ${
                        fieldSubTab === key
                          ? 'bg-ds-card text-ds-ink shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-inset ring-ds-border-muted'
                          : 'text-ds-muted hover:text-ds-ink'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {fieldSubTab === 'guidance' ? (
                  <SurveyFieldGuidancePanel
                    projectName={overview.project.name}
                    workspaceRoot={overview.project.workspace}
                  />
                ) : fieldSubTab === 'field-calc' ? (
                  <SurveyFieldCalcWorkbench
                    workspaceRoot={overview.project.workspace}
                    projectId={overview.project.id}
                    runtimeReady={runtimeReady}
                  />
                ) : (
                  <SurveyCoordinateWorkbench
                    workspaceRoot={overview.project.workspace}
                    projectId={overview.project.id}
                    runtimeReady={runtimeReady}
                  />
                )}
              </div>
            ) : null}

            {displayTab === 'dashboard' && !(useGuidedControlWorkbench && controlPackageInfo?.package && overview.datasets.length === 0 && manifestOutputs.length === 0) ? <section className="mx-auto max-w-5xl space-y-4 p-5 sm:p-6">
              {/* 1. 紧凑工程头部铭牌卡（默认收起参数表单，点击按需展开） */}
              <details
                open={projectParamsOpen || isProjectDraftDirty ? true : undefined}
                onToggle={(event) => setProjectParamsOpen((event.currentTarget as HTMLDetailsElement).open)}
                data-testid="engineering-inline-project-card"
                className="engineering-studio-card overflow-hidden"
              >
                <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition hover:bg-slate-50/60 dark:hover:bg-white/[0.02]">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200/80 bg-slate-50/90 text-accent dark:border-white/10 dark:bg-white/[0.04]">
                      {monitoringWorkflow ? <Activity className="h-4 w-4" strokeWidth={1.85} /> : <Compass className="h-4 w-4" strokeWidth={1.85} />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-[15.5px] font-semibold tracking-[-0.01em] text-ds-ink">{overview.project.name}</h2>
                        <span className="shrink-0 whitespace-nowrap rounded-md border border-ds-border-muted bg-slate-100/80 px-2 py-0.5 text-[11px] font-medium text-ds-muted dark:bg-white/[0.06]">
                          {overview.project.taskType
                            ? engineeringTaskLabel(overview.project.taskType, t)
                            : monitoringTypeDisplayLabel(overview.project.monitoringType, locale, t)}{' '}
                          · {overview.project.unit}
                        </span>
                        {overview.project.thresholds?.warning !== undefined || overview.project.thresholds?.alarm !== undefined ? (
                          <span className="shrink-0 whitespace-nowrap rounded-md bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
                            {locale.startsWith('zh')
                              ? `预警 ${overview.project.thresholds?.warning ?? '—'} / 报警 ${overview.project.thresholds?.alarm ?? '—'} ${overview.project.unit}`
                              : `W ${overview.project.thresholds?.warning ?? '—'} / A ${overview.project.thresholds?.alarm ?? '—'} ${overview.project.unit}`}
                          </span>
                        ) : null}
                        {overview.project.reportPeriod?.start || overview.project.reportPeriod?.end ? (
                          <span className="shrink-0 whitespace-nowrap rounded-md border border-ds-border-muted px-2 py-0.5 text-[11px] tabular-nums text-ds-muted">
                            {overview.project.reportPeriod.start ?? '—'} → {overview.project.reportPeriod.end ?? '—'}
                          </span>
                        ) : null}
                        {isProjectDraftDirty ? (
                          <span className="shrink-0 whitespace-nowrap rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            {locale.startsWith('zh') ? '参数待保存' : 'Unsaved'}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-ds-muted">
                        {t('engineeringSimpleOverview')}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    {isProjectDraftDirty ? (
                      <button
                        type="button"
                        onClick={() => void saveProject()}
                        disabled={!runtimeReady || busy || !projectDraft}
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {t('engineeringSaveConfig')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setProjectParamsOpen((open) => !open)}
                      className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-[12px] font-medium transition ${
                        projectParamsOpen
                          ? 'border-accent/35 bg-accent/8 text-accent'
                          : 'border-ds-border-muted bg-ds-card text-ds-muted hover:border-ds-border hover:text-ds-ink'
                      }`}
                    >
                      <Settings2 className="h-3.5 w-3.5" />
                      <span>{locale.startsWith('zh') ? '参数设置' : 'Parameters'}</span>
                      <ChevronDown className={`h-3 w-3 transition ${projectParamsOpen ? 'rotate-180' : ''}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => { setTab('project'); setAdvancedOpen(true) }}
                      className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-ds-border-muted bg-ds-card px-2.5 text-[12px] font-medium text-ds-muted transition hover:border-ds-border hover:text-ds-ink"
                    >
                      {locale.startsWith('zh') ? '规范与基准' : 'Metadata'}
                    </button>
                  </div>
                </summary>
                {projectDraft ? (
                  <div className="border-t border-slate-200/75 bg-slate-50/55 px-5 py-4 dark:border-white/[0.07] dark:bg-white/[0.02]">
                    <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                      <label className="block text-[11.5px] font-medium text-ds-muted">
                        {t('engineeringProjectName')}
                        <input
                          data-testid="eng-project-name-input"
                          aria-label={t('engineeringProjectName')}
                          value={projectDraft.name}
                          onChange={(event) => setProjectDraft((current) => (current ? { ...current, name: event.target.value } : current))}
                          className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/10"
                        />
                      </label>
                      <label className="block text-[11.5px] font-medium text-ds-muted">
                        {locale.startsWith('zh') ? '测量场景分类与适用规范' : 'Survey Scenario & Standard'}
                        <select
                          aria-label={locale.startsWith('zh') ? '测量场景分类与适用规范' : 'Survey Scenario & Standard'}
                          data-testid="engineering-project-scenario-select"
                          value={
                            projectDraft.taskContext?.scenarioId ??
                            resolveClientEngineeringScenario({
                              name: projectDraft.name,
                              taskType: projectDraft.taskType,
                              monitoringType: projectDraft.monitoringType,
                              taskContext: projectDraft.taskContext,
                              hasControlPackage: Boolean(activeControlPkg),
                              planeGradePreset: activeControlPkg?.planeGradePreset,
                              heightGradePreset: activeControlPkg?.heightGradePreset,
                              ...controlPackageScenarioHints(activeControlPkg)
                            }).id
                          }
                          onChange={(event) => {
                            const nextId = event.target.value as EngineeringScenarioId
                            const nextScenario = ENGINEERING_SCENARIOS.find((s) => s.id === nextId)
                            if (!nextScenario) return
                            setProjectDraft((current) =>
                              current
                                ? {
                                    ...current,
                                    taskType: nextScenario.taskType,
                                    monitoringType: nextScenario.monitoringType,
                                    unit: nextScenario.unit,
                                    taskContext: {
                                      ...current.taskContext,
                                      surveyTier: nextScenario.tier,
                                      scenarioId: nextScenario.id,
                                      standard: nextScenario.standardCode
                                    }
                                  }
                                : current
                            )
                          }}
                          className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/10"
                        >
                          {ENGINEERING_SURVEY_TIERS.map((tier) => (
                            <optgroup key={tier.id} label={locale.startsWith('zh') ? tier.titleZh : tier.titleEn}>
                              {ENGINEERING_SCENARIOS.filter((s) => s.tier === tier.id).map((s) => (
                                <option key={s.id} value={s.id}>
                                  {locale.startsWith('zh') ? `${s.nameZh}（${s.standardCode}）` : `${s.nameEn} (${s.standardCode})`}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </label>
                      <label className="block text-[11.5px] font-medium text-ds-muted">
                        {t('engineeringTaskType')}
                        <select
                          value={projectDraft.taskType ?? ''}
                          onChange={(event) => {
                            const nextType = event.target.value
                            setProjectDraft((current) =>
                              current
                                ? {
                                    ...current,
                                    taskType: nextType,
                                    unit: nextType === 'deformation' && current.unit === 'm' ? 'mm' : nextType !== 'deformation' && current.unit === 'mm' ? 'm' : current.unit
                                  }
                                : current
                            )
                          }}
                          className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/10"
                        >
                          <option value="" disabled>
                            {monitoringTypeDisplayLabel(projectDraft.monitoringType, locale, t)}
                          </option>
                          {engineeringTaskTypes.map((type) => (
                            <option key={type} value={type}>{engineeringTaskLabel(type, t)}</option>
                          ))}
                        </select>
                      </label>
                      <div className="block text-[11.5px] font-medium text-ds-muted">
                        <span>{t('engineeringUnit')}</span>
                        <div className="mt-1 flex h-9 items-center overflow-hidden rounded-lg border border-ds-border bg-ds-card focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/10">
                          <input
                            aria-label={t('engineeringUnit')}
                            value={projectDraft.unit}
                            onChange={(event) => setProjectDraft((current) => (current ? { ...current, unit: event.target.value } : current))}
                            className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-[12.5px] text-ds-ink outline-none"
                          />
                          <div className="mr-1 inline-flex items-center gap-0.5 rounded-md bg-slate-100 p-0.5 dark:bg-white/[0.07]">
                            {(['mm', 'm'] as const).map((unitOpt) => (
                              <button
                                key={unitOpt}
                                type="button"
                                onClick={() => setProjectDraft((current) => (current ? { ...current, unit: unitOpt } : current))}
                                className={`rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                                  projectDraft.unit === unitOpt
                                    ? 'bg-white text-ds-ink shadow-2xs dark:bg-white/[0.18]'
                                    : 'text-ds-faint hover:text-ds-ink'
                                }`}
                              >
                                {unitOpt}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                      <label className="block text-[11.5px] font-medium text-ds-muted">
                        {t('engineeringSignConvention')}
                        <select
                          value={projectDraft.signConvention}
                          onChange={(event) => setProjectDraft((current) => (current ? { ...current, signConvention: event.target.value } : current))}
                          className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] text-ds-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/10"
                        >
                          <option value="positive">{t('engineeringSignPositiveOption')}</option>
                          <option value="negative">{t('engineeringSignNegativeOption')}</option>
                          <option value="custom">{t('engineeringSignCustomOption')}</option>
                        </select>
                      </label>
                      <label className="block text-[11.5px] font-medium text-ds-muted">
                        {t('engineeringReportStart')}
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={10}
                          placeholder={t('engineeringDatePlaceholder')}
                          value={projectDraft.reportPeriod.start ?? ''}
                          onChange={(event) => setProjectDraft((current) => (current ? { ...current, reportPeriod: { ...current.reportPeriod, start: event.target.value || undefined } } : current))}
                          className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/10"
                        />
                      </label>
                      <label className="block text-[11.5px] font-medium text-ds-muted">
                        {t('engineeringReportEnd')}
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={10}
                          placeholder={t('engineeringDatePlaceholder')}
                          value={projectDraft.reportPeriod.end ?? ''}
                          onChange={(event) => setProjectDraft((current) => (current ? { ...current, reportPeriod: { ...current.reportPeriod, end: event.target.value || undefined } } : current))}
                          className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12.5px] tabular-nums text-ds-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/10"
                        />
                      </label>
                    </div>
                    <div className="mt-3.5">
                      <ThresholdFields
                        value={projectDraft.thresholdsText}
                        unit={projectDraft.unit}
                        onChange={(thresholdsText) => setProjectDraft((current) => (current ? { ...current, thresholdsText } : current))}
                      />
                    </div>
                    <div className="mt-3.5 flex flex-wrap items-center justify-end gap-2 border-t border-ds-border-muted/70 pt-3">
                      <button
                        type="button"
                        onClick={() => setProjectParamsOpen(false)}
                        className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg px-3 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
                      >
                        {locale.startsWith('zh') ? '收起' : 'Close'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void saveProject()}
                        disabled={!runtimeReady || busy}
                        className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 text-[12px] font-semibold transition disabled:opacity-50 ${
                          isProjectDraftDirty
                            ? 'bg-accent text-white shadow-2xs hover:brightness-105'
                            : 'border border-ds-border bg-ds-card text-ds-ink hover:bg-ds-hover'
                        }`}
                      >
                        <Save className="h-3.5 w-3.5" />
                        {t('engineeringSaveConfig')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </details>

              {/* 2. 专业工程资料导入仓（无数据时展示完整仪器规格矩阵，有数据时自动收缩为单行快捷导入条） */}
              {overview.datasets.length === 0 && surveyNetworks.length === 0 ? (
                <div
                  data-testid="engineering-step1-dropzone"
                  onDragOver={(e) => { e.preventDefault(); setDropActive(true) }}
                  onDragLeave={() => setDropActive(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setDropActive(false)
                    void extractDroppedFilesAndFolderName(e.dataTransfer).then(({ files: dropped, folderName, isDirectoryDrop }) => {
                      if (dropped.length) void importFiles(dropped, { folderName, isFolderImport: isDirectoryDrop })
                    })
                  }}
                  className="engineering-studio-card overflow-hidden"
                >
                  <div className="p-5 sm:p-6">
                    <div
                      className={`flex flex-col items-center rounded-xl border border-dashed px-6 py-8 text-center transition ${
                        dropActive
                          ? 'border-accent bg-accent/[0.04]'
                          : 'border-slate-300/80 bg-slate-50/60 hover:border-slate-400/70 dark:border-white/12 dark:bg-white/[0.02]'
                      }`}
                    >
                      <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-slate-200/90 bg-white text-accent shadow-xs dark:border-white/10 dark:bg-white/[0.06]">
                        <Upload className="h-5 w-5" strokeWidth={1.85} />
                      </span>
                      <h3 className="mt-3.5 text-[15px] font-semibold tracking-[-0.01em] text-ds-ink">
                        {locale.startsWith('zh') ? '拖入现场观测手簿或监测日报台账，自动识别并预检' : 'Drop survey fieldbooks or monitoring ledgers to preflight'}
                      </h3>
                      <p className="mt-1 max-w-xl text-[12.5px] leading-5 text-ds-muted">
                        {locale.startsWith('zh')
                          ? '系统将自动校验点号完整性、序列日期、量纲单位与控制网闭合基准；原始观测记录全程只读留痕。'
                          : 'Automatically checks point IDs, serial dates, units, and control network references with immutable raw-source preservation.'}
                      </p>
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                        <label className="sr-only" htmlFor="engineering-step1-kind-select">{t('engineeringSourceKind')}</label>
                        <select
                          id="engineering-step1-kind-select"
                          aria-label={t('engineeringSourceKind')}
                          value={importKind}
                          onChange={(event) => setImportKind(event.target.value as EngineeringImportKind)}
                          className="sr-only"
                        >
                          <option value="auto">{t('engineeringSourceAuto')}</option>
                          <option value="monitoring">{t('engineeringSourceMonitoring')}</option>
                          <option value="survey">{t('engineeringSourceSurvey')}</option>
                        </select>
                        <div className="inline-flex min-h-9 max-w-full flex-wrap items-center rounded-lg border border-ds-border-muted bg-ds-subtle/80 p-0.5" role="group" aria-label={t('engineeringSourceKind')}>
                          {([
                            ['auto', t('engineeringSourceAuto')],
                            ['monitoring', t('engineeringSourceMonitoring')],
                            ['survey', t('engineeringSourceSurvey')]
                          ] as const).map(([kindVal, kindLabel]) => (
                            <button
                              key={kindVal}
                              type="button"
                              onClick={() => setImportKind(kindVal)}
                              className={`h-8 shrink-0 whitespace-nowrap rounded-[6px] px-3 text-[12px] font-medium transition ${
                                importKind === kindVal
                                  ? 'bg-ds-card text-ds-ink shadow-[0_1px_2px_rgba(15,23,42,0.06)]'
                                  : 'text-ds-muted hover:text-ds-ink'
                              }`}
                            >
                              {kindLabel}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          data-testid="engineering-import-folder-button"
                          disabled={!runtimeReady || busy}
                          onClick={() => folderImportInputRef.current?.click()}
                          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-accent px-4 text-[12.5px] font-semibold text-white shadow-[0_6px_16px_rgba(0,136,255,0.22)] transition hover:brightness-105 disabled:opacity-50"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          {locale.startsWith('zh') ? '导入工程文件夹（手簿项目）' : 'Import Project Folder'}
                        </button>
                        <button
                          type="button"
                          disabled={!runtimeReady || busy}
                          onClick={() => importInputRef.current?.click()}
                          className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-ds-border bg-ds-card px-3.5 text-[12.5px] font-semibold text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
                        >
                          <Upload className="h-3.5 w-3.5 text-accent" />
                          {locale.startsWith('zh') ? '选择本地文件导入' : 'Choose Local Files'}
                        </button>
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => setTab(monitoringWorkflow ? 'data' : 'source')}
                          className="sr-only"
                        >
                          {t('engineeringUploadFiles')}
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 divide-y divide-ds-border-muted border-t border-ds-border-muted bg-ds-subtle/50 text-[11.5px] sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                    <div className="px-5 py-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-ds-ink">{locale.startsWith('zh') ? '变形监测日报台账' : 'Monitoring Ledgers'}</span>
                        <span className="rounded-md bg-ds-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-muted">.xlsx · .csv</span>
                      </div>
                      <p className="mt-1 leading-5 text-ds-muted">
                        {locale.startsWith('zh') ? '智能识别前 15 行合并表头与序列号日期，支持免重传列重映射。' : 'Smart 15-row merged header & Excel serial date detection with in-place remap.'}
                      </p>
                    </div>
                    <div className="px-5 py-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-ds-ink">{locale.startsWith('zh') ? '科傻控制网平差文件' : 'COSA Network Files'}</span>
                        <span className="rounded-md bg-ds-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-muted">.in1 · .in2 · .dat</span>
                      </div>
                      <p className="mt-1 leading-5 text-ds-muted">
                        {locale.startsWith('zh') ? '水准高程网与平面导线边角网闭合差校核、严密最小二乘平差。' : 'Leveling & traverse closure verification and rigorous least-squares adjustment.'}
                      </p>
                    </div>
                    <div className="px-5 py-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-ds-ink">{locale.startsWith('zh') ? '外业仪器电子手簿' : 'Instrument Fieldbooks'}</span>
                        <span className="rounded-md bg-ds-subtle px-1.5 py-0.5 font-mono text-[11px] text-ds-muted">.gsi · .jxl · .sdr</span>
                      </div>
                      <p className="mt-1 leading-5 text-ds-muted">
                        {locale.startsWith('zh') ? '徕卡、天宝、索佳原始观测解析，支持免重传补充基准与已知点。' : 'Leica, Trimble & Sokkia raw fieldbook parsing with file-free datum declaration.'}
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  data-testid="engineering-step1-dropzone"
                  onDragOver={(e) => { e.preventDefault(); setDropActive(true) }}
                  onDragLeave={() => setDropActive(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setDropActive(false)
                    void extractDroppedFilesAndFolderName(e.dataTransfer).then(({ files: dropped, folderName, isDirectoryDrop }) => {
                      if (dropped.length) void importFiles(dropped, { folderName, isFolderImport: isDirectoryDrop })
                    })
                  }}
                  className={`engineering-studio-card flex flex-wrap items-center justify-between gap-3 px-5 py-3 transition ${
                    dropActive ? 'ring-2 ring-accent/40' : ''
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
                      <Upload className="h-3.5 w-3.5" />
                    </span>
                    <span className="truncate text-[12.5px] font-medium text-ds-ink">
                      {locale.startsWith('zh') ? '继续导入补充观测期次或控制网手簿（支持直接拖拽文件至此）' : 'Add observation epochs or survey fieldbooks (drag & drop supported)'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={t('engineeringSourceKind')}
                      value={importKind}
                      onChange={(event) => setImportKind(event.target.value as EngineeringImportKind)}
                      className="h-8 max-w-full min-w-0 rounded-lg border border-ds-border-muted bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none"
                    >
                      <option value="auto">{t('engineeringSourceAuto')}</option>
                      <option value="monitoring">{t('engineeringSourceMonitoring')}</option>
                      <option value="survey">{t('engineeringSourceSurvey')}</option>
                    </select>
                    <button
                      type="button"
                      disabled={!runtimeReady || busy}
                      onClick={() => folderImportInputRef.current?.click()}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-accent" />
                      {locale.startsWith('zh') ? '导入文件夹' : 'Import Folder'}
                    </button>
                    <button
                      type="button"
                      disabled={!runtimeReady || busy}
                      onClick={() => importInputRef.current?.click()}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {locale.startsWith('zh') ? '追加导入' : 'Import More'}
                    </button>
                  </div>
                </div>
              )}

              {/* 3. 直接展开显示的「监测数据台账表」与「测量控制网源文件表」 */}
              <div className="space-y-4">
                {overview.datasets.length > 0 ? (
                  <div className="engineering-studio-card overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/75 bg-slate-50/55 px-5 py-3 dark:border-white/[0.07] dark:bg-white/[0.02]">
                      <div className="flex min-w-0 items-center gap-2">
                        <h3 className="truncate text-[13.5px] font-semibold text-ds-ink">
                          {locale.startsWith('zh') ? `变形监测数据台账 (${overview.datasets.length})` : `Monitoring Datasets (${overview.datasets.length})`}
                        </h3>
                        <span className="shrink-0 whitespace-nowrap rounded-md bg-slate-200/70 px-2 py-0.5 text-[11px] font-medium text-ds-muted dark:bg-white/10">{readinessLabel}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {activeDataset ? (
                          <button
                            type="button"
                            disabled={!runtimeReady || busy}
                            onClick={() => appendEpochInputRef.current?.click()}
                            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"
                          >
                            <Plus className="h-3.5 w-3.5 text-accent" />
                            {locale.startsWith('zh') ? '追加期次合并' : 'Append Epochs'}
                          </button>
                        ) : null}
                        {overview.datasets.length >= 2 ? (
                          <button
                            type="button"
                            disabled={!runtimeReady || busy}
                            onClick={() => void mergeMonitoringEpochFiles([], overview.project, overview.datasets.map((d) => d.id))}
                            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-accent/35 bg-accent/8 px-2.5 text-[11.5px] font-semibold text-accent transition hover:bg-accent/15 disabled:opacity-50"
                          >
                            {locale.startsWith('zh') ? `合并全部期次 (${overview.datasets.length})` : `Merge All (${overview.datasets.length})`}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => setTab(activeAnalysis ? 'analysis' : 'quality', 'monitoring')}
                          className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105"
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                          {t(activeAnalysis ? 'engineeringViewResults' : 'engineeringContinueProcessing')}
                        </button>
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[460px] text-left text-[12px]">
                        <thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted">
                          <tr>
                            <th className="whitespace-nowrap px-3.5 py-2.5 pl-5 font-medium">{t('engineeringTabData')}</th>
                            <th className="whitespace-nowrap px-3 py-2.5 font-medium">{t('engineeringSummaryObservations')}</th>
                            <th className="whitespace-nowrap px-3 py-2.5 font-medium">{t('surveyEpoch')}</th>
                            <th className="whitespace-nowrap px-3 py-2.5 font-medium">{t('engineeringDatasetStatus')}</th>
                            <th className="whitespace-nowrap px-3.5 py-2.5 pr-5 text-right font-medium">{locale.startsWith('zh') ? '操作' : 'Action'}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                          {overview.datasets.map((ds) => (
                            <tr key={ds.id} className={ds.id === activeDataset?.id ? 'bg-accent/[0.04]' : 'transition hover:bg-slate-50/70 dark:hover:bg-white/[0.02]'}>
                              <td className="max-w-[172px] truncate px-3.5 py-3 pl-5 font-medium text-ds-ink" title={ds.sourceFileName}>{ds.sourceFileName}</td>
                              <td className="whitespace-nowrap px-3 py-3 tabular-nums text-ds-ink">{ds.observationCount.toLocaleString(locale)} <span className="text-ds-faint">/ {ds.rowCount}</span></td>
                              <td className="whitespace-nowrap px-3 py-3 text-[11.5px] tabular-nums text-ds-muted" title={ds.timeRange?.start ? `${formatDate(ds.timeRange.start, locale)} → ${formatDate(ds.timeRange.end, locale)}` : undefined}>{ds.timeRange?.start ? `${formatShortEpoch(ds.timeRange.start)} → ${formatShortEpoch(ds.timeRange.end)}` : '—'}</td>
                              <td className="whitespace-nowrap px-3 py-3"><span className="inline-flex whitespace-nowrap rounded-md border border-ds-border-muted bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-ds-muted dark:bg-white/[0.05]">{statusLabel(ds.status, t)}</span></td>
                              <td className="whitespace-nowrap px-3.5 py-3 pr-5 text-right">
                                <button
                                  type="button"
                                  onClick={() => { selectMonitoringDataset(ds.id); setTab('quality', 'monitoring') }}
                                  className="whitespace-nowrap text-[12px] font-medium text-accent hover:underline"
                                >
                                  {locale.startsWith('zh') ? '校核与计算 →' : 'Inspect →'}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {visibleSurveyNetworks.length > 0 ? (
                  <div className="engineering-studio-card overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/75 bg-slate-50/55 px-5 py-3 dark:border-white/[0.07] dark:bg-white/[0.02]">
                      <h3 className="text-[13.5px] font-semibold text-ds-ink">
                        {controlPackageInfo?.package
                          ? locale.startsWith('zh')
                            ? `测量控制网联合工程 (${controlPackageInfo.package.stationChecks.length} 个测站已归并)`
                            : `Unified Control Network (${controlPackageInfo.package.stationChecks.length} stations)`
                          : locale.startsWith('zh')
                            ? `测量控制网观测资料 (${visibleSurveyNetworks.length})`
                            : `Survey Control Networks (${visibleSurveyNetworks.length})`}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setTab(surveyResultCurrent ? 'precision' : 'source', 'survey')}
                        className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                        {t(surveyResultCurrent ? 'engineeringViewResults' : 'engineeringContinueProcessing')}
                      </button>
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-white/[0.05]">
                      {visibleSurveyNetworks.map((net) => (
                        <div key={net.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-[12px] transition hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                          <div className="min-w-0">
                            <p className="truncate font-medium text-ds-ink">{net.sourceFile?.name ?? surveyNetworkTypeLabel(net.networkType, t)}</p>
                            <p className="mt-0.5 text-[11px] text-ds-muted">{surveyNetworkTypeLabel(net.networkType, t)} · {statusLabel(net.qualityStatus ?? 'imported', t)}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => { handleSurveyNetworkSelected(net.id, net.revision); setTab('source', 'survey') }}
                            className="shrink-0 whitespace-nowrap font-medium text-accent hover:underline"
                          >
                            {locale.startsWith('zh') ? '基准声明与平差 →' : 'Adjust →'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {activeAnalysis || surveyResultCurrent || manifestOutputs.length ? (
                  <div className="engineering-studio-card flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                    <div>
                      <h3 className="text-[13.5px] font-semibold text-ds-ink">{t('engineeringLatestResult')}</h3>
                      {overview.manifests.length ? (
                        <p className="mt-0.5 text-[11.5px] text-ds-muted">{t('engineeringManifestCountShort', { count: overview.manifests.length })} · {t('engineeringReviewPendingShort')}</p>
                      ) : null}
                      <p className="mt-0.5 text-[12px] text-ds-muted">{activeAnalysis ? t('engineeringSummaryResults', { count: activeAnalysis.results.length }) : t('engineeringReviewSurveyAnalysis')}</p>
                    </div>
                    <button type="button" onClick={() => setTab('deliverables')} className="inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-105">
                      {t('engineeringExportDraft')}
                    </button>
                  </div>
                ) : null}
              </div>
            </section> : null}

            {(['data', 'quality'].includes(displayTab) ||
              ((displayTab === 'source' || displayTab === 'survey') && (!useGuidedControlWorkbench || overview.datasets.length > 0))) ? <section className="border-b border-ds-border-muted bg-ds-card px-5 py-3" aria-label={t('engineeringUnifiedImport')}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <button type="button" disabled={!runtimeReady || busy} onClick={() => folderImportInputRef.current?.click()} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"><FolderOpen className="h-3.5 w-3.5" />{locale.startsWith('zh') ? '导入工程文件夹' : 'Import Folder'}</button>
                  <button type="button" disabled={!runtimeReady || busy} onClick={() => importInputRef.current?.click()} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3.5 text-[12px] font-semibold text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"><Upload className="h-3.5 w-3.5" />{t('engineeringUploadFiles')}</button>
                  <label className="flex max-w-full items-center gap-1.5 text-[12px] text-ds-muted"><span className="shrink-0 whitespace-nowrap">{t('engineeringSourceKind')}</span><select value={importKind} onChange={event => setImportKind(event.target.value as EngineeringImportKind)} className="h-9 max-w-full min-w-0 rounded-lg border border-ds-border-muted bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none"><option value="auto">{t('engineeringSourceAuto')}</option><option value="monitoring">{t('engineeringSourceMonitoring')}</option><option value="survey">{t('engineeringSourceSurvey')}</option></select></label>
                </div>
                {/* 双作业引擎快速切换 */}
                <div className="inline-flex min-h-8 max-w-full flex-wrap items-center rounded-lg border border-ds-border-muted bg-ds-subtle/80 p-0.5 text-[12px]" role="group" aria-label={locale.startsWith('zh') ? '计算作业模式' : 'Computation engine'}>
                  <button
                    type="button"
                    onClick={() => setTab('quality', 'monitoring')}
                    className={`h-7 shrink-0 whitespace-nowrap rounded-[6px] px-2.5 font-medium transition ${
                      displayTab === 'data' || displayTab === 'quality'
                        ? 'bg-ds-card text-ds-ink shadow-2xs'
                        : 'text-ds-muted hover:text-ds-ink'
                    }`}
                  >
                    {locale.startsWith('zh') ? `变形监测校核 (${overview.datasets.length})` : `Monitoring (${overview.datasets.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('source', 'survey')}
                    className={`h-7 shrink-0 whitespace-nowrap rounded-[6px] px-2.5 font-medium transition ${
                      displayTab === 'source' || displayTab === 'survey'
                        ? 'bg-ds-card text-ds-ink shadow-2xs'
                        : 'text-ds-muted hover:text-ds-ink'
                    }`}
                  >
                    {locale.startsWith('zh') ? `控制网严密平差 (${visibleSurveyNetworks.length})` : `Control Network (${visibleSurveyNetworks.length})`}
                  </button>
                </div>
              </div>
              <p className="mt-1 text-[11.5px] leading-5 text-ds-faint">{t('engineeringUnifiedImportHint')}</p>
            </section> : null}

            {(displayTab === 'data' || displayTab === 'quality') ? <details open className="engineering-studio-card mx-5 mt-4 p-3.5"><summary className="cursor-pointer py-1 text-[13px] font-semibold text-ds-ink">{t('engineeringImportedFilesDetails')}</summary><section>
              <PanelHeading title={t('engineeringDataPanelTitle')} description={t('engineeringDataPanelDescription')} />
              <div className="p-4">{overview.datasets.length === 0 ? <EmptyState title={t('engineeringNoMonitoringData')} detail={t('engineeringDataEmptyDetail')} /> : <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_280px]"><div className="overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card"><div className="overflow-x-auto"><table className="min-w-full text-left text-[12px]"><thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted"><tr><th className="px-3.5 py-2.5 font-medium">{t('engineeringTabData')}</th><th className="px-3.5 py-2.5 font-medium">{t('engineeringSummaryObservations')}</th><th className="px-3.5 py-2.5 font-medium">{t('surveyEpoch')}</th><th className="px-3.5 py-2.5 font-medium">{t('engineeringDatasetStatus')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted/70">{overview.datasets.map((dataset) => <tr key={dataset.id} tabIndex={-1} data-evidence-key={JSON.stringify(['dataset', dataset.id])} onClick={() => selectMonitoringDataset(dataset.id)} className={`cursor-pointer transition hover:bg-accent/[0.04] focus:outline focus:outline-2 focus:outline-accent ${dataset.id === activeDataset?.id ? 'bg-accent/[0.06]' : ''}`}><td className="max-w-[260px] px-3.5 py-3"><button type="button" onClick={() => selectMonitoringDataset(dataset.id)} aria-pressed={dataset.id === activeDataset?.id} className="max-w-full truncate rounded text-left font-medium text-ds-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">{dataset.sourceFileName}</button><p className="mt-0.5 text-[11px] text-ds-faint">{t("engineeringSourceVerified")}</p></td><td className="px-3.5 py-3 tabular-nums text-ds-ink">{dataset.observationCount.toLocaleString(locale)}<span className="ml-1 text-[11px] text-ds-faint">/ {dataset.rowCount}</span></td><td className="px-3.5 py-3 tabular-nums text-ds-muted">{formatDate(dataset.timeRange.start, locale)}<br />{formatDate(dataset.timeRange.end, locale)}</td><td className="px-3.5 py-3"><span className="rounded-md border border-ds-border-muted bg-ds-subtle px-2 py-0.5 text-[11px] font-medium text-ds-muted">{statusLabel(dataset.status, t)}</span></td></tr>)}</tbody></table></div></div><div className="overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card">{activeDataset ? <><div className="border-b border-ds-border-muted px-3.5 py-2.5"><p className="text-[12px] font-semibold text-ds-ink">{t('engineeringColumnMapping')}</p><p className="mt-0.5 text-[11px] text-ds-faint">{activeDataset.columnCount} {t('engineeringUnit')} · {activeDataset.unknownColumns.length} {t('engineeringUnknownColumns')}</p></div><dl className="max-h-64 divide-y divide-ds-border-muted/70 overflow-y-auto">{Object.entries(activeDataset.fieldMapping).map(([canonical, source]) => <div key={canonical} className="grid grid-cols-[100px_minmax(0,1fr)] gap-2 px-3.5 py-2 text-[11.5px]"><dt className="text-ds-faint">{monitoringFieldLabel(canonical, t)}</dt><dd className="truncate font-medium text-ds-ink">{source || t('engineeringStatusUnmapped')}</dd></div>)}</dl>{activeDataset.unknownColumns.length ? <div className="border-t border-ds-border-muted px-3.5 py-2.5"><p className="text-[11px] font-medium text-ds-muted">{t('engineeringUnknownColumns')}</p><p className="mt-1 break-words text-[11px] leading-4 text-ds-faint">{activeDataset.unknownColumns.join('、')}</p></div> : null}</> : null}</div></div>}</div>
            </section></details> : null}

            {(displayTab === 'quality' || displayTab === 'data') ? <section>
              {activeDataset ? (
                <div className="mx-5 mt-3.5 space-y-2.5">
                  <MonitoringFieldMappingBar
                    dataset={{
                      id: activeDataset.id,
                      name: activeDataset.sourceFileName,
                      revision: activeDataset.revision,
                      observationCount: activeDataset.observationCount,
                      fieldMapping: {
                        pointId: activeDataset.fieldMapping.point ?? activeDataset.fieldMapping.pointId,
                        observedAt: activeDataset.fieldMapping.timestamp ?? activeDataset.fieldMapping.observedAt,
                        value: activeDataset.fieldMapping.value,
                        periodDelta: activeDataset.fieldMapping.periodDelta,
                        initialValue: activeDataset.fieldMapping.initialValue,
                        cumulative: activeDataset.fieldMapping.cumulative,
                        rate: activeDataset.fieldMapping.rate,
                        controlThreshold: activeDataset.fieldMapping.controlThreshold,
                        unit: activeDataset.fieldMapping.unit,
                        sensorType: activeDataset.fieldMapping.monitoringItem ?? activeDataset.fieldMapping.sensorType
                      },
                      unknownColumns: activeDataset.unknownColumns,
                      findings: activeDataset.findings
                    }}
                    projectRevision={overview.project.revision}
                    projectUnit={overview.project.unit}
                    disabled={!runtimeReady || busy}
                    onRemapped={() => refreshCurrent(true)}
                  />
                  {/* 单位冲突一键对齐 */}
                  {(overview.project.unit === 'm' || activeDataset.findings.some((f) => /unit|单位/i.test(`${f.code ?? ''} ${f.message}`))) ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/60 bg-amber-50/90 px-4 py-2.5 text-[12px] text-amber-900 shadow-2xs dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200" data-testid="engineering-unit-align-banner">
                      <span>
                        {locale.startsWith('zh')
                          ? `当前项目单位为 ${overview.project.unit}，若导入台账为毫米（mm）变形量，可一键对齐项目单位并重新校核：`
                          : `Current project unit is ${overview.project.unit}. Align project unit and revalidate in one click:`}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {overview.project.unit !== 'mm' ? (
                          <button
                            type="button"
                            disabled={!runtimeReady || busy}
                            onClick={() => void alignProjectUnitAndRevalidate('mm')}
                            className="shrink-0 whitespace-nowrap rounded-lg bg-accent px-2.5 py-1 text-[11.5px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
                          >
                            {locale.startsWith('zh') ? '同步项目单位为 mm 并重检' : 'Align unit to mm & recheck'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!runtimeReady || busy}
                            onClick={() => void alignProjectUnitAndRevalidate('m')}
                            className="shrink-0 whitespace-nowrap rounded-lg border border-amber-400/50 bg-ds-card px-2.5 py-1 text-[11.5px] font-medium text-ds-ink hover:bg-ds-hover disabled:opacity-50"
                          >
                            {locale.startsWith('zh') ? '切换为 m 并重检' : 'Align unit to m & recheck'}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="engineering-studio-card mx-5 my-4 overflow-hidden">
                <PanelHeading title={t('engineeringQualityPanelTitle')} description={t('engineeringQualityPanelDescription')} action={<button type="button" onClick={() => void validateDataset()} disabled={!runtimeReady || busy || !activeDataset} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"><ShieldCheck className="h-3.5 w-3.5" />{t('engineeringRecheck')}</button>} />
                {!activeDataset ? <EmptyState title={t('engineeringSelectOrImportDataset')} detail={t('engineeringQualityEmptyDetail')} /> : <div className="p-5"><details open><summary className="cursor-pointer py-1 text-[12px] font-medium text-ds-muted">{t('engineeringIssueCounts', { blocking: blockingFindings.length, warnings: warningFindings.length })}</summary><div className="mt-2.5 grid grid-cols-2 gap-3 lg:grid-cols-4"><Metric label={t('engineeringFindingBlocking')} value={blockingFindings.length} detail={t('engineeringMustFixSource')} tone={blockingFindings.length ? 'danger' : 'success'} /><Metric label={t('engineeringFindingWarning')} value={warningFindings.length} detail={t('engineeringNeedsHumanConfirmation')} tone={warningFindings.length ? 'warning' : 'success'} /><Metric label={t('engineeringFindingAccepted')} value={acceptedWarnings} detail={t('engineeringIncludedInReview')} tone={acceptedWarnings ? 'warning' : 'neutral'} /><Metric label={t('engineeringDatasetStatus')} value={statusLabel(activeDataset.status, t)} detail={t('engineeringObservationCount', { count: activeDataset.observationCount })} /></div></details><div className="mt-4 overflow-hidden rounded-xl border border-ds-border-muted"><div className="overflow-x-auto"><table className="min-w-full text-left text-[12px]"><thead className="border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted"><tr><th className="w-24 px-3.5 py-2.5 font-medium">{t('engineeringFindingLevel')}</th><th className="px-3.5 py-2.5 font-medium">{t('engineeringFindingProblem')}</th><th className="w-24 px-3.5 py-2.5 font-medium">{t('engineeringSourceRow')}</th><th className="w-28 px-3.5 py-2.5 font-medium">{t('engineeringDisposition')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted/70">{activeDataset.findings.length ? activeDataset.findings.map((finding, index) => <tr key={finding.id} tabIndex={-1} data-evidence-key={JSON.stringify(['finding', finding.id])} className={`focus:bg-accent/10 focus:outline focus:outline-2 focus:outline-accent ${finding.status === 'open' && finding.severity === 'blocking' ? 'bg-rose-50/60 dark:bg-rose-500/5' : ''}`}><td className="px-3.5 py-3"><span className={`inline-flex whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${findingTone[finding.severity]}`}>{finding.severity === 'blocking' ? t('engineeringFindingBlocking') : finding.severity === 'warning' ? t('engineeringFindingWarning') : t('engineeringFindingInfo')}</span></td><td className="min-w-[310px] px-3.5 py-3"><p className="text-ds-ink">{surveyDiagnosticText(finding, locale)}<EngineeringEvidenceQuestion label={surveyDiagnosticText(finding, locale)} reference={{ kind: 'monitoring-dataset', datasetId: activeDataset.id, datasetRevision: activeDataset.revision, sourceFileHash: activeDataset.sourceFileHash, selector: { path: ['findings', index], identity: { id: finding.id } } }} /></p><p className="mt-1 text-[11px] leading-4 text-ds-muted">{surveyDiagnosticText(finding, locale, 'action')}</p></td><td className="px-3.5 py-3 tabular-nums text-ds-muted">{finding.row ? t('engineeringRowNumber', { row: finding.row }) : '—'}</td><td className="px-3.5 py-3">{finding.status === 'resolved' ? <span className="whitespace-nowrap text-[11px] text-ds-muted">{t('engineeringFindingResolved')}</span> : finding.status === 'accepted' ? <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5 shrink-0" />{t('engineeringFindingAccepted')}</span> : finding.severity === 'warning' ? <span className="whitespace-nowrap text-[11px] text-amber-800 dark:text-amber-200">{t('engineeringPendingConfirmation')}</span> : finding.severity === 'blocking' ? <button type="button" onClick={() => importInputRef.current?.click()} className="h-8 shrink-0 whitespace-nowrap text-[11px] font-medium text-accent">{t('engineeringReplaceSource')}</button> : <span className="whitespace-nowrap text-[11px] text-ds-faint">{t('engineeringNoActionShort')}</span>}</td></tr>) : <tr><td colSpan={4} className="px-3.5 py-10 text-center text-ds-muted">{t('engineeringNoIssuesShort')}</td></tr>}</tbody></table></div></div></div>}
              </div>
              {activeDataset ? <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 border-t border-ds-border-muted bg-ds-card px-5 py-3">
                <p className="mr-auto text-[12px] text-ds-muted">{t('engineeringConfirmSourceUnit', { source: activeDataset.sourceFileName, unit: overview.project.unit })}</p>
                <button type="button" onClick={() => setTab('dashboard')} className="h-9 shrink-0 whitespace-nowrap rounded-lg px-3 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink">{t('engineeringEditBasis')}</button>
                {warningFindings.length ? (
                  <>
                    <button type="button" disabled={!runtimeReady || busy || blockingFindings.length > 0} onClick={() => void acceptWarnings()} className="h-9 shrink-0 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3.5 text-[12px] font-semibold text-ds-ink transition hover:bg-ds-hover disabled:opacity-50">{t('engineeringConfirmContinue', { count: warningFindings.length })}</button>
                    <button type="button" disabled={!runtimeReady || busy || blockingFindings.length > 0} onClick={() => void acceptWarningsAndRunAnalysis()} className="h-9 shrink-0 whitespace-nowrap rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50">{locale.startsWith('zh') ? '确认提示并立即计算' : 'Confirm & Calculate'}</button>
                  </>
                ) : <button type="button" disabled={!runtimeReady || busy || blockingFindings.length > 0 || activeDataset.status !== 'validated'} onClick={() => void runAnalysis()} className="h-9 shrink-0 whitespace-nowrap rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50">{t('surveyStartCalculation')}</button>}
              </div> : null}
            </section> : null}

            {(displayTab === 'source' ||
              displayTab === 'survey' ||
              displayTab === 'precision' ||
              (useGuidedControlWorkbench &&
                overview.datasets.length === 0 &&
                manifestOutputs.length === 0 &&
                (displayTab === 'dashboard' || displayTab === 'deliverables' || displayTab === 'review'))) ? <section className="p-4 sm:p-5">
              {displayTab === 'precision' ? (
                <div className="mb-3 flex flex-wrap items-center justify-end gap-3">
                  <button
                    type="button"
                    data-testid="switch-to-hsr-special-analysis"
                    onClick={() => setTab('analysis', 'monitoring')}
                    className="max-w-full rounded-lg border border-blue-200 bg-blue-50/85 px-3 py-1.5 text-left text-[11.5px] font-semibold text-blue-700 hover:bg-blue-100 dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-200"
                  >
                    {locale.startsWith('zh')
                      ? resolveClientEngineeringScenario({
                          name: overview.project.name,
                          taskType: overview.project.taskType,
                          monitoringType: overview.project.monitoringType,
                          taskContext: overview.project.taskContext,
                          hasControlPackage: Boolean(activeControlPkg),
                          planeGradePreset: activeControlPkg?.planeGradePreset,
                          heightGradePreset: activeControlPkg?.heightGradePreset,
                          ...controlPackageScenarioHints(activeControlPkg)
                        }).enableHsrCpiiiTables
                        ? '切换至线下沉降铺轨评估 · 隧道 SAA · 轨道精调专题台 →'
                        : '切换至工程专项核算台（沉降回归 · 隧道断面 · 线路几何）→'
                      : 'Switch to Special Analysis Workbench (Settlement / Tunnel / Track) →'}
                  </button>
                </div>
              ) : null}
              {useGuidedControlWorkbench ? (
                <ControlNetworkGuidedWorkbench
                  workspaceRoot={workspaceRoot}
                  project={overview.project}
                  runtimeReady={runtimeReady}
                  pkg={controlPackageInfo?.package ?? null}
                  unmergedStationFileCount={controlPackageInfo?.unmergedStationFileCount ?? 0}
                  unmergedStationNames={controlPackageInfo?.unmergedStationNames ?? []}
                  network={(activeSurveyNetwork as unknown as Parameters<typeof ControlNetworkGuidedWorkbench>[0]['network']) ?? null}
                  adjustment={(latestSurveyAdjustment as unknown as Parameters<typeof ControlNetworkGuidedWorkbench>[0]['adjustment']) ?? null}
                  preferredStep={
                    guidedStepRequest
                      ? guidedStepRequest.step
                      : displayTab === 'precision'
                        ? 4
                        : displayTab === 'deliverables' || displayTab === 'review'
                          ? 5
                          : undefined
                  }
                  preferredStepNonce={guidedStepRequest?.nonce}
                  onStepChange={setGuidedActiveStep}
                  onChooseFolder={() => {
                    folderImportTargetsCurrentRef.current = true
                    folderImportInputRef.current?.click()
                  }}
                  onChooseFiles={() => importInputRef.current?.click()}
                  onRenameProject={async (nextName) => {
                    const updated = await runtimeRequest<{ project: Project }>(`/v1/engineering/projects/${overview.project.id}`, 'PATCH', {
                      name: nextName,
                      expectedRevision: overview.project.revision,
                      idempotencyKey: `rename-guided-${overview.project.id}-${overview.project.revision}-${Date.now()}`
                    })
                    if (controlPackageInfo?.package) {
                      await runtimeRequest(`/v1/engineering/survey/projects/${encodeURIComponent(overview.project.id)}/package/export-archive`, 'POST', {
                        idempotencyKey: `rename-sync-archive-${overview.project.id}-${Date.now()}`
                      }).catch(() => undefined)
                    }
                    await Promise.all([loadOverview(overview.project.id), loadSurveySummary(overview.project.id)])
                    setOverview((current) => (current?.project.id === updated.project.id ? { ...current, project: updated.project } : current))
                    setProjectDraft(projectToDraft(updated.project))
                    setProjects((current) => current.map((item) => (item.id === updated.project.id ? updated.project : item)))
                    window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
                  }}
                  onConfirmDatum={async ({ coordinateSystem: nextCoord, verticalDatum: nextVert }) => {
                    const updated = await runtimeRequest<{ project: Project }>(`/v1/engineering/projects/${overview.project.id}`, 'PATCH', {
                      taskContext: {
                        ...overview.project.taskContext,
                        ...(nextCoord ? { coordinateSystem: nextCoord } : {}),
                        ...(nextVert ? { verticalDatum: nextVert } : {})
                      },
                      expectedRevision: overview.project.revision,
                      idempotencyKey: `confirm-datum-${overview.project.id}-${overview.project.revision}-${Date.now()}`
                    })
                    setOverview((current) => (current?.project.id === updated.project.id ? { ...current, project: updated.project } : current))
                    setProjectDraft(projectToDraft(updated.project))
                    setProjects((current) => current.map((item) => (item.id === updated.project.id ? updated.project : item)))
                    window.dispatchEvent(new CustomEvent('workwise:engineering-projects-changed'))
                  }}
                  onBusyChange={setWorkbenchBusy}
                  onReloadAll={async () => {
                    await Promise.all([loadOverview(overview.project.id), loadSurveySummary(overview.project.id)])
                    setSurveyRefreshToken((v) => v + 1)
                  }}
                  onOpenAi={() => {
                    setAiOpen(true)
                    window.requestAnimationFrame(() =>
                      document.querySelector<HTMLTextAreaElement>('.engineering-persistent-chat textarea')?.focus()
                    )
                  }}
                  onSwitchLegacySingleView={() => setForceLegacySingleSurvey(true)}
                />
              ) : (
                <>
                  {forceLegacySingleSurvey && (controlPackageInfo?.package || (controlPackageInfo?.unmergedStationFileCount ?? 0) > 0) ? (
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent/[0.05] px-4 py-2.5 text-[12px]">
                      <span className="text-ds-ink">当前处于单文件底层检视模式。建议返回多测站控制网五步向导完成联合平差与成果归档。</span>
                      <button
                        type="button"
                        onClick={() => setForceLegacySingleSurvey(false)}
                        className="shrink-0 whitespace-nowrap rounded-lg bg-accent px-3 py-1 font-semibold text-white"
                      >
                        返回控制网五步向导工作台
                      </button>
                    </div>
                  ) : null}
                  <SurveyAdjustmentPanel key={surveyFileScope} project={overview.project} runtimeReady={runtimeReady}
                    compact
                    refreshToken={surveyRefreshToken}
                    navigationTarget={evidenceNavigation?.kind === 'survey' ? evidenceNavigation : null}
                    preferredSection={displayTab === 'precision' ? 'result' : 'network'}
                    onChooseFiles={() => importInputRef.current?.click()}
                    onViewDelivery={() => setTab('deliverables')}
                    onExportComparison={previewComparison}
                    onNetworkSelected={handleSurveyNetworkSelected}
                    pendingFiles={pendingSurveyFiles[surveyFileScope] ?? []}
                    onRemovePendingFile={(file) => setPendingSurveyFiles((current) => ({ ...current, [surveyFileScope]: (current[surveyFileScope] ?? []).filter((item) => item !== file) }))}
                    onOpenAi={() => {
                      setAiOpen(true)
                      window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.engineering-persistent-chat textarea')?.focus())
                    }}
                    onAdjustmentComplete={(id) => { recordEngineeringUsage('resultsReached'); setSurveyAdjustmentIds((current) => current.includes(id) ? current : [...current, id]); setTab('precision'); void Promise.all([loadOverview(selectedProjectId), loadSurveySummary(selectedProjectId)]) }} onDeformationComplete={(id) => setSurveyDeformationIds((current) => current.includes(id) ? current : [...current, id])} />
                </>
              )}
            </section> : null}

            {displayTab === 'analysis' ? <section tabIndex={-1} data-evidence-key={JSON.stringify(['analysis', activeAnalysis?.id])} className="space-y-4 p-4 sm:p-5 focus:outline focus:outline-2 focus:outline-accent">
              <div
                data-testid="eng-analysis-subtabs"
                role="tablist"
                aria-label={locale.startsWith('zh') ? '监测分析工作台切换' : 'Monitoring Analysis Views'}
                className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-ds-border-muted bg-ds-subtle p-1"
              >
                {([
                  ['overview', locale.startsWith('zh') ? '监测统计与专项' : 'Overview & HSR'],
                  ['advanced', locale.startsWith('zh') ? '高级时序、预测与净空' : 'Signal, Forecast & Clearance'],
                  ['crossing', locale.startsWith('zh') ? '穿越工况快报' : 'Crossing Express'],
                  ['alarms', locale.startsWith('zh') ? '三色预警与消警闭环' : 'Alarm & Clearance Center']
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={analysisSubTab === key}
                    data-testid={`eng-analysis-subtab-${key}`}
                    onClick={() => setAnalysisSubTab(key)}
                    className={`inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg px-3 text-[12px] font-medium transition ${
                      analysisSubTab === key
                        ? 'bg-ds-card text-ds-ink shadow-[0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-inset ring-ds-border-muted'
                        : 'text-ds-muted hover:text-ds-ink'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {analysisSubTab === 'overview' ? (
                <>
              <div className="engineering-studio-card overflow-hidden">
                <PanelHeading title={t('engineeringAnalysisPanelTitle')} description={t('engineeringAnalysisPanelDescription')} action={<div className="flex flex-wrap items-center gap-2">{surveyNetworks.length > 0 ? <button type="button" onClick={() => setTab('precision', 'survey')} className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] font-medium text-accent hover:bg-ds-hover">{locale.startsWith('zh') ? '查看平差成果' : 'Survey Results'}</button> : null}<button type="button" onClick={() => void createChart()} disabled={!runtimeReady || busy || !activeAnalysis} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:border-accent/40 hover:text-accent disabled:opacity-50"><BarChart3 className="h-3.5 w-3.5 text-accent" />{t('engineeringTrendChart')}</button><button type="button" onClick={() => void runAnalysis()} disabled={!runtimeReady || busy || !activeDataset || blockingFindings.length > 0 || warningFindings.length > 0 || activeDataset.status !== 'validated'} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border px-3 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50"><Activity className="h-3.5 w-3.5" />{t('engineeringRunAnalysis')}</button></div>} />
                {!activeDataset ? <EmptyState title={t('engineeringNoMonitoringSelected')} detail={t('engineeringAnalysisEmptyDetail')} /> : !activeAnalysis ? <EmptyState title={t('engineeringNoAnalysis')} detail={t('engineeringAnalysisResultDetail')} action={<button type="button" onClick={() => void runAnalysis()} disabled={!runtimeReady || busy} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"><Activity className="h-3.5 w-3.5" />{t('engineeringRunDeterministicAnalysis')}</button>} /> : <div className="p-5"><div className="grid grid-cols-2 gap-3 lg:grid-cols-5"><Metric label={t('engineeringStatusNormal')} value={analysisCounts.normal} detail={t('engineeringBelowWarningThreshold')} tone="success" /><Metric label={t('engineeringStatusWarning')} value={analysisCounts.warning} detail={t('engineeringAttentionRange')} tone={analysisCounts.warning ? 'warning' : 'neutral'} /><Metric label={t('engineeringStatusAlarm')} value={analysisCounts.alarm} detail={t('engineeringAtOrAboveThreshold')} tone={analysisCounts.alarm ? 'danger' : 'neutral'} /><Metric label={t('engineeringStatusControl')} value={analysisCounts.control} detail={t('engineeringControlState')} tone={analysisCounts.control ? 'danger' : 'neutral'} /><Metric label={t('engineeringStatusUnresolved')} value={analysisCounts.unresolved} detail={t('engineeringThresholdUnresolvedReason')} tone={analysisCounts.unresolved ? 'warning' : 'neutral'} /></div><InteractiveMonitoringTrendChart datasetId={activeDataset.id} runtimeReady={runtimeReady} locale={locale} runtimeRequest={runtimeRequest} thresholdsOverride={overview.project.thresholds} />{chart || inlineChartSvg ? <div className="mt-4 overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card"><div className="flex flex-wrap items-center gap-2 border-b border-ds-border-muted bg-ds-subtle px-4 py-2.5 text-[12px]"><BarChart3 className="h-4 w-4 text-accent" /><span className="min-w-0 flex-1 truncate font-semibold text-ds-ink">{t('engineeringChartCreated')}</span>{chartPath ? <button type="button" onClick={() => previewWorkspaceFile({ workspaceRoot, path: chartPath })} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11.5px] font-medium text-accent hover:underline"><PanelRightOpen className="h-3.5 w-3.5" />{locale.startsWith('zh') ? '右侧大图预览' : 'Open in sidebar'}</button> : null}{chartPath ? <button type="button" onClick={() => void saveGeneratedWorkspaceFileAs({ workspaceRoot, sourcePath: chartPath, suggestedName: chartPath.split('/').pop(), mimeType: 'image/svg+xml' })} className="shrink-0 whitespace-nowrap text-[11.5px] text-ds-muted hover:text-ds-ink">{locale.startsWith('zh') ? '导出 SVG' : 'Export SVG'}</button> : null}{chart ? <span className="shrink-0 whitespace-nowrap rounded-md bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">{statusLabel(chart.validation, t)}</span> : null}</div>{inlineChartSvg ? <div className="overflow-x-auto bg-ds-card p-3.5" data-testid="engineering-inline-trend-svg" dangerouslySetInnerHTML={{ __html: inlineChartSvg }} /> : null}</div> : <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-ds-border bg-ds-subtle px-4 py-3 text-[12px]"><span className="text-ds-muted">{locale.startsWith('zh') ? '已生成测点统计结果，可一键渲染多测点时序变形趋势 SVG 曲线图：' : 'Generate interactive SVG deformation trend curves for current monitoring results:'}</span><button type="button" disabled={!runtimeReady || busy} onClick={() => void createChart()} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"><BarChart3 className="h-3.5 w-3.5" />{t('engineeringTrendChart')}</button></div>}<div className="mt-4 flex flex-wrap items-center gap-1.5 text-[12px]">{([['all', locale.startsWith('zh') ? `全部测点 (${activeAnalysis.results.length})` : `All (${activeAnalysis.results.length})`], ['warn-alarm', locale.startsWith('zh') ? `预警与报警 (${analysisCounts.warning + analysisCounts.alarm + analysisCounts.control})` : `Alerts (${analysisCounts.warning + analysisCounts.alarm + analysisCounts.control})`], ['anomaly', locale.startsWith('zh') ? `异常突变 (${activeAnalysis.results.filter(r => r.anomaly).length})` : `Anomalies (${activeAnalysis.results.filter(r => r.anomaly).length})`]] as const).map(([filterKey, filterLabel]) => <button key={filterKey} type="button" onClick={() => setResultFilter(filterKey)} className={`inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg px-2.5 font-medium transition ${resultFilter === filterKey ? 'bg-accent text-white hover:brightness-105' : 'border border-ds-border-muted bg-ds-card text-ds-muted hover:text-ds-ink'}`}>{filterLabel}</button>)}</div><div className="mt-3 overflow-hidden rounded-xl border border-ds-border-muted"><div className="overflow-x-auto"><table className="min-w-full text-left text-[12px]"><thead className="sticky top-0 border-b border-ds-border-muted bg-ds-subtle text-[11.5px] text-ds-muted"><tr><th className="px-3.5 py-2.5 font-medium">{t('engineeringAnalysisTableItemPoint')}</th><th className="px-3.5 py-2.5 font-medium">{t('engineeringCurrentValue')}</th><th className="px-3.5 py-2.5 font-medium">{t('engineeringCumulativeChange')}</th><th className="px-3.5 py-2.5 font-medium">{t('engineeringChangeRate')}</th><th className="px-3.5 py-2.5 font-medium">{t('engineeringTrend')}</th><th className="px-3.5 py-2.5 font-medium">{t('engineeringThresholdStatus')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted/70">{filteredAnalysisResults.map((result, index) => <tr key={`${result.monitoringItem}-${result.point}`} className={monitoringThresholdStatus(result) === 'alarm' || monitoringThresholdStatus(result) === 'control' ? 'bg-rose-50/55 dark:bg-rose-500/5' : monitoringThresholdStatus(result) === 'warning' ? 'bg-amber-50/45 dark:bg-amber-500/5' : 'transition hover:bg-ds-hover'}><td className="px-3.5 py-3"><p className="font-medium text-ds-ink">{result.point}<EngineeringEvidenceQuestion label={`${result.monitoringItem} / ${result.point}`} reference={{ kind: 'monitoring-analysis', analysisId: activeAnalysis.id, datasetId: activeAnalysis.datasetId, inputHash: activeAnalysis.inputHash, algorithmVersion: activeAnalysis.algorithmVersion, selector: { path: ['results', activeAnalysis.results.indexOf(result) >= 0 ? activeAnalysis.results.indexOf(result) : index], identity: { monitoringItem: result.monitoringItem, point: result.point } } }} /></p><p className="mt-0.5 text-[11px] text-ds-faint">{result.monitoringItem}</p></td><td className="px-3.5 py-3 tabular-nums font-medium text-ds-ink"><MonitoringResultValue value={result.currentValue} unit={result.unit} locale={locale} t={t} /></td><td className="px-3.5 py-3 tabular-nums text-ds-ink"><MonitoringResultValue value={result.cumulativeChange} unit={result.unit} locale={locale} t={t} /></td><td className="px-3.5 py-3 tabular-nums text-ds-ink"><MonitoringResultValue value={result.changeRate} unit={result.unit} perDay locale={locale} t={t} /></td><td className="px-3.5 py-3"><span className="text-ds-muted">{statusLabel(result.trend, t)}{result.anomaly ? <span className="ml-1.5 text-rose-600 dark:text-rose-300">{t('engineeringAnomaly')}</span> : null}</span></td><td className="px-3.5 py-3"><span className={`inline-flex whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium ${thresholdTone[monitoringThresholdStatus(result)]}`}>{statusLabel(monitoringThresholdStatus(result), t)}</span>{result.unitStatus === 'source-differs' ? <p className="mt-1 max-w-64 text-[11px] text-ds-muted">{t('engineeringMonitoringSourceUnitDiffers', { sourceUnit: result.unit, projectUnit: overview.project.unit })}</p> : result.unitStatus === 'conflict' ? <p className="mt-1 max-w-64 text-[11px] text-ds-muted">{t('engineeringMonitoringUnitConflict')}</p> : !result.unit?.trim() || !result.unitStatus ? <p className="mt-1 max-w-64 text-[11px] text-ds-muted">{t('engineeringMonitoringLegacyThreshold', { status: statusLabel(result.thresholdStatus, t) })}</p> : null}</td></tr>)}</tbody></table></div></div><div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-muted/70 pt-3.5"><p className="text-[11.5px] text-ds-faint">{activeDataset.sourceFileName} · {formatDate(activeAnalysis.createdAt, locale)}</p><button type="button" onClick={() => setTab('deliverables')} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-4 text-[12.5px] font-semibold text-white shadow-2xs transition hover:brightness-105">{t('engineeringExportDraft')}</button></div></div>}
              </div>
              <HsrSpecialAnalysisPanel
                workspaceRoot={workspaceRoot}
                projectId={overview.project.id}
                projectRevision={overview.project.revision}
                projectName={overview.project.name}
                activeDatasetId={activeDataset?.id}
                hasDataset={Boolean(activeDataset)}
                runtimeReady={runtimeReady}
                autoHydrate
                onOpenAi={() => {
                  setAiOpen(true)
                  window.requestAnimationFrame(() =>
                    document.querySelector<HTMLTextAreaElement>('.engineering-persistent-chat textarea')?.focus()
                  )
                }}
              />
                </>
              ) : analysisSubTab === 'advanced' ? (
                <MonitoringAdvancedWorkbench
                  projectId={overview.project.id}
                  projectName={overview.project.name}
                  workspaceRoot={overview.project.workspace}
                  locale={locale}
                  runtimeReady={runtimeReady}
                  runtimeRequest={runtimeRequest}
                  onOpenReportGuardrail={() => setTab('deliverables')}
                  onSendToWrite={handleSendMonitoringReportToWrite}
                />
              ) : analysisSubTab === 'crossing' ? (
                <CrossingExpressPanel
                  projectId={overview.project.id}
                  projectName={overview.project.name}
                  workspaceRoot={overview.project.workspace}
                  locale={locale}
                  runtimeReady={runtimeReady}
                  runtimeRequest={runtimeRequest}
                  onSendToWrite={handleSendMonitoringReportToWrite}
                />
              ) : (
                <MonitoringAlarmCenter
                  projectId={overview.project.id}
                  projectName={overview.project.name}
                  workspaceRoot={overview.project.workspace}
                  locale={locale}
                  runtimeReady={runtimeReady}
                  runtimeRequest={runtimeRequest}
                  onSendToWrite={handleSendMonitoringReportToWrite}
                />
              )}
            </section> : null}

            {(displayTab === 'deliverables' || displayTab === 'review') &&
            !(useGuidedControlWorkbench && overview.datasets.length === 0 && manifestOutputs.length === 0) ? <section className="p-4 pb-0 sm:p-5 sm:pb-0">
              <div className="engineering-studio-card overflow-hidden">
                {previewComparisons.length ? <div role="status" tabIndex={-1} data-comparison-delivery className="border-b border-ds-border-muted px-5 py-3 text-[12px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"><p className="font-medium text-ds-ink">{t('surveyPeriodComparisonTitle')}</p>{previewComparisons.map(item => <p key={item.id} className="mt-1 break-words text-ds-muted">{t('surveyPeriodExportScope', { reference: item.referenceEpoch, current: item.currentEpoch, count: item.segments.length })}</p>)}{comparisonPreviewStale ? <p className="mt-2 text-amber-700 dark:text-amber-300">{t('surveyPeriodExportStale')}</p> : null}</div> : null}
                <PanelHeading
                  title={t('engineeringDeliverablesTitle')}
                  description={t('engineeringDeliverablesDescription')}
                  action={
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => void previewDeliverables()} disabled={!runtimeReady || busy || !hasDeliveryInputs} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-semibold text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"><FileOutput className="h-3.5 w-3.5 text-accent" />{t('engineeringGeneratePreview')}</button>
                      <button type="button" data-testid="engineering-preview-and-finalize" onClick={() => void previewAndFinalizeDeliverables()} disabled={!runtimeReady || busy || !hasDeliveryInputs} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white shadow-2xs transition hover:brightness-105 disabled:opacity-50"><FileCheck2 className="h-3.5 w-3.5" />{locale.startsWith('zh') ? '一键生成并归档固化' : 'Generate & Finalize'}</button>
                    </div>
                  }
                />
                {!hasDeliveryInputs ? <EmptyState title={t('engineeringChooseDataset')} detail={t('engineeringDeliverablesEmptyDetail')} /> : <div className="p-5"><div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,360px),1fr))] gap-5"><div><div className="overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card"><div className="flex flex-wrap items-start justify-between gap-2 border-b border-ds-border-muted bg-ds-subtle px-3.5 py-3"><div className="min-w-0 flex-1"><p className="text-[13px] font-semibold text-ds-ink">{t('engineeringPreviewOutput')}</p><p className="mt-0.5 text-[11px] text-ds-faint">{t(manifestOutputs.length ? displayedPreview && !preview ? 'engineeringDraftRestored' : 'engineeringDraftReady' : 'engineeringPreviewNotGenerated')}</p></div>{!displayedPreview && latestManifest ? <span className="shrink-0 whitespace-nowrap rounded-md bg-sky-500/12 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">{t('engineeringReviewStatus')}: {statusLabel(latestManifest.reviewStatus, t)}</span> : displayedPreview ? <span className="shrink-0 whitespace-nowrap rounded-md bg-sky-500/12 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">{t('engineeringNotArchived')}</span> : null}</div>{deliveryCitations.length ? <div className="border-b border-ds-border-muted px-3.5 py-3"><p className="mb-1 text-[11px] font-medium text-ds-muted">{t('engineeringSourceCitations')}</p>{deliveryCitations.map((citation) => <p key={citation.id} className="text-[11px] leading-5 text-ds-muted">{professionalCitationDisplay(citation.source, citation.sourceType, citation.locator, locale.startsWith('en'))}</p>)}</div> : null}{professionalOutputs.length ? <div className="divide-y divide-ds-border-muted/70">{professionalOutputs.map(renderDeliveryOutput)}</div> : <div className="px-3 py-12 text-center text-[12px] text-ds-muted">{t(overview.latestPreviewUnavailable ? 'engineeringRecordedPreviewUnavailable' : 'engineeringPreviewEmpty')}</div>}{internalOutputs.length ? <details className="border-t border-ds-border-muted px-3.5 py-3"><summary className="cursor-pointer text-[12px] font-medium text-ds-muted">{t('engineeringInternalRecords')}</summary><p className="mt-2 text-[11px] leading-5 text-ds-faint">{t('engineeringInternalRecordsDescription')}</p><div className="mt-2 divide-y divide-ds-border-muted/70">{internalOutputs.map(renderDeliveryOutput)}</div></details> : null}</div>{latestRun ? <details className="mt-4 rounded-xl border border-ds-border-muted px-3.5 py-2.5 text-[12px]"><summary className="cursor-pointer font-medium text-ds-muted">{t('engineeringAdvancedDetails')}</summary><div className="mt-2"><p className="font-medium text-ds-ink">{t('engineeringLatestRun')}</p><p className="mt-1 text-ds-muted">{statusLabel(latestRun.status, t)} · {formatDate(latestRun.updatedAt, locale)}</p>{latestRun.error ? <p className="mt-1 text-rose-700 dark:text-rose-300">{surveyRuntimeErrorText(latestRun.error, locale)}</p> : null}</div></details> : null}</div><details open className="self-start overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card"><summary className="cursor-pointer bg-ds-subtle px-3.5 py-3 text-[13px] font-semibold text-ds-ink">{t('engineeringCitations')}</summary><div className="border-t border-ds-border-muted px-3.5 py-2.5"><p className="text-[11px] leading-4 text-ds-faint">{t('engineeringCitationsDescription')}</p></div><div className="space-y-2 px-3.5 py-3"><select aria-label={t('engineeringCitationType')} value={citationType} onChange={(event) => setCitationType(event.target.value as Citation['sourceType'])} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"><option value="standard">{t('engineeringStandardClause')}</option><option value="knowledge-base">{t('engineeringKnowledgeBase')}</option><option value="attachment">{t('engineeringLocalAttachment')}</option><option value="other">{t('engineeringOtherSource')}</option></select><input aria-label={t('engineeringSourceNamePlaceholder')} value={citationSource} onChange={(event) => setCitationSource(event.target.value)} placeholder={t('engineeringSourceNamePlaceholder')} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent" /><input aria-label={t('engineeringLocatorPlaceholder')} value={citationLocator} onChange={(event) => setCitationLocator(event.target.value)} placeholder={t('engineeringLocatorPlaceholder')} className="h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent" /><button type="button" onClick={addCitation} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border px-2.5 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover"><Plus className="h-3.5 w-3.5" />{t('engineeringAddCitation')}</button></div><div className="divide-y divide-ds-border-muted/70 border-t border-ds-border-muted">{citations.length ? citations.map((citation) => <div key={citation.id} className="group flex gap-2 px-3.5 py-2.5"><FileCheck2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" /><div className="min-w-0 flex-1"><p className="truncate text-[11.5px] font-medium text-ds-ink">{professionalCitationSource(citation.source, citation.sourceType, locale.startsWith('en'))}</p><p className="mt-0.5 truncate text-[11px] text-ds-faint">{t(({ standard: 'engineeringStandardClause', 'knowledge-base': 'engineeringKnowledgeBase', attachment: 'engineeringLocalAttachment', other: 'engineeringOtherSource' } as const)[citation.sourceType])}{professionalCitationLocator(citation.locator) ? ` · ${professionalCitationLocator(citation.locator)}` : ''}</p></div><button type="button" onClick={() => setCitations((current) => current.filter((item) => item.id !== citation.id))} className="text-ds-faint opacity-0 transition hover:text-rose-600 group-hover:opacity-100 focus-visible:opacity-100" aria-label={t('engineeringRemoveCitation', { source: professionalCitationSource(citation.source, citation.sourceType, locale.startsWith('en')) })}>×</button></div>) : <p className="px-3.5 py-4 text-[11px] text-ds-faint">{t('engineeringNoCitations')}</p>}</div></details></div></div>}
              </div>
            </section> : null}

            {(displayTab === 'review' || displayTab === 'deliverables') ? (
              <div className="mx-5 mt-5">
                <EngineeringReportGuardrailPanel
                  projectId={overview.project.id}
                  projectName={overview.project.name}
                  runtimeReady={runtimeReady}
                  locale={locale}
                  request={runtimeRequest}
                />
              </div>
            ) : null}

            {(displayTab === 'review' || displayTab === 'deliverables') ? <details className="engineering-studio-card m-5 p-3.5" open={displayTab === 'review' || evidenceNavigation?.kind === 'artifact' ? true : undefined}><summary className="cursor-pointer py-1 text-[13px] font-semibold text-ds-muted transition hover:text-ds-ink">{t('engineeringArchiveDetails')}</summary><section>
              <PanelHeading
                title={t('engineeringReviewTitle')}
                description={t('engineeringReviewDescription')}
                action={<button type="button" onClick={() => void finalizeDeliverables()} disabled={!runtimeReady || busy || finalizationBlocked} className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3.5 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"><FileCheck2 className="h-3.5 w-3.5" />{t('engineeringGenerateReviewManifest')}</button>}
              />
              <div className="p-5">
                <div className="engineering-review-layout">
                  <div>
                    <div className="overflow-hidden rounded-lg border border-ds-border-muted">
                      <div className="border-b border-ds-border-muted bg-ds-subtle px-3 py-2.5 text-[12px] font-semibold text-ds-muted">{t('engineeringReviewChecklist')}</div>
                      <div className="divide-y divide-ds-border-muted">
                        <ReviewRow ok={previewComparisons.length ? comparisonPreviewCurrent : hasDeliveryInputs} label={t('engineeringReviewDatasetSelected')} detail={previewComparisons.length ? t('engineeringReviewSurveyInputs', { adjustments: comparisonAdjustmentIds.length, deformations: 0 }) : activeDataset ? `${activeDataset.sourceFileName} · ${activeDataset.observationCount.toLocaleString(locale)} ${t('engineeringObservationUnit')}` : hasSurveyDeliveryInputs ? t('engineeringReviewSurveyInputs', { adjustments: surveyAdjustmentIds.length, deformations: surveyDeformationIds.length }) : t('engineeringReviewChooseDataset')} />
                        <ReviewRow ok={previewComparisons.length ? comparisonPreviewCurrent : blockingFindings.length === 0 && hasDeliveryInputs} label={t('engineeringReviewBlockersCleared')} detail={previewComparisons.length ? t(comparisonPreviewCurrent ? 'engineeringReviewNoBlockers' : 'surveyPeriodExportStale') : blockingFindings.length ? t('engineeringReviewBlockersRemaining', { count: blockingFindings.length }) : t('engineeringReviewNoBlockers')} />
                        <ReviewRow ok={previewComparisons.length ? comparisonPreviewCurrent : warningFindings.length === 0 && hasDeliveryInputs} label={t('engineeringReviewWarningsConfirmed')} detail={previewComparisons.length ? t('surveyProfessionalNotEvaluated') : warningFindings.length ? t('engineeringReviewWarningsRemaining', { count: warningFindings.length }) : acceptedWarnings ? t('engineeringReviewWarningsAccepted', { count: acceptedWarnings }) : t('engineeringReviewNoWarnings')} />
                        <ReviewRow ok={previewComparisons.length ? comparisonPreviewCurrent : hasDeliveryAnalysis} label={t('engineeringReviewAnalysisDone')} detail={previewComparisons.length ? t('engineeringReviewSurveyAnalysis') : activeAnalysis ? `${activeAnalysis.results.length.toLocaleString(locale)} ${t('engineeringAnalysisResultUnit')}` : hasDeliveryAnalysis ? t('engineeringReviewSurveyAnalysis') : t('engineeringReviewRunAnalysis')} />
                        <ReviewRow ok={professionalOutputs.length > 0} label={t('engineeringReviewDeliverablesReady')} detail={professionalOutputs.length ? t('engineeringReviewableOutputs', { count: professionalOutputs.length }) : t('engineeringReviewGenerateDeliverables')} />
                      </div>
                    </div>
                    <div className="mt-5 rounded-lg border border-ds-border-muted">
                      <div className="border-b border-ds-border-muted px-3 py-3">
                        <p className="text-[13px] font-semibold text-ds-ink">{t('engineeringReviewManifestTitle')}</p>
                        <p className="mt-1 text-[11px] text-ds-faint">{t('engineeringReviewManifestHint')}</p>
                      </div>
                      {overview.manifests.length ? <div className="divide-y divide-ds-border-muted">{overview.manifests.map((manifest) => {
                        const deliverableOutputs = manifest.outputs.filter((output) => !isInternalDeliveryOutput(output))
                        const recordOutputs = manifest.outputs.filter(isInternalDeliveryOutput)
                        const renderArchivedOutput = (output: Output) => <div key={output.path} tabIndex={-1} data-evidence-key={JSON.stringify(['artifact', manifest.id, output.path])} className="my-1 break-all border-l-2 border-ds-border pl-2 text-[11.5px] focus:outline focus:outline-2 focus:outline-accent"><p className="font-medium">{output.path.split('/').pop() ?? output.path}</p><p className="text-[11px] text-ds-muted">{formatBytes(output.sizeBytes, locale)}</p></div>
                        return <div key={manifest.id} className="px-3 py-3"><div className="flex items-start gap-2"><FileCheck2 className="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-300" /><div className="min-w-0"><p className="text-[12px] font-medium text-ds-ink">{t('engineeringReviewDraftLabel')}</p>{deliverableOutputs.map(renderArchivedOutput)}{recordOutputs.length ? <details className="mt-2"><summary className="cursor-pointer text-[11px] text-ds-muted">{t('engineeringInternalRecords')}</summary>{recordOutputs.map(renderArchivedOutput)}</details> : null}<button type="button" aria-label={t('surveyAskEvidence', { label: t('engineeringReviewDraftLabel') })} onClick={() => askAboutDelivery(t('engineeringReviewDraftLabel'), { section: 'review', manifestId: manifest.id, runId: manifest.runId, reviewStatus: manifest.reviewStatus })} className="mt-1 text-[11px] text-accent">{t('surveyAskAgent')}</button><p className="mt-1 text-[11px] text-ds-muted">{t('engineeringReviewOutputs', { count: deliverableOutputs.length })} · {statusLabel(manifest.reviewStatus, t)} · {formatDate(manifest.finalizedAt, locale)}</p><EngineeringManifestVerification projectId={overview.project.id} manifestId={manifest.id} reviewStatus={manifest.reviewStatus} contextRevision={overview.project.revision} runtimeReady={runtimeReady} request={runtimeRequest} /><SurveyQualityWorkspace binding={{ projectId: overview.project.id, projectRevision: overview.project.revision, manifestId: manifest.id, outputs: manifest.outputs }} runtimeReady={runtimeReady} />{manifest.validation.warnings.length ? <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{t('engineeringReviewNotes', { count: manifest.validation.warnings.length })}</p> : null}</div></div></div>
                      })}</div> : <p className="px-3 py-8 text-center text-[12px] text-ds-muted">{t('engineeringReviewNone')}</p>}
                    </div>
                    <div className="mt-4">
                      <SurveyQualitySamplingWorkspace binding={{ projectId: overview.project.id, projectRevision: overview.project.revision, workspaceRoot }} runtimeReady={runtimeReady} />
                    </div>
                  </div>
                  <aside className="rounded-lg border border-ds-border-muted bg-ds-card">
                    <div className="border-b border-ds-border-muted px-3 py-3"><p className="text-[13px] font-semibold text-ds-ink">{t('engineeringReviewStatus')}</p></div>
                    <div className="space-y-3 px-3 py-4">
                      <div className={`flex items-center gap-2 text-[12px] ${finalizationBlocked ? 'text-amber-800 dark:text-amber-200' : 'text-blue-800 dark:text-blue-300'}`}>{finalizationBlocked ? <AlertTriangle className="h-4 w-4" /> : <FileCheck2 className="h-4 w-4" />}<span>{finalizationBlocked ? t('engineeringReviewGateBlocked') : t('engineeringReviewGateReady')}</span></div>
                      <p className="text-[11px] leading-5 text-ds-muted">{t('engineeringReviewManifestDescription')}</p>
                      {latestManifest ? <div className="border-t border-ds-border-muted pt-3"><p className="text-[11px] font-medium text-ds-faint">{t('engineeringLatestManifest')}</p><p className="mt-1 text-[11.5px] text-ds-ink">{t('engineeringReviewDraftLabel')}</p></div> : null}
                    </div>
                  </aside>
                </div>
              </div>
            </section></details> : null}
          </>}
        </main>
      </div> : null}
    </div>
    <EngineeringDrawer
      open={advancedOpen || ADVANCED_TABS.includes(tab)}
      title={t('engineeringAdvancedNavigation')}
      onClose={closeAdvanced}
      wide={ADVANCED_TABS.includes(tab)}
      compact={!ADVANCED_TABS.includes(tab)}
    >
            {(() => {
              const zhNav = locale.startsWith('zh')
              const navGroups: Array<{ title: string; ids: TabId[] }> = [
                { title: zhNav ? '前期规划与外业' : 'Planning & Field', ids: ['design', 'field', 'project'] },
                { title: zhNav ? '数据与质量控制' : 'Data & QC', ids: ['data', 'source', 'quality'] },
                { title: zhNav ? '平差、模型与分析' : 'Adjustment & Analysis', ids: ['survey', 'precision', 'advanced-models', 'analysis'] },
                { title: zhNav ? '成果、审查与规范' : 'Delivery & Standards', ids: ['deliverables', 'review', 'skills'] }
              ]
              const inInlineDetail = ADVANCED_TABS.includes(tab)
              if (inInlineDetail) {
                return (
                  <div className="flex flex-wrap items-center gap-1 border-b border-ds-border-muted bg-ds-card px-4 py-2.5" aria-label={t('engineeringAdvancedNavigation')}>
                    {TABS.filter((item) => !['ai-command', 'dashboard'].includes(item.id)).map((item) => {
                      const Icon = item.icon
                      const active = tab === item.id
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-current={active ? 'page' : undefined}
                          onClick={() => {
                            setTab(item.id)
                            if (ADVANCED_TABS.includes(item.id)) setAdvancedOpen(true)
                            else closeAdvanced()
                          }}
                          className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12px] transition ${
                            active
                              ? 'bg-accent/12 font-semibold text-accent'
                              : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
                          <span>{t(item.labelKey)}</span>
                        </button>
                      )
                    })}
                  </div>
                )
              }
              return (
                <div
                  data-testid="engineering-advanced-command-grid"
                  aria-label={t('engineeringAdvancedNavigation')}
                  className="space-y-4 p-5"
                >
                  <p className="text-[12px] text-ds-muted">
                    {zhNav
                      ? '按工程生产链路分组直达全部专业模块；「项目配置」「高级模型试算」「技能与规范」可在浮层内直接展开操作。'
                      : 'Jump directly to any engineering module grouped by production stage.'}
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {navGroups.map((group) => (
                      <section
                        key={group.title}
                        className="rounded-xl border border-ds-border-muted bg-ds-card p-3"
                      >
                        <h3 className="mb-2 px-1.5 text-[11px] font-semibold uppercase tracking-wide text-ds-faint">
                          {group.title}
                        </h3>
                        <div className="space-y-1">
                          {group.ids.map((id) => {
                            const item = TABS.find((entry) => entry.id === id)
                            if (!item) return null
                            const Icon = item.icon
                            const active = tab === item.id
                            const isInlinePanel = ADVANCED_TABS.includes(item.id)
                            return (
                              <button
                                key={item.id}
                                type="button"
                                aria-current={active ? 'page' : undefined}
                                data-badge={
                                  active
                                    ? (zhNav ? '当前' : 'Active')
                                    : isInlinePanel
                                      ? (zhNav ? '面板' : 'Panel')
                                      : undefined
                                }
                                data-badge-kind={active ? 'active' : isInlinePanel ? 'panel' : undefined}
                                onClick={() => {
                                  setTab(item.id)
                                  if (isInlinePanel) setAdvancedOpen(true)
                                  else closeAdvanced()
                                }}
                                className={`engineering-command-item flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition ${
                                  active
                                    ? 'bg-accent/12 font-semibold text-accent'
                                    : 'text-ds-ink hover:bg-ds-hover'
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-accent' : 'text-ds-muted'}`} aria-hidden="true" />
                                  <span className="truncate">{t(item.labelKey)}</span>
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      </section>
                    ))}
                  </div>
                </div>
              )
            })()}
      {overview ? <>
            {tab === 'project' ? <section>
              <PanelHeading title={t('engineeringProjectConfigTitle')} description={t('engineeringProjectConfigDescription')} action={<button type="button" onClick={() => void saveProject()} disabled={!runtimeReady || busy || !projectDraft} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-accent px-3 text-[12px] font-semibold text-white disabled:opacity-50"><Save className="h-3.5 w-3.5" />{t('engineeringSaveConfig')}</button>} />
              {projectDraft ? <div className="grid gap-3 px-5 pt-4 lg:grid-cols-2"><label className="text-[12px] text-ds-muted lg:col-span-2">{locale.startsWith('zh') ? '测量场景分类（层级与适用规范）' : 'Survey Scenario Classification'}<select value={projectDraft.taskContext?.scenarioId ?? resolveClientEngineeringScenario({ name: projectDraft.name, taskType: projectDraft.taskType, monitoringType: projectDraft.monitoringType, taskContext: projectDraft.taskContext, hasControlPackage: Boolean(activeControlPkg), planeGradePreset: activeControlPkg?.planeGradePreset, heightGradePreset: activeControlPkg?.heightGradePreset, ...controlPackageScenarioHints(activeControlPkg) }).id} onChange={(event) => { const nextScenario = ENGINEERING_SCENARIOS.find((s) => s.id === event.target.value); if (!nextScenario) return; setProjectDraft((current) => current ? { ...current, taskType: nextScenario.taskType, monitoringType: nextScenario.monitoringType, unit: nextScenario.unit, taskContext: { ...current.taskContext, surveyTier: nextScenario.tier, scenarioId: nextScenario.id, standard: nextScenario.standardCode } } : current) }} className="mt-1 h-9 w-full rounded border border-ds-border bg-ds-card px-2 text-ds-ink outline-none focus:border-accent">{ENGINEERING_SURVEY_TIERS.map((tier) => <optgroup key={tier.id} label={locale.startsWith('zh') ? tier.titleZh : tier.titleEn}>{ENGINEERING_SCENARIOS.filter((s) => s.tier === tier.id).map((s) => <option key={s.id} value={s.id}>{locale.startsWith('zh') ? `${s.nameZh}（${s.standardCode}）` : `${s.nameEn} (${s.standardCode})`}</option>)}</optgroup>)}</select></label>{(['networkType', 'coordinateSystem', 'verticalDatum', 'measurementGrade', 'standard', 'standardVersion', 'standardClause'] as const).map((field) => <label key={field} className="text-[12px] text-ds-muted">{t(`engineeringTaskContext.${field}`)}<input value={projectDraft.taskContext?.[field] ?? ''} maxLength={field === 'networkType' || field === 'measurementGrade' || field === 'standardVersion' ? 100 : 200} onChange={(event) => setProjectDraft((current) => current ? { ...current, taskContext: { ...current.taskContext, [field]: event.target.value } } : current)} className="mt-1 h-9 w-full rounded border border-ds-border bg-ds-card px-2 text-ds-ink outline-none focus:border-accent" /></label>)}</div> : null}
              {projectDraft ? <div className="grid gap-x-5 gap-y-4 p-5 lg:grid-cols-2"><label className="block text-[12px] font-medium text-ds-muted">{t('engineeringProjectName')}<input data-testid={displayTab !== 'dashboard' || pureGuidedPackage ? 'eng-project-name-input' : undefined} aria-label={t('engineeringProjectName')} value={projectDraft.name} onChange={(event) => setProjectDraft((current) => current ? { ...current, name: event.target.value } : current)} className="mt-1.5 h-9 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[13px] text-ds-ink outline-none focus:border-accent" /></label><label className="block text-[12px] font-medium text-ds-muted">{t('engineeringTaskType')}<select value={projectDraft.taskType ?? ''} onChange={(event) => setProjectDraft((current) => current ? { ...current, taskType: event.target.value } : current)} className="mt-1.5 h-9 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[13px] text-ds-ink outline-none focus:border-accent"><option value="" disabled>{monitoringTypeDisplayLabel(projectDraft.monitoringType, locale, t)}</option>{engineeringTaskTypes.map((type) => <option key={type} value={type}>{engineeringTaskLabel(type, t)}</option>)}</select></label><label className="block text-[12px] font-medium text-ds-muted">{t('engineeringUnit')}<input value={projectDraft.unit} onChange={(event) => setProjectDraft((current) => current ? { ...current, unit: event.target.value } : current)} className="mt-1.5 h-9 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[13px] text-ds-ink outline-none focus:border-accent" /></label><label className="block text-[12px] font-medium text-ds-muted">{t('engineeringSignConvention')}<select value={projectDraft.signConvention} onChange={(event) => setProjectDraft((current) => current ? { ...current, signConvention: event.target.value } : current)} className="mt-1.5 h-9 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[13px] text-ds-ink outline-none focus:border-accent"><option value="positive">{t('engineeringSignPositiveOption')}</option><option value="negative">{t('engineeringSignNegativeOption')}</option><option value="custom">{t('engineeringSignCustomOption')}</option></select></label><label className="block text-[12px] font-medium text-ds-muted">{t('engineeringReportStart')}<input type="text" inputMode="numeric" maxLength={10} placeholder={t('engineeringDatePlaceholder')} title={t('engineeringDateFormat')} value={projectDraft.reportPeriod.start ?? ''} onChange={(event) => setProjectDraft((current) => current ? { ...current, reportPeriod: { ...current.reportPeriod, start: event.target.value || undefined } } : current)} className="mt-1.5 h-9 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[13px] text-ds-ink outline-none focus:border-accent" /></label><label className="block text-[12px] font-medium text-ds-muted">{t('engineeringReportEnd')}<input type="text" inputMode="numeric" maxLength={10} placeholder={t('engineeringDatePlaceholder')} title={t('engineeringDateFormat')} value={projectDraft.reportPeriod.end ?? ''} onChange={(event) => setProjectDraft((current) => current ? { ...current, reportPeriod: { ...current.reportPeriod, end: event.target.value || undefined } } : current)} className="mt-1.5 h-9 w-full rounded-md border border-ds-border bg-ds-card px-2.5 text-[13px] text-ds-ink outline-none focus:border-accent" /></label><ThresholdFields value={projectDraft.thresholdsText} unit={projectDraft.unit} onChange={thresholdsText => setProjectDraft(current => current ? { ...current, thresholdsText } : current)} /></div> : null}
            </section> : null}
            {tab === 'skills' ? <section>
              <PanelHeading title={t('engineeringSkillsPanelTitle')} description={t('engineeringSkillsPanelDescription')} />
              <EngineeringSkillsPanel
                runtimeReady={runtimeReady}
                onSelectScenario={(prompt) => {
                  prepareEngineeringQuestion(overview.project.workspace, overview.project.id, prompt, {
                    projectId: overview.project.id,
                    projectRevision: overview.project.revision,
                    section: 'skills'
                  })
                  closeAdvanced()
                  setAiOpen(true)
                  window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.engineering-persistent-chat textarea')?.focus())
                }}
              />
            </section> : null}
            {tab === 'advanced-models' ? <div className="space-y-4 p-4">
              <SurveyAdvancedModelWorkspace binding={{ projectId: overview.project.id, projectRevision: overview.project.revision, workspaceRoot }} runtimeReady={runtimeReady}
                sourceSelection={activeSurveyNetwork && latestSurveyAdjustment ? { adjustmentId: latestSurveyAdjustment.run.id, networkId: activeSurveyNetwork.id, networkRevision: activeSurveyNetwork.revision } : undefined} />
              <details
                className="rounded-lg border border-ds-border bg-ds-card p-3"
                onToggle={(event) => setAdvancedQaOpen((event.currentTarget as HTMLDetailsElement).open)}
              >
                <summary className="cursor-pointer text-[12.5px] font-semibold text-ds-ink">
                  {locale.startsWith('zh') ? '高级质检：质量扣分、评定与多角色协同审签' : 'Advanced QA: Scoring, Assessment & Collaboration'}
                </summary>
                {advancedQaOpen ? (
                  <div className="mt-3 space-y-4">
                    <SurveyQualityScoringWorkspace binding={{ projectId: overview.project.id, projectRevision: overview.project.revision, workspaceRoot }} runtimeReady={runtimeReady} />
                    <SurveyQualityAssessmentWorkspace binding={{ projectId: overview.project.id, projectRevision: overview.project.revision, workspaceRoot }} runtimeReady={runtimeReady} manifests={overview.manifests} />
                    <SurveyCollaborationPanel binding={{ projectId: overview.project.id, projectRevision: overview.project.revision, workspaceRoot: overview.project.workspace }} manifestId={displayedPreview ? undefined : latestManifest?.id} manifests={overview.manifests} enabled={runtimeReady && !busy} />
                  </div>
                ) : null}
              </details>
            </div> : null}      </> : null}
    </EngineeringDrawer>
    {busy ? <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center"><span role="status" className="inline-flex items-center gap-2 rounded-md border border-ds-border bg-ds-card px-3 py-2 text-[12px] text-ds-muted shadow-panel"><Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />{t('engineeringRuntimeProcessing')}</span></div> : null}
  </div></EngineeringEvidenceQuestions>
}

function ReviewRow({ ok, label, detail }: { ok: boolean; label: string; detail: string }): ReactElement {
  const { t } = useTranslation('common')
  return <div className="flex gap-3 px-3 py-3"><span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${ok ? 'bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-300' : 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'}`}>{ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}</span><div className="min-w-0"><p className="text-[12px] font-medium text-ds-ink">{label}<span className="sr-only"> · {t(ok ? 'engineeringReviewConditionMet' : 'engineeringReviewConditionUnmet')}</span></p><p className="mt-1 break-words text-[11px] leading-4 text-ds-muted">{detail}</p></div></div>
}

export default EngineeringWorkspaceView
