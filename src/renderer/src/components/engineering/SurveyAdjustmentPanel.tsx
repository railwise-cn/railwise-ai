import { recordEngineeringJourneyFailure, recordEngineeringUsage } from './engineering-usage'
import { EngineeringDrawer } from './EngineeringDrawer'
import type { SurveyResidualStatisticV1, SurveyStatisticalSummaryV1 } from '@shared/survey-statistical-semantics'
import { ResidualStatisticCell, SurveyAdjustmentStatistics, surveyScaleLabel, surveyWeightingDescription } from './SurveyAdjustmentStatistics'
import { SurveyFreeLevelingTrial } from './SurveyFreeLevelingTrial'
import { surveyDiagnosticText, surveyLegacyDiagnosticText, surveyRuntimeErrorText, surveySourceDiagnosticText, type SurveyDiagnosticText } from './survey-diagnostic-text'
import { surveyDatumLabel, surveyStatusLabel } from './survey-summary'
import { surveySourceFormatLabel } from './survey-source-format-labels'
import { surveyDeformationTrendLabel, surveyObservationDisplayLabel, surveyObservationLabel, surveyTransformParameterLabel } from './survey-professional-labels'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import appI18n from '../../i18n'
import { Activity, AlertTriangle, Bot, CheckCircle2, ChevronRight, CircleDot, Compass, FileCode2, FileUp, GitBranch, Grid3X3, Play, ShieldAlert, SlidersHorizontal, X } from 'lucide-react'
import { rendererRuntimeClient } from '../../agent/runtime-client'
import { buildSurveyTopology } from './survey-topology'
import { SURVEY_FILE_ACCEPT } from './survey-file-selection'
import { useEngineeringConversationDrafts, prepareEngineeringQuestion, type EngineeringEvidenceReference } from './engineering-conversation-drafts'
import { CosaIn1MappingForm, type CosaIn1Mapping } from './CosaIn1MappingForm'
import { parseSurveyKnownPoints } from './survey-known-points'
import { surveyImportKey } from './survey-import-identity'
import { surveyNetworkTypeLabel } from './engineering-task-types'
import { SurveyStatisticalDiagnostics } from './SurveyStatisticalDiagnostics'
import type { SurveyStatisticalBinding } from '../../agent/survey-statistics-client'
import { focusEvidenceElement, type SurveyEvidenceNavigationTarget } from './engineering-evidence-navigation'
import { EngineeringEvidenceQuestion, EngineeringEvidenceQuestions } from './EngineeringEvidenceQuestion'
import { ProfessionalSurveyReview, SurveyProfessionalInputs } from './ProfessionalSurveyReview'
import { SurveyTabularMappingForm, type SurveyTabularMapping, type SurveyTabularProbe } from './SurveyTabularMappingForm'
import { SurveyTabularProbeV1 } from '@shared/survey-tabular'
import { SurveyPeriodComparison } from './SurveyPeriodComparison'
import type { SurveySegmentComparisonV1 } from '@shared/survey-monitoring'
import { MAX_DEFORMATION_PAIRS, parseDeformationPairs, SurveyDeformationPairsForm, type DeformationPairDraft } from './SurveyDeformationPairsForm'
import { missingSurveyReferences, surveyReferenceDeclared } from '@shared/survey-reference'

type Project = { id: string; revision: number; workspace?: string; taskType?: string; coordinateSystem?: string; verticalDatum?: string; heightDatum?: string; taskContext?: { coordinateSystem?: string; verticalDatum?: string } }
type RetainedImport = { file: File; baseInput: { networkType: string; name: string; knownPoints?: ReturnType<typeof parseSurveyKnownPoints>; transformType?: string; cosaIn1Mapping?: CosaIn1Mapping; tabularMapping?: SurveyTabularMapping }; referenceDeclaration: { coordinateSystem?: string; verticalDatum?: string } }
type SurveySection = 'network' | 'observations' | 'points' | 'result' | 'deformation' | 'free-trial'
type SurveyPoint = { id: string; pointClass?: string; x?: number; y?: number; height?: number; latitude?: number; longitude?: number; known?: boolean }
type SurveyObservation = { id: string; type?: string; from?: string; to?: string; station?: string; target?: string; left?: string; right?: string; value?: number; unit?: string; vectorX?: number; vectorY?: number; vectorZ?: number; covariance?: number[]; sigma?: number; sigmaUnit?: string; stationHeightOffset?: number; targetHeightOffset?: number; distance?: number; direction?: number; sourceRecordId?: string; sourceRow?: number }
type SurveyImportDisposition = 'adjustment-ready' | 'gnss-processing-required' | 'converter-required' | 'archive-only'
type RawSourceIntegrity = { status: 'verified' | 'legacy-unverified' | 'failed'; ledgerEntryCount: number; errors: string[] }
type SourceEligibilityFinding = SurveyDiagnosticText & { code?: string; severity?: string; message?: string; suggestion?: string }
type SourceEligibility = { eligible: boolean; findings?: SourceEligibilityFinding[] }
type NetworkWithRawSourceIntegrity = Network & { rawSourceIntegrity?: RawSourceIntegrity; sourceEligibility?: SourceEligibility }
type RawRecordAnchor = {
  id: string
  sourceRecord?: number
  rawOffset?: number
  rawLength?: number
  rawLineNo?: number
  /** Legacy aliases remain display-only; residual tracing requires rawOffset/rawLength. */
  line?: number
  byteOffset?: number
  byteLength?: number
  section?: string
  recordType?: string
  rawSnippet?: string
  containerMember?: { path: string; sha256: string; byteOffset: number; byteLength: number; row: number }
}
type SurveySourceFile = {
  name: string
  size: number
  sha256: string
  originalPreserved: true
  /** Optional flattened provenance fields keep old persisted source records readable. */
  formatId?: string
  vendor?: string
  formatVersion?: string | null
  detectionMethod?: string
  detectionConfidence?: number
  extensionClaimed?: string | null
  extensionContentConflict?: boolean
  requiresManualConfirmation?: boolean
  dispositionReason?: string
  dispositionReasonEn?: string
  parserSourceHash?: string
  converterId?: string
  converterVersion?: string
  converterBinaryHash?: string
  linearUnitRaw?: string
  angularUnitRaw?: string
  linearUnitCanonical?: string
  angularUnitCanonical?: string
  datumDeclared?: string | null
  heightSystemDeclared?: string | null
  summary?: { pointCount?: number; stationCount?: number; observationCount?: number; recordCount?: number; skippedRecordCount?: number }
  detection: { format: string; vendor: string; version?: string; method?: string; confidence: number; extension?: string; matchedSignatures: string[]; extensionConflict: boolean }
  disposition: SurveyImportDisposition
  parserId: string
  parserVersion: string
  recordCount: number
  diagnostics: Array<SurveyDiagnosticText & { code: string; severity: 'info' | 'warning' | 'blocking'; message: string; suggestedAction?: string; sourceRecord?: number; byteOffset?: number }>
  /** Canonical source-record index. Old Runtime records only have rawRecordAnchors. */
  records?: RawRecordAnchor[]
  rawRecordAnchors: RawRecordAnchor[]
  converter?: { id: string; version: string; license: string; executableHash: string; inputHash: string; outputHash?: string; networkAccess: 'none'; arguments: string[]; status: 'passed' | 'blocked' }
}
type CosaFileGroupMemberKind = 'in1' | 'in2' | 'net' | 'xyo' | 'ou1' | 'ou2'
type CosaFileGroupInspection = {
  groups: Array<{
    id: string
    normalizedStem: string
    normalizedDirectory: string
    state: 'ready' | 'blocked'
    members: Record<CosaFileGroupMemberKind, Array<{ name: string; sha256: string; size: number }>>
    diagnostics: Array<SurveyDiagnosticText & { code: string; severity: 'blocking'; message: string; suggestedAction: string; memberKind: CosaFileGroupMemberKind }>
  }>
  diagnostics: Array<SurveyDiagnosticText & { code: string; severity: 'blocking'; message: string; suggestedAction: string; memberKind: CosaFileGroupMemberKind }>
}
type Network = { id: string; revision: number; networkType: string; transformType?: string; coordinateSystem?: string; verticalDatum?: string; heightDatum?: string; unit?: string; knownPoints: SurveyPoint[]; unknownPoints: SurveyPoint[]; observations: SurveyObservation[]; qualityStatus: string; sourceFile?: SurveySourceFile; findings: Array<SurveyDiagnosticText & { code?: string; severity: string; message: string; row?: number }> }
type Adjustment = { observationEpoch?: string; networkType?: string; coordinateSystem?: string; verticalDatum?: string; /** Current, server-recomputed admission state; history without it must not power a new computation. */ rawSourceIntegrity?: RawSourceIntegrity; sourceEligibility?: SourceEligibility; run: { id: string; networkId: string; status: string; revision: number; createdAt?: string }; result: { id: string; validation: string; strategyId?: string; transformType?: string; algorithmVersion?: string; observationCount: number; unknownCount: number; redundancy: number; linearUnit?: 'm'; angularUnit?: 'rad'; unitWeightStdDev: number; unitWeightStdDevUnit?: 'dimensionless' | 'm'; varianceFactor?: number; varianceFactorUnit?: 'dimensionless' | 'm2'; varianceFactorEstimated?: boolean; weightingBasis?: 'absolute-prior' | 'relative-route-length'; relativeWeightReferenceLengthMetres?: 1; relativeWeightDefaultLengthObservationIds?: string[]; statisticalSummary?: SurveyStatisticalSummaryV1; degreesOfFreedom?: number; closure?: { horizontal?: number; angular?: number; vertical?: number; heightDifference?: number; fx?: number; fy?: number; relativeClosure?: number; baseline?: number; baselineX?: number; baselineY?: number; baselineZ?: number; translationX?: number; translationY?: number; scalePpm?: number; rotationRad?: number }; closureUnits?: Record<string, 'm' | 'rad' | 'ppm' | 'ratio'>; parameters?: Record<string, number>; parameterUnits?: Record<string, 'm' | 'rad' | 'ppm' | 'ratio'>; precision: { maxPointStdDev: number; relativePrecision?: number; passed: boolean }; qualityFindings: Array<SurveyDiagnosticText & { severity: string; message: string }>; covariance?: number[][]; points?: Array<{ id: string; x?: number; y?: number; height?: number; latitude?: number; longitude?: number; correctionX?: number; correctionY?: number; correctionHeight?: number; standardError?: number; xyErrorEllipse?: { semiMajor: number; semiMinor: number; orientationRad: number | null; varianceBasis: 'a-priori' | 'a-posteriori' } }>; observations?: Array<{ observationId: string; correction?: number; residual: number; unit?: 'm' | 'rad'; standardizedResidual?: number; standardizedResidualUnit?: 'sigma'; residualStatistic?: SurveyResidualStatisticV1; outlier?: boolean; sourceRow?: number; /** Immutable raw-source anchor inherited from the adjusted observation. */ sourceRecordId?: string }> } }
type Deformation = { id: string; referenceAdjustmentId: string; currentAdjustmentId: string; referenceEpoch: string; currentEpoch: string; durationDays: number; algorithmVersion: string; inputHash: string; points: Array<{ pointId: string; dX?: number; dY?: number; dH?: number; settlement?: number; horizontalDisplacement?: number; spatialDisplacement: number; rates: { spatialPerDay: number }; trend: string; significant?: boolean; unit: 'm'; rateUnit: 'm/day' }>; pairs: Array<{ id: string; kind: 'tilt' | 'convergence'; firstPointId: string; secondPointId: string; convergence?: number; convergenceRatePerDay?: number; differentialSettlement?: number; tilt?: number; linearUnit: 'm'; rateUnit: 'm/day'; tiltUnit: 'ratio' }> }

/** A completed result remains visible for audit, but can only feed a new calculation after a current server admission check. */
function isAdmissibleCompletedAdjustment(adjustment: Adjustment): boolean {
  return adjustment.run.status === 'completed'
    && adjustment.result.validation === 'valid'
    && adjustment.sourceEligibility?.eligible === true
}

function isComparableEpoch(adjustment: Adjustment): boolean {
  return isAdmissibleCompletedAdjustment(adjustment) && Boolean(adjustment.observationEpoch)
}

const WORKWISE_SURVEY_SOURCE_FORMAT = 'workwise-survey-network'
const COSA_GROUP_MEMBER_PATTERN = /\.(?:in1|in2|net|xyo|ou1|ou2)$/i

async function request<T>(path: string, method: string, body?: unknown): Promise<T> {
  const response = await rendererRuntimeClient.runtimeRequest(path, method, body === undefined ? undefined : JSON.stringify(body))
  if (!response.ok) throw new Error(surveyRuntimeErrorText(response.body || `Runtime request failed (${response.status})`, appI18n.language))
  return JSON.parse(response.body) as T
}

export function numberLabel(value: number | undefined, digits = 4): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value !== 0 && Math.abs(value) < 10 ** -digits) {
    return value.toExponential(Math.max(0, digits - 1)).replace(/\.0+(?=e)/, '')
  }
  return value.toLocaleString(appI18n.language.startsWith('en') ? 'en-US' : 'zh-CN', { maximumFractionDigits: digits })
}

function pointCorrectionLabel(point: NonNullable<Adjustment['result']['points']>[number]): string {
  const corrections = [
    ['X', point.correctionX],
    ['Y', point.correctionY],
    ['H', point.correctionHeight]
  ] as const
  const available = corrections.filter(([, value]) => value !== undefined)
  return available.length ? available.map(([axis, value]) => `${axis} ${numberLabel(value, 7)}`).join(' / ') : '—'
}

function measurementLabel(t: TFunction, value: number | undefined, unit: string | undefined, digits = 4): string {
  const number = numberLabel(value, digits)
  return number === '—' ? number : `${number} ${unit ?? t('surveyUnitMissing')}`
}

function observationValueLabel(observation: SurveyObservation): string {
  if (observation.type === 'gnss-baseline' && observation.vectorX !== undefined && observation.vectorY !== undefined && observation.vectorZ !== undefined) {
    return `ΔX ${numberLabel(observation.vectorX, 6)} · ΔY ${numberLabel(observation.vectorY, 6)} · ΔZ ${numberLabel(observation.vectorZ, 6)}`
  }
  return numberLabel(observation.value, 6)
}

function pointLabel(t: TFunction, point: SurveyPoint): string {
  return point.known || point.pointClass === 'known' ? t('surveyKnown') : t('surveyUnknown')
}



function detectionMethodLabel(t: TFunction, value: string | undefined): string {
  if (!value) return t('surveyLegacyMissing')
  return ({
    'content-signature': t('surveyContentSignature'),
    'structural-probe': t('surveyStructuralProbe'),
    'extension-fallback': t('surveyExtensionFallback')
  } as Record<string, string>)[value] ?? t('surveyDetectionMethodUnknown')
}

function dispositionLabel(t: TFunction, value: SurveyImportDisposition): string {
  if (value === 'converter-required') return appI18n.language.toLowerCase().startsWith('en') ? 'Convert before adjustment' : '需先转换格式'
  return ({
    'adjustment-ready': t('surveyDispositionReady'),
    'gnss-processing-required': t('surveyDispositionGnss'),
    'converter-required': t('surveyDispositionConverter'),
    'archive-only': t('surveyDispositionArchive')
  } as Record<SurveyImportDisposition, string>)[value]
}

function dispositionTone(value: SurveyImportDisposition): string {
  if (value === 'adjustment-ready') return 'border-green-200 bg-green-50 text-green-800 dark:border-green-500/30 dark:bg-green-500/10 dark:text-green-300'
  if (value === 'archive-only') return 'border-red-200 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300'
  return 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'
}

function dispositionRecovery(t: TFunction, value: SurveyImportDisposition): string {
  if (value === 'converter-required') return appI18n.language.toLowerCase().startsWith('en')
    ? 'Export a supported exchange format from the instrument vendor software, then import it again.'
    : '请从仪器厂商软件导出为受支持的交换格式，再重新导入。'
  if (value === 'gnss-processing-required') return appI18n.language.toLowerCase().startsWith('en')
    ? 'Complete GNSS baseline processing, then import the fixed datum and full covariance results.'
    : '请先完成 GNSS 基线解算，再导入固定基准与完整协方差成果。'
  return ({
    'adjustment-ready': t('surveyRecoveryReady'),
    'gnss-processing-required': t('surveyRecoveryGnss'),
    'converter-required': t('surveyRecoveryConverter'),
    'archive-only': t('surveyRecoveryArchive')
  } as Record<SurveyImportDisposition, string>)[value]
}

function canonicalUnitLabel(t: TFunction, value: string | undefined): string {
  if (!value) return t('surveyLegacyMissing')
  if (value === 'unverified') return t('surveyUnitUnverified')
  if (value === 'cosa-degree-dot-mmss') return appI18n.language.startsWith('en') ? 'Degrees.minutes-seconds (DDD.MMSS)' : '度.分秒（DDD.MMSS）'
  const normalized = value.trim().toLowerCase()
  const labels: Record<string, string> = {
    m: 'm', metre: 'm', meter: 'm', metres: 'm', meters: 'm', 米: 'm',
    mm: 'mm', millimetre: 'mm', millimeter: 'mm', 毫米: 'mm',
    km: 'km', kilometre: 'km', kilometer: 'km', 千米: 'km',
    rad: 'rad', radian: 'rad', radians: 'rad', 弧度: 'rad',
    deg: '°', degree: '°', degrees: '°', 度: '°',
    'arc-second': '″', 'arcsecond': '″', 'arc-seconds': '″', 秒: '″',
    gon: 'gon', grad: 'gon', ppm: 'ppm', ratio: 'ratio'
  }
  // Raw vendor strings may contain field names, parser tokens or a composite
  // declaration. They belong in trace data, not in the professional summary.
  if (/^(?:legacy-unknown|not-declared|not-applicable|unknown)$/i.test(normalized)
    || /(?:=|\b(?:linearUnit|angularUnit|directionUnit|routeLength|parser|hash|rawUnit|unitCanonical)\b|\b(?:MO\.UN|MO\.AU|LandXML\s+Units\.)|\b(?:unverified)\b)/i.test(value)) {
    return t('surveyUnitUnverified')
  }
  // Human-readable vendor declarations remain useful evidence when they
  // contain a recognizable unit but no implementation field name.
  if (/(?:\b(?:m|mm|km|rad|gon|ppm|ratio)\b|毫米|米|弧度|度|秒)/i.test(value) && value.length <= 120) return value
  return labels[normalized] ?? t('surveyUnitUnverified')
}

type ResidualSourceAnchorResolution =
  | { status: 'exact'; sourceRecordId: string; anchor: RawRecordAnchor }
  | { status: 'unavailable'; sourceRecordId: string; reason: string }

/**
 * The Runtime emits `records` as the canonical index and keeps
 * `rawRecordAnchors` as a compatibility alias. A residual may only claim a
 * location when one, and only one, source record supplies an exact byte range.
 */
function resolveResidualSourceAnchor(t: TFunction, source: SurveySourceFile | undefined, sourceRecordId: string): ResidualSourceAnchorResolution {
  if (!source) {
    return { status: 'unavailable', sourceRecordId, reason: t('surveyAnchorNoSource') }
  }
  const anchors = source.records?.length ? source.records : source.rawRecordAnchors
  const sourceRecordCount = Math.max(source.records?.length ?? 0, source.rawRecordAnchors.length)
  const matches = anchors.filter((anchor) => anchor.id === sourceRecordId)
  if (matches.length === 0) {
    return { status: 'unavailable', sourceRecordId, reason: t('surveyAnchorMissing') }
  }
  if (matches.length > 1) {
    return { status: 'unavailable', sourceRecordId, reason: t('surveyAnchorAmbiguous') }
  }
  const anchor = matches[0]!
  const rawOffset = anchor.rawOffset
  const rawLength = anchor.rawLength
  if (typeof rawOffset !== 'number' || !Number.isInteger(rawOffset) || rawOffset < 0 || typeof rawLength !== 'number' || !Number.isInteger(rawLength) || rawLength <= 0) {
    return { status: 'unavailable', sourceRecordId, reason: t('surveyAnchorNoRange') }
  }
  if (!Number.isInteger(source.size) || source.size < 0 || rawOffset + rawLength > source.size) {
    return { status: 'unavailable', sourceRecordId, reason: t('surveyAnchorOutOfBounds') }
  }
  if (sourceRecordCount > 1 && rawOffset === 0 && rawLength >= source.size) {
    return { status: 'unavailable', sourceRecordId, reason: t('surveyAnchorWholeFile') }
  }
  if (typeof anchor.rawSnippet !== 'string') {
    return { status: 'unavailable', sourceRecordId, reason: t('surveyAnchorNoSnippet') }
  }
  return { status: 'exact', sourceRecordId, anchor }
}

function sourceRecordDisplayNumber(source: SurveySourceFile | undefined, sourceRecordId: string): string {
  if (!source) return '—'
  const anchors = source.records?.length ? source.records : source.rawRecordAnchors
  const anchor = anchors.find((item) => item.id === sourceRecordId)
  return anchor?.sourceRecord === undefined ? '—' : String(anchor.sourceRecord)
}

function Stat({ label, value, detail, tone = 'neutral' }: { label: string; value: string; detail: string; tone?: 'neutral' | 'good' | 'warn' | 'danger' }): ReactElement {
  const color = tone === 'good' ? 'text-green-700 dark:text-green-300' : tone === 'warn' ? 'text-amber-700 dark:text-amber-300' : tone === 'danger' ? 'text-red-700 dark:text-red-300' : 'text-ds-ink'
  const displayDetail = /(?:sha-?256|hash|revision|algorithm|^[a-z]+[_-][a-z0-9-]+$)/i.test(detail) ? '' : detail
  return <div className="rounded-lg border border-ds-border-muted bg-ds-main px-3 py-2.5"><p className="text-[11px] text-ds-faint">{label}</p><p className={`mt-0.5 tabular-nums text-[17px] font-semibold ${color}`}>{value}</p><p className="mt-0.5 truncate text-[11px] text-ds-faint">{displayDetail}</p></div>
}

export function SurveyAdjustmentPanel({ project, runtimeReady, refreshToken = 0, onAdjustmentComplete, onDeformationComplete, onOpenAi, onNetworkSelected, pendingFiles = [], onRemovePendingFile, preferredSection, navigationTarget, compact = false, onChooseFiles, onViewDelivery, onExportComparison }: { onChooseFiles?: () => void; onViewDelivery?: () => void; onExportComparison?: (comparison: SurveySegmentComparisonV1) => Promise<void>; preferredSection?: SurveySection; project: Project; runtimeReady: boolean; refreshToken?: number; onAdjustmentComplete?: (id: string) => void; onDeformationComplete?: (id: string) => void; onOpenAi?: () => void; onNetworkSelected?: (id: string | null, revision?: number) => void; pendingFiles?: File[]; onRemovePendingFile?: (file: File) => void; navigationTarget?: SurveyEvidenceNavigationTarget | null; compact?: boolean }): ReactElement {
  const { t } = useTranslation('common')
  const referenceText = (key: string, chinese: string, english: string): string => t(key, { defaultValue: appI18n.language.startsWith('en') ? english : chinese })
  const declaredProjectCoordinate = surveyReferenceDeclared(project.coordinateSystem) ? project.coordinateSystem! : surveyReferenceDeclared(project.taskContext?.coordinateSystem) ? project.taskContext!.coordinateSystem! : ''
  const declaredProjectHeight = [project.verticalDatum, project.heightDatum, project.taskContext?.verticalDatum].find(surveyReferenceDeclared) ?? ''
  const [networkType, setNetworkType] = useState(({ 'control-network': 'plane-control', 'traverse-network': 'traverse', resection: 'cpiii-resection', gnss: 'gnss' } as Record<string, string>)[project.taskType ?? ''] ?? 'leveling')
  const [transformType, setTransformType] = useState('similarity-2d')
  const [knownPointsText, setKnownPointsText] = useState('')
  const [coordinateSystem, setCoordinateSystem] = useState(declaredProjectCoordinate)
  const [verticalDatum, setVerticalDatum] = useState(declaredProjectHeight)
  // Ordinary revisions (including imports) must not erase source declarations
  // being completed for a reimport. Sync only the reference that actually changed,
  // and reset both fields when the task scope changes.
  useEffect(() => {
    setCoordinateSystem(declaredProjectCoordinate)
  }, [project.id, project.workspace, declaredProjectCoordinate])
  useEffect(() => {
    setVerticalDatum(declaredProjectHeight)
  }, [project.id, project.workspace, declaredProjectHeight])
  const [networks, setNetworks] = useState<Network[]>([])
  const [network, setNetwork] = useState<Network | null>(null)
  const [adjustment, setAdjustment] = useState<Adjustment | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [fileInputKey, setFileInputKey] = useState(0)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const compactKnownPointsInputRef = useRef<HTMLTextAreaElement>(null)
  const advancedKnownPointsInputRef = useRef<HTMLTextAreaElement>(null)
  const [knownPointsFocusRequested, setKnownPointsFocusRequested] = useState(false)
  const coordinateReferenceInputRef = useRef<HTMLInputElement>(null)
  const verticalReferenceInputRef = useRef<HTMLInputElement>(null)
  const [referenceFocusRequested, setReferenceFocusRequested] = useState<'coordinate' | 'height' | null>(null)
  const [mappingBatch, setMappingBatch] = useState<{ id: string; files: readonly File[]; mappings: Map<File, CosaIn1Mapping>; tabularMappings: Map<File, SurveyTabularMapping>; tabularFile?: File; probe?: SurveyTabularProbe; probeError?: string } | null>(null)
  const projectScopeRef = useRef('')
  projectScopeRef.current = JSON.stringify([project.workspace, project.id])
  const retainedImports = useRef(new Map<string, { networkRevision: number; sourceSha256?: string; value: RetainedImport }>())
  const retainedImportScope = useRef(projectScopeRef.current)
  if (retainedImportScope.current !== projectScopeRef.current) {
    retainedImports.current.clear()
    retainedImportScope.current = projectScopeRef.current
  }
  const retained = network ? retainedImports.current.get(network.id) : undefined
  const referenceRepair = retained?.sourceSha256 && retained.networkRevision === network?.revision
    && retained?.sourceSha256 === network?.sourceFile?.sha256 ? retained.value : undefined
  const [section, setSection] = useState<SurveySection>(preferredSection ?? 'network')
  const contentSection = compact ? preferredSection ?? 'network' : section
  const preferredSectionRef = useRef(preferredSection)
  preferredSectionRef.current = preferredSection
  useEffect(() => { if (preferredSection) setSection(preferredSection) }, [preferredSection])
  const [advancedOpen, setAdvancedOpen] = useState(!compact || Boolean(navigationTarget))
  useEffect(() => { if (navigationTarget) setAdvancedOpen(true) }, [navigationTarget])
  const [adjustmentHistory, setAdjustmentHistory] = useState<Adjustment[]>([])
  const [referenceAdjustmentId, setReferenceAdjustmentId] = useState('')
  const [currentAdjustmentId, setCurrentAdjustmentId] = useState('')
  const nextDeformationPairId = useRef(1)
  const [deformationRecord, setDeformationRecord] = useState<{ scope: string; value: Deformation } | null>(null)
  const deformationScope = JSON.stringify([project.workspace, project.id, project.revision])
  const deformationScopeRef = useRef(deformationScope)
  deformationScopeRef.current = deformationScope
  const [deformationPairDraft, setDeformationPairDraft] = useState<{ scope: string; pairs: DeformationPairDraft[] } | null>(null)
  const deformationPairs = deformationPairDraft?.scope === deformationScope ? deformationPairDraft.pairs : []
  const parsedDeformationPairs = parseDeformationPairs(deformationPairs)
  const deformation = deformationRecord?.scope === deformationScope ? deformationRecord.value : null
  const [formatFilter, setFormatFilter] = useState('all')
  const [readinessFilter, setReadinessFilter] = useState<'all' | SurveyImportDisposition>('all')
  const [showSourceRecords, setShowSourceRecords] = useState(false)
  const [selectedResidualSourceRecordId, setSelectedResidualSourceRecordId] = useState<string | null>(null)
  const [cosaFileGroupInspection, setCosaFileGroupInspection] = useState<CosaFileGroupInspection | null>(null)
  const panelElement = useRef<HTMLElement>(null)
  const focusedNavigation = useRef<SurveyEvidenceNavigationTarget | null>(null)
  const appliedNavigation = useRef<SurveyEvidenceNavigationTarget | null>(null)
  const [navigationDataReady, setNavigationDataReady] = useState(false)
  const [navigationLoadedTarget, setNavigationLoadedTarget] = useState<SurveyEvidenceNavigationTarget | null | undefined>()
  const loadedScope = useRef('')
  const appliedRefreshToken = useRef(refreshToken)
  const selectedNetworkRef = useRef(network?.id)
  selectedNetworkRef.current = network?.id
  const navigationLoadBusy = Boolean(busy && (navigationTarget || appliedRefreshToken.current !== refreshToken))
  const [locatedEvidence, setLocatedEvidence] = useState<SurveyEvidenceNavigationTarget | null>(null)
  const [navigationUnavailable, setNavigationUnavailable] = useState(false)

  useEffect(() => {
    onNetworkSelected?.(network?.id ?? null, network?.revision)
  }, [network?.id, network?.revision, onNetworkSelected])

  useEffect(() => {
    if (!project.workspace || !network) return
    const scope = JSON.stringify([project.workspace, project.id])
    if (loadedScope.current !== scope) return
    useEngineeringConversationDrafts.getState().update(scope, (draft) => ({
      ...draft, viewContext: { networkId: network.id, networkRevision: network.revision, sourceSha256: network.sourceFile?.sha256, ...(adjustment ? { adjustmentId: adjustment.run.id, algorithmVersion: adjustment.result.algorithmVersion } : {}), section }
    }))
  }, [project.workspace, project.id, network, adjustment, section])

  const points = useMemo(() => [...(network?.knownPoints ?? []), ...(network?.unknownPoints ?? [])], [network])
  const topology = useMemo(() => buildSurveyTopology(points, network?.observations ?? []), [network, points])
  const selectedType = network ? surveyNetworkTypeLabel(network.networkType, t) : surveyNetworkTypeLabel(networkType, t)
  const executionMethod = (network?.networkType ?? networkType) === 'coordinate-transform'
    ? t('surveySelectedTransform')
    : t('surveyWeightedLeastSquares')
  const completedAdjustments = useMemo(() => adjustmentHistory.filter(isComparableEpoch), [adjustmentHistory])
  const deformationControlsDisabled = !runtimeReady || busy || !navigationDataReady
    || loadedScope.current !== projectScopeRef.current
  const rawSourceIntegrity = (network as NetworkWithRawSourceIntegrity | null)?.rawSourceIntegrity
  const sourceEligibility = (network as NetworkWithRawSourceIntegrity | null)?.sourceEligibility
  // The service owns eligibility. Older payloads intentionally fail closed:
  // a file's disposition or its integrity note is not proof of admissibility.
  const sourceIsReady = sourceEligibility?.eligible === true
  const sourceEligibilityFindings = Array.isArray(sourceEligibility?.findings)
    ? sourceEligibility.findings.filter((finding) => typeof finding.message === 'string' && finding.message.trim())
    : []
  // Source admission and the survey reference declaration are independent.
  // Older, previously validated records must not permit a new calculation
  // merely because they predate the reference declaration gate.
  const missingReferences = network ? missingSurveyReferences(network) : []
  const referenceFindings = missingReferences.map(reference => ({
    code: 'reference_undeclared', severity: 'blocking',
    message: reference === 'coordinate' ? '平面坐标基准尚未声明。' : '高程基准尚未声明。',
    suggestedAction: referenceRepair ? '填写基准后点击修复，使用本次上传的原文件重新导入。' : '填写基准后重新选择原文件导入，原记录保留。',
    localized: { en: {
      message: reference === 'coordinate' ? 'The coordinate reference has not been declared.' : 'The height datum has not been declared.',
      suggestedAction: referenceRepair ? 'Enter the reference, then repair using the file uploaded in this session.' : 'Enter the reference and select the original file again. The existing record is retained.'
    } }
  }))
  const currentFindings = [...(network?.findings ?? []).filter(finding => finding.code !== 'reference_undeclared' || !missingReferences.length), ...sourceEligibilityFindings, ...referenceFindings]
    .filter((finding): finding is SurveyDiagnosticText & { code?: string; severity: string; message: string; row?: number } => typeof finding.message === 'string' && Boolean(finding.message.trim()))
    .map(finding => ({ ...finding, severity: finding.severity ?? (sourceIsReady ? 'warning' : 'blocking') }))
    .sort((left, right) => ['info', 'warning', 'blocking'].indexOf(right.severity) - ['info', 'warning', 'blocking'].indexOf(left.severity))
    .filter((finding, index, all) => all.findIndex(other => other.code === finding.code && other.message === finding.message && other.row === finding.row) === index)
  const blockingFindings = currentFindings.filter(finding => finding.severity === 'blocking')
  const warningFindings = currentFindings.filter(finding => finding.severity === 'warning')
  const blockers = blockingFindings.length
  const calculationReady = Boolean(network && sourceIsReady && network.qualityStatus === 'validated' && !blockers && !missingReferences.length)
  const compactFindings = [...blockingFindings, ...warningFindings.slice(0, 3)]
  const advancedFindings = [...blockingFindings, ...currentFindings.filter(finding => finding.severity !== 'blocking').slice(0, 6)]
  const sourceGateReason = !network
    ? t('engineeringUploadFirst')
    : blockers
      ? t('surveyCalculationBlockedReason', { count: blockers })
      : network.qualityStatus === 'blocked'
        ? t('surveyCalculationReviewRequired')
        : !sourceEligibility
      ? t('surveyEligibilityPending')
      : calculationReady
        ? t('surveyEligibilityConfirmed')
        : sourceIsReady
          ? t('surveyCalculationCheckRequired')
        : sourceEligibilityFindings.map((finding) => surveySourceDiagnosticText(finding, appI18n.language, network?.sourceFile?.disposition, sourceEligibility.eligible).trim()).join('；') || t('surveyEligibilityDenied')
  const sourceDispositionExplanation = network?.sourceFile
    ? `${dispositionLabel(t, network.sourceFile.disposition)}：${dispositionRecovery(t, network.sourceFile.disposition)}`
    : ''
  const adjustmentIsAdmissible = adjustment ? isAdmissibleCompletedAdjustment(adjustment) : false
  const adjustmentPrecisionAssessed = Boolean(adjustment && adjustment.result.statisticalSummary?.varianceBasis !== 'not-estimated'
    && !(adjustment.result.weightingBasis === 'relative-route-length' && (adjustment.result.degreesOfFreedom ?? adjustment.result.redundancy) <= 0))
  const statisticalBinding: SurveyStatisticalBinding | null = network?.sourceFile && adjustment
    && adjustment.run.networkId === network.id && adjustment.result.algorithmVersion
    && 'inputHash' in adjustment.result && typeof adjustment.result.inputHash === 'string'
    ? { projectId: project.id, networkId: network.id, runId: adjustment.run.id, resultId: adjustment.result.id,
      inputHash: adjustment.result.inputHash, algorithmVersion: adjustment.result.algorithmVersion,
      sourceSha256: network.sourceFile.sha256 }
    : null
  const adjustmentEligibilityFindings = Array.isArray(adjustment?.sourceEligibility?.findings)
    ? adjustment.sourceEligibility.findings.filter((finding) => typeof finding.message === 'string' && finding.message.trim())
    : []
  const adjustmentAdmissionReason = !adjustment
    ? ''
    : !adjustment.sourceEligibility
      ? t('surveyHistoricalEligibilityMissing')
      : !adjustment.sourceEligibility.eligible
        ? adjustmentEligibilityFindings.map((finding) => surveyDiagnosticText(finding, appI18n.language).trim()).join('；') || t('surveyHistoricalEligibilityDenied')
        : adjustment.run.status !== 'completed' || adjustment.result.validation !== 'valid'
          ? t('surveyHistoricalIncomplete')
          : ''
  const formatOptions = useMemo(() => [...new Set(networks.map((item) => item.sourceFile?.detection.format).filter((value): value is string => Boolean(value)))].sort(), [networks])
  const filteredNetworks = useMemo(() => networks.filter((item) => {
    if (formatFilter !== 'all' && item.sourceFile?.detection.format !== formatFilter) return false
    if (readinessFilter !== 'all' && item.sourceFile?.disposition !== readinessFilter) return false
    return true
  }), [formatFilter, networks, readinessFilter])
  const selectedResidualSourceAnchor = useMemo(() => selectedResidualSourceRecordId
    ? resolveResidualSourceAnchor(t, network?.sourceFile, selectedResidualSourceRecordId)
    : null, [network?.sourceFile, selectedResidualSourceRecordId, t])

  const askAboutEvidence = (question: string, evidence: Partial<EngineeringEvidenceReference> = {}): void => {
    if (!project.workspace || !network || !onOpenAi || loadedScope.current !== JSON.stringify([project.workspace, project.id])) return
    prepareEngineeringQuestion(project.workspace, project.id, question, {
      projectId: project.id, projectRevision: project.revision,
      networkId: network.id, networkRevision: network.revision,
      sourceSha256: network.sourceFile?.sha256,
      parserId: network.sourceFile?.parserId, parserVersion: network.sourceFile?.parserVersion,
      parserSourceHash: network.sourceFile?.parserSourceHash,
      ...(adjustment ? { adjustmentId: adjustment.run.id, algorithmVersion: adjustment.result.algorithmVersion } : {}),
      section, ...evidence
    })
    setAdvancedOpen(false)
    onOpenAi()
  }
  const observationDisplay = (observationId: string, sequence: number, sourceRow?: number, sourceRecordId?: string): string => {
    const observation = network?.observations.find(item => item.id === observationId)
    const source = network?.sourceFile
    const anchors = source?.records?.length ? source.records : source?.rawRecordAnchors
    const anchor = anchors?.find(item => item.id === (sourceRecordId ?? observation?.sourceRecordId))
    const anchoredLine = anchor?.containerMember?.row ?? anchor?.rawLineNo ?? anchor?.line
    return surveyObservationDisplayLabel({ ...observation, observationId, sourceRow: sourceRow ?? observation?.sourceRow ?? anchoredLine, sequence }, appI18n.language)
  }
  const askAboutObservation = (observationId: string, label: string, sourceRecordId?: string): void => {
    askAboutEvidence(t('surveyExplainObservation', { observationId: label }), { observationId, sourceRecordId })
  }
  const askButton = (label: string, evidence: Partial<EngineeringEvidenceReference> = {}): ReactElement =>
    <button type="button" disabled={!project.workspace || !network || !onOpenAi} aria-label={t('surveyAskEvidence', { label })} onClick={() => askAboutEvidence(t('surveyExplainEvidence', { label }), evidence)} className="mt-1 inline-flex text-[11px] font-medium text-accent disabled:opacity-50">{t('surveyAskAgent')}</button>

  const refreshAdjustments = useCallback(async (): Promise<Adjustment[] | undefined> => {
    if (!runtimeReady || !project.id) return
    const scope = JSON.stringify([project.workspace, project.id])
    const result = await request<{ adjustments: Adjustment[] }>(`/v1/engineering/adjustments?projectId=${encodeURIComponent(project.id)}`, 'GET')
    if (projectScopeRef.current !== scope) return
    setAdjustmentHistory(result.adjustments)
    const eligible = result.adjustments
      .filter(isComparableEpoch)
      .sort((left, right) => Date.parse(left.observationEpoch!) - Date.parse(right.observationEpoch!))
    setReferenceAdjustmentId((current) => eligible.some((item) => item.run.id === current) ? current : eligible[0]?.run.id ?? '')
    setCurrentAdjustmentId((current) => eligible.some((item) => item.run.id === current) ? current : eligible.at(-1)?.run.id ?? '')
    return result.adjustments
  }, [project.id, project.workspace, runtimeReady])

  useEffect(() => {
    let cancelled = false
    const scope = JSON.stringify([project.workspace, project.id])
    const preserveView = loadedScope.current === scope
    setNavigationDataReady(false)
    setNavigationLoadedTarget(undefined)
    setLocatedEvidence(null)
    setNavigationUnavailable(false)
    if (!runtimeReady || !project.id || navigationLoadBusy) return
    if (!navigationTarget && !preserveView) {
      setMappingBatch(null)
      setCosaFileGroupInspection(null)
    }
    void Promise.all([
      request<{ networks: Network[] }>(`/v1/engineering/survey/networks?projectId=${encodeURIComponent(project.id)}`, 'GET'),
      request<{ adjustments: Adjustment[] }>(`/v1/engineering/adjustments?projectId=${encodeURIComponent(project.id)}`, 'GET')
    ]).then(([networkResult, adjustmentResult]) => {
      if (cancelled) return
      setNetworks(networkResult.networks)
      setAdjustmentHistory(adjustmentResult.adjustments)
      const eligible = adjustmentResult.adjustments
        .filter(isComparableEpoch)
        .sort((left, right) => Date.parse(left.observationEpoch!) - Date.parse(right.observationEpoch!))
      setReferenceAdjustmentId(current => preserveView && eligible.some(item => item.run.id === current) ? current : eligible[0]?.run.id ?? '')
      setCurrentAdjustmentId(current => preserveView && eligible.some(item => item.run.id === current) ? current : eligible.at(-1)?.run.id ?? '')
      if (!navigationTarget || (preserveView && appliedNavigation.current === navigationTarget)) {
        const restoredNetwork = (preserveView ? networkResult.networks.find(item => item.id === selectedNetworkRef.current) : undefined) ?? networkResult.networks[0] ?? null
        const restoredAdjustment = restoredNetwork
          ? adjustmentResult.adjustments.find((item) => item.run.networkId === restoredNetwork.id) ?? null
          : null
        setNetwork(restoredNetwork)
        setAdjustment(restoredAdjustment)
        if (restoredNetwork) {
          setNetworkType(restoredNetwork.networkType)
          if (restoredNetwork.transformType) setTransformType(restoredNetwork.transformType)
        }
        if (!preserveView) setSection(preferredSectionRef.current ?? (restoredAdjustment ? 'result' : 'network'))
      }
      loadedScope.current = scope
      appliedRefreshToken.current = refreshToken
      setNavigationLoadedTarget(navigationTarget)
      setNavigationDataReady(true)
    }).catch((error) => { if (!cancelled) { setMessage(surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language)); setNavigationUnavailable(Boolean(navigationTarget)) } })
    return () => { cancelled = true }
  }, [project.id, project.workspace, runtimeReady, navigationTarget, navigationLoadBusy, refreshToken])

  useEffect(() => {
    if (!navigationTarget) { setLocatedEvidence(null); setNavigationUnavailable(false); return }
    if (navigationLoadedTarget !== navigationTarget || !navigationDataReady || busy) return
    const target = navigationTarget
    const selected = networks.filter(item => item.id === target.networkId)
    const match = selected.length === 1 ? selected[0] : undefined
    const runs = target.adjustmentId ? adjustmentHistory.filter(item => item.run.id === target.adjustmentId && item.run.networkId === target.networkId) : []
    const run = runs.length === 1 ? runs[0] : undefined
    const observations = run ? run.result.observations : match?.observations
    const observation = target.observationId ? observations?.filter(item => ('observationId' in item ? item.observationId : item.id) === target.observationId) : undefined
    const pointMatches = target.pointId ? (run ? run.result.points : [...match?.knownPoints ?? [], ...match?.unknownPoints ?? []])?.filter(item => item.id === target.pointId) : undefined
    const anchor = target.sourceRecordId ? resolveResidualSourceAnchor(t, match?.sourceFile, target.sourceRecordId) : undefined
    const diagnostic = target.diagnosticIndex !== undefined ? match?.sourceFile?.diagnostics[target.diagnosticIndex] : undefined
    if (target.projectId !== project.id || target.projectRevision !== project.revision || target.workspaceRoot !== project.workspace
      || !match || match.revision !== target.networkRevision || match.sourceFile?.sha256 !== target.sourceSha256
      || target.adjustmentId && !run || target.section === 'result' && !run
      || target.observationId && observation?.length !== 1 || target.pointId && pointMatches?.length !== 1
      || target.sourceRecordId && (anchor?.status !== 'exact' || target.observationId && observation?.[0]?.sourceRecordId !== target.sourceRecordId)
      || target.diagnosticIndex !== undefined && (!Number.isSafeInteger(target.diagnosticIndex) || target.diagnosticIndex < 0 || !diagnostic)) {
      setLocatedEvidence(null)
      setNavigationUnavailable(true)
      return
    }
    setNavigationUnavailable(false)
    if (appliedNavigation.current === target) return
    appliedNavigation.current = target
    setFormatFilter('all'); setReadinessFilter('all')
    setNetwork(match); setNetworkType(match.networkType); setAdjustment(run ?? null)
    if (match.transformType) setTransformType(match.transformType)
    setSelectedResidualSourceRecordId(null)
    setSection(target.section)
    setLocatedEvidence(target)
  }, [navigationTarget, navigationLoadedTarget, navigationDataReady, networks, adjustmentHistory, project.id, project.revision, project.workspace, busy, t])

  useEffect(() => {
    if (!locatedEvidence || focusedNavigation.current === locatedEvidence || !panelElement.current || network?.id !== locatedEvidence.networkId || section !== locatedEvidence.section) return
    const target = locatedEvidence
    const key = target.observationId ? JSON.stringify(['observation', target.observationId]) : target.pointId ? JSON.stringify(['point', target.pointId]) : target.sourceRecordId ? 'source-record' : target.diagnosticIndex !== undefined ? 'diagnostic' : 'survey-selection'
    if (focusEvidenceElement(panelElement.current, key)) focusedNavigation.current = target
  }, [locatedEvidence, network?.id, section])

  const selectExistingNetwork = (networkId: string): void => {
    const selected = networks.find((item) => item.id === networkId)
    if (!selected) return
    setNetwork(selected)
    setLocatedEvidence(null)
    setNetworkType(selected.networkType)
    if (selected.transformType) setTransformType(selected.transformType)
    const restoredAdjustment = adjustmentHistory.find((item) => item.run.networkId === selected.id) ?? null
    setAdjustment(restoredAdjustment)
    setSelectedResidualSourceRecordId(null)
    setSection(preferredSectionRef.current ?? (restoredAdjustment ? 'result' : 'network'))
    setMessage(restoredAdjustment ? t('surveyRestoredResult') : t('surveyRestoredNetwork'))
  }

  const readFile = (file: File): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error(t('surveyReadFileFailed')))
    reader.onload = () => { const value = typeof reader.result === 'string' ? reader.result : ''; const comma = value.indexOf(','); resolve(comma >= 0 ? value.slice(comma + 1) : value) }
    reader.readAsDataURL(file)
  })

  const probeTable = async (file: File, delimiter?: ',' | '\t' | ';'): Promise<SurveyTabularProbe> => {
    const response = await request<{ probe: unknown }>('/v1/engineering/survey/tabular/probe', 'POST', { name: file.name, dataBase64: await readFile(file), ...(delimiter ? { delimiter } : {}) })
    return SurveyTabularProbeV1.parse(response.probe)
  }

  const importFiles = async (files: readonly File[], mappings = new Map<File, CosaIn1Mapping>(), tabularMappings = new Map<File, SurveyTabularMapping>(), repair?: RetainedImport): Promise<void> => {
    if (!runtimeReady || busy || !files.length) return
    if (!repair && files.some((file) => /\.in1$/i.test(file.name) && !mappings.has(file))) {
      setMappingBatch({ id: crypto.randomUUID(), files, mappings, tabularMappings }); setSection('network')
      return
    }
    const tabularFile = !repair && files.find(file => /\.(?:csv|tsv|xlsx)$/i.test(file.name) && !tabularMappings.has(file))
    if (tabularFile) {
      const scope = projectScopeRef.current
      setBusy(true); setMessage('')
      try {
        const probe = await probeTable(tabularFile)
        if (scope === projectScopeRef.current) { setMappingBatch({ id: crypto.randomUUID(), files, mappings, tabularMappings, tabularFile, probe }); setSection('network') }
      } catch (error) { if (scope === projectScopeRef.current) { setMappingBatch({ id: crypto.randomUUID(), files, mappings, tabularMappings, tabularFile, probeError: surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language) }); setSection('network') } } finally { setBusy(false) }
      return
    }
    setMappingBatch(null)
    setBusy(true); setMessage('')
    const importStarted = performance.now()
    const importScope = projectScopeRef.current
    try {
      let knownPoints: ReturnType<typeof parseSurveyKnownPoints>
      try { knownPoints = !repair && files.some(file => !tabularMappings.has(file)) ? parseSurveyKnownPoints(knownPointsText) : [] } catch (error) {
        throw new Error(t('surveyKnownPointsInvalid', { row: error instanceof Error ? error.message : '?' }))
      }
      const imported: Network[] = []
      const importedInputs = new Map<string, RetainedImport>()
      const failures: string[] = []
      for (const file of files) {
        if (importScope !== projectScopeRef.current) return
        try {
          const dataBase64 = await readFile(file)
          if (importScope !== projectScopeRef.current) return
          const tabularMapping = repair?.baseInput.tabularMapping ?? tabularMappings.get(file)
          const referenceDeclaration = repair ? {
            ...repair.referenceDeclaration,
            ...(missingReferences.includes('coordinate') && coordinateSystem.trim() ? { coordinateSystem: coordinateSystem.trim() } : {}),
            ...(missingReferences.includes('height') && verticalDatum.trim() ? { verticalDatum: verticalDatum.trim() } : {})
          } : {
            ...(coordinateSystem.trim() ? { coordinateSystem: coordinateSystem.trim() } : {}),
            ...(verticalDatum.trim() ? { verticalDatum: verticalDatum.trim() } : {})
          }
          const baseInput = repair?.baseInput ?? { networkType: tabularMapping?.networkType ?? networkType, ...(!tabularMapping && knownPoints.length ? { knownPoints } : {}), ...(!tabularMapping && networkType === 'coordinate-transform' ? { transformType } : {}), name: file.name, ...(mappings.has(file) ? { cosaIn1Mapping: mappings.get(file)! } : {}), ...(tabularMapping ? { tabularMapping } : {}) }
          const input = { ...baseInput, dataBase64, ...(Object.keys(referenceDeclaration).length ? { referenceDeclaration } : {}) }
          const idempotencyKey = await surveyImportKey(project.id, input)
          const result = await request<{ network: Network }>('/v1/engineering/survey/networks/import', 'POST', { projectId: project.id, ...input, expectedRevision: project.revision, idempotencyKey })
          if (importScope !== projectScopeRef.current) return
          imported.push(result.network)
          importedInputs.set(result.network.id, { file, baseInput, referenceDeclaration })
          onRemovePendingFile?.(file)
          if (compact && (result.network as NetworkWithRawSourceIntegrity).sourceEligibility?.eligible === true) {
            const checked = await request<{ network: Network }>(`/v1/engineering/survey/networks/${result.network.id}/validate`, 'POST', { expectedRevision: result.network.revision, idempotencyKey: `survey-validate-${result.network.id}-${result.network.revision}` })
            if (importScope !== projectScopeRef.current) return
            imported[imported.length - 1] = checked.network
          }
        } catch (error) {
          failures.push(t('surveyFileFailure', { file: file.name, details: surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language) }))
        }
      }

      const cosaSources = imported
        .map((item) => item.sourceFile)
        .filter((source): source is SurveySourceFile => Boolean(source && COSA_GROUP_MEMBER_PATTERN.test(source.name)))
        .map((source) => ({ name: source.name, sha256: source.sha256, size: source.size }))
      let groupInspection: CosaFileGroupInspection | null = null
      if (cosaSources.length) {
        try {
          const grouped = await request<{ inspection: CosaFileGroupInspection }>('/v1/engineering/survey/source-groups/cosa/inspect', 'POST', { files: cosaSources })
          groupInspection = grouped.inspection
        } catch (error) {
          failures.push(`${t('surveyCosaPreflight')}: ${surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language)}`)
        }
      }
      if (importScope !== projectScopeRef.current) return
      setCosaFileGroupInspection(groupInspection)

      if (imported.length) {
        recordEngineeringUsage('firstImportMs', performance.now() - importStarted)
        const selected = imported.find((item) => item.sourceFile && /\.(?:in1|in2)$/i.test(item.sourceFile.name)) ?? imported[0]!
        for (const item of imported) {
          const originalInput = importedInputs.get(item.id)
          if (originalInput) retainedImports.current.set(item.id, { networkRevision: item.revision, sourceSha256: item.sourceFile?.sha256, value: originalInput })
        }
        setNetworks((current) => [...imported, ...current.filter((item) => !imported.some((candidate) => candidate.id === item.id))])
        setNetwork(selected); setNetworkType(selected.networkType); setAdjustment(null); setSelectedResidualSourceRecordId(null); setSection('network')
      }
      const groupBlockers = groupInspection?.diagnostics.length ?? 0
      const importedMessage = imported.length ? t('surveyImportCount', { count: imported.length }) : t('surveyImportNone')
      const groupMessage = cosaSources.length ? t('surveyCosaCount', { count: cosaSources.length }) : ''
      const failureMessage = failures.length ? t('surveyImportFailures', { count: failures.length, details: failures.join('; ') }) : ''
      setMessage([importedMessage, groupMessage, groupBlockers ? t('surveyCosaBlockers', { count: groupBlockers }) : '', failureMessage].filter(Boolean).join('; '))
    } catch (error) { if (importScope === projectScopeRef.current) { recordEngineeringJourneyFailure(); setMessage(surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language)) } } finally { setBusy(false); setFileInputKey((value) => value + 1) }
  }

  const attemptedFiles = useRef(new WeakSet<File>())
  useEffect(() => {
    if (!compact || !runtimeReady || busy || mappingBatch) return
    const files = pendingFiles.filter(file => !attemptedFiles.current.has(file))
    if (!files.length) return
    files.forEach(file => attemptedFiles.current.add(file))
    void importFiles(files)
  })

  const validate = async (): Promise<void> => {
    if (!runtimeReady || busy || !network || !sourceIsReady) return
    setBusy(true); setMessage('')
    try {
      const result = await request<{ network: Network }>(`/v1/engineering/survey/networks/${network.id}/validate`, 'POST', { expectedRevision: network.revision, idempotencyKey: `survey-validate-${network.id}-${network.revision}` })
      const currentEligibility = (result.network as NetworkWithRawSourceIntegrity).sourceEligibility
      const validationMessage = currentEligibility?.eligible !== true
        ? currentEligibility
          ? t('surveyValidationEligibilityLost')
          : t('surveyValidationEligibilityMissing')
        : missingSurveyReferences(result.network).length || result.network.qualityStatus === 'blocked' || result.network.findings.some(finding => finding.severity === 'blocking') || currentEligibility?.findings?.some(finding => finding.severity === 'blocking')
          ? t('surveyValidationBlocked')
          : t('surveyValidationPassed')
      const retainedInput = retainedImports.current.get(network.id)
      if (retainedInput && retainedInput.networkRevision === network.revision
        && retainedInput.sourceSha256 === network.sourceFile?.sha256
        && result.network.id === network.id && result.network.sourceFile?.sha256 === network.sourceFile?.sha256) {
        retainedImports.current.set(network.id, { ...retainedInput, networkRevision: result.network.revision })
      }
      setNetworks((current) => current.map((item) => item.id === result.network.id ? result.network : item)); setNetwork(result.network); setMessage(validationMessage); setSection('network')
    } catch (error) { recordEngineeringJourneyFailure(); setMessage(surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language)) } finally { setBusy(false) }
  }

  const adjust = async (): Promise<void> => {
    if (!runtimeReady || busy || !network || !calculationReady) return
    setBusy(true); setMessage('')
    try {
      recordEngineeringUsage('primaryActions')
      const result = await request<Adjustment>('/v1/engineering/adjustments', 'POST', { networkId: network.id, expectedRevision: network.revision, idempotencyKey: `survey-adjust-${network.id}-${network.revision}` })
      const currentAdjustments = await refreshAdjustments()
      const currentAdjustment = currentAdjustments?.find((item) => item.run.id === result.run.id) ?? result
      setAdjustment(currentAdjustment); setSelectedResidualSourceRecordId(null); if (isAdmissibleCompletedAdjustment(currentAdjustment)) onAdjustmentComplete?.(result.run.id); setSection('result'); setMessage(result.run.status === 'completed' && isAdmissibleCompletedAdjustment(currentAdjustment) ? t('surveyAdjustmentComplete') : result.run.status === 'completed' ? t('surveyAdjustmentAuditOnly') : t('surveyAdjustmentIncomplete'))
    } catch (error) { recordEngineeringJourneyFailure(); setMessage(surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language)) } finally { setBusy(false) }
  }

  const compareDeformation = async (): Promise<void> => {
    if (deformationControlsDisabled) return
    if (!referenceAdjustmentId || !currentAdjustmentId || referenceAdjustmentId === currentAdjustmentId) {
      setMessage(t('surveyChooseDifferentEpochs'))
      return
    }
    const parsedPairs = parsedDeformationPairs
    if (!parsedPairs) { setMessage(t('surveyPairsArrayRequired')); return }
    setBusy(true); setMessage('')
    try {
      const referenceRun = completedAdjustments.find((item) => item.run.id === referenceAdjustmentId)?.run
      const currentRun = completedAdjustments.find((item) => item.run.id === currentAdjustmentId)?.run
      if (!referenceRun || !currentRun) throw new Error(t('surveyCurrentEpochUnavailable'))
      const result = await request<{ deformation: Deformation }>('/v1/engineering/deformations', 'POST', {
        projectId: project.id,
        adjustmentIds: [referenceAdjustmentId, currentAdjustmentId],
        pairs: parsedPairs,
        stabilityRateMPerDay: 0.0001,
        expectedRevision: currentRun.revision,
        idempotencyKey: `survey-deformation-${referenceAdjustmentId}-${currentAdjustmentId}-${JSON.stringify(parsedPairs)}`.slice(0, 200)
      })
      if (deformationScopeRef.current !== deformationScope) return
      setDeformationRecord({ scope: deformationScope, value: result.deformation })
      onDeformationComplete?.(result.deformation.id)
      setSection('deformation')
      setMessage(t('surveyComparisonComplete'))
    } catch (error) {
      if (deformationScopeRef.current !== deformationScope) return
      const reason = error instanceof Error ? error.message : String(error)
      setMessage(reason === t('surveyPairsArrayRequired')
        ? reason
        : surveyRuntimeErrorText(reason, appI18n.language))
    } finally { setBusy(false) }
  }

  const mappingFile = mappingBatch?.files.find((file) => /\.in1$/i.test(file.name) && !mappingBatch.mappings.has(file))
  useEffect(() => {
    if (!knownPointsFocusRequested) return
    const input = compact ? compactKnownPointsInputRef.current : advancedKnownPointsInputRef.current
    if (!input) return
    input.focus()
    input.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
    setKnownPointsFocusRequested(false)
  }, [compact, knownPointsFocusRequested, section, advancedOpen])
  useEffect(() => {
    if (!referenceFocusRequested) return
    const input = referenceFocusRequested === 'height' ? verticalReferenceInputRef.current : coordinateReferenceInputRef.current
    if (!input) return
    input.focus()
    input.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
    setReferenceFocusRequested(null)
  }, [referenceFocusRequested, section, advancedOpen, compact])

  const fixBlockingFinding = (finding: typeof blockingFindings[number]): void => {
    if (finding.code === 'reference_undeclared' || /平面坐标基准尚未声明|高程基准尚未声明|(?:coordinate reference|height datum).*not been declared/i.test(finding.message)) {
      setSection('network')
      if (compact) setAdvancedOpen(false)
      if (referenceRepair && missingReferences.every(reference => surveyReferenceDeclared(reference === 'coordinate' ? coordinateSystem : verticalDatum))) {
        void importFiles([referenceRepair.file], undefined, undefined, referenceRepair)
        return
      }
      setMessage(referenceRepair
        ? referenceText('surveyReferenceDeclarationRetainedRecovery', '请先补全必需的基准声明，再点击补充基准声明；本次上传的原文件会用于重新导入。', 'Complete the required reference declarations, then confirm them. The file uploaded in this session will be reimported.')
        : referenceText('surveyReferenceDeclarationRecovery', '确认基准后重新选择原文件导入，原记录保留。', 'Confirm the reference and reimport the original file. The existing record is retained.'))
      const nextMissing = missingReferences.find(reference => !surveyReferenceDeclared(reference === 'coordinate' ? coordinateSystem : verticalDatum))
      setReferenceFocusRequested(nextMissing ?? (/高程|height/i.test(finding.message) ? 'height' : 'coordinate'))
      return
    }
    if (finding.code === 'missing_datum' || /缺少已知(?:高程基准点|坐标约束)|no known (?:height datum|coordinate)/i.test(finding.message)) {
      setSection('network')
      setAdvancedOpen(false)
      setMessage(t('surveyBlockingKnownPointsRecovery'))
      setKnownPointsFocusRequested(true)
      return
    }
    setSection(/weight|unit|observation|closure/i.test(finding.code ?? '') ? 'observations' : 'network')
    setAdvancedOpen(true)
  }
  const canServerRedeclare = Boolean(
    network?.sourceFile?.sha256 &&
    rawSourceIntegrity?.status === 'verified' &&
    (network.sourceFile.disposition !== 'archive-only' || network.sourceFile.formatId === 'survey-cloud-suc')
  )
  const redeclareFromServer = async (): Promise<void> => {
    if (!runtimeReady || busy || !network?.sourceFile?.sha256 || !canServerRedeclare) return
    setBusy(true); setMessage('')
    try {
      let parsedKnown: ReturnType<typeof parseSurveyKnownPoints> = []
      if (knownPointsText.trim()) {
        try {
          parsedKnown = parseSurveyKnownPoints(knownPointsText)
        } catch (error) {
          throw new Error(t('surveyKnownPointsInvalid', { row: error instanceof Error ? error.message : '?' }))
        }
      }
      const referenceDeclaration = {
        ...(coordinateSystem.trim() ? { coordinateSystem: coordinateSystem.trim() } : {}),
        ...(verticalDatum.trim() ? { verticalDatum: verticalDatum.trim() } : {})
      }
      const result = await request<{ network: Network }>(
        `/v1/engineering/survey/networks/${encodeURIComponent(network.id)}/redeclare`,
        'POST',
        {
          projectId: project.id,
          expectedRevision: project.revision,
          sourceNetworkRevision: network.revision,
          sourceSha256: network.sourceFile.sha256,
          networkType,
          ...(networkType === 'coordinate-transform' ? { transformType } : {}),
          ...(parsedKnown.length ? { knownPoints: parsedKnown } : {}),
          ...(Object.keys(referenceDeclaration).length ? { referenceDeclaration } : {}),
          idempotencyKey: `survey-redeclare-${network.id}-${Date.now()}`
        }
      )
      setNetworks((current) => [result.network, ...current.filter((item) => item.id !== result.network.id)])
      setNetwork(result.network)
      setNetworkType(result.network.networkType)
      setAdjustment(null)
      setSelectedResidualSourceRecordId(null)
      setSection('network')
      setMessage(
        appI18n.language.startsWith('en')
          ? 'Applied reference datum and known points from retained original file.'
          : '已根据归档原始资料更新基准与已知点并完成校核。'
      )
    } catch (error) {
      recordEngineeringJourneyFailure()
      setMessage(surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language))
    } finally {
      setBusy(false)
    }
  }
  const appendKnownPointSample = (point: SurveyPoint): void => {
    const isLevelingLike = networkType === 'leveling' || networkType === 'height-control'
    const sample = isLevelingLike
      ? `${point.id},${typeof point.height === 'number' && Number.isFinite(point.height) ? point.height.toFixed(4) : '100.0000'}`
      : `${point.id},${typeof point.x === 'number' && Number.isFinite(point.x) ? point.x.toFixed(4) : '1000.0000'},${typeof point.y === 'number' && Number.isFinite(point.y) ? point.y.toFixed(4) : '2000.0000'}`
    setKnownPointsText((prev) => {
      const existingIds = new Set(
        prev
          .split(/\r?\n/)
          .map((line) => line.trim().split(/[,;\s]+/)[0])
          .filter(Boolean)
      )
      if (existingIds.has(point.id)) return prev
      return prev.trim() ? `${prev.trim()}\n${sample}` : sample
    })
  }
  const uniquePickerPoints = useMemo(() => [...new Map(points.map((point) => [point.id, point])).values()], [points])
  const knownPointPickerPills = uniquePickerPoints.length > 0 ? (
    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px]" data-testid="survey-known-point-picker">
      <span className="text-ds-faint">
        {appI18n.language.startsWith('en') ? 'Quick pick parsed point:' : '从已解析点号点选起算点：'}
      </span>
      {uniquePickerPoints.slice(0, 14).map((point) => (
        <button
          key={point.id}
          type="button"
          disabled={busy || !runtimeReady}
          onClick={() => appendKnownPointSample(point)}
          className="rounded-md border border-ds-border-muted bg-ds-card px-1.5 py-0.5 font-mono text-ds-muted hover:border-accent/40 hover:text-accent disabled:opacity-50"
        >
          + {point.id}
        </button>
      ))}
    </div>
  ) : null

  const blockingActionLabel = (finding: typeof blockingFindings[number]): string => finding.code === 'reference_undeclared'
    ? referenceText('surveyReferenceDeclarationRepair', '补充基准声明', 'Declare the reference')
    : finding.code === 'missing_datum' ? t('surveyBlockingSupplyControlPoints') : t('engineeringFixIssue')
  const referenceDeclarationInputs = <fieldset disabled={busy || !runtimeReady} className="grid gap-3 sm:grid-cols-2">
    <legend className="mb-1 text-[12px] font-semibold text-ds-ink">{referenceText('surveyReferenceDeclarationTitle', '导入资料的基准声明', 'Reference declaration for imported data')}</legend>
    <p className="text-[11px] leading-5 text-ds-muted sm:col-span-2">{referenceRepair
      ? referenceText('surveyReferenceDeclarationRetainedHint', '按测量资料填写实际使用的坐标与高程基准；未使用的基准可留空。本次上传的原文件可用于补充基准声明。', 'Enter the coordinate and height references used by the survey data; unused references may be left blank. The file uploaded in this session can be used to complete the declaration.')
      : referenceText('surveyReferenceDeclarationHint', '按测量资料填写实际使用的坐标与高程基准；未使用的基准可留空。确认基准后重新选择原文件导入，原记录保留。', 'Enter the coordinate and height references used by the survey data; unused references may be left blank. Reimport the original file after confirming the reference. The existing record is retained.')}</p>
    <div className="space-y-1.5">
      <label className="block text-[12px] font-medium text-ds-ink">
        <span>{t('surveyCoordinateSystem')}</span>
        {networkType === 'leveling' || networkType === 'height-control' ? (
          <span className="ml-1.5 rounded-md bg-ds-subtle px-1.5 py-0.5 text-[11px] font-normal text-ds-muted">
            {appI18n.language.startsWith('en') ? 'Optional for leveling' : '水准高程网可留空'}
          </span>
        ) : null}
        <input ref={coordinateReferenceInputRef} aria-label={t('surveyCoordinateSystem')} value={coordinateSystem} onChange={event => setCoordinateSystem(event.target.value)} placeholder={referenceText('surveyCoordinatePlaceholder', '例如：CGCS2000 / 工程独立坐标系', 'For example: CGCS2000 / local engineering coordinate system')} className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[12px]" />
      </label>
      <div className="flex flex-wrap gap-1">
        {(['CGCS2000', '工程独立坐标系', '北京54', '西安80', '轨道交通施工坐标系'] as const).map(chip => (
          <button key={chip} type="button" onClick={() => setCoordinateSystem(chip)} className="rounded-md border border-ds-border-muted bg-ds-card px-2 py-0.5 text-[11px] text-ds-muted hover:border-accent/40 hover:text-accent">{chip}</button>
        ))}
      </div>
    </div>
    <div className="space-y-1.5">
      <label className="block text-[12px] font-medium text-ds-ink">{t('surveyHeightDatum')}<input ref={verticalReferenceInputRef} aria-label={t('surveyHeightDatum')} value={verticalDatum} onChange={event => setVerticalDatum(event.target.value)} placeholder={referenceText('surveyHeightPlaceholder', '例如：1985 国家高程基准 / 项目高程基准', 'For example: national height datum / project height datum')} className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-3 text-[12px]" /></label>
      <div className="flex flex-wrap gap-1">
        {(['1985国家高程基准', '吴淞高程基准', '工程假定高程基准'] as const).map(chip => (
          <button key={chip} type="button" onClick={() => setVerticalDatum(chip)} className="shrink-0 whitespace-nowrap rounded-md border border-ds-border-muted bg-ds-card px-2 py-0.5 text-[11px] text-ds-muted hover:border-accent/40 hover:text-accent">{chip}</button>
        ))}
      </div>
    </div>
    {canServerRedeclare ? (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/25 bg-accent/5 px-3 py-2 sm:col-span-2">
        <span className="text-[11.5px] text-ds-muted">
          {appI18n.language.startsWith('en')
            ? 'Original survey file is retained — update datum & known points directly without re-selecting the file.'
            : '原始资料已归档留存，可直接更新基准与起算已知点并重新校核（免重新选择文件）。'}
        </span>
        <button
          type="button"
          data-testid="survey-server-redeclare"
          disabled={busy || !runtimeReady}
          onClick={() => void redeclareFromServer()}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
        >
          {appI18n.language.startsWith('en') ? 'Apply Datum & Revalidate' : '应用基准与已知点并重检'}
        </button>
      </div>
    ) : null}
  </fieldset>
  const advancedContent = <div className="survey-workbench-surface overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card">
      <div className="survey-workbench-header flex flex-wrap items-start justify-between gap-4 border-b border-ds-border-muted px-4 py-3.5"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Compass className="h-4 w-4 shrink-0 text-accent" /><h3 className="text-[14.5px] font-semibold text-ds-ink">{t('surveyWorkbenchTitle')}</h3><span className="shrink-0 whitespace-nowrap rounded-md border border-accent/25 bg-accent/5 px-2 py-0.5 text-[11px] font-medium text-accent">{t('surveyRuntimeDeterministic')}</span></div></div><div className="flex min-w-0 flex-wrap items-center justify-end gap-2"><button type="button" onClick={() => setAdvancedOpen(false)} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border px-2.5 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink" aria-label={t('surveyCloseAdvanced')}><X className="h-3.5 w-3.5" />{t('surveyCloseAdvanced')}</button><button type="button" onClick={onOpenAi} disabled={!onOpenAi} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-accent/40 bg-accent/5 px-2.5 text-[12px] font-semibold text-accent transition hover:bg-accent/10 disabled:cursor-not-allowed disabled:opacity-50"><Bot className="h-3.5 w-3.5" />{t('surveyAskAgent')}</button>{networks.length ? <><label className="sr-only" htmlFor="survey-existing-network">{t('surveyExistingNetwork')}</label><select id="survey-existing-network" aria-label={t('surveyExistingNetwork')} value={filteredNetworks.some((item) => item.id === network?.id) ? network?.id : ''} onChange={(event) => selectExistingNetwork(event.target.value)} className="h-8 max-w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent sm:max-w-64"><option value="" disabled>{filteredNetworks.length ? t('surveySelectNetwork') : t('surveyFilterEmpty')}</option>{filteredNetworks.map((item) => <option key={item.id} value={item.id}>{item.sourceFile ? `${item.sourceFile.name} · ${surveySourceFormatLabel(t, item.sourceFile.detection.format, appI18n.language)} · ${dispositionLabel(t, item.sourceFile.disposition)}` : surveyNetworkTypeLabel(item.networkType, t)}</option>)}</select></> : null}<label className="sr-only" htmlFor="survey-network-type">{t('surveyNetworkType')}</label><select id="survey-network-type" aria-label={t('surveyNetworkType')} value={networkType} onChange={(event) => setNetworkType(event.target.value)} className="h-8 max-w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"><option value="leveling">{t('surveyLeveling')}</option><option value="traverse">{t('surveyTraverse')}</option><option value="plane-control">{t('surveyPlaneControl')}</option><option value="triangulation">{t('surveyTriangulation')}</option><option value="cpiii-free-station">{t('surveyCpiiiStation')}</option><option value="cpiii-resection">{t('surveyCpiiiResection')}</option><option value="gnss">{t('surveyGnssBaseline')}</option><option value="coordinate-transform">{t('surveyCoordinateTransform')}</option></select>{networkType === 'coordinate-transform' ? <><label className="sr-only" htmlFor="survey-transform-type">{t('surveyTransformType')}</label><select id="survey-transform-type" aria-label={t('surveyTransformType')} value={transformType} onChange={(event) => setTransformType(event.target.value)} className="h-8 max-w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent"><option value="similarity-2d">{t('surveySimilarity2d')}</option><option value="helmert-7">{t('surveyHelmert7')}</option><option value="gauss-kruger-forward">{t('surveyGaussForward')}</option><option value="gauss-kruger-inverse">{t('surveyGaussInverse')}</option><option value="height-fit">{t('surveyHeightFit')}</option></select></> : null}<span className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[11px] font-medium ${runtimeReady ? 'bg-green-100 text-green-800 dark:bg-green-500/15 dark:text-green-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200'}`}><span className={`h-1.5 w-1.5 rounded-full ${runtimeReady ? 'bg-green-600' : 'bg-amber-500'}`} />{runtimeReady ? t('engineeringRuntimeOnline') : t('surveyRuntimeWaiting')}</span></div></div>

      <div className="survey-instrument-strip grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] border-b border-ds-border-muted bg-ds-subtle" aria-label={t('surveyComputationStatus')}><div className="border-r border-ds-border-muted px-4 py-2.5"><p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ds-faint">{t('surveyNetworkKind')}</p><p className="mt-0.5 truncate text-[12px] font-medium text-ds-ink">{selectedType}</p></div><div id="survey-constraint-mode" className="border-r border-ds-border-muted px-4 py-2.5"><p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ds-faint">{t('surveyCurrentConstraint')}</p><p aria-label={t('surveyRuntimeConstraint')} className="mt-0.5 truncate text-[12px] font-medium text-ds-ink" title={t(section === 'free-trial' ? 'surveyFreeDatum' : 'surveyFixedPointsHint')}>{section === 'free-trial' ? 'Σ(H − H₀) = 0' : t('surveyFixedPoints')}</p></div><div id="survey-adjustment-method" className="border-r border-ds-border-muted px-4 py-2.5"><p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ds-faint">{t('surveyWeightModel')}</p><p aria-label={t('surveyRuntimeMethod')} className="mt-0.5 truncate text-[12px] font-medium text-ds-ink" title={t(section === 'free-trial' ? 'surveyFreeWeights' : 'surveyMethodHint')}>{section === 'free-trial' ? t('surveyFreeWeightUnverified') : executionMethod}</p></div><div className="px-4 py-2.5"><p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ds-faint">{t('surveySolvability')}</p><p className={`mt-0.5 truncate text-[12px] font-medium ${section === 'free-trial' ? 'text-amber-700 dark:text-amber-300' : blockers ? 'text-red-700 dark:text-red-300' : network?.qualityStatus === 'validated' ? 'text-green-700 dark:text-green-300' : 'text-ds-ink'}`}>{section === 'free-trial' ? t('surveyFreeTrialOnly') : blockers ? t('surveyStatBlocked', { count: blockers }) : network?.qualityStatus === 'validated' ? t('surveyValidated') : t('surveyNotValidated')}</p></div></div>

      <div className="survey-workbench-grid grid min-h-0 lg:grid-cols-[190px_minmax(0,1fr)] 2xl:grid-cols-[190px_minmax(0,1fr)_260px]">
        <nav className="survey-workbench-nav border-b border-ds-border-muted bg-ds-main p-2 lg:border-b-0 lg:border-r" aria-label={t('surveyNavigation')}><p className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ds-faint">{t('surveyWorkspace')}</p>{([['network', t('surveySectionNetwork'), GitBranch], ['observations', t('surveySectionObservations'), Grid3X3], ['points', t('surveyNavPoints'), CircleDot], ['result', t('surveyNavResults'), CheckCircle2], ['free-trial', t('surveyFreeTitle'), SlidersHorizontal], ['deformation', t('surveyNavDeformation'), Activity]] as const).map(([value, label, Icon]) => <button key={value} type="button" aria-current={section === value ? 'page' : undefined} onClick={() => { setSection(value); setLocatedEvidence(null) }} className={`flex h-9 w-full shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 text-left text-[12px] transition ${section === value ? 'bg-accent/10 font-semibold text-accent' : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'}`}><Icon className="h-3.5 w-3.5 shrink-0" />{label}<span className="ml-auto tabular-nums text-[11px] text-ds-faint">{value === 'observations' ? network?.observations.length ?? 0 : value === 'points' ? points.length : value === 'deformation' ? completedAdjustments.length : ''}</span></button>)}</nav>

        <div className="survey-workbench-main min-w-0 bg-ds-card">

          {network && (!network.sourceFile || network.sourceFile.detection.format === WORKWISE_SURVEY_SOURCE_FORMAT) ? <p role="note" className="border-b border-ds-border-muted bg-amber-50 px-4 py-2 text-[11px] leading-4 text-amber-900 dark:bg-amber-500/10 dark:text-amber-100">{t('surveySourceBoundaryProfessional')}</p> : null}

          {section === 'network' ? <div className="p-4"><div className="grid gap-3 2xl:grid-cols-[minmax(0,1fr)_260px]"><div className="rounded-lg border border-ds-border-muted bg-ds-main p-3"><div className="flex items-center justify-between gap-2"><div><p className="text-[12.5px] font-semibold text-ds-ink">{t('surveyImportTitle')}</p><p className="mt-0.5 text-[11px] text-ds-muted">{t('surveyImportHint')}</p></div><FileUp className="h-4 w-4 text-accent" /></div><div className="mt-3 flex flex-wrap gap-2"><button type="button" aria-label={t('surveyChooseFilesAria')} disabled={!runtimeReady || busy} onClick={() => fileInputRef.current?.click()} className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"><FileUp className="h-3.5 w-3.5" />{t('surveyChooseFiles')}</button><input ref={fileInputRef} key={fileInputKey} type="file" multiple accept={SURVEY_FILE_ACCEPT} aria-label={t('surveyChooseFilesAria')} hidden aria-hidden="true" tabIndex={-1} disabled={!runtimeReady || busy} onChange={(event) => { const files = Array.from(event.target.files ?? []); if (files.length) void importFiles(files) }} /></div><div className="mt-3 rounded-lg border border-dashed border-ds-border-muted px-3 py-2.5 text-[11px] leading-4 text-ds-muted">{t('surveyImportBoundary')}</div></div><div className="rounded-lg border border-ds-border-muted bg-ds-main p-3"><div className="flex items-center gap-2"><SlidersHorizontal className="h-4 w-4 text-accent" /><p className="text-[12.5px] font-semibold text-ds-ink">{t('surveyProjectDatum')}</p></div><dl className="mt-3 space-y-2 text-[11.5px]"><div className="flex justify-between gap-3"><dt className="text-ds-faint">{t('surveyNetworkType')}</dt><dd className="text-right font-medium text-ds-ink">{selectedType}</dd></div><div className="flex justify-between gap-3"><dt className="text-ds-faint">{t('surveyCoordinateSystem')}</dt><dd className="text-right text-ds-ink">{surveyDatumLabel(network?.coordinateSystem, t)}</dd></div><div className="flex justify-between gap-3"><dt className="text-ds-faint">{t('surveyHeightDatum')}</dt><dd className="text-right text-ds-ink">{surveyDatumLabel(network?.verticalDatum ?? network?.heightDatum, t)}</dd></div></dl></div></div>
            <div className="mt-3 rounded-lg border border-ds-border-muted bg-ds-main p-3">{referenceDeclarationInputs}</div>
            <div className="mt-3">
              <label className="block text-[11.5px] text-ds-muted">{t('surveyKnownPointsInput')}<textarea ref={advancedKnownPointsInputRef} aria-label={t('surveyKnownPointsInput')} value={knownPointsText} onChange={(event) => setKnownPointsText(event.target.value)} spellCheck={false} placeholder="BM-01,100.000" className="mt-1 min-h-20 w-full rounded-lg border border-ds-border bg-ds-card p-2 font-mono text-[12px] text-ds-ink" /><span className="mt-1 block text-[11px]">{t('surveyKnownPointsHint')}</span></label>
              {knownPointPickerPills}
            </div>
            {cosaFileGroupInspection ? <CosaFileGroupInspectionPanel inspection={cosaFileGroupInspection} /> : null}
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-ds-border-muted bg-ds-main px-3 py-2" aria-label={t('surveySourceFilterAria')}><span className="text-[11.5px] font-semibold text-ds-muted">{t('surveyExistingSourceFilter')}</span><label className="sr-only" htmlFor="survey-format-filter">{t('surveyFormat')}</label><select id="survey-format-filter" aria-label={t('surveyFormatFilterAria')} value={formatFilter} onChange={(event) => setFormatFilter(event.target.value)} className="h-8 max-w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink"><option value="all">{t('surveyAllFormats', { count: networks.length })}</option>{formatOptions.map((format) => <option key={format} value={format}>{surveySourceFormatLabel(t, format, appI18n.language)}</option>)}</select><label className="sr-only" htmlFor="survey-readiness-filter">{t('surveyReadiness')}</label><select id="survey-readiness-filter" aria-label={t('surveyReadinessFilterAria')} value={readinessFilter} onChange={(event) => setReadinessFilter(event.target.value as typeof readinessFilter)} className="h-8 max-w-full min-w-0 rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink"><option value="all">{t('surveyAllStatuses')}</option><option value="adjustment-ready">{t('surveyAdjustmentReady')}</option><option value="gnss-processing-required">{t('surveyGnssPending')}</option><option value="converter-required">{t('surveyConverterRequired')}</option><option value="archive-only">{t('surveyArchiveOnly')}</option></select><span className="ml-auto text-[11px] text-ds-faint">{t('surveyShowing', { shown: filteredNetworks.length, total: networks.length })}</span></div>
            <RawSourceIntegrityNote integrity={rawSourceIntegrity} />
            {network && !sourceIsReady ? <p role="note" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-4 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">{t('surveyLockedValidation', { reason: sourceGateReason })}</p> : null}
            {network && sourceEligibilityFindings.length ? <div aria-label={t('surveySourceGateTitle')} className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] leading-4 text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-100"><p className="font-semibold">{t('surveySourceGateTitle')}</p><ul className="mt-1 list-disc space-y-1 pl-4">{sourceEligibilityFindings.map((finding, index) => <li key={`${finding.code ?? 'source-eligibility'}-${surveySourceDiagnosticText(finding, appI18n.language, network?.sourceFile?.disposition, sourceEligibility?.eligible)}-${index}`}>{surveySourceDiagnosticText(finding, appI18n.language, network?.sourceFile?.disposition, sourceEligibility?.eligible)}{typeof finding.suggestion === 'string' && finding.suggestion.trim() ? <span className="mt-0.5 block">{t('surveyNextStep')}{surveySourceDiagnosticText({ ...finding, message: finding.suggestion }, appI18n.language, network?.sourceFile?.disposition, sourceEligibility?.eligible)}</span> : null}</li>)}</ul></div> : null}
            {network?.sourceFile ? <SurveySourcePreflight source={network.sourceFile} sourceEligible={sourceIsReady} showRecords={showSourceRecords} onToggleRecords={() => setShowSourceRecords((value) => !value)} onAsk={project.workspace && onOpenAi ? (index) => {
              const diagnostic = network.sourceFile!.diagnostics[index]!
              const anchor = (network.sourceFile!.records ?? network.sourceFile!.rawRecordAnchors).find((item) =>
                diagnostic.byteOffset !== undefined ? item.rawOffset === diagnostic.byteOffset : diagnostic.sourceRecord !== undefined && item.sourceRecord === diagnostic.sourceRecord)
              askAboutEvidence(t('surveyExplainEvidence', { label: t('surveyDiagnosticItem', { number: index + 1 }) }), { section: 'preflight', diagnosticCode: diagnostic.code, diagnosticIndex: index, sourceRecord: diagnostic.sourceRecord, byteOffset: diagnostic.byteOffset, sourceRecordId: anchor?.id })
            } : undefined} /> : <div className="mt-3 rounded-lg border border-dashed border-ds-border-muted px-3 py-3 text-[11px] leading-4 text-ds-muted">{t('surveyNoSourcePreflight')}</div>}
            <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4"><Stat label={t('surveyStatPoints')} value={`${points.length}`} detail={t('surveyStatKnownUnknown', { known: network?.knownPoints.length ?? 0, unknown: network?.unknownPoints.length ?? 0 })} /><Stat label={t('surveyStatObservations')} value={`${network?.observations.length ?? 0}`} detail={network ? t('surveyStatUnitsWeights') : t('surveyStatWaitingImport')} /><Stat label={t('surveyStatQuality')} value={surveyStatusLabel(network?.qualityStatus, t)} detail={blockers ? t('surveyStatBlocked', { count: blockers }) : network?.qualityStatus === 'validated' ? t('surveyValidated') : t('surveyStatNotValidated')} tone={blockers ? 'danger' : network?.qualityStatus === 'validated' ? 'good' : 'neutral'} /><Stat label={t('surveyStatRun')} value={surveyStatusLabel(adjustment?.run.status, t)} detail={adjustment ? t('surveyResultRecorded') : t('surveyNotAdjusted')} tone={adjustment?.run.status === 'completed' ? 'good' : 'neutral'} /></div><div className="mt-4 flex flex-wrap items-center gap-2"><button type="button" onClick={() => void validate()} disabled={!runtimeReady || !network || busy || !sourceIsReady} title={!sourceIsReady && network?.sourceFile ? dispositionLabel(t, network.sourceFile.disposition) : undefined} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-50"><ShieldAlert className="h-3.5 w-3.5" />{t('engineeringTabQuality')}</button>{network && sourceIsReady && network.qualityStatus !== 'blocked' && blockers === 0 ? <button type="button" onClick={() => void adjust()} disabled={!runtimeReady || !network || busy || !calculationReady} title={!sourceIsReady && network?.sourceFile ? dispositionLabel(t, network.sourceFile.disposition) : undefined} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"><Play className="h-3.5 w-3.5" />{t('surveyRunAdjustment')}</button> : null}{!sourceIsReady && network?.sourceFile ? <><span role="note" className="max-w-xl text-[11px] text-amber-700 dark:text-amber-300">{t('surveyLockedCalculation', { reason: dispositionRecovery(t, network.sourceFile.disposition) })}</span><button type="button" onClick={() => askAboutEvidence(t('surveyPlanMissingData'), { section: 'preflight' })} disabled={!project.workspace || !onOpenAi} className="h-8 shrink-0 whitespace-nowrap rounded-lg border border-accent/35 px-2.5 text-[11.5px] font-semibold text-accent transition hover:bg-accent/5 disabled:opacity-50">{t('surveyPlanMissingData')}</button></> : null}</div></div> : null}

          {section === 'observations' ? <div className="p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><h4 className="text-[13px] font-semibold">{t('surveySectionObservations')}</h4></div><button type="button" onClick={() => void validate()} disabled={!runtimeReady || !network || busy || !sourceIsReady} title={!sourceIsReady && network?.sourceFile ? `${dispositionLabel(t, network.sourceFile.disposition)}：${sourceDispositionExplanation}` : undefined} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"><ShieldAlert className="h-3.5 w-3.5" />{t('surveyRevalidate')}</button></div>{network ? <div className="mt-4 overflow-x-auto rounded-lg border border-ds-border-muted"><table className="min-w-full text-left text-[12px]"><thead className="bg-ds-subtle text-[11.5px] text-ds-muted"><tr><th className="px-3 py-2 font-semibold">{t('surveyObservationId')}</th><th className="px-3 py-2 font-semibold">{t('surveyType')}</th><th className="px-3 py-2 font-semibold">{t('surveyStationTarget')}</th><th className="px-3 py-2 font-semibold">{t('surveyObservationValue')}</th><th className="px-3 py-2 font-semibold">{t('surveyUnit')}</th><th className="px-3 py-2 font-semibold">{t('surveyWeightCovariance')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted">{network.observations.map((observation, index) => <tr key={observation.id} tabIndex={-1} data-evidence-key={JSON.stringify(['observation', observation.id])} className="hover:bg-ds-hover focus:bg-accent/10 focus:outline focus:outline-2 focus:outline-accent"><td className="px-3 py-2.5 text-ds-ink">{observationDisplay(observation.id, index + 1)}<button type="button" disabled={!project.workspace || !onOpenAi} aria-label={t('surveyAskObservation', { observationId: observationDisplay(observation.id, index + 1) })} onClick={() => askAboutObservation(observation.id, observationDisplay(observation.id, index + 1), observation.sourceRecordId)} className="mt-1 block text-[11px] text-accent disabled:opacity-50">{t('surveyAskAgent')}</button></td><td className="px-3 py-2.5 text-ds-muted">{surveyObservationLabel(observation.type, appI18n.language)}</td><td className="px-3 py-2.5 text-ds-ink">{observation.station ?? observation.from ?? '—'} <span className="text-ds-faint">→</span> {observation.target ?? observation.to ?? '—'}</td><td className="px-3 py-2.5 tabular-nums font-medium text-ds-ink">{observationValueLabel(observation)}</td><td className="px-3 py-2.5 text-ds-muted">{observation.unit ?? '—'}</td><td className="px-3 py-2.5 tabular-nums text-ds-muted">{observation.type === 'gnss-baseline' ? (observation.covariance?.length === 9 ? t('surveyCovarianceProvided') : t('surveyCovarianceMissing')) : numberLabel(observation.sigma, 6)}</td></tr>)}</tbody></table></div> : <div className="mt-4 rounded-lg border border-dashed border-ds-border-muted px-4 py-10 text-center text-[12px] text-ds-muted">{t('surveyObservationsEmpty')}</div>}</div> : null}

          {section === 'points' ? <div className="p-4"><div><h4 className="text-[13px] font-semibold">{t('surveySectionPoints')}{network ? <EngineeringEvidenceQuestion label={t('surveySectionPoints')} reference={{ kind: 'network', networkId: network.id, networkRevision: network.revision, sourceSha256: network.sourceFile?.sha256 ?? '' }} /> : null}</h4></div>{network ? <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_240px]"><div className="rounded-lg border border-ds-border-muted bg-ds-subtle p-3"><svg viewBox="0 0 520 230" className="h-[230px] w-full" role="img" aria-label={t('surveyTopologyAria', { layout: topology.hasCoordinateLayout ? t('surveyCoordinateLayout') : t('surveySchematicLayout') })}><g stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.5">{topology.edges.map((edge) => { const from = topology.nodes.find((node) => node.id === edge.from); const to = topology.nodes.find((node) => node.id === edge.to); return from && to ? <line key={edge.id} x1={from.x} y1={from.y} x2={to.x} y2={to.y} /> : null })}</g>{topology.nodes.map((point) => <g key={`${point.index}:${point.id}`} transform={`translate(${point.x},${point.y})`}><circle r="14" fill={(point.known || point.pointClass === 'known') ? '#2563eb' : '#fff'} stroke="#2563eb" strokeWidth="2" /><text y="4" textAnchor="middle" fontSize="9" fill={(point.known || point.pointClass === 'known') ? '#fff' : '#2563eb'}>{point.index + 1}</text><text y="29" textAnchor="middle" fontSize="10" fill="currentColor">{point.id}</text></g>)}</svg><div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-ds-muted"><span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-blue-600" />{t('surveyKnownPoints')}</span><span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full border-2 border-blue-600 bg-white dark:bg-ds-main" />{t('surveyUnknownPoints')}</span><span className="text-ds-faint">{topology.hasCoordinateLayout ? t('surveyNormalizedLayout') : t('surveySchematicHint')}</span></div></div><div className="overflow-hidden rounded-lg border border-ds-border-muted"><table className="min-w-full text-left text-[12px]"><thead className="bg-ds-subtle text-[11.5px] text-ds-muted"><tr><th className="px-2.5 py-2 font-semibold">{t('surveyPointId')}</th><th className="px-2.5 py-2 font-semibold">{t('surveyRole')}</th><th className="px-2.5 py-2 font-semibold">{t('surveyInitialHeight')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted">{points.map((point, index) => <tr key={`${index}:${point.id}`} tabIndex={-1} data-evidence-key={JSON.stringify(['point', point.id])} className="focus:bg-accent/10 focus:outline focus:outline-2 focus:outline-accent"><td className="px-2.5 py-2 font-medium text-ds-ink">{point.id}<EngineeringEvidenceQuestion label={point.id} reference={{ kind: 'network', networkId: network.id, networkRevision: network.revision, sourceSha256: network.sourceFile?.sha256 ?? '', selector: { path: index < network.knownPoints.length ? ['knownPoints', index] : ['unknownPoints', index - network.knownPoints.length], identity: { id: point.id } } }} /></td><td className="px-2.5 py-2 text-ds-muted">{pointLabel(t, point)}</td><td className="px-2.5 py-2 tabular-nums text-ds-muted">{numberLabel(point.height, 4)}</td></tr>)}</tbody></table></div></div> : <div className="mt-4 rounded-lg border border-dashed border-ds-border-muted px-4 py-10 text-center text-[12px] text-ds-muted">{t('surveyPointsEmpty')}</div>}</div> : null}

          {section === 'free-trial' ? <SurveyFreeLevelingTrial
            binding={network?.sourceFile ? { projectId: project.id, networkId: network.id, networkRevision: network.revision, sourceSha256: network.sourceFile.sha256 } : null}
            contextRevision={project.revision}
            runtimeReady={runtimeReady}
            eligible={sourceIsReady && !busy && (network?.networkType === 'leveling' || network?.networkType === 'height-control')}
            renderSourceRecord={(recordId, dismiss) => <ResidualSourceAnchorPanel resolution={resolveResidualSourceAnchor(t, network?.sourceFile, recordId)} onDismiss={dismiss} />}
          /> : null}
          {section === 'result' ? <div className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h4 className="text-[13px] font-semibold">{t('surveySectionResult')}</h4></div>{adjustment ? <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] font-medium ${adjustmentIsAdmissible && adjustment.result.statisticalSummary?.numericalStatus === 'clear' ? 'bg-green-100 text-green-800 dark:bg-green-500/15 dark:text-green-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200'}`}><CheckCircle2 className="h-3.5 w-3.5" />{adjustmentIsAdmissible ? adjustment.result.statisticalSummary?.numericalStatus === 'clear' ? t('surveyStatisticClear') : t('surveyReviewNeeded') : t('surveyAuditOnly')}</span> : null}</div>
            {adjustment ? <>
              {!adjustmentIsAdmissible ? <div aria-label={t('surveyHistoricalLocked')} className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-4 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100"><p className="font-semibold">{t('surveyHistoricalLocked')}</p><p className="mt-1">{adjustmentAdmissionReason} {t('surveyHistoricalRestriction')}</p>{adjustmentEligibilityFindings.length ? <ul className="mt-1 list-disc space-y-1 pl-4">{adjustmentEligibilityFindings.map((finding, index) => <li key={`${finding.code ?? 'adjustment-source-eligibility'}-${surveyDiagnosticText(finding, appI18n.language)}-${index}`}>{surveyDiagnosticText(finding, appI18n.language)}{typeof finding.suggestion === 'string' && finding.suggestion.trim() ? <span className="block">{t('surveyNextStep')}{surveyDiagnosticText(finding, appI18n.language, 'action')}</span> : null}</li>)}</ul> : null}</div> : null}
              <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4"><Stat label={t('surveyObservationsUnknowns')} value={`${adjustment.result.observationCount} / ${adjustment.result.unknownCount}`} detail={t('surveyRedundancy', { count: adjustment.result.redundancy })} /><Stat label={t('surveyDegreesOfFreedom')} value={`${adjustment.result.degreesOfFreedom ?? adjustment.result.redundancy}`} detail={t('surveyEquationSolvability')} /><Stat label={t('surveySigma0')} value={surveyScaleLabel(t, numberLabel(adjustment.result.unitWeightStdDev, 6), adjustment.result, 'stddev', adjustmentPrecisionAssessed)} detail={t('surveyVarianceFactor', { value: surveyScaleLabel(t, numberLabel(adjustment.result.varianceFactor, 6), adjustment.result, 'variance', adjustmentPrecisionAssessed) })} /><Stat label={t('surveyMaxPointError')} value={adjustmentPrecisionAssessed ? measurementLabel(t, adjustment.result.precision.maxPointStdDev, adjustment.result.linearUnit ?? 'm', 6) : t('surveyPrecisionNotAssessed')} detail={!adjustmentPrecisionAssessed ? t((adjustment.result.degreesOfFreedom ?? adjustment.result.redundancy) <= 0 ? 'surveyProfessionalReason.no-redundancy' : 'surveyProfessionalReason.no-point-standard-errors') : adjustmentIsAdmissible && adjustment.result.precision.passed ? t('surveyPrecisionMet') : adjustmentIsAdmissible ? t('surveyReviewNeeded') : t('surveyAuditNoComputation')} tone={adjustmentPrecisionAssessed && adjustmentIsAdmissible && adjustment.result.precision.passed && adjustment.result.statisticalSummary?.numericalStatus === 'clear' ? 'good' : 'warn'} /></div>
              <p className="mt-3 text-[12px] text-ds-muted">{surveyWeightingDescription(t, adjustment.result)}</p>
              <SurveyAdjustmentStatistics summary={adjustment.result.statisticalSummary} />
              {askButton(t('surveyMaxPointError'), { metric: 'precision' })}
              <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_240px]"><div className="overflow-hidden rounded-lg border border-ds-border-muted"><div className="border-b border-ds-border-muted bg-ds-subtle px-3 py-2 text-[11.5px] font-semibold text-ds-muted">{t('surveyResidualsOutliers')}</div>{adjustment.result.observations?.length ? <div className="overflow-x-auto"><table className="min-w-full text-left text-[12px]"><thead className="text-[11.5px] text-ds-muted"><tr><th className="px-3 py-2 font-semibold">{t('surveyStatObservations')}</th><th className="px-3 py-2 font-semibold">{t('surveyResidualCanonical')}</th><th className="px-3 py-2 font-semibold">{t('surveyStatisticScope')}</th><th className="px-3 py-2 font-semibold">{t('surveyRawRecord')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted">{adjustment.result.observations.map((residual, index) => <tr key={residual.observationId} tabIndex={-1} data-evidence-key={JSON.stringify(['observation', residual.observationId])} className="focus:bg-accent/10 focus:outline focus:outline-2 focus:outline-accent"><td className="px-3 py-2 text-ds-ink">{observationDisplay(residual.observationId, index + 1, residual.sourceRow, residual.sourceRecordId)}<button type="button" disabled={!project.workspace || !onOpenAi} aria-label={t('surveyAskObservation', { observationId: observationDisplay(residual.observationId, index + 1, residual.sourceRow, residual.sourceRecordId) })} onClick={() => askAboutObservation(residual.observationId, observationDisplay(residual.observationId, index + 1, residual.sourceRow, residual.sourceRecordId), residual.sourceRecordId)} className="mt-1 block text-[11px] text-accent disabled:opacity-50">{t('surveyAskAgent')}</button></td><td className="px-3 py-2 tabular-nums text-ds-ink">{measurementLabel(t, residual.residual, residual.unit, 7)}</td><td className="px-3 py-2 tabular-nums"><ResidualStatisticCell statistic={residual.residualStatistic} legacyValue={residual.standardizedResidual} /></td><td className="px-3 py-2">{residual.sourceRecordId ? <div className="flex min-w-40 flex-wrap items-center gap-1.5"><button type="button" aria-label={t('surveyLocateRecordAria', { observation: observationDisplay(residual.observationId, index + 1, residual.sourceRow, residual.sourceRecordId), record: sourceRecordDisplayNumber(network?.sourceFile, residual.sourceRecordId!) })} onClick={() => setSelectedResidualSourceRecordId(residual.sourceRecordId!)} className="rounded-md border border-accent/35 px-2 py-0.5 text-[11px] font-medium text-accent transition hover:bg-accent/10">{t('surveyLocateRecord')}</button></div> : <span className="text-[11px] text-amber-700 dark:text-amber-300">{t('surveyRecordUnlinked')}</span>}</td></tr>)}</tbody></table></div> : <p className="px-3 py-6 text-[11.5px] text-ds-muted">{t('surveyResidualsMissing')}</p>}{selectedResidualSourceAnchor ? <ResidualSourceAnchorPanel resolution={selectedResidualSourceAnchor} onDismiss={() => setSelectedResidualSourceRecordId(null)} /> : null}</div>
                <div className="rounded-lg border border-ds-border-muted bg-ds-main p-3"><p className="text-[12px] font-semibold text-ds-ink">{t('surveyClosureReview')}</p>{askButton(t('surveyClosureReview'), { metric: 'closure' })}<dl className="mt-3 space-y-2 text-[11.5px]"><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveyHorizontalNorm')}</dt><dd className="tabular-nums text-ds-ink">{measurementLabel(t, adjustment.result.closure?.horizontal, adjustment.result.closureUnits?.horizontal ?? 'm', 6)}</dd></div><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveyAngularNorm')}</dt><dd className="tabular-nums text-ds-ink">{measurementLabel(t, adjustment.result.closure?.angular, adjustment.result.closureUnits?.angular ?? 'rad', 8)}</dd></div><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveyHeightClosure')}</dt><dd className="tabular-nums text-ds-ink">{measurementLabel(t, adjustment.result.closure?.vertical ?? adjustment.result.closure?.heightDifference, adjustment.result.closureUnits?.vertical ?? adjustment.result.closureUnits?.heightDifference ?? 'm', 6)}</dd></div><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveyTraverseClosure')}</dt><dd className="tabular-nums text-ds-ink">{adjustment.result.closure?.fx === undefined ? '—' : `${measurementLabel(t, adjustment.result.closure.fx, adjustment.result.closureUnits?.fx ?? 'm', 6)} / ${measurementLabel(t, adjustment.result.closure.fy, adjustment.result.closureUnits?.fy ?? 'm', 6)}`}</dd></div><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveyRelativeClosure')}</dt><dd className="tabular-nums text-ds-ink">{measurementLabel(t, adjustment.result.closure?.relativeClosure, adjustment.result.closureUnits?.relativeClosure ?? 'ratio', 8)}</dd></div><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveyBaselineNorm')}</dt><dd className="tabular-nums text-ds-ink">{measurementLabel(t, adjustment.result.closure?.baseline, adjustment.result.closureUnits?.baseline ?? 'm', 6)}</dd></div>{adjustment.result.closure?.baseline !== undefined ? <div className="flex justify-between gap-2"><dt className="text-ds-faint">GNSS X / Y / Z</dt><dd className="tabular-nums text-ds-ink">{[adjustment.result.closure.baselineX, adjustment.result.closure.baselineY, adjustment.result.closure.baselineZ].map((value) => numberLabel(value, 6)).join(' / ')} m</dd></div> : null}{Object.entries(adjustment.result.parameters ?? {}).map(([key, value]) => <div key={key} className="flex justify-between gap-2"><dt className="text-ds-faint">{key.startsWith('orientation:') ? t('surveyStationOrientation', { station: key.slice(12) }) : surveyTransformParameterLabel(key, appI18n.language)}</dt><dd className="tabular-nums text-ds-ink">{measurementLabel(t, value, adjustment.result.parameterUnits?.[key], 8)}</dd></div>)}</dl><div className="mt-3 border-t border-ds-border-muted pt-3"><p className="text-[11px] text-ds-muted">{t('surveyResultRecorded')}</p><p className="mt-1 text-[11px] text-ds-muted">{surveyStatusLabel(adjustment.result.validation, t)}</p></div></div></div>
              {network && ['leveling', 'height-control'].includes(network.networkType) ? <SurveyStatisticalDiagnostics
                binding={statisticalBinding} observations={network.observations} networkRevision={network.revision} contextRevision={`${project.revision}:${network.revision}:${adjustment.run.revision}`}
                runtimeReady={runtimeReady} eligible={adjustmentIsAdmissible && sourceIsReady && !busy} workspace={project.workspace}
                renderSourceRecord={(recordId, dismiss) => <ResidualSourceAnchorPanel resolution={resolveResidualSourceAnchor(t, network.sourceFile, recordId)} onDismiss={dismiss} />}
              /> : null}
              {adjustment.result.qualityFindings.length ? <div className="mt-4 space-y-2">{adjustment.result.qualityFindings.map((finding, index) => <div key={`${surveyDiagnosticText(finding, appI18n.language)}-${index}`} className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{surveyDiagnosticText(finding, appI18n.language)}</div>)}</div> : null}
            </> : <div className="mt-4 rounded-lg border border-dashed border-ds-border-muted px-4 py-12 text-center text-[12px] text-ds-muted">{t('surveyResultsEmpty')}</div>}
          </div> : null}

          {section === 'deformation' ? <div className="p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><h4 className="text-[13px] font-semibold">{t('surveyDeformationTitle')}</h4></div><button type="button" onClick={() => void refreshAdjustments()} disabled={!runtimeReady || busy} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"><Activity className="h-3.5 w-3.5" />{t('surveyRefreshEpochs')}</button></div>
            <SurveyPeriodComparison key={deformationScope} projectId={project.id} runtimeReady={runtimeReady} adjustments={completedAdjustments} onExport={onExportComparison ? async comparison => { await onExportComparison(comparison); setAdvancedOpen(false) } : undefined} />
            {completedAdjustments.length < 2 ? <div className="mt-4 rounded-lg border border-dashed border-ds-border-muted px-4 py-10 text-center text-[12px] text-ds-muted">{t('surveyEpochsRequired', { count: completedAdjustments.length })}</div> : <><div className="mt-4 grid gap-3 rounded-lg border border-ds-border-muted bg-ds-main p-3 lg:grid-cols-2"><label className="text-[11.5px] font-medium text-ds-muted">{t('surveyReferenceEpoch')}<select aria-label={t('surveyReferenceEpochAria')} disabled={deformationControlsDisabled} value={referenceAdjustmentId} onChange={(event) => setReferenceAdjustmentId(event.target.value)} className="mt-1 h-8 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent">{completedAdjustments.map((item) => <option key={item.run.id} value={item.run.id}>{item.observationEpoch} · {item.coordinateSystem || t('surveyUndeclared')}/{item.verticalDatum || t('surveyUndeclared')}</option>)}</select></label><label className="text-[11.5px] font-medium text-ds-muted">{t('surveyCurrentEpoch')}<select aria-label={t('surveyCurrentEpochAria')} disabled={deformationControlsDisabled} value={currentAdjustmentId} onChange={(event) => setCurrentAdjustmentId(event.target.value)} className="mt-1 h-8 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px] text-ds-ink outline-none focus:border-accent">{completedAdjustments.map((item) => <option key={item.run.id} value={item.run.id}>{item.observationEpoch} · {item.coordinateSystem || t('surveyUndeclared')}/{item.verticalDatum || t('surveyUndeclared')}</option>)}</select></label><SurveyDeformationPairsForm pairs={deformationPairs} disabled={deformationControlsDisabled} onChange={pairs => { if (!deformationControlsDisabled && deformationScopeRef.current === deformationScope) setDeformationPairDraft({ scope: deformationScope, pairs }) }} onAdd={() => {
                if (deformationControlsDisabled || deformationPairs.length >= MAX_DEFORMATION_PAIRS || deformationScopeRef.current !== deformationScope) return
                const serial = nextDeformationPairId.current++
                setDeformationPairDraft({ scope: deformationScope, pairs: [...deformationPairs, { rowKey: String(serial), id: t('surveyPairName', { number: serial }), firstPointId: '', secondPointId: '', kind: 'convergence', distanceMode: 'horizontal', baseline: '' }] })
              }} /><div className="flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-muted pt-3 lg:col-span-2"><p className="text-[11px] text-ds-faint">{t('surveyStabilityThreshold')}</p><button type="button" onClick={() => void compareDeformation()} disabled={deformationControlsDisabled || !referenceAdjustmentId || !currentAdjustmentId || referenceAdjustmentId === currentAdjustmentId || !parsedDeformationPairs} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"><Play className="h-3.5 w-3.5" />{t('surveyCompareEpochs')}</button></div></div>
              {deformation ? <div className="mt-4"><div className="grid grid-cols-2 gap-2 lg:grid-cols-4"><Stat label={t('surveyDuration')} value={`${numberLabel(deformation.durationDays, 3)} d`} detail={`${deformation.referenceEpoch} → ${deformation.currentEpoch}`} /><Stat label={t('surveyCommonPoints')} value={`${deformation.points.length}`} detail={t('surveyCommonPointsDetail')} /><Stat label={t('surveyPairResults')} value={`${deformation.pairs.length}`} detail={t('surveyTiltConvergence')} /><Stat label={t('surveySignificantDisplacement')} value={`${deformation.points.filter((point) => point.significant).length}`} detail={t('surveyCombinedError')} tone={deformation.points.some((point) => point.significant) ? 'warn' : 'good'} /></div><div className="mt-4 overflow-x-auto rounded-lg border border-ds-border-muted"><table className="min-w-full text-left text-[12px]"><thead className="bg-ds-subtle text-[11.5px] text-ds-muted"><tr><th className="px-3 py-2 font-semibold">{t('surveyPoint')}</th><th className="px-3 py-2 font-semibold">dX / dY / dH（m）</th><th className="px-3 py-2 font-semibold">{t('surveySettlement')}</th><th className="px-3 py-2 font-semibold">{t('surveyDisplacement')}</th><th className="px-3 py-2 font-semibold">{t('surveyRate')}</th><th className="px-3 py-2 font-semibold">{t('surveyTrend')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted">{deformation.points.map((point, index) => <tr key={point.pointId} className="hover:bg-ds-hover"><td className="px-3 py-2.5 font-medium text-ds-ink">{point.pointId}<EngineeringEvidenceQuestion label={point.pointId} reference={{ kind: 'deformation', comparisonId: deformation.id, referenceAdjustmentId: deformation.referenceAdjustmentId, currentAdjustmentId: deformation.currentAdjustmentId, inputHash: deformation.inputHash, algorithmVersion: deformation.algorithmVersion, selector: { path: ['points', index], identity: { pointId: point.pointId } } }} /></td><td className="px-3 py-2.5 tabular-nums text-ds-ink">{[point.dX, point.dY, point.dH].map((value) => numberLabel(value, 7)).join(' / ')}</td><td className="px-3 py-2.5 tabular-nums text-ds-ink">{numberLabel(point.settlement, 7)}</td><td className="px-3 py-2.5 tabular-nums text-ds-ink">{numberLabel(point.horizontalDisplacement, 7)} / {numberLabel(point.spatialDisplacement, 7)}</td><td className="px-3 py-2.5 tabular-nums text-ds-ink">{numberLabel(point.rates.spatialPerDay, 8)}</td><td className={`px-3 py-2.5 ${point.significant ? 'font-semibold text-amber-700 dark:text-amber-300' : 'text-ds-muted'}`}>{surveyDeformationTrendLabel(point.trend, appI18n.language)}{point.significant ? ' · >3σ' : ''}</td></tr>)}</tbody></table></div>{deformation.pairs.length ? <div className="mt-4 overflow-x-auto rounded-lg border border-ds-border-muted"><table className="min-w-full text-left text-[12px]"><thead className="bg-ds-subtle text-[11.5px] text-ds-muted"><tr><th className="px-3 py-2 font-semibold">{t('surveyGeometry')}</th><th className="px-3 py-2 font-semibold">{t('surveyPointPair')}</th><th className="px-3 py-2 font-semibold">{t('surveyDifferentialSettlement')}</th><th className="px-3 py-2 font-semibold">{t('surveyTilt')}</th><th className="px-3 py-2 font-semibold">{t('surveyConvergenceRate')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted">{deformation.pairs.map((pair, index) => <tr key={pair.id}><td className="px-3 py-2.5 font-medium text-ds-ink">{pair.id} · {t(pair.kind === 'tilt' ? 'surveyTiltKind' : 'surveyConvergenceKind')}<EngineeringEvidenceQuestion label={pair.id} reference={{ kind: 'deformation', comparisonId: deformation.id, referenceAdjustmentId: deformation.referenceAdjustmentId, currentAdjustmentId: deformation.currentAdjustmentId, inputHash: deformation.inputHash, algorithmVersion: deformation.algorithmVersion, selector: { path: ['pairs', index], identity: { id: pair.id } } }} /></td><td className="px-3 py-2.5 text-ds-muted">{pair.firstPointId} ↔ {pair.secondPointId}</td><td className="px-3 py-2.5 tabular-nums text-ds-ink">{numberLabel(pair.differentialSettlement ?? pair.convergence, 7)}</td><td className="px-3 py-2.5 tabular-nums text-ds-ink">{numberLabel(pair.tilt, 9)}</td><td className="px-3 py-2.5 tabular-nums text-ds-ink">{numberLabel(pair.convergenceRatePerDay, 8)}</td></tr>)}</tbody></table></div> : null}</div> : null}</>}
          </div> : null}
        </div>

        <aside className="survey-workbench-aside border-t border-ds-border-muted bg-ds-main p-3 lg:col-span-2 2xl:col-span-1 2xl:border-l 2xl:border-t-0"><p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-ds-faint">{t('surveyQualityGate')}</p><div className="mt-3 space-y-2">{advancedFindings.length ? advancedFindings.map((finding, index) => <div key={`${surveySourceDiagnosticText(finding, appI18n.language, network?.sourceFile?.disposition, sourceEligibility?.eligible)}-${index}`} className={`flex gap-2 rounded-lg border px-2.5 py-2 text-[11px] leading-4 ${finding.severity === 'blocking' ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200' : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'}`}><ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span className="min-w-0 flex-1">{surveySourceDiagnosticText(finding, appI18n.language, network?.sourceFile?.disposition, sourceEligibility?.eligible)}{finding.severity === 'blocking' ? <button type="button" onClick={() => fixBlockingFinding(finding)} className="mt-1.5 inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-accent/30 bg-ds-card px-2.5 text-[11.5px] font-medium text-accent hover:bg-accent/5">{blockingActionLabel(finding)}</button> : null}</span>{finding.row ? <span className="ml-auto shrink-0 font-mono text-[11px]">{t('surveyRecord')}{finding.row}</span> : null}</div>) : <div className="rounded-lg border border-dashed border-ds-border-muted px-2.5 py-3 text-[11px] leading-4 text-ds-muted">{t('surveyQualityEmpty')}</div>}</div><div className="mt-4 border-t border-ds-border-muted pt-3"><p className="text-[11.5px] font-semibold text-ds-ink">{t('surveyCurrentInput')}</p><dl className="mt-2 space-y-2 text-[11px]"><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveySource')}</dt><dd className="max-w-[145px] truncate text-right text-ds-ink">{network?.sourceFile?.name ?? t('surveyStructuredLegacy')}</dd></div><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveyFormat')}</dt><dd className="max-w-[145px] truncate text-right text-ds-ink">{network?.sourceFile ? surveySourceFormatLabel(t, network.sourceFile.detection.format, appI18n.language) : t('surveyStructuredLegacy')}</dd></div><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveyReadiness')}</dt><dd className={`max-w-[145px] text-right ${network?.sourceFile && !sourceIsReady ? 'font-semibold text-amber-700 dark:text-amber-300' : 'text-ds-ink'}`}>{network?.sourceFile ? dispositionLabel(t, network.sourceFile.disposition) : network ? t('surveyLegacyPath') : '—'}</dd></div><div className="flex justify-between gap-2"><dt className="text-ds-faint">{t('surveyBlockers')}</dt><dd className={blockers ? 'font-semibold text-red-700 dark:text-red-300' : 'text-green-700 dark:text-green-300'}>{blockers}</dd></div></dl></div><div className="mt-4 border-t border-ds-border-muted pt-3"><p className="flex items-center gap-1.5 text-[11.5px] font-semibold text-ds-ink"><FileCode2 className="h-3.5 w-3.5 text-accent" />{t('surveyTraceability')}</p></div></aside>
      </div>
    </div>

  return <EngineeringEvidenceQuestions scope={project.workspace && onOpenAi ? { workspace: project.workspace, projectId: project.id, projectRevision: project.revision, ready: runtimeReady && loadedScope.current === JSON.stringify([project.workspace, project.id]), focus: onOpenAi } : null}><section ref={panelElement} className="survey-adjustment-panel p-4 sm:p-5" aria-label={t('surveyWorkbenchTitle')}>
    {navigationUnavailable ? <p role="status" className="mb-3 border-l-2 border-amber-500 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-200">{t('engineeringEvidenceUnavailable')}</p> : null}
    {locatedEvidence ? <div tabIndex={-1} data-evidence-key="survey-selection" className="mb-3 border-l-2 border-accent px-3 py-2 text-[11px] focus:outline focus:outline-2 focus:outline-accent"><p>{t('engineeringEvidenceLocated')}</p><p className="mt-1 text-ds-muted">{t('surveyEvidenceLocatedProfessional')}</p>
      {locatedEvidence.diagnosticIndex !== undefined && network?.sourceFile?.diagnostics[locatedEvidence.diagnosticIndex] ? <p tabIndex={-1} data-evidence-key="diagnostic" className="mt-2 focus:outline focus:outline-2 focus:outline-accent">{surveyDiagnosticText(network.sourceFile.diagnostics[locatedEvidence.diagnosticIndex]!, appI18n.language)}</p> : null}
      {locatedEvidence.sourceRecordId ? <div tabIndex={-1} data-evidence-key="source-record" className="mt-2 focus:outline focus:outline-2 focus:outline-accent"><ResidualSourceAnchorPanel resolution={resolveResidualSourceAnchor(t, network?.sourceFile, locatedEvidence.sourceRecordId)} onDismiss={() => setLocatedEvidence(null)} /></div> : null}
    </div> : null}
    {mappingBatch && mappingFile ? <CosaIn1MappingForm key={`${project.id}-${mappingBatch.id}`} fileName={mappingFile.name} disabled={!runtimeReady || busy} onCancel={() => { setMappingBatch(null); setFileInputKey((value) => value + 1) }} onConfirm={(mapping) => {
        const mappings = new Map(mappingBatch.mappings).set(mappingFile, mapping)
        void importFiles(mappingBatch.files, mappings, mappingBatch.tabularMappings)
      }} /> : null}
    {mappingBatch?.tabularFile && mappingBatch.probe ? <SurveyTabularMappingForm key={`${project.id}-${mappingBatch.id}`} fileName={mappingBatch.tabularFile.name} probe={mappingBatch.probe} disabled={!runtimeReady || busy} onCancel={() => { setMappingBatch(null); setFileInputKey(value => value + 1) }} onConfirm={(mapping) => {
      const tabularMappings = new Map(mappingBatch.tabularMappings).set(mappingBatch.tabularFile!, mapping)
      void importFiles(mappingBatch.files, mappingBatch.mappings, tabularMappings)
    }} onDelimiterChange={delimiter => {
      const batch = mappingBatch
      const scope = projectScopeRef.current
      setBusy(true)
      void probeTable(batch.tabularFile!, delimiter).then(probe => { if (scope === projectScopeRef.current) setMappingBatch({ ...batch, id: crypto.randomUUID(), probe, probeError: undefined }) }).catch(error => { if (scope === projectScopeRef.current) setMappingBatch({ ...batch, probe: undefined, probeError: surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language) }) }).finally(() => setBusy(false))
    }} /> : null}
    {mappingBatch?.tabularFile && !mappingBatch.probe ? <section className="mb-4 rounded-xl border border-ds-border bg-ds-main p-4" aria-label={t('surveyTabularProbeFailed')}><h4 className="text-[13px] font-semibold">{t('surveyTabularProbeFailed')}</h4><p className="mt-1 break-all text-[12px] text-ds-muted">{mappingBatch.tabularFile.name}</p><p role="alert" className="mt-2 text-[12px] text-amber-700 dark:text-amber-300">{t('surveyTabularChooseDelimiter')}</p><div className="mt-3 flex flex-wrap gap-2">{([',', ';', '\t'] as const).map(delimiter => <button key={delimiter} type="button" disabled={!runtimeReady || busy} onClick={() => {
      const batch = mappingBatch; const scope = projectScopeRef.current; setBusy(true)
      void probeTable(batch.tabularFile!, delimiter).then(probe => { if (scope === projectScopeRef.current) setMappingBatch({ ...batch, id: crypto.randomUUID(), probe, probeError: undefined }) }).catch(error => { if (scope === projectScopeRef.current) setMappingBatch({ ...batch, probeError: surveyRuntimeErrorText(error instanceof Error ? error.message : String(error), appI18n.language) }) }).finally(() => setBusy(false))
    }} className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] text-ds-ink transition hover:bg-ds-hover disabled:opacity-50">{t(delimiter === ',' ? 'surveyMappingComma' : delimiter === ';' ? 'surveyTabularSemicolon' : 'surveyTabularTab')}</button>)}<button type="button" disabled={busy} onClick={() => setMappingBatch(null)} className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg px-3 text-[12px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink">{t('surveyMappingCancel')}</button></div><details className="mt-3 text-[11px] text-ds-muted"><summary className="cursor-pointer py-1.5">{t('surveyTabularProbeDetails')}</summary><p className="break-words">{mappingBatch.probeError}</p></details></section> : null}
    {pendingFiles.length ? <div className="mb-3 border-b border-ds-border-muted pb-3" aria-label={t('surveyPendingFiles')}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-[12px] font-semibold">{t('surveyPendingFiles')}</h3><button type="button" disabled={!runtimeReady || busy} onClick={() => void importFiles(pendingFiles)} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"><FileUp className="h-3.5 w-3.5" />{t('surveyImportPending', { type: surveyNetworkTypeLabel(networkType, t) })}</button></div>
      {pendingFiles.map((file, index) => <div key={`${file.name}-${index}`} className="flex items-center gap-2 text-[12px]"><span className="min-w-0 flex-1 break-all">{file.name}</span><button type="button" disabled={busy} onClick={() => onRemovePendingFile?.(file)} title={t('surveyRemovePending')} aria-label={`${t('surveyRemovePending')} ${file.name}`} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-ds-hover"><X className="h-3.5 w-3.5" /></button></div>)}
    </div> : null}
    {compact ? <EngineeringDrawer open={advancedOpen} title={t('surveyOpenAdvanced')} onClose={() => setAdvancedOpen(false)} wide>{advancedOpen ? advancedContent : null}</EngineeringDrawer> : advancedContent}
    {compact && contentSection !== 'result' ? <div className="survey-workbench-surface overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card">
      <div className="border-b border-ds-border-muted bg-ds-card px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2"><Compass className="h-4 w-4 text-accent" /><h3 className="text-[15px] font-semibold text-ds-ink">{t('surveySimpleTitle')}</h3></div>
            <p className="mt-1 max-w-2xl text-[12px] leading-5 text-ds-muted">{t('surveySimpleDescription')}</p>
          </div>
          <button type="button" onClick={() => { recordEngineeringUsage('advancedOpens'); setAdvancedOpen(true) }} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"><SlidersHorizontal className="h-3.5 w-3.5" />{t('surveyOpenAdvanced')}</button>
        </div>
      </div>
      {!network && !advancedOpen ? (
        <div
          data-testid="survey-empty-step-guide"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted bg-accent/[0.04] px-4 py-3"
        >
          <div className="min-w-0">
            <p className="text-[12.5px] font-semibold text-ds-ink">
              {appI18n.language.startsWith('en')
                ? 'Step 1: Import survey source file (.in2 / .gsi / .jxl / .sdr / .rw5 / .xlsx)'
                : '第一步：上传控制网观测源文件（支持科傻 .in2、徕卡 .gsi、天宝 .jxl、索佳 .sdr、手簿 .xlsx）'}
            </p>
            <p className="mt-0.5 text-[11.5px] text-ds-muted">
              {appI18n.language.startsWith('en')
                ? 'You may upload first to auto-parse point IDs, then pick known control points and datum without re-selecting the file.'
                : '可先上传文件自动识别全部点号，随后在下方一键点选起算已知点与基准声明（原文件留存免重传）。'}
            </p>
          </div>
          {onChooseFiles ? (
            <button
              type="button"
              disabled={!runtimeReady || busy}
              onClick={onChooseFiles}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"
            >
              <FileUp className="h-3.5 w-3.5" />
              {appI18n.language.startsWith('en') ? 'Select Observation File' : '选择观测文件导入'}
            </button>
          ) : null}
        </div>
      ) : null}
      {!advancedOpen ? <fieldset disabled={busy || !runtimeReady} className="grid gap-3 border-b border-ds-border-muted px-4 py-3 sm:grid-cols-[minmax(160px,220px)_minmax(0,1fr)]">
        <label className="text-[12px] font-medium text-ds-ink">{t('surveyNetworkType')}<select aria-label={t('surveyNetworkType')} value={networkType} onChange={event => setNetworkType(event.target.value)} className="mt-1 h-9 w-full rounded-lg border border-ds-border bg-ds-card px-2.5 text-[12px]">
          <option value="leveling">{t('surveyLeveling')}</option><option value="traverse">{t('surveyTraverse')}</option><option value="plane-control">{t('surveyPlaneControl')}</option><option value="triangulation">{t('surveyTriangulation')}</option><option value="cpiii-free-station">{t('surveyCpiiiStation')}</option><option value="cpiii-resection">{t('surveyCpiiiResection')}</option><option value="gnss">{t('surveyGnssBaseline')}</option><option value="coordinate-transform">{t('surveyCoordinateTransform')}</option>
        </select></label>
        <div>
          <label className="block text-[12px] font-medium text-ds-ink">{t('surveyKnownPointsInput')}<textarea ref={compactKnownPointsInputRef} aria-label={t('surveyKnownPointsInput')} value={knownPointsText} onChange={event => setKnownPointsText(event.target.value)} spellCheck={false} placeholder="BM-01,100.000" rows={2} className="mt-1 min-h-16 w-full rounded-lg border border-ds-border bg-ds-card p-2 font-mono text-[12px]" /><span className="mt-1 block text-[11px] font-normal text-ds-muted">{t('surveyKnownPointsHint')}</span></label>
          {knownPointPickerPills}
        </div>
      </fieldset> : null}
      {!advancedOpen ? <div className="border-b border-ds-border-muted px-4 py-3">{referenceDeclarationInputs}</div> : null}
      <div className="grid gap-px border-b border-ds-border-muted bg-ds-border-muted sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-ds-card px-4 py-3"><p className="text-[11px] text-ds-faint">{t('surveySourceRecognized')}</p><p className="mt-1 truncate text-[13px] font-medium text-ds-ink">{network?.sourceFile?.name ?? t('surveyNotImported')}</p><p className="mt-0.5 text-[11px] text-ds-muted">{network?.sourceFile ? surveySourceFormatLabel(t, network.sourceFile.detection.format, appI18n.language) : '—'}</p></div>
        <div className="bg-ds-card px-4 py-3"><p className="text-[11px] text-ds-faint">{t('surveyCounts')}</p><p className="mt-1 text-[13px] font-medium text-ds-ink">{network ? `${points.length} ${t('surveyPoints')} · ${network.observations.length} ${t('surveyObservations')}` : '—'}</p><p className="mt-0.5 text-[11px] text-ds-muted">{network?.sourceFile?.summary?.stationCount ?? '—'} {t('surveyStations')}</p></div>
        <div className="bg-ds-card px-4 py-3"><p className="text-[11px] text-ds-faint">{t('surveyBaseAndUnit')}</p><p className="mt-1 truncate text-[13px] font-medium text-ds-ink">{network?.networkType === 'leveling' ? surveyDatumLabel(network.verticalDatum ?? network.heightDatum, t) : `${surveyDatumLabel(network?.coordinateSystem, t)} · ${surveyDatumLabel(network?.verticalDatum ?? network?.heightDatum, t)}`}</p><p className="mt-0.5 text-[11px] text-ds-muted">{network ? canonicalUnitLabel(t, network.sourceFile?.linearUnitCanonical ?? network.unit) : '—'}{network && network.networkType !== 'leveling' ? ` · ${canonicalUnitLabel(t, network.sourceFile?.angularUnitCanonical)}` : ''}</p></div>
        <div className="bg-ds-card px-4 py-3"><p className="text-[11px] text-ds-faint">{t('surveyCalculability')}</p><p className={`mt-1 text-[13px] font-medium ${blockers ? 'text-red-700 dark:text-red-300' : network?.qualityStatus === 'validated' && sourceIsReady ? 'text-green-700 dark:text-green-300' : 'text-ds-ink'}`}>{!network ? t('surveyNotImported') : blockers || !sourceIsReady ? t('surveyProfessionalNeedsReview') : network.qualityStatus === 'validated' ? t('surveyProfessionalCalculable') : t('surveyProfessionalNotEvaluated')}</p><p role="status" aria-live="polite" className="mt-0.5 break-words text-[11px] leading-4 text-ds-muted">{sourceGateReason}</p></div>
      </div>
      <section className="border-b border-ds-border-muted px-4 py-3" aria-label={t('surveyProfessionalChecksSummary')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-[12px] font-semibold text-ds-ink">{t('surveyProfessionalChecksSummary')}</h4>
            <p className="mt-0.5 text-[11px] text-ds-muted">{t('surveyProfessionalChecksSummaryHint')}</p>
          </div>
          <span className={`text-[11px] font-medium ${blockers ? 'text-red-700 dark:text-red-300' : network?.qualityStatus === 'validated' ? 'text-green-700 dark:text-green-300' : 'text-ds-muted'}`}>
            {blockers ? t('surveyStatBlocked', { count: blockers }) : network?.qualityStatus === 'validated' ? t('surveyValidated') : t('surveyProfessionalNotEvaluated')}
          </span>
        </div>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          {[
            { id: 'network', icon: GitBranch, label: t('surveySectionNetwork'), value: network ? `${selectedType} · ${network.knownPoints.length} ${t('surveyKnownPoints')}` : t('surveyNotImported') },
            { id: 'observations', icon: Grid3X3, label: t('surveySectionObservations'), value: network ? `${network.observations.length} ${t('surveyObservations')}` : '—' },
            { id: 'points', icon: CircleDot, label: t('surveySectionPoints'), value: network ? `${points.length} ${t('surveyPoints')}` : '—' }
          ].map(({ id, icon: Icon, label, value }) => <button key={id} type="button" data-testid={`survey-professional-check-${id}`} onClick={() => { setSection(id as SurveySection); setAdvancedOpen(true) }} className="flex min-h-10 items-center gap-2 rounded-lg border border-ds-border-muted bg-ds-main px-2.5 py-2 text-left text-[11.5px] transition hover:border-accent/50 hover:bg-accent/5">
            <Icon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            <span className="min-w-0 flex-1"><span className="block font-medium text-ds-ink">{label}</span><span className="mt-0.5 block truncate text-[11px] text-ds-muted">{value}</span></span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ds-faint" aria-hidden="true" />
          </button>)}
        </div>
      </section>
      {compactFindings.length ? <div className="border-b border-ds-border-muted px-4 py-3" aria-label={t('surveyNeedsAttention')}><p className="text-[12px] font-semibold text-ds-ink">{t('surveyNeedsAttention')}</p><ul className="mt-2 space-y-2 text-[12px] leading-5 text-ds-muted">{compactFindings.map((finding, index) => <li key={`${finding.code}-${index}`} className={finding.severity === 'blocking' ? 'text-red-700 dark:text-red-300' : 'text-amber-700 dark:text-amber-300'}><span className="font-medium">{surveySourceDiagnosticText(finding, appI18n.language, network?.sourceFile?.disposition, sourceEligibility?.eligible)}</span>{surveyDiagnosticText(finding, appI18n.language, 'action').trim() ? <span className="block text-ds-muted">{t('surveyNextStep')}{surveyDiagnosticText(finding, appI18n.language, 'action')}</span> : null}{finding.severity === 'blocking' ? <button type="button" onClick={() => fixBlockingFinding(finding)} className="mt-1 inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-accent/30 px-3 text-[12px] font-medium text-accent transition hover:bg-accent/5">{blockingActionLabel(finding)}</button> : null}</li>)}</ul></div> : null}
      <div className="flex flex-wrap items-center gap-2 px-4 py-3.5">
        {!onChooseFiles ? <><button type="button" aria-label={t('surveyChooseFilesAria')} disabled={!runtimeReady || busy} onClick={() => fileInputRef.current?.click()} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-ink transition hover:bg-ds-hover disabled:opacity-50"><FileUp className="h-3.5 w-3.5" />{t('surveyChooseFiles')}</button>
        <input ref={fileInputRef} key={fileInputKey} type="file" multiple accept={SURVEY_FILE_ACCEPT} aria-label={t('surveyChooseFilesAria')} hidden aria-hidden="true" tabIndex={-1} disabled={!runtimeReady || busy} onChange={(event) => { const files = Array.from(event.target.files ?? []); if (files.length) void importFiles(files) }} /></> : null}
        <button type="button" onClick={() => void validate()} disabled={!runtimeReady || busy || !network || !sourceIsReady} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-accent/40 bg-accent/5 px-3 text-[12px] font-semibold text-accent transition hover:bg-accent/10 disabled:opacity-50"><CheckCircle2 className="h-3.5 w-3.5" />{t('surveyCheckFiles')}</button>
        <button type="button" onClick={() => void adjust()} disabled={!runtimeReady || busy || !network || !calculationReady} className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-[12px] font-semibold text-white transition hover:brightness-105 disabled:opacity-50"><Play className="h-3.5 w-3.5" />{t('surveyStartCalculation')}</button>
      </div>
      <SurveyProfessionalInputs network={network} onAsk={project.workspace && onOpenAi ? (label, evidence) => askAboutEvidence(t('surveyExplainEvidence', { label }), evidence) : undefined} />
    </div> : null}
    {compact && contentSection === 'result' ? <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-muted py-3">
      <h3 className="text-[15px] font-semibold text-ds-ink">{t('engineeringViewResults')}</h3>
      <button type="button" onClick={() => { recordEngineeringUsage('advancedOpens'); setAdvancedOpen(true) }} className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-3 text-[12px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink">{t('surveyOpenAdvanced')}</button>
    </div> : null}
    {compact && contentSection === 'result' && !adjustment ? <p role="status" className="py-8 text-sm text-ds-muted">{t('surveyResultsEmpty')} {t('engineeringUploadFirst')}</p> : null}
    {compact && contentSection === 'result' ? <ProfessionalSurveyReview projectId={project.id} projectRevision={project.revision} network={network} adjustment={adjustment} runtimeReady={runtimeReady} onAsk={project.workspace && onOpenAi ? (label, evidence) => askAboutEvidence(t('surveyExplainEvidence', { label }), evidence) : undefined} onViewDelivery={onViewDelivery} /> : null}
    {!compact && section === 'result' ? <SurveyResultSummary adjustment={adjustment} onAskPoint={project.workspace && onOpenAi ? (pointId) => askAboutEvidence(t('surveyExplainEvidence', { label: pointId }), { section: 'result', pointId, metric: 'point-precision' }) : undefined} /> : null}
    {message ? <p role="status" className="mt-3 rounded-lg border border-ds-border-muted bg-ds-subtle px-3 py-2 text-[11.5px] text-ds-muted">{message}</p> : null}
    {busy ? <p className="mt-2 text-[11px] text-ds-faint">{t('surveyProcessing')}</p> : null}
  </section></EngineeringEvidenceQuestions>
}

function RawSourceIntegrityNote({ integrity }: { integrity: RawSourceIntegrity | undefined }): ReactElement | null {
  const { t } = useTranslation('common')
  if (!integrity) return null
  if (integrity.status === 'verified') {
    return <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] leading-4 text-blue-900 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-100" role="status">{t('surveyIntegrityVerified', { count: integrity.ledgerEntryCount })}</div>
  }
  if (integrity.status === 'legacy-unverified') {
    return <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-4 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100" role="status">{t('surveyIntegrityLegacy')}</div>
  }
  return <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] leading-4 text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-100" role="alert">{t('surveyIntegrityFailed', { reason: integrity.errors.map(error => surveyLegacyDiagnosticText(error, appI18n.language)).join('; ') || t('surveyIntegrityRecovery') })}</div>
}

function CosaFileGroupInspectionPanel({ inspection }: { inspection: CosaFileGroupInspection }): ReactElement {
  const { t } = useTranslation('common')
  return <section aria-label={t('surveyCosaPreflight')} className="mt-3 rounded-lg border border-ds-border-muted bg-ds-main px-3 py-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><p className="text-[12px] font-semibold text-ds-ink">{t('surveyCosaGroups')}</p><p className="mt-0.5 text-[11px] text-ds-muted">{t('surveyCosaHint')}</p></div>
      <span className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium ${inspection.diagnostics.length ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200' : 'border-green-200 bg-green-50 text-green-800 dark:border-green-500/30 dark:bg-green-500/10 dark:text-green-200'}`}>{inspection.diagnostics.length ? t('surveyStatBlocked', { count: inspection.diagnostics.length }) : t('surveyGroupsLinked', { count: inspection.groups.length })}</span>
    </div>
    <div className="mt-3 space-y-2">
      {inspection.groups.map((group, index) => <div key={group.id} className="rounded-lg border border-ds-border-muted bg-ds-card px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[11.5px] font-medium text-ds-ink">{t('surveyFileGroup', { index: index + 1 })}</p><span className={`text-[11px] font-medium ${group.state === 'blocked' ? 'text-red-700 dark:text-red-300' : 'text-green-700 dark:text-green-300'}`}>{group.state === 'blocked' ? t('engineeringStatusNeedsAttention') : t('surveyLinked')}</span></div>
        <div className="mt-2 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">{(['in1', 'in2', 'net', 'xyo', 'ou1', 'ou2'] as const).map((kind) => <div key={kind} className="flex min-w-0 items-center gap-2 text-[11px]"><span className="w-10 shrink-0 font-mono uppercase text-ds-faint">.{kind}</span><span className="truncate text-ds-muted" title={group.members[kind].map((item) => item.name).join(', ')}>{group.members[kind].length ? group.members[kind].map((item) => item.name).join(', ') : t('surveyNotSelected')}</span></div>)}</div>
        {group.diagnostics.length ? <div className="mt-2 space-y-1">{group.diagnostics.map((diagnostic, index) => <div key={`${diagnostic.code}-${diagnostic.memberKind}-${index}`} className="rounded-r-md border-l-2 border-red-500 bg-red-50 px-2.5 py-1.5 text-[11px] leading-4 text-red-800 dark:bg-red-500/10 dark:text-red-200">{surveySourceDiagnosticText(diagnostic, appI18n.language)}<span className="mt-0.5 block font-medium">{t('surveyNextStep')}{surveySourceDiagnosticText({ ...diagnostic, message: diagnostic.suggestedAction }, appI18n.language)}</span></div>)}</div> : null}
      </div>)}
    </div>
  </section>
}

function SurveySourcePreflight({ source, sourceEligible, showRecords, onToggleRecords, onAsk }: { source: SurveySourceFile; sourceEligible: boolean; showRecords: boolean; onToggleRecords: () => void; onAsk?: (index: number) => void }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const blocking = source.diagnostics.filter((item) => item.severity === 'blocking').length
  const warnings = source.diagnostics.filter((item) => item.severity === 'warning').length
  const anchors = source.rawRecordAnchors.slice(0, 50)
  const diagnosticText = (item: SurveySourceFile['diagnostics'][number]): string => item.code === 'converter_required'
    ? i18n.language.toLowerCase().startsWith('en')
      ? 'This file must be converted to a supported survey exchange format before adjustment.'
      : '该文件需转换为受支持的测量交换格式后，才能进行平差。'
    : surveySourceDiagnosticText(item, i18n.language, source.disposition, sourceEligible)
  const diagnosticAction = (item: SurveySourceFile['diagnostics'][number]): string => item.code === 'converter_required'
    ? dispositionRecovery(t, source.disposition)
    : item.suggestedAction
      ? surveySourceDiagnosticText({
        ...item,
        message: item.suggestedAction,
        // A localized diagnostic keeps separate message and recovery copy.
        // When the recovery is rendered as a standalone item, move the
        // localized action into the message slot as well; otherwise the
        // English presentation falls back to the original finding text.
        ...(item.localized?.en?.suggestedAction ? {
          localized: { ...item.localized, en: { ...item.localized.en, message: item.localized.en.suggestedAction } }
        } : {})
      }, i18n.language, source.disposition, sourceEligible)
      : ''
  return <section className="mt-3 overflow-hidden rounded-lg border border-ds-border-muted bg-ds-card" aria-label={t('surveyPreflight')}>
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ds-border-muted px-3 py-3">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><p className="truncate text-[12.5px] font-semibold text-ds-ink">{source.name}</p><span className={`shrink-0 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-semibold ${dispositionTone(source.disposition)}`}>{dispositionLabel(t, source.disposition)}</span></div><p className="mt-1 text-[11px] text-ds-muted">{i18n.language.startsWith('en') && source.detection.vendor === 'COSA(科傻)' ? 'COSA' : source.detection.vendor} · {surveySourceFormatLabel(t, source.detection.format, appI18n.language)}{source.detection.version ? ` ${t('surveyVersion', { version: source.detection.version })}` : ''} · {t('surveyConfidence', { value: Math.round(source.detection.confidence * 100) })}</p></div>
      <div className="text-right text-[11px] text-ds-faint"><p>{t('surveySourceSize', { count: source.recordCount, size: (source.size / 1024).toLocaleString(i18n.language, { maximumFractionDigits: 1 }) })}</p><p className="mt-1">{t('surveyOriginal')}{source.originalPreserved ? t('surveyPreserved') : t('surveyAbnormalStatus')}</p></div>
    </div>
    <SurveySourceProvenance source={source} sourceEligible={sourceEligible} />
    <div className="grid gap-0 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0 px-3 py-3">
        <dl className="grid gap-x-5 gap-y-2 text-[11.5px] sm:grid-cols-2"><div><dt className="text-ds-faint">{t('surveyExtensionConsistency')}</dt><dd className={`mt-0.5 ${source.detection.extensionConflict ? 'font-semibold text-red-700 dark:text-red-300' : 'text-ds-ink'}`}>{source.detection.extension ?? t('surveyNoExtension')} · {source.detection.extensionConflict ? t('surveyContentConflict') : t('surveyNoConflict')}</dd></div></dl>
        <div className="mt-3 border-t border-ds-border-muted pt-3"><div className="flex items-center justify-between gap-2"><p className="text-[11.5px] font-semibold text-ds-ink">{t('surveyDiagnostics')}</p><span className="text-[11px] text-ds-faint">{t('surveyDiagnosticCounts', { blocking, warnings })}</span></div><div className="mt-2 space-y-1.5">{source.diagnostics.length ? source.diagnostics.slice(0, 20).map((item, index) => <div key={`${item.code}-${item.sourceRecord ?? item.byteOffset ?? index}`} className={`flex items-start gap-2 rounded-r-md border-l-2 px-2.5 py-1.5 text-[11px] leading-4 ${item.severity === 'blocking' ? 'border-red-500 bg-red-50 text-red-800 dark:bg-red-500/10 dark:text-red-200' : item.severity === 'warning' ? 'border-amber-500 bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200' : 'border-ds-border bg-ds-subtle text-ds-muted'}`}><span><button type="button" disabled={!onAsk} aria-label={t('surveyAskEvidence', { label: t('surveyDiagnosticItem', { number: index + 1 }) })} onClick={() => onAsk?.(index)} className="mr-2 text-accent disabled:opacity-50">{t('surveyAskAgent')}</button>{diagnosticText(item)}{item.sourceRecord ? ` · ${t('surveyRecordNumber', { number: item.sourceRecord })}` : ''}{item.suggestedAction ? <span className="mt-0.5 block font-medium">{t('surveyNextStep')}{diagnosticAction(item)}</span> : null}</span></div>) : <p className="text-[11px] text-ds-muted">{t('surveyNoDiagnostics')}</p>}</div></div>
      </div>
      <aside className="border-t border-ds-border-muted bg-ds-main px-3 py-3 lg:border-l lg:border-t-0"><div className="flex items-center justify-between gap-2"><p className="text-[11.5px] font-semibold text-ds-ink">{t('surveyRawAnchors')}</p><button type="button" onClick={onToggleRecords} disabled={!anchors.length} aria-expanded={showRecords} className="h-7 shrink-0 whitespace-nowrap rounded-lg border border-ds-border bg-ds-card px-2.5 text-[11.5px] text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink disabled:opacity-50">{showRecords ? t('engineeringCollapse') : t('surveyViewRecords', { count: source.rawRecordAnchors.length })}</button></div><p className="mt-1 text-[11px] leading-4 text-ds-faint">{t('surveyAnchorsHint')}</p>{showRecords ? <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-ds-border-muted bg-ds-card"><table className="min-w-full text-left text-[11.5px]"><thead className="sticky top-0 bg-ds-subtle text-[11px] text-ds-faint"><tr><th className="px-2 py-1.5">{t('surveyRecord')}</th><th className="px-2 py-1.5">{t('surveyLocation')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted">{anchors.map((item) => <tr key={item.id}><td className="px-2 py-1.5 text-ds-ink">{item.sourceRecord}</td><td className="px-2 py-1.5 text-ds-muted">{item.containerMember ? `${t('surveyOoxmlRow')} ${item.containerMember.row}` : item.line !== undefined ? t('surveyLineNumber', { number: item.line }) : '—'}</td></tr>)}</tbody></table></div> : null}{source.rawRecordAnchors.length > anchors.length ? <p className="mt-2 text-[11px] text-ds-faint">{t('surveyAnchorLimit', { count: anchors.length })}</p> : null}</aside>
    </div>
  </section>
}

function ResidualSourceAnchorPanel({ resolution, onDismiss }: { resolution: ResidualSourceAnchorResolution; onDismiss: () => void }): ReactElement {
  const { t } = useTranslation('common')
  if (resolution.status === 'unavailable') {
    return <section aria-label={t('surveyResidualLocation')} role="status" className="border-t border-amber-200 bg-amber-50 px-3 py-3 text-[11px] leading-4 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100"><div className="flex items-start justify-between gap-3"><div><p className="font-semibold">{t('surveyRecordUnavailable')}</p><p className="mt-1">{t('surveyRecordUnavailableHint')}</p><p className="mt-1">{surveyLegacyDiagnosticText(resolution.reason, appI18n.language)}</p></div><button type="button" onClick={onDismiss} className="shrink-0 rounded-lg border border-amber-300 px-2.5 py-1 text-[11.5px] font-medium hover:bg-amber-100 dark:border-amber-500/40 dark:hover:bg-amber-500/20">{t('surveyClose')}</button></div></section>
  }

  const { anchor } = resolution
  const member = anchor.containerMember
  return <section aria-label={t('surveyResidualLocation')} className="border-t border-blue-200 bg-blue-50 px-3 py-3 text-[11px] leading-4 text-blue-950 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-50">
    <div className="flex items-start justify-between gap-3">
      <div><p className="font-semibold">{t('surveyRecordLocation')}</p><p className="mt-1 text-blue-800 dark:text-blue-100">{t('surveyAnchorsHint')}</p></div>
      <button type="button" onClick={onDismiss} className="shrink-0 rounded-lg border border-blue-300 px-2.5 py-1 text-[11.5px] font-medium text-blue-900 hover:bg-blue-100 dark:border-blue-500/40 dark:text-blue-100 dark:hover:bg-blue-500/20">{t('surveyClose')}</button>
    </div>
    <dl className="mt-3 grid gap-x-4 gap-y-2 sm:grid-cols-2">
      <div><dt className="text-blue-700 dark:text-blue-200">{t('surveyRecord')}</dt><dd className="mt-0.5 text-ds-ink dark:text-white">{anchor.sourceRecord ?? t('surveyUndeclared')}</dd></div>
      <div><dt className="text-blue-700 dark:text-blue-200">{t('surveyLocation')}</dt><dd className="mt-0.5 text-ds-ink dark:text-white">{member ? `${t('surveyOoxmlRow')} ${member.row}` : anchor.line !== undefined ? t('surveyLineNumber', { number: anchor.line }) : t('surveyUndeclared')}</dd></div>
    </dl>
    <details className="mt-3 border-t border-blue-200/70 pt-2">
      <summary className="cursor-pointer text-blue-700 dark:text-blue-200">{t('surveyRawExcerpt')}</summary>
      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-blue-200 bg-ds-card p-2 font-mono text-[11px] leading-4 text-ds-ink dark:border-blue-500/30 dark:bg-ds-main dark:text-white">{anchor.rawSnippet || t('surveyExcerptMissing')}</pre>
    </details>
  </section>
}

function SurveySourceProvenance({ source, sourceEligible }: { source: SurveySourceFile; sourceEligible: boolean }): ReactElement {
  const { t, i18n } = useTranslation('common')
  const sourceFormat = source.formatId ?? source.detection.format
  const sourceVendor = source.vendor ?? source.detection.vendor ?? t('surveyLegacyMissing')
  const formatVersion = source.formatVersion === null ? t('surveyUndeclared') : source.formatVersion ?? source.detection.version ?? t('surveyLegacyMissing')
  const declaredExtension = source.extensionClaimed ?? source.detection.extension ?? t('surveyUndeclared')
  const detectionMethod = source.detectionMethod ?? source.detection.method
  const detectionConfidence = source.detectionConfidence ?? source.detection.confidence
  const extensionConflict = source.extensionContentConflict ?? source.detection.extensionConflict
  const summaryCount = (value: number | undefined): string => value === undefined ? t('surveyLegacyMissing') : value.toLocaleString(i18n.language.startsWith('en') ? 'en-US' : 'zh-CN')
  return <div className="border-b border-ds-border-muted bg-ds-main px-3 py-3" aria-label={t('surveyProvenance')}>
    <dl className="grid gap-x-5 gap-y-2.5 text-[11px] sm:grid-cols-2 xl:grid-cols-3">
      <div><dt className="text-ds-faint">{t('surveyDeclaredExtension')}</dt><dd className="mt-0.5 font-mono text-ds-ink">{declaredExtension}</dd></div>
      <div><dt className="text-ds-faint">{t('surveyVendorFormat')}</dt><dd className="mt-0.5 text-ds-ink">{i18n.language.startsWith('en') && sourceVendor === 'COSA(科傻)' ? 'COSA' : sourceVendor} · {surveySourceFormatLabel(t, sourceFormat, appI18n.language)} · {t('surveyVersion', { version: formatVersion })}</dd></div>
      <div><dt className="text-ds-faint">{t('surveyDetectionConfidence')}</dt><dd className="mt-0.5 text-ds-ink">{detectionMethodLabel(t, detectionMethod)} · {typeof detectionConfidence === 'number' ? `${Math.round(detectionConfidence * 100)}%` : t('surveyLegacyMissing')}</dd></div>
      <div><dt className="text-ds-faint">{t('surveyExtensionConfirmation')}</dt><dd className={`mt-0.5 ${extensionConflict ? 'font-semibold text-red-700 dark:text-red-300' : 'text-ds-ink'}`}>{extensionConflict ? t('surveyContentConflict') : t('surveyNoConflict')} · {source.requiresManualConfirmation === undefined ? t('surveyLegacyMissing') : source.requiresManualConfirmation ? t('surveyConfirmationRequired') : t('surveyConfirmationNotRequired')}</dd></div>
      <div className="sm:col-span-2"><dt className="text-ds-faint">{t('surveyDispositionNext')}</dt><dd className="mt-0.5 leading-4 text-ds-ink"><span className="font-medium">{dispositionLabel(t, source.disposition)}</span> · {surveySourceDiagnosticText({ code: 'format_detected', message: source.dispositionReason ?? t('surveyLegacyMissing'), ...(source.dispositionReasonEn ? { localized: { en: { message: source.dispositionReasonEn } } } : {}) }, i18n.language, source.disposition, sourceEligible)}<span className="block text-ds-muted">{dispositionRecovery(t, source.disposition)}</span></dd></div>
      <div><dt className="text-ds-faint">{t('surveyLinearUnits')}</dt><dd className="mt-0.5 text-ds-ink">{canonicalUnitLabel(t, source.linearUnitRaw)} → {canonicalUnitLabel(t, source.linearUnitCanonical)}</dd></div>
      <div><dt className="text-ds-faint">{t('surveyAngularUnits')}</dt><dd className="mt-0.5 text-ds-ink">{canonicalUnitLabel(t, source.angularUnitRaw)} → {canonicalUnitLabel(t, source.angularUnitCanonical)}</dd></div>
      <div><dt className="text-ds-faint">{t('surveyDatums')}</dt><dd className="mt-0.5 text-ds-ink">{source.datumDeclared === null ? t('surveyUndeclared') : source.datumDeclared ?? t('surveyLegacyMissing')} / {source.heightSystemDeclared === null ? t('surveyUndeclared') : source.heightSystemDeclared ?? t('surveyLegacyMissing')}</dd></div>
      <div><dt className="text-ds-faint">{t('surveyPointsStations')}</dt><dd className="mt-0.5 tabular-nums text-ds-ink">{summaryCount(source.summary?.pointCount)} / {summaryCount(source.summary?.stationCount)}</dd></div>
      <div><dt className="text-ds-faint">{t('surveyObservationCounts')}</dt><dd className="mt-0.5 tabular-nums text-ds-ink">{summaryCount(source.summary?.observationCount)} / {summaryCount(source.summary?.recordCount ?? source.recordCount)} / {summaryCount(source.summary?.skippedRecordCount)}</dd></div>
    </dl>
  </div>
}

function SurveyResultSummary({ adjustment, onAskPoint }: { adjustment: Adjustment | null; onAskPoint?: (pointId: string) => void }): ReactElement | null {
  const { t } = useTranslation('common')
  // Display recorded screening decisions; a legacy ratio is not a new test.
  if (!adjustment || !adjustment.result.points?.length) return null
  const admissible = isAdmissibleCompletedAdjustment(adjustment)
  const pointRows = adjustment.result.points
  const screened = adjustment.result.observations?.filter(item => item.residualStatistic?.status === 'available') ?? []
  const outlierCount = screened.filter(item => item.residualStatistic?.status === 'available' && item.residualStatistic.thresholdExceeded).length
  const screeningComplete = screened.length > 0 && screened.length === adjustment.result.observations?.length
  const outlierLabel = !screened.length ? t('surveyPrecisionNotAssessed') : screeningComplete ? String(outlierCount)
    : t('surveyStatisticCounts', { available: screened.length, unavailable: (adjustment.result.observations?.length ?? 0) - screened.length, flagged: outlierCount })
  const linearUnit = adjustment.result.linearUnit ?? 'm'
  return <section className="survey-result-summary mt-3 overflow-hidden rounded-xl border border-ds-border-muted bg-ds-card" aria-label={t('surveyPointResults')}>
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ds-border-muted px-4 py-3"><div><h4 className="text-[13px] font-semibold text-ds-ink">{t('surveyPointSummary')}</h4><p className="mt-0.5 text-[11px] text-ds-muted">{admissible ? t('surveyPointResultsValid') : t('surveyPointResultsAudit')}</p></div><div className="flex items-center gap-3 text-[11px] text-ds-faint"><span>{t('surveyLengthUnit')}{linearUnit}</span><span>{t('surveyCovariance')}{adjustment.result.covariance?.length ? t('surveyReturned') : t('surveyNotReturned')}</span><span className={outlierCount ? 'font-semibold text-red-700 dark:text-red-300' : 'text-ds-muted'}>{t('surveyOutliers')} · {outlierLabel}</span></div></div>
    <p className="px-4 py-2 text-[11px] text-ds-muted">{t('surveyErrorEllipseHint')}</p>
    <p className="px-4 pb-3 text-[12px] text-ds-muted">{surveyWeightingDescription(t, adjustment.result)}</p>
    <div role="region" aria-label={t('surveyPointResults')} tabIndex={0} className="overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"><table className="w-full min-w-[840px] text-left text-[12px]"><thead className="bg-ds-subtle text-[11.5px] text-ds-muted"><tr><th className="px-3 py-2 font-semibold">{t('surveyPointId')}</th><th className="px-3 py-2 font-semibold">{t('surveyAdjustedX', { unit: linearUnit })}</th><th className="px-3 py-2 font-semibold">{t('surveyAdjustedY', { unit: linearUnit })}</th><th className="px-3 py-2 font-semibold">{t('surveyLatitudeLongitude')}</th><th className="px-3 py-2 font-semibold">{t('surveyAdjustedHeight', { unit: linearUnit })}</th><th className="px-3 py-2 font-semibold">{t('surveyCorrection', { unit: linearUnit })}</th><th className="px-3 py-2 font-semibold">{t('surveyPointError', { unit: linearUnit })}</th><th className="px-3 py-2 font-semibold">{t('surveyErrorEllipse')}</th></tr></thead><tbody className="divide-y divide-ds-border-muted">{pointRows.map((point) => <tr key={point.id} tabIndex={-1} data-evidence-key={JSON.stringify(['point', point.id])} className="hover:bg-ds-hover focus:bg-accent/10 focus:outline focus:outline-2 focus:outline-accent"><td className="min-w-28 px-3 py-2.5 font-medium text-ds-ink">{point.id}<button type="button" disabled={!onAskPoint} aria-label={t('surveyAskEvidence', { label: point.id })} onClick={() => onAskPoint?.(point.id)} className="mt-1 block whitespace-nowrap text-accent disabled:opacity-50">{t('surveyAskAgent')}</button></td><td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-ink">{numberLabel(point.x, 6)}</td><td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-ink">{numberLabel(point.y, 6)}</td><td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-ink">{point.latitude === undefined && point.longitude === undefined ? '—' : `${numberLabel(point.latitude, 8)} / ${numberLabel(point.longitude, 8)}`}</td><td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-ink">{numberLabel(point.height, 6)}</td><td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-muted">{pointCorrectionLabel(point)}</td><td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-muted">{numberLabel(point.standardError, 6)}</td><td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ds-muted">{point.xyErrorEllipse ? <div className="min-w-40" title={t('surveyErrorEllipseHint')}><p>{t('surveyErrorEllipseAxes', { major: numberLabel(point.xyErrorEllipse.semiMajor, 6), minor: numberLabel(point.xyErrorEllipse.semiMinor, 6) })}</p><p>{t('surveyErrorEllipseOrientation', { angle: point.xyErrorEllipse.orientationRad === null ? t('surveyErrorEllipseNoOrientation') : `${numberLabel(point.xyErrorEllipse.orientationRad * 180 / Math.PI, 4)}°` })}</p><p className="text-ds-faint">{t(point.xyErrorEllipse.varianceBasis === 'a-posteriori' ? 'surveyErrorEllipsePosterior' : 'surveyErrorEllipsePrior')}</p></div> : '—'}</td></tr>)}</tbody></table></div>
  </section>
}
