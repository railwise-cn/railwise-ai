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
import {
  listSurveyStandards,
  querySurveyStandards,
  verifyStandardCitation
} from '../../engineering/survey-standards-catalog.js'
import {
  checkSchemeCrossTableConsistency,
  computeChainageOffset,
  computePolarStakeout,
  evaluateAxialForce,
  evaluateCrossSectionOverbreak,
  evaluateInclinometerProfile,
  evaluateShieldGuidance,
  evaluateWaterLevel
} from '../../engineering/survey-field-math-tools.js'
import {
  predictTunnelBreakthroughError,
  preestimateControlNetwork
} from '../../engineering/survey-network-preestimation.js'
import {
  computeHorizontalAlignmentCurve,
  computeVerticalCurveElevation,
  designMonitoringScheme,
  exportStakeoutControllerText
} from '../../engineering/survey-scheme-designer.js'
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

const surveyAxisOrderSchema = z.enum(['NE', 'EN']).default('NE')

const surveyStandardCategorySchema = z.enum([
  'hsr-control',
  'railway-survey',
  'metro-survey',
  'metro-monitoring',
  'metro-protection',
  'general-survey',
  'foundation-pit',
  'leveling',
  'deformation',
  'quality-inspection',
  'geotechnical',
  'local-regulation'
])

const queryStandardsToolSchema = z.object({
  query: z.string().max(400).optional(),
  keywords: z.array(z.string().min(1).max(120)).max(20).optional(),
  code: z.string().min(1).max(80).optional(),
  category: surveyStandardCategorySchema.optional(),
  mandatoryOnly: z.boolean().default(false),
  limit: z.number().int().min(1).max(20).default(8),
  listAll: z.boolean().default(false)
}).strict()

const verifyCitationToolSchema = z.object({
  code: z.string().min(1).max(120),
  section: z.string().min(1).max(40).optional()
}).strict()

const point2dNamedSchema = z.object({
  id: z.string().min(1).max(120),
  x: z.number().finite(),
  y: z.number().finite()
}).strict()

const point3dSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  z: z.number().finite()
}).strict()

const polarStakeoutToolSchema = z.object({
  axisOrder: surveyAxisOrderSchema,
  station: point2dNamedSchema,
  backsight: point2dNamedSchema,
  targets: z.array(point2dNamedSchema.extend({ designElevationM: z.number().finite().optional() })).min(1).max(1000),
  stationElevationM: z.number().finite().optional(),
  instrumentHeightM: z.number().finite().default(0),
  prismHeightM: z.number().finite().default(0)
}).strict()

const chainageOffsetToolSchema = z.object({
  axisOrder: surveyAxisOrderSchema,
  chainagePrefix: z.string().min(1).max(12).default('K'),
  alignment: z.array(z.object({
    chainageM: z.number().finite(),
    x: z.number().finite(),
    y: z.number().finite()
  }).strict()).min(2).max(5000),
  targets: z.array(point2dNamedSchema).min(1).max(1000)
}).strict()

const shieldGuidanceToolSchema = z.object({
  ringNumber: z.number().int().positive(),
  chainage: z.string().max(120).optional(),
  axisOrder: surveyAxisOrderSchema,
  headPosition: point3dSchema,
  tailPosition: point3dSchema,
  designAxis: point3dSchema.extend({
    azimuthDeg: z.number().finite(),
    gradePermille: z.number().finite().default(0)
  }),
  rollDeg: z.number().finite().optional(),
  leftRollPoint: point3dSchema.optional(),
  rightRollPoint: point3dSchema.optional(),
  horizontalLimitMm: z.number().positive().default(50),
  verticalLimitMm: z.number().positive().default(50),
  rollLimitDeg: z.number().positive().default(1.5),
  history: z.array(z.object({
    ringNumber: z.number().int().positive(),
    horizontalDevMm: z.number().finite(),
    verticalDevMm: z.number().finite()
  }).strict()).max(500).optional()
}).strict()

const crossSectionCheckToolSchema = z.object({
  sectionId: z.string().min(1).max(120),
  chainage: z.string().max(120).optional(),
  designRadiusM: z.number().positive().optional(),
  designProfile: z.array(z.object({
    angleDeg: z.number().finite(),
    radiusM: z.number().positive()
  }).strict()).min(3).max(2000).optional(),
  clearanceRadiusM: z.number().positive().optional(),
  clearanceProfile: z.array(z.object({
    angleDeg: z.number().finite(),
    minRadiusM: z.number().positive()
  }).strict()).min(3).max(2000).optional(),
  measuredProfile: z.array(z.object({
    angleDeg: z.number().finite(),
    radiusM: z.number().positive(),
    pointId: z.string().max(120).optional()
  }).strict()).min(1).max(5000),
  overbreakLimitMm: z.number().nonnegative().default(150),
  underbreakLimitMm: z.number().nonnegative().default(0),
  clearanceSafetyMarginMm: z.number().nonnegative().default(50)
}).strict()

const inclinometerRawReadingSchema = z.object({
  depthM: z.number().nonnegative(),
  aPlus: z.number().finite(),
  aMinus: z.number().finite(),
  bPlus: z.number().finite().optional(),
  bMinus: z.number().finite().optional()
}).strict()

const inclinometerCheckToolSchema = z.object({
  pointId: z.string().min(1).max(120),
  gaugeLengthM: z.number().positive().default(0.5),
  sensitivityFactor: z.number().positive().default(50_000),
  initialReadings: z.array(inclinometerRawReadingSchema).min(2).max(1000).optional(),
  currentReadings: z.array(inclinometerRawReadingSchema).min(2).max(1000).optional(),
  previousReadings: z.array(inclinometerRawReadingSchema).min(2).max(1000).optional(),
  directProfile: z.array(z.object({
    depthM: z.number().nonnegative(),
    cumulativeMm: z.number().finite(),
    previousCumulativeMm: z.number().finite().optional()
  }).strict()).min(1).max(1000).optional(),
  elapsedDays: z.number().positive().optional(),
  excavationDepthM: z.number().positive().optional(),
  pitSafetyGrade: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  alertThresholdMm: z.number().positive().optional(),
  rateLimitMmPerDay: z.number().positive().optional()
}).strict()

const axialForceCheckToolSchema = z.object({
  pointId: z.string().min(1).max(120),
  strutType: z.enum(['steel', 'concrete']),
  designForceKn: z.number().positive(),
  crossSectionAreaM2: z.number().positive().optional(),
  elasticModulusGpa: z.number().positive().optional(),
  attentionRatio: z.number().positive().default(0.6),
  warningRatio: z.number().positive().default(0.7),
  alarmRatio: z.number().positive().default(0.8),
  readings: z.array(z.object({
    timestamp: z.string().min(1).max(64),
    value: z.number().finite(),
    valueType: z.enum(['force', 'stress', 'frequency']).default('force')
  }).strict()).min(1).max(2000),
  frequencyCalibration: z.object({ k: z.number().finite(), f0: z.number().finite() }).strict().optional(),
  temperatureCompensation: z.object({
    currentC: z.number().finite(),
    referenceC: z.number().finite(),
    coefficientKnPerC: z.number().finite()
  }).strict().optional()
}).strict()

const waterLevelCheckToolSchema = z.object({
  wellId: z.string().min(1).max(120),
  wellType: z.enum(['observation', 'pumping', 'recharge']).default('observation'),
  groundElevationM: z.number().finite(),
  initialLevelM: z.number().finite(),
  levelType: z.enum(['elevation', 'depth']).default('elevation'),
  records: z.array(z.object({
    timestamp: z.string().min(1).max(64),
    levelM: z.number().finite()
  }).strict()).min(1).max(2000),
  drawdownCumulativeAlertM: z.number().positive().default(1.0),
  drawdownRateAlertMPerDay: z.number().positive().default(0.5),
  riseAlertM: z.number().positive().optional(),
  targetLevelM: z.number().finite().optional(),
  excavationBottomElevationM: z.number().finite().optional()
}).strict()

const schemeConsistencyCheckToolSchema = z.object({
  documentText: z.string().max(400_000).optional(),
  citedStandards: z.array(z.string().min(1).max(120)).max(200).optional(),
  workloadTable: z.array(z.object({
    item: z.string().min(1).max(200),
    pointCount: z.number().int(),
    pointIdPrefix: z.string().max(40).optional(),
    unit: z.string().max(40).optional()
  }).strict()).max(500).optional(),
  layoutTable: z.array(z.object({
    item: z.string().min(1).max(200),
    pointIds: z.array(z.string().min(1).max(120)).max(5000).optional(),
    pointCount: z.number().int().optional(),
    pointIdPrefix: z.string().max(40).optional()
  }).strict()).max(500).optional(),
  thresholdTable: z.array(z.object({
    item: z.string().min(1).max(200),
    warningValue: z.number().finite().optional(),
    alarmValue: z.number().finite().optional(),
    controlValue: z.number().finite().optional(),
    rateWarning: z.number().finite().optional(),
    rateAlarm: z.number().finite().optional(),
    unit: z.string().max(40).optional()
  }).strict()).max(500).optional(),
  frequencyTable: z.array(z.object({
    item: z.string().min(1).max(200),
    stage: z.string().max(120).optional(),
    frequencyPerDay: z.number().finite().optional(),
    frequencyLabel: z.string().max(120).optional()
  }).strict()).max(500).optional(),
  projectType: z.enum(['metro-protection', 'foundation-pit', 'operational-monitoring', 'hsr-control', 'general']).optional()
}).strict()

const preestimateNetworkToolSchema = z.object({
  networkKind: z.enum(['plane', 'leveling', 'auto']).default('auto'),
  knownPoints: z.array(z.object({
    id: z.string().min(1).max(120),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    height: z.number().finite().optional()
  }).strict()).max(1000),
  unknownPoints: z.array(z.object({
    id: z.string().min(1).max(120),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    height: z.number().finite().optional()
  }).strict()).max(1000),
  observations: z.array(z.object({
    id: z.string().max(120).optional(),
    type: z.enum(['direction', 'angle', 'distance', 'azimuth', 'height-difference']),
    from: z.string().min(1).max(120),
    to: z.string().min(1).max(120),
    target: z.string().min(1).max(120).optional(),
    backsight: z.string().min(1).max(120).optional(),
    lengthKm: z.number().positive().optional(),
    rounds: z.number().positive().optional(),
    sigmaOverride: z.number().positive().optional()
  }).strict()).min(1).max(5000),
  instrumentSpec: z.object({
    angleSigmaArcsec: z.number().positive().optional(),
    directionSigmaArcsec: z.number().positive().optional(),
    distanceConstMm: z.number().nonnegative().optional(),
    distancePpm: z.number().nonnegative().optional(),
    levelingSigmaMmPerKm: z.number().positive().optional(),
    azimuthGyroSigmaArcsec: z.number().positive().optional()
  }).strict().optional(),
  planeGradeId: SurveyPlaneGradePresetSchema.optional(),
  heightGradeId: SurveyHeightGradePresetSchema.optional()
}).strict()

const predictBreakthroughToolSchema = z.object({
  tunnelLengthM: z.number().positive(),
  headingMode: z.enum(['single-heading', 'two-heading']).default('single-heading'),
  tunnelCategory: z.enum(['metro', 'long-rail']).optional(),
  breakthroughLimitLateralMm: z.number().positive().optional(),
  breakthroughLimitVerticalMm: z.number().positive().optional(),
  surfaceControlLateralMm: z.number().nonnegative().optional(),
  shaftTransferMethod: z.enum(['two-shaft', 'weisbach-triangle', 'gyro-theodolite', 'portal-direct']).default('gyro-theodolite'),
  shaftAzimuthErrorArcsec: z.number().nonnegative().optional(),
  shaftCenteringErrorMm: z.number().nonnegative().optional(),
  gyroAzimuthErrorArcsec: z.number().positive().optional(),
  traverseLegs: z.array(z.union([
    z.number().positive(),
    z.object({
      lengthM: z.number().positive(),
      angleToBreakthroughAxisDeg: z.number().finite().optional()
    }).strict()
  ])).max(500).optional(),
  legCount: z.number().int().min(1).max(500).optional(),
  legLengthM: z.number().positive().optional(),
  curveRadiusM: z.number().positive().optional(),
  angleErrorArcsec: z.number().positive().optional(),
  distanceConstMm: z.number().nonnegative().optional(),
  distancePpm: z.number().nonnegative().optional(),
  gyroEdgeCount: z.number().int().min(0).max(20).default(0),
  surfaceLevelMm: z.number().nonnegative().optional(),
  shaftDepthTransferMm: z.number().nonnegative().optional(),
  undergroundLevelSigmaMmPerKm: z.number().positive().optional(),
  undergroundLevelLengthKm: z.number().nonnegative().optional()
}).strict()

const designMonitoringSchemeToolSchema = z.object({
  projectName: z.string().min(1).max(200),
  projectCode: z.string().min(1).max(80).optional(),
  lineType: z.enum(['underground-shield', 'underground-station', 'elevated-viaduct', 'hsr-ballastless']),
  externalWorkType: z.enum(['deep-excavation', 'shield-crossing', 'pipe-jacking', 'pile-foundation', 'operational-longterm']),
  minClearanceM: z.number().nonnegative(),
  excavationDepthM: z.number().positive().optional(),
  influenceLengthM: z.number().positive(),
  startMileage: z.string().max(64).optional(),
  ringWidthM: z.number().positive().optional(),
  cp3SpacingM: z.number().positive().optional(),
  estimatedDurationDays: z.number().positive().optional(),
  coordinateSystem: z.string().max(200).optional(),
  elevationDatum: z.string().max(200).optional(),
  organization: z.string().max(200).optional(),
  clientName: z.string().max(200).optional(),
  location: z.string().max(300).optional()
}).strict()

const alignmentCurveCalcToolSchema = z.object({
  horizontal: z.object({
    jdX: z.number().finite(),
    jdY: z.number().finite(),
    jdChainageM: z.number().finite(),
    startAzimuthDeg: z.number().finite(),
    deflectionAngleDeg: z.number().finite(),
    turnDirection: z.enum(['left', 'right']),
    radiusM: z.number().positive(),
    spiralLength1M: z.number().nonnegative(),
    spiralLength2M: z.number().nonnegative().optional(),
    chainagesM: z.array(z.number().finite()).max(2000).optional(),
    stationIntervalM: z.number().positive().optional(),
    lateralOffsetsM: z.array(z.number().finite()).max(20).optional(),
    chainagePrefix: z.string().min(1).max(12).optional()
  }).strict().optional(),
  vertical: z.object({
    vpiChainageM: z.number().finite(),
    vpiElevationM: z.number().finite(),
    grade1Permille: z.number().finite(),
    grade2Permille: z.number().finite(),
    radiusM: z.number().positive(),
    chainagesM: z.array(z.number().finite()).max(2000).optional(),
    stationIntervalM: z.number().positive().optional(),
    chainagePrefix: z.string().min(1).max(12).optional()
  }).strict().optional(),
  exportFormat: z.enum(['csv', 'leica-gsi', 'trimble-csv']).optional()
}).strict()

export const SURVEY_DETERMINISTIC_CONVERSATION_TOOLS = [
  'survey_query_standards',
  'survey_verify_citation',
  'survey_polar_stakeout',
  'survey_chainage_offset',
  'survey_shield_guidance',
  'survey_cross_section_check',
  'survey_inclinometer_check',
  'survey_axial_force_check',
  'survey_water_level_check',
  'survey_scheme_consistency_check',
  'survey_preestimate_network',
  'survey_predict_breakthrough',
  'survey_design_monitoring_scheme',
  'survey_alignment_curve_calc'
] as const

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
      LocalToolHost.defineTool({
        name: 'survey_query_standards',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_query_standards') === true,
        description: 'Query the verified offline rail-transit, railway and engineering surveying standards catalog (TB 10601-2022, TB 10101-2018, GB/T 50308-2017, GB 50911-2013, CJJ/T 202-2013, GB 50026-2020, GB 50497-2019, GB/T 12897-2006, GB/T 12898-2009, JGJ 8-2016, GB/T 24356-2023). Automatically flags superseded codes such as GB 50026-2007. Pure read-only lookup.',
        inputSchema: z.toJSONSchema(queryStandardsToolSchema),
        policy: 'auto',
        execute: async (args) => {
          const parsed = queryStandardsToolSchema.parse(args)
          if (parsed.listAll) return { output: listSurveyStandards() }
          return { output: querySurveyStandards(parsed) }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_verify_citation',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_verify_citation') === true,
        description: 'Verify whether a standard code and optional clause section are active, superseded (e.g. GB 50026-2007 -> GB 50026-2020), or absent (not_found) in the verified offline surveying standards catalog. Never fabricates unlisted clauses.',
        inputSchema: z.toJSONSchema(verifyCitationToolSchema),
        policy: 'auto',
        execute: async (args) => {
          const parsed = verifyCitationToolSchema.parse(args)
          return { output: verifyStandardCitation(parsed) }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_polar_stakeout',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_polar_stakeout') === true,
        description: 'Deterministic total-station polar stakeout calculator. Defaults to Chinese surveying NE coordinates (X=North, Y=East, azimuth α=atan2(ΔY, ΔX)), with optional explicit axisOrder="EN". Outputs DMS turn angle, horizontal distance, azimuth, and optional height differences.',
        inputSchema: z.toJSONSchema(polarStakeoutToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: computePolarStakeout(polarStakeoutToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_chainage_offset',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_chainage_offset') === true,
        description: 'Deterministic alignment projection computing chainage (里程) and signed lateral offset (左负右正) for monitoring or stakeout points relative to a rail-transit centerline polyline.',
        inputSchema: z.toJSONSchema(chainageOffsetToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: computeChainageOffset(chainageOffsetToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_shield_guidance',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_shield_guidance') === true,
        description: 'Deterministic TBM / shield guidance attitude and deviation evaluator: head/center/tail horizontal & grade-compensated vertical deviations, pitch/yaw/roll attitude, diverging trend warning, and optional multi-ring forecast.',
        inputSchema: z.toJSONSchema(shieldGuidanceToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: evaluateShieldGuidance(shieldGuidanceToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_cross_section_check',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_cross_section_check') === true,
        description: 'Deterministic tunnel cross-section radial overbreak/underbreak (超欠挖) and building clearance encroachment (建筑限界侵限) evaluator with circular wrap-around interpolation.',
        inputSchema: z.toJSONSchema(crossSectionCheckToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: evaluateCrossSectionOverbreak(crossSectionCheckToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_inclinometer_check',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_inclinometer_check') === true,
        description: 'Deterministic deep inclinometer lateral displacement calculator (raw A+/A-/B+/B- bottom-up accumulation or direct profile) with max depth, daily rate, and GB 50497-2019 0.3%H / 0.6%H compliance check.',
        inputSchema: z.toJSONSchema(inclinometerCheckToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: evaluateInclinometerProfile(inclinometerCheckToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_axial_force_check',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_axial_force_check') === true,
        description: 'Deterministic foundation-pit strut axial force evaluator (force/stress/frequency readings + optional temperature compensation) with 60%/70%/80%/100% design-ratio alert tiers.',
        inputSchema: z.toJSONSchema(axialForceCheckToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: evaluateAxialForce(axialForceCheckToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_water_level_check',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_water_level_check') === true,
        description: 'Deterministic groundwater drawdown cumulative & daily rate evaluator with GB 50497-2019 limits, dewatering compliance, and excavation-bottom uplift head check.',
        inputSchema: z.toJSONSchema(waterLevelCheckToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: evaluateWaterLevel(waterLevelCheckToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_scheme_consistency_check',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_scheme_consistency_check') === true,
        description: 'Deterministic cross-table consistency auditor for monitoring and surveying schemes: verifies point counts, point ID prefixes, duplicate IDs, warning/alarm/control monotonicity, minimum frequencies, and detects superseded standard codes (e.g. GB 50026-2007).',
        inputSchema: z.toJSONSchema(schemeConsistencyCheckToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: checkSchemeCrossTableConsistency(schemeConsistencyCheckToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_preestimate_network',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_preestimate_network') === true,
        description: 'Observation-free a-priori control network precision pre-estimation engine (Q_xx = (A^T P A)^-1) for 2D plane/traverse/CPIII resection and 1D leveling networks in Chinese NE coordinates (X=North, Y=East). Outputs per-point standard errors, error ellipses, weakest point, weakest edge relative precision (1:T), rank-deficiency diagnostics, and GB/TB grade compliance recommendations.',
        inputSchema: z.toJSONSchema(preestimateNetworkToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: preestimateControlNetwork(preestimateNetworkToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_predict_breakthrough',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_predict_breakthrough') === true,
        description: 'Deterministic tunnel lateral (m_q) and vertical (m_h) breakthrough error budget predictor per GB/T 50308-2017 / TB 10601-2022 / JTG/T 3360-01. Computes surface control, shaft orientation transfer, underground traverse angle/distance error contributions, and an automatic gyro-azimuth what-if sensitivity table (0..3 gyro edges).',
        inputSchema: z.toJSONSchema(predictBreakthroughToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: predictTunnelBreakthroughError(predictBreakthroughToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_design_monitoring_scheme',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_design_monitoring_scheme') === true,
        description: 'Parametric rail-transit monitoring scheme designer aligned with CJJ/T 202-2013, GB 50911-2013, GB 50497-2019, GB/T 50308-2017, and TB 10601-2022. Derives protection grade, generates monitoring items, point IDs (including TB 10601 7-digit CPIII codes), warning/alarm/control thresholds, frequencies, workload estimates, an EngineeringProjectProfile payload with blank sign-offs, and 4 Markdown tables.',
        inputSchema: z.toJSONSchema(designMonitoringSchemeToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            return { output: designMonitoringScheme(designMonitoringSchemeToolSchema.parse(args)) }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
        }
      }),
      LocalToolHost.defineTool({
        name: 'survey_alignment_curve_calc',
        shouldAdvertise: (context) =>
          context.engineeringConversationEnabled === true ||
          context.allowedToolNames?.includes('survey_alignment_curve_calc') === true,
        description: 'Deterministic horizontal alignment curve (Straight -> Euler Spiral Ls1 -> Circular Arc R -> Euler Spiral Ls2 -> Straight in Chinese NE coordinates X=North, Y=East) and parabolic vertical curve elevation calculator, with optional CSV / Leica GSI-16 / Trimble CSV field-controller stakeout export.',
        inputSchema: z.toJSONSchema(alignmentCurveCalcToolSchema),
        policy: 'auto',
        execute: async (args) => {
          try {
            const parsed = alignmentCurveCalcToolSchema.parse(args)
            if (!parsed.horizontal && !parsed.vertical) {
              return { isError: true, output: { error: 'Provide at least one of horizontal or vertical curve parameters.' } }
            }
            const horizontalResult = parsed.horizontal
              ? computeHorizontalAlignmentCurve(parsed.horizontal)
              : undefined
            const verticalInput = parsed.vertical
              ? {
                  ...parsed.vertical,
                  chainagesM:
                    parsed.vertical.chainagesM ??
                    (horizontalResult
                      ? [...new Set(horizontalResult.points.map((p) => p.chainageM))]
                      : undefined)
                }
              : undefined
            const verticalResult = verticalInput
              ? computeVerticalCurveElevation(verticalInput)
              : undefined
            let controllerExportText: string | undefined
            if (parsed.exportFormat && horizontalResult) {
              const elevByChainage = new Map(
                (verticalResult?.points ?? []).map((p) => [p.chainageM, p.designElevationM])
              )
              controllerExportText = exportStakeoutControllerText(
                horizontalResult.points.map((pt) => ({
                  pointId: pt.pointId,
                  chainageFormatted: pt.chainageFormatted,
                  offsetM: pt.offsetM,
                  x: pt.x,
                  y: pt.y,
                  elevationM: elevByChainage.get(pt.chainageM),
                  azimuthDeg: pt.azimuthDeg,
                  code: pt.segment
                })),
                parsed.exportFormat
              )
            }
            return {
              output: {
                ...(horizontalResult ? { horizontal: horizontalResult } : {}),
                ...(verticalResult ? { vertical: verticalResult } : {}),
                ...(controllerExportText !== undefined
                  ? { exportFormat: parsed.exportFormat, controllerExportText }
                  : {})
              }
            }
          } catch (error) {
            return { isError: true, output: { error: error instanceof Error ? error.message : String(error) } }
          }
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
