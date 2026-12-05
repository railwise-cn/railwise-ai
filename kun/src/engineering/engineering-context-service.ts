import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from '../adapters/file/atomic-write.js'
import { EngineeringEvidenceCardV1, EngineeringWatchRuleV1, type EngineeringContextSnapshotV1, type EngineeringEvidenceSelectionV1, type EngineeringEvidenceCardV1 as EngineeringEvidenceCard, type EngineeringSurveyAdjustmentAdmissionV1, type EngineeringWatchRuleV1 as EngineeringWatchRule } from '../contracts/engineering-ai.js'
import type { EngineeringService } from './engineering-service.js'
import type { SurveyRawSourceIntegrity, SurveyService, SurveySourceEligibility } from './survey-service.js'
import { surveyAiAdjustmentSemantics } from './survey-ai-adjustment-semantics.js'
import {
  resolveEngineeringScenario,
  type EngineeringScenarioSpec
} from './survey-scenario-catalog.js'

const MAX_FINDINGS_PER_DATASET = 200
const MAX_DATASETS = 20
const MAX_ANALYSES = 20
const MAX_RUNS = 20
const MAX_SURVEY_NETWORKS = 20
const MAX_SURVEY_ADJUSTMENTS = 20
const MAX_CITATIONS = 100

function currentSurveyAdjustmentAdmission(
  rawSourceIntegrity: SurveyRawSourceIntegrity | undefined,
  sourceEligibility: SurveySourceEligibility | undefined
): EngineeringSurveyAdjustmentAdmissionV1 {
  const integrity = rawSourceIntegrity
    ? {
      status: rawSourceIntegrity.status,
      ledgerEntryCount: rawSourceIntegrity.ledgerEntryCount,
      errors: rawSourceIntegrity.errors
        .filter((error) => typeof error === 'string' && error.trim().length > 0)
        .map((error) => error.trim())
        .slice(0, 20)
    }
    : {
      status: 'legacy-unverified' as const,
      ledgerEntryCount: 0,
      errors: ['当前调整记录未提供服务端原始资料完整性状态；只能作为历史记录。']
    }
  const eligibility = sourceEligibility
    ? {
      eligible: sourceEligibility.eligible,
      findings: sourceEligibility.findings.slice(0, 20).map((finding) => ({
        code: finding.code,
        severity: finding.severity,
        message: finding.message,
        ...(finding.suggestion ? { suggestion: finding.suggestion } : {})
      }))
    }
    : {
      eligible: false,
      findings: [{
        code: 'source_not_adjustment_ready',
        severity: 'blocking',
        message: '当前调整记录未提供服务端来源资格；不得用于新的平差、变形分析或正式交付。'
      }]
    }
  return {
    status: integrity.status === 'verified' && eligibility.eligible
      ? 'current-admissible'
      : 'historical-non-admissible',
    rawSourceIntegrity: integrity,
    sourceEligibility: eligibility
  }
}

function hashContext(value: Omit<EngineeringContextSnapshotV1, 'contextHash'>): string {
  const { generatedAt: _generatedAt, ...stableContext } = value
  return `sha256-${createHash('sha256').update(JSON.stringify(stableContext)).digest('hex')}`
}

/**
 * Builds the bounded, provenance-first context sent to an Engineering AI
 * turn. It deliberately exposes dataset statistics and findings, never the
 * raw observation array, so a large source file cannot become an accidental
 * prompt payload.
 */
export class EngineeringContextService {
  private readonly watchDrafts = new Map<string, EngineeringWatchRule[]>()
  private readonly loadedWatchProjects = new Set<string>()
  constructor(
    private readonly engineering: EngineeringService,
    private readonly nowIso: () => string = () => new Date().toISOString(),
    private readonly survey?: Pick<SurveyService, 'listNetworks' | 'listAdjustments'> &
      Partial<Pick<SurveyService, 'getProfessionalReview' | 'getControlPackageOverview' | 'ensureControlPackageUpgraded'>>
  ) {}

  resolveProjectScenario(projectId: string): EngineeringScenarioSpec {
    const overview = this.engineering.getProjectOverview(projectId)
    const proj = overview.project
    const pkg = this.survey?.getControlPackageOverview?.(projectId)?.package ?? null
    return resolveEngineeringScenario({
      name: proj.name,
      taskType: proj.taskType,
      monitoringType: proj.monitoringType,
      taskContext: proj.taskContext,
      hasDatasets: overview.datasets.length > 0,
      hasControlPackage: Boolean(pkg),
      hasPlaneNetwork: Boolean(pkg?.hasPlaneNetwork),
      hasHeightNetwork: Boolean(pkg?.hasHeightNetwork),
      planeGradePreset: pkg?.planeGradePreset ?? pkg?.tolerancePreset ?? null,
      heightGradePreset: pkg?.heightGradePreset ?? null
    })
  }

  async controlPackagePromptDigest(projectId: string): Promise<string | null> {
    await this.survey?.ensureControlPackageUpgraded?.(projectId)
    const pkg = this.survey?.getControlPackageOverview?.(projectId)?.package
    if (!pkg) return null
    const failedStations = (pkg.stationChecks ?? []).filter((s) => !s.passed)
    const ps = pkg.planeSolution
    const hs = pkg.heightSolution
    const thirdSide = pkg.thirdSideCheck
    const layoutAudit = pkg.hsrLayoutAudit
    const levSpecial = pkg.cpiiiLevelingSpecialCheck
    const overlap = pkg.sectionOverlapSummary
    const dualZone = pkg.dualProjectionZoneSummary
    const comp = pkg.comparisonSummary
    const homog = pkg.homogeneousUpdateSummary
    const keyArchivePaths = (pkg.archiveFiles ?? [])
      .filter((f) => f.category === '04_严密平差报告' || f.category === '05_控制点成果表' || f.fileName.endsWith('.md'))
      .slice(0, 14)
      .map((f) => f.relativePath)
    const topPlaneResiduals = (ps?.observations ?? [])
      .filter((o) => o.outlier || o.residualPassed === false || Math.abs(o.baardaW) >= 2.5)
      .sort((a, b) => Math.abs(b.baardaW) - Math.abs(a.baardaW))
      .slice(0, 8)
    const lines = [
      `[Active Control-Network Adjustment Package: "${pkg.projectFolderName}"]`,
      `- Archive root in workspace: ${pkg.archiveRootRelativePath || pkg.projectFolderName}/ (5 categorized folders: 01_原始观测数据, 02_已知点与网形配置, 03_外业测站检核, 04_严密平差报告, 05_控制点成果表; total ${pkg.archiveFiles.length} files).`,
      keyArchivePaths.length > 0
        ? `- Key already-generated archive deliverables on disk (use directly; avoid scanning 01_..05_ with ls): ${keyArchivePaths.join(', ')}.`
        : null,
      `- Imported raw files: ${pkg.stationFiles.length} (${(pkg.detectedFormats ?? []).join(', ') || 'survey fieldbooks'}). Active domain: ${pkg.activeDomain ?? 'plane'} (hasPlane=${Boolean(pkg.hasPlaneNetwork)}, hasHeight=${Boolean(pkg.hasHeightNetwork)}). Plane known points: ${(pkg.planeKnownPoints ?? []).map((k) => k.id).join(', ') || 'none'}. Height benchmarks: ${(pkg.heightBenchmarks ?? []).map((b) => b.id).join(', ') || 'none'}. Candidate end/link control points: ${(pkg.candidateControlPointIds ?? []).join(', ') || 'none'}.`,
      pkg.stationChecks.length > 0
        ? `- Multi-round total-station QC: ${pkg.stationChecks.length - failedStations.length}/${pkg.stationChecks.length} stations passed.${
            failedStations.length > 0
              ? ` Exceeded stations: ${failedStations
                  .map(
                    (s) =>
                      `${s.stationId} (2C spread=${s.maxTwoCSpreadArcSec.toFixed(2)}", vertical index spread=${s.maxIndexSpreadArcSec.toFixed(2)}", dir spread=${s.maxDirectionSpreadArcSec.toFixed(2)}", dist spread=${s.maxDistanceSpreadMm.toFixed(2)}mm)`
                  )
                  .join('; ')}.`
              : ''
          }`
        : null,
      thirdSide && thirdSide.evaluatedPairCount > 0
        ? `- Pre-adjustment Multi-Station Third-Side Law-of-Cosines Check (limit <= ${thirdSide.limitMm.toFixed(1)}mm): ${thirdSide.evaluatedPairCount} co-visible pairs evaluated, ${thirdSide.exceededPairCount} exceeded, maxSpread=${thirdSide.maxSpreadMm.toFixed(2)}mm.${
            thirdSide.suspectBlunders.length > 0
              ? ` Top suspect blunders: ${thirdSide.suspectBlunders
                  .slice(0, 5)
                  .map((b) => `${b.stationId}${b.suspectTargetId ? `->${b.suspectTargetId}` : ''} (${b.failedPairCount} pairs, max ${b.maxDeviationMm.toFixed(2)}mm)`)
                  .join('; ')}.`
              : ''
          }`
        : null,
      layoutAudit
        ? `- TB 10601 Network Layout & Coding Audit: overallPassed=${layoutAudit.overallPassed}, pairs=${layoutAudit.pairCount}, maxPairMileageDiff=${layoutAudit.maxPairMileageDiffM.toFixed(2)}m, maxSight=${layoutAudit.maxCpiiiSightDistanceM.toFixed(1)}m, minInteriorStationRedundancy=${layoutAudit.minInteriorStationRedundancy}, planarKnownTies=${layoutAudit.planarKnownTieCount}, heightBenchmarks=${layoutAudit.heightBenchmarkCount}.`
        : null,
      ps
        ? `- Plane rigorous adjustment (${ps.datumMode}, grade=${pkg.planeGradePreset ?? pkg.tolerancePreset}, HVCE=${ps.hvceEnabled}, robust=${ps.robustIgg3Enabled}): n=${ps.observationCount}, dof=${ps.degreesOfFreedom}, posterior sigma0=${ps.sigma0.toFixed(4)}, weakestPoint=${ps.weakestPoint ? `${ps.weakestPoint.id} (±${ps.weakestPoint.mpMm.toFixed(2)}mm)` : 'n/a'}, weakestAdjacentPair=${ps.weakestAdjacentPair ? `${ps.weakestAdjacentPair.from}-${ps.weakestAdjacentPair.to} (M_ΔP=${ps.weakestAdjacentPair.mdpMm.toFixed(2)}mm, limit=${ps.weakestAdjacentPair.limitMm.toFixed(2)}mm, passed=${ps.weakestAdjacentPair.passed})` : 'n/a'}, weakestRelativeEdge=${ps.weakestRelativeEdge ? `${ps.weakestRelativeEdge.from}-${ps.weakestRelativeEdge.to} (1:${ps.weakestRelativeEdge.denom})` : 'n/a'}, Baarda outliers=${ps.outlierCount}${ps.tb10601ResidualCheck ? `, TB10601ResidualCheck(passed=${ps.tb10601ResidualCheck.passed}, exceeded=${ps.tb10601ResidualCheck.exceededCount})` : ''}.`
        : null,
      topPlaneResiduals.length > 0
        ? `- Notable plane residual / Baarda items: ${topPlaneResiduals
            .map(
              (o) =>
                `${o.station}->${o.target}(${o.type}, v=${o.residual.toFixed(2)}${o.unit}, |w|=${Math.abs(o.baardaW).toFixed(2)}${o.residualPassed === false ? ', EXCEEDED' : ''})`
            )
            .join('; ')}.`
        : null,
      hs
        ? `- Height / leveling rigorous adjustment (${hs.datumMode}, grade=${pkg.heightGradePreset ?? 'leveling-grade-2'}, weighting=${hs.weightingMode}): n=${hs.observationCount}, dof=${hs.degreesOfFreedom}, routeLength=${hs.totalRouteLengthKm.toFixed(3)}km, unitWeightMu=±${hs.unitWeightMuMm.toFixed(3)} ${hs.unitWeightLabel}, weakestPoint=${hs.weakestPoint ? `${hs.weakestPoint.id} (±${hs.weakestPoint.mhMm.toFixed(2)}mm)` : 'n/a'}, Baarda outliers=${hs.outlierCount}${levSpecial && (levSpecial.roundTripCount > 0 || levSpecial.leftRightSegmentCount > 0) ? `, CPIIIRectangularLoops(roundTrips=${levSpecial.roundTripCount}, leftRight=${levSpecial.leftRightSegmentCount}, exceeded=${levSpecial.exceededCount})` : ''}.`
        : null,
      overlap ? `- Section Overlap Check (>=6 pairs): ${overlap.conclusionZh}` : null,
      dualZone ? `- Dual Projection Zone Solver: ${dualZone.summaryZh}` : null,
      comp
        ? `- Re-measurement / Submitted Comparison (${comp.mode}): matchedPlanar=${comp.matchedPlanarCount}, matchedHeight=${comp.matchedHeightCount}, maxAbsDx=${comp.maxAbsDxMm.toFixed(2)}mm, maxAbsDy=${comp.maxAbsDyMm.toFixed(2)}mm, maxAdjacentPlanar=${comp.maxAdjacentPlanarMm.toFixed(2)}mm, maxAbsDh=${comp.maxAbsDhMm.toFixed(2)}mm, exceededPoints=${comp.exceededPointCount}, passed=${comp.passed}. ${comp.conclusionZh}`
        : null,
      homog ? `- Homogeneous Interpolation Update: ${homog.summaryZh}` : null,
      pkg.reportProfile || pkg.reportVerdict
        ? `- Standard Report Profile: stage=${pkg.reportProfile?.surveyStage ?? 'initial-build'}, role=${pkg.reportProfile?.reportRole ?? 'survey-unit'}${pkg.reportVerdict ? `, verdict=${pkg.reportVerdict.verdict} (${pkg.reportVerdict.reportTitle})` : ''}.`
        : null,
      pkg.smartDiagnostics ? `- Deterministic Chief-Engineer Diagnostics: ${pkg.smartDiagnostics.chiefEngineerSummaryZh}` : null,
      (() => {
        const digestFile = pkg.archiveFiles.find((f) => f.fileName === '_survey_ai_digest.md')
        return digestFile
          ? `- [Fast-Path Digest] Complete station-by-station QC table, known datum points, closure loops, adjusted coordinates & archive index are pre-compiled in "${digestFile.relativePath}". Read this single digest file (instead of scanning raw .suc/.in2/.in1 files one by one) when drafting reports or running diagnostics.`
          : null
      })()
    ].filter((item): item is string => Boolean(item))
    return lines.join('\n')
  }

  async buildLiveProjectPromptDigest(projectId: string, activeDatasetId?: string): Promise<string | null> {
    const overview = this.engineering.getProjectOverview(projectId)
    const proj = overview.project
    const scenario = this.resolveProjectScenario(projectId)
    const thresholdEntries = Object.entries(proj.thresholds ?? {})
    const lines: string[] = [
      `[Active Engineering Project Context: "${proj.name}"]`,
      `- Scenario classification: tier="${scenario.tierLabelZh}" (${scenario.tier}), scenario="${scenario.nameZh}" (${scenario.id}), primaryStandard="${scenario.standardCode}", defaultReportTitle="${scenario.defaultReportTitleZh}".`,
      `- Project identity: name="${proj.name}", taskType=${proj.taskType ?? proj.monitoringType}, monitoringType=${proj.monitoringType}, unit=${proj.unit}, signConvention=${proj.signConvention}${
        proj.reportPeriod?.start || proj.reportPeriod?.end
          ? `, reportPeriod=${proj.reportPeriod.start ?? '?'} ~ ${proj.reportPeriod.end ?? '?'}`
          : ''
      }${thresholdEntries.length ? `, configuredThresholds={${thresholdEntries.map(([k, v]) => `${k}:${v}${proj.unit}`).join(', ')}}` : ''}.`
    ]

    if (overview.datasets.length > 0) {
      const ds =
        (activeDatasetId ? overview.datasets.find((candidate) => candidate.id === activeDatasetId) : undefined) ??
        overview.datasets[0]!
      const blocking = ds.findings.filter((f) => f.status === 'open' && f.severity === 'blocking').length
      const warnings = ds.findings.filter((f) => f.status === 'open' && f.severity === 'warning').length
      lines.push(
        `- Imported monitoring datasets (${overview.datasets.length}): active="${ds.sourceFileName}" (${ds.observationCount} observations, ${ds.rowCount} rows, status=${ds.status}, timeRange=${ds.timeRange.start ?? '?'} ~ ${ds.timeRange.end ?? '?'}, openBlocking=${blocking}, openWarnings=${warnings}).`
      )
      const latestAnalysis = overview.analyses.find((a) => a.datasetId === ds.id) ?? overview.analyses[0]
      if (latestAnalysis) {
        const alertPts = latestAnalysis.results.filter((r) => ['warning', 'alarm', 'control'].includes(r.thresholdStatus))
        lines.push(
          `- Latest deterministic monitoring analysis: ${latestAnalysis.results.length} evaluated points, ${alertPts.length} warning/alarm/control points${
            alertPts.length > 0
              ? ` (${alertPts
                  .slice(0, 8)
                  .map(
                    (r) =>
                      `${r.monitoringItem}/${r.point}: current=${r.currentValue ?? 'n/a'}${r.unit ?? proj.unit}, cumulative=${r.cumulativeChange ?? 'n/a'}${r.unit ?? proj.unit}, rate=${r.changeRate ?? 'n/a'}/d, status=${r.thresholdStatus}`
                  )
                  .join('; ')})`
              : ''
          }.`
        )
      }
    }

    const controlDigest = await this.controlPackagePromptDigest(projectId)
    if (controlDigest) {
      lines.push(controlDigest)
    } else {
      const networks = this.survey?.listNetworks(projectId) ?? []
      const adjustments = this.survey?.listAdjustments(projectId) ?? []
      if (networks.length > 0) {
        const net = networks[0]!
        lines.push(
          `- Imported survey networks (${networks.length}): active=${net.networkType}, points=${net.knownPoints.length + net.unknownPoints.length}, observations=${net.observations.length}, datum=${net.coordinateSystem ?? 'undeclared'} / ${net.verticalDatum ?? 'undeclared'}, qualityStatus=${net.qualityStatus}, adjustments=${adjustments.length}.`
        )
      }
    }

    return lines.join('\n')
  }

  async addWatchDraft(input: { projectId: string; name: string; expression: string; enabled?: boolean; idempotencyKey?: string }): Promise<EngineeringWatchRule> {
    const project = this.engineering.getProject(input.projectId)
    if (!project) throw new Error(`engineering project not found: ${input.projectId}`)
    this.loadWatchDrafts(input.projectId, project.workspace)
    const existing = this.watchDrafts.get(input.projectId) ?? []
    if (input.idempotencyKey) {
      const replay = existing.find((rule) => rule.id === `watch_${input.idempotencyKey}`)
      if (replay) return replay
    }
    const rule = EngineeringWatchRuleV1.parse({
      schemaVersion: 1,
      id: input.idempotencyKey ? `watch_${input.idempotencyKey}` : `watch_${cryptoRandomId()}`,
      projectId: input.projectId,
      name: input.name.trim(),
      expression: input.expression.trim(),
      enabled: input.enabled ?? true,
      revision: 1,
      updatedAt: this.nowIso()
    })
    this.watchDrafts.set(input.projectId, [...existing, rule].slice(-20))
    await this.persistWatchDrafts(input.projectId, project.workspace)
    return rule
  }

  snapshot(projectId: string): EngineeringContextSnapshotV1 {
    const overview = this.engineering.getProjectOverview(projectId)
    const surveyNetworks = this.survey?.listNetworks(projectId).slice(0, MAX_SURVEY_NETWORKS) ?? []
    const surveyAdjustments = this.survey?.listAdjustments(projectId).slice(0, MAX_SURVEY_ADJUSTMENTS) ?? []
    this.loadWatchDrafts(projectId, overview.project.workspace)
    const base: Omit<EngineeringContextSnapshotV1, 'contextHash'> = {
      schemaVersion: 1,
      projectId: overview.project.id,
      projectRevision: overview.project.revision,
      generatedAt: this.nowIso(),
      project: {
        name: overview.project.name,
        ...(overview.project.taskType ? { taskType: overview.project.taskType } : {}),
        ...(overview.project.taskContext ? { taskContext: overview.project.taskContext } : {}),
        monitoringType: overview.project.monitoringType,
        unit: overview.project.unit,
        reportPeriod: overview.project.reportPeriod,
        thresholds: overview.project.thresholds
      },
      datasets: overview.datasets.slice(0, MAX_DATASETS).map((dataset) => ({
        id: dataset.id,
        sourceFileName: dataset.sourceFileName,
        sourceFileHash: dataset.sourceFileHash,
        rowCount: dataset.rowCount,
        observationCount: dataset.observationCount,
        status: dataset.status,
        revision: dataset.revision,
        findings: dataset.findings.slice(0, MAX_FINDINGS_PER_DATASET).map((finding) => ({
          code: finding.code,
          severity: finding.severity,
          status: finding.status,
          message: finding.message,
          ...(finding.row ? { row: finding.row } : {})
        }))
      })),
      analyses: overview.analyses.slice(0, MAX_ANALYSES).map((analysis) => ({
        id: analysis.id,
        datasetId: analysis.datasetId,
        algorithmVersion: analysis.algorithmVersion,
        resultCount: analysis.results.length,
        inputHash: analysis.inputHash
      })),
      runs: overview.runs.slice(0, MAX_RUNS).map((run) => ({
        id: run.id,
        status: run.status,
        datasetId: run.datasetId,
        ...(run.analysisId ? { analysisId: run.analysisId } : {}),
        revision: run.revision,
        updatedAt: run.updatedAt
      })),
      surveyNetworks: surveyNetworks.map((network) => ({
        id: network.id,
        networkType: network.networkType,
        ...(network.transformType ? { transformType: network.transformType } : {}),
        coordinateSystem: network.coordinateSystem,
        verticalDatum: network.verticalDatum,
        pointCount: network.knownPoints.length + network.unknownPoints.length,
        observationCount: network.observations.length,
        qualityStatus: network.qualityStatus,
        revision: network.revision,
        ...(network.inputAttachmentHash ? { inputAttachmentHash: network.inputAttachmentHash } : {}),
        ...(network.observationEpoch ? { observationEpoch: network.observationEpoch } : {})
      })),
      surveyAdjustments: surveyAdjustments.map((adjustment) => ({
        id: adjustment.run.id,
        networkId: adjustment.run.networkId,
        status: adjustment.run.status,
        revision: adjustment.run.revision,
        ...(adjustment.result?.strategyId ? { strategyId: adjustment.result.strategyId } : {}),
        algorithmVersion: adjustment.run.algorithmVersion,
        inputHash: adjustment.run.inputHash,
        ...(adjustment.result ? {
          validation: adjustment.result.validation,
          observationCount: adjustment.result.observationCount,
          unknownCount: adjustment.result.unknownCount,
          degreesOfFreedom: adjustment.result.degreesOfFreedom
        } : {}),
        sourceAdmission: currentSurveyAdjustmentAdmission(adjustment.rawSourceIntegrity, adjustment.sourceEligibility)
      })),
      citations: overview.manifests.flatMap((manifest) => manifest.citations).slice(0, MAX_CITATIONS).map((citation) => ({
        id: citation.id,
        source: citation.source,
        sourceType: citation.sourceType,
        ...(citation.locator ? { locator: citation.locator } : {})
      })),
      watchDrafts: (this.watchDrafts.get(projectId) ?? []).slice(0, 20)
    }
    return { ...base, contextHash: hashContext(base) }
  }

  workspace(projectId: string): string {
    return this.engineering.getProjectOverview(projectId).project.workspace
  }

  conversationEvidence(projectId: string, selection?: EngineeringEvidenceSelectionV1): unknown {
    const networks = this.survey?.listNetworks(projectId) ?? []
    const adjustments = this.survey?.listAdjustments(projectId) ?? []
    const selectedAdjustment = selection?.adjustmentId ? adjustments.find((item) => item.run.id === selection.adjustmentId) : undefined
    const networkId = selection?.networkId ?? selectedAdjustment?.run.networkId
    const network = networkId ? networks.find((item) => item.id === networkId) : undefined
    if (networkId && !network) throw new Error('network is not in the current Survey project')
    if (selection?.adjustmentId && (!selectedAdjustment || (network && selectedAdjustment.run.networkId !== network.id))) throw new Error('adjustment is not in the current Survey project/network')
    const needsNetwork = selection?.networkRevision !== undefined || selection?.sourceSha256 !== undefined || selection?.observationId !== undefined || selection?.sourceRecordId !== undefined || selection?.pointId !== undefined || selection?.diagnosticIndex !== undefined
    if (needsNetwork && !network) throw new Error('exact record selection requires a project-scoped network or adjustment')
    if (selection?.networkRevision !== undefined && network?.revision !== selection.networkRevision) throw new Error('selected network revision is stale; refresh the evidence')
    if (selection?.sourceSha256 !== undefined && network?.sourceFile?.sha256 !== selection.sourceSha256) throw new Error('selected source hash does not match the network')
    const observation = selection?.observationId ? network?.observations.find(item => item.id === selection.observationId) : undefined
    if (selection?.observationId && !observation) throw new Error('observation is not in the selected network')
    if (selection?.sourceRecordId && observation && observation.sourceRecordId !== selection.sourceRecordId) throw new Error('raw-record anchor does not match the selected observation')
    if (selection?.observationId && selectedAdjustment?.result && !selectedAdjustment.result.observations.some(item => item.observationId === selection.observationId)) throw new Error('observation is not in the selected adjustment result')
    const sourceRecordId = selection?.sourceRecordId ?? observation?.sourceRecordId
    const anchors = sourceRecordId ? (network?.sourceFile?.records ?? network?.sourceFile?.rawRecordAnchors ?? []).filter(item => item.id === sourceRecordId) : []
    if (sourceRecordId && anchors.length !== 1) throw new Error('raw-record anchor is missing or ambiguous in the selected source')
    const point = selection?.pointId ? [...(network?.knownPoints ?? []), ...(network?.unknownPoints ?? [])].find(item => item.id === selection.pointId) : undefined
    if (selection?.pointId && !point) throw new Error('point is not in the selected network')
    const diagnostic = selection?.diagnosticIndex !== undefined ? network?.sourceFile?.diagnostics[selection.diagnosticIndex] : undefined
    if (selection?.diagnosticIndex !== undefined && !diagnostic) throw new Error('diagnostic is not in the selected source')
    const overview = this.engineering.getProjectOverview(projectId)
    const manifest = selection?.manifestId ? overview.manifests.find(item => item.id === selection.manifestId) : undefined
    if (selection?.manifestId && !manifest) throw new Error('manifest is not in the current Survey project')
    if (manifest && selection?.runId && manifest.runId !== selection.runId) throw new Error('manifest does not match the selected run')
    const preview = selection?.runId && !manifest ? this.engineering.getPreviewEvidence(projectId, selection.runId) : undefined
    if (selection?.runId && !manifest && !preview) throw new Error('preview is not in the current Survey project')
    const outputs = manifest?.outputs ?? preview?.files
    const selectedOutputs = selection?.outputSha256 ? outputs?.filter(item => item.sha256 === selection.outputSha256).slice(0, 20) : outputs?.slice(0, 20)
    if (selection?.outputSha256 && !selectedOutputs?.length) throw new Error('output hash is not in the selected manifest or preview')
    const pkgOverview = this.survey?.getControlPackageOverview?.(projectId)
    const pkg = pkgOverview?.package ?? null
    const scenario = this.resolveProjectScenario(projectId)
    return {
      context: this.snapshot(projectId),
      scenario: {
        id: scenario.id,
        tier: scenario.tier,
        tierLabelZh: scenario.tierLabelZh,
        nameZh: scenario.nameZh,
        standardCode: scenario.standardCode,
        defaultReportTitleZh: scenario.defaultReportTitleZh,
        enableHsrCpiiiTables: scenario.enableHsrCpiiiTables
      },
      ...(pkg
        ? {
            controlNetworkPackage: {
              projectFolderName: pkg.projectFolderName,
              archiveRootRelativePath: pkg.archiveRootRelativePath ?? pkg.projectFolderName,
              archiveFilesIndex: (pkg.archiveFiles ?? []).slice(0, 40).map((f) => ({
                category: f.category,
                fileName: f.fileName,
                relativePath: f.relativePath
              })),
              detectedFormats: pkg.detectedFormats ?? [],
              activeDomain: pkg.activeDomain ?? 'plane',
              hasPlaneNetwork: Boolean(pkg.hasPlaneNetwork),
              hasHeightNetwork: Boolean(pkg.hasHeightNetwork),
              planeGradePreset: pkg.planeGradePreset ?? pkg.tolerancePreset,
              heightGradePreset: pkg.heightGradePreset,
              knownPoints: (pkg.planeKnownPoints ?? []).slice(0, 40),
              heightBenchmarks: (pkg.heightBenchmarks ?? []).slice(0, 40),
              stationChecksSummary: (pkg.stationChecks ?? []).slice(0, 60).map((s) => ({
                stationId: s.stationId,
                fileName: s.fileName,
                observedRounds: s.observedRounds,
                observedDirections: s.observedDirections,
                maxHalfRoundZeroClosureArcSec: s.maxHalfRoundZeroClosureArcSec,
                maxTwoCSpreadArcSec: s.maxTwoCSpreadArcSec,
                maxIndexSpreadArcSec: s.maxIndexSpreadArcSec,
                maxDirectionSpreadArcSec: s.maxDirectionSpreadArcSec,
                maxDistanceSpreadMm: s.maxDistanceSpreadMm,
                passed: s.passed,
                exceededChecks: s.exceededChecks
              })),
              planeSummary: pkg.planeSolution
                ? {
                    datumMode: pkg.planeSolution.datumMode,
                    hvceEnabled: pkg.planeSolution.hvceEnabled,
                    robustIgg3Enabled: pkg.planeSolution.robustIgg3Enabled,
                    observationCount: pkg.planeSolution.observationCount,
                    unknownPointCount: pkg.planeSolution.unknownPointCount,
                    degreesOfFreedom: pkg.planeSolution.degreesOfFreedom,
                    sigma0: pkg.planeSolution.sigma0,
                    weakestPoint: pkg.planeSolution.weakestPoint,
                    weakestAdjacentPair: pkg.planeSolution.weakestAdjacentPair,
                    weakestRelativeEdge: pkg.planeSolution.weakestRelativeEdge,
                    outlierCount: pkg.planeSolution.outlierCount,
                    tb10601ResidualCheck: pkg.planeSolution.tb10601ResidualCheck ?? null,
                    freeComparison: pkg.planeSolution.freeComparison ?? null,
                    closures: (pkg.planeSolution.closures ?? []).slice(0, 12),
                    topWeakestPoints: [...pkg.planeSolution.points]
                      .filter((p) => !p.isFixed)
                      .sort((a, b) => b.mpMm - a.mpMm)
                      .slice(0, 12)
                      .map((p) => ({
                        id: p.id,
                        role: p.role,
                        x: p.x,
                        y: p.y,
                        mxMm: p.mxMm,
                        myMm: p.myMm,
                        mpMm: p.mpMm,
                        ellipseMajorMm: p.ellipseMajorMm
                      })),
                    topExceededObservations: [...pkg.planeSolution.observations]
                      .filter((o) => o.outlier || o.residualPassed === false || Math.abs(o.baardaW) >= 2.0)
                      .sort((a, b) => Math.abs(b.baardaW) - Math.abs(a.baardaW))
                      .slice(0, 15)
                      .map((o) => ({
                        id: o.id,
                        type: o.type,
                        station: o.station,
                        target: o.target,
                        residual: o.residual,
                        unit: o.unit,
                        baardaW: o.baardaW,
                        residualLimit: o.residualLimit,
                        residualPassed: o.residualPassed,
                        outlier: o.outlier
                      }))
                  }
                : null,
              heightSummary: pkg.heightSolution
                ? {
                    datumMode: pkg.heightSolution.datumMode,
                    weightingMode: pkg.heightSolution.weightingMode,
                    observationCount: pkg.heightSolution.observationCount,
                    unknownPointCount: pkg.heightSolution.unknownPointCount,
                    degreesOfFreedom: pkg.heightSolution.degreesOfFreedom,
                    totalRouteLengthKm: pkg.heightSolution.totalRouteLengthKm,
                    unitWeightMuMm: pkg.heightSolution.unitWeightMuMm,
                    unitWeightLabel: pkg.heightSolution.unitWeightLabel,
                    accidentalPerKmMm: pkg.heightSolution.accidentalPerKmMm,
                    weakestPoint: pkg.heightSolution.weakestPoint,
                    outlierCount: pkg.heightSolution.outlierCount,
                    freeComparison: pkg.heightSolution.freeComparison ?? null,
                    closures: (pkg.heightSolution.closures ?? []).slice(0, 12),
                    topWeakestPoints: [...pkg.heightSolution.points]
                      .filter((p) => !p.isFixed)
                      .sort((a, b) => b.mhMm - a.mhMm)
                      .slice(0, 12)
                      .map((p) => ({
                        id: p.id,
                        height: p.height,
                        mhMm: p.mhMm
                      })),
                    topExceededObservations: [...pkg.heightSolution.observations]
                      .filter((o) => o.outlier || Math.abs(o.baardaW) >= 2.0)
                      .sort((a, b) => Math.abs(b.baardaW) - Math.abs(a.baardaW))
                      .slice(0, 12)
                      .map((o) => ({
                        id: o.id,
                        from: o.from,
                        to: o.to,
                        residualMm: o.residualMm,
                        baardaW: o.baardaW,
                        outlier: o.outlier
                      }))
                  }
                : null,
              smartDiagnostics: pkg.smartDiagnostics ?? null,
              hsrLayoutAudit: pkg.hsrLayoutAudit
                ? {
                    overallPassed: pkg.hsrLayoutAudit.overallPassed,
                    pairCount: pkg.hsrLayoutAudit.pairCount,
                    maxPairMileageDiffM: pkg.hsrLayoutAudit.maxPairMileageDiffM,
                    maxCpiiiSightDistanceM: pkg.hsrLayoutAudit.maxCpiiiSightDistanceM,
                    minInteriorStationRedundancy: pkg.hsrLayoutAudit.minInteriorStationRedundancy,
                    planarKnownTieCount: pkg.hsrLayoutAudit.planarKnownTieCount,
                    heightBenchmarkCount: pkg.hsrLayoutAudit.heightBenchmarkCount
                  }
                : null,
              thirdSideCheck: pkg.thirdSideCheck
                ? {
                    evaluatedPairCount: pkg.thirdSideCheck.evaluatedPairCount,
                    exceededPairCount: pkg.thirdSideCheck.exceededPairCount,
                    maxSpreadMm: pkg.thirdSideCheck.maxSpreadMm,
                    limitMm: pkg.thirdSideCheck.limitMm,
                    passed: pkg.thirdSideCheck.passed,
                    suspectBlunders: pkg.thirdSideCheck.suspectBlunders.slice(0, 12)
                  }
                : null,
              cpiiiLevelingSpecialCheck: pkg.cpiiiLevelingSpecialCheck
                ? {
                    roundTripCount: pkg.cpiiiLevelingSpecialCheck.roundTripCount,
                    leftRightSegmentCount: pkg.cpiiiLevelingSpecialCheck.leftRightSegmentCount,
                    exceededCount: pkg.cpiiiLevelingSpecialCheck.exceededCount,
                    passed: pkg.cpiiiLevelingSpecialCheck.passed
                  }
                : null,
              sectionOverlapSummary: pkg.sectionOverlapSummary
                ? {
                    overallPassed: pkg.sectionOverlapSummary.overallPassed,
                    maxAbsDxMm: pkg.sectionOverlapSummary.maxAbsDxMm,
                    maxAbsDyMm: pkg.sectionOverlapSummary.maxAbsDyMm,
                    maxAbsDhMm: pkg.sectionOverlapSummary.maxAbsDhMm,
                    conclusionZh: pkg.sectionOverlapSummary.conclusionZh
                  }
                : null,
              dualProjectionZoneSummary: pkg.dualProjectionZoneSummary ?? null,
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
              homogeneousUpdateSummary: pkg.homogeneousUpdateSummary ?? null,
              reportProfile: pkg.reportProfile ?? null,
              reportVerdict: pkg.reportVerdict ?? null
            }
          }
        : {}),
      ...(observation ? { selectedObservation: observation } : {}),
      ...(anchors[0] ? { selectedRawRecord: { ...anchors[0], rawSnippet: anchors[0].rawSnippet?.slice(0, 2000), snippetTruncated: (anchors[0].rawSnippet?.length ?? 0) > 2000 } } : {}),
      ...(point ? { selectedPoint: point } : {}),
      ...(diagnostic ? { selectedDiagnostic: diagnostic } : {}),
      ...(outputs ? { selectedDelivery: {
        manifestId: manifest?.id, runId: manifest?.runId ?? preview?.run.id,
        reviewStatus: manifest?.reviewStatus ?? 'draft', verification: 'recorded-metadata-only',
        outputCount: outputs.length, outputs: selectedOutputs
      } } : {}),
      evidence: this.evidence(projectId).slice(0, 20),
      ...(network ? { selectedNetwork: {
        id: network.id, networkType: network.networkType, revision: network.revision,
        source: network.sourceFile ? { sha256: network.sourceFile.sha256, parserId: network.sourceFile.parserId, parserVersion: network.sourceFile.parserVersion, parserSourceHash: network.sourceFile.parserSourceHash } : undefined,
        observationCount: network.observations.length, observations: network.observations.slice(0, 20),
        pointCount: network.knownPoints.length + network.unknownPoints.length,
        points: [...network.knownPoints, ...network.unknownPoints].slice(0, 20)
      } } : {}),
      adjustments: (selectedAdjustment ? [selectedAdjustment] : adjustments.filter((item) => !network || item.run.networkId === network.id)).slice(0, 5).map(({ run, result, rawSourceIntegrity, sourceEligibility }) => ({
        runId: run.id, networkId: run.networkId, inputHash: run.inputHash,
        sourceAdmission: currentSurveyAdjustmentAdmission(rawSourceIntegrity, sourceEligibility),
        ...(result ? {
          validation: result.validation, algorithmVersion: result.algorithmVersion,
          closure: result.closure, closureUnits: result.closureUnits,
          ...surveyAiAdjustmentSemantics(result, this.survey?.getProfessionalReview?.(run.id)),
          linearUnit: result.linearUnit, angularUnit: result.angularUnit,
          varianceFactorEstimated: result.varianceFactorEstimated,
          statisticalSummary: result.statisticalSummary ?? null,
          degreesOfFreedom: result.degreesOfFreedom,
          qualityFindings: result.qualityFindings.slice(0, 20),
          residuals: selection?.observationId ? result.observations.filter(item => item.observationId === selection.observationId).slice(0, 20) : result.observations.slice(0, 20),
          ...(selection?.pointId ? { selectedAdjustedPoint: result.points.find(item => item.id === selection.pointId) } : {}),
          residualCount: result.observations.length
        } : {})
      }))
    }
  }

  private loadWatchDrafts(projectId: string, workspace: string): void {
    if (this.loadedWatchProjects.has(projectId)) return
    this.loadedWatchProjects.add(projectId)
    try {
      const parsed = JSON.parse(readFileSync(join(workspace, '.workwise', 'engineering', 'watch-drafts.json'), 'utf8')) as unknown
      if (!Array.isArray(parsed)) return
      const rules = parsed.filter((item): item is EngineeringWatchRule => {
        try { EngineeringWatchRuleV1.parse(item); return true } catch { return false }
      }).filter((item) => item.projectId === projectId).slice(-20)
      this.watchDrafts.set(projectId, rules)
    } catch {
      /* A missing or damaged optional draft file must not block the project context. */
    }
  }

  private async persistWatchDrafts(projectId: string, workspace: string): Promise<void> {
    try {
      const directory = join(workspace, '.workwise', 'engineering')
      const allRules: EngineeringWatchRule[] = []
      try {
        const persisted = JSON.parse(readFileSync(join(directory, 'watch-drafts.json'), 'utf8')) as unknown
        if (Array.isArray(persisted)) {
          for (const item of persisted) {
            try { allRules.push(EngineeringWatchRuleV1.parse(item)) } catch { /* ignore malformed optional draft */ }
          }
        }
      } catch { /* first write */ }
      for (const rules of this.watchDrafts.values()) allRules.push(...rules)
      const deduped = [...new Map(allRules.map((rule) => [rule.id, rule])).values()]
      await atomicWriteFile(join(directory, 'watch-drafts.json'), JSON.stringify(deduped.slice(-100), null, 2))
    } catch {
      /* Draft persistence is best-effort; the active Runtime context remains usable. */
    }
  }

  evidence(projectId: string): EngineeringEvidenceCard[] {
    const snapshot = this.snapshot(projectId)
    const cards: EngineeringEvidenceCard[] = []
    for (const dataset of snapshot.datasets) {
      for (const finding of dataset.findings.slice(0, 20)) {
        cards.push(EngineeringEvidenceCardV1.parse({ schemaVersion: 1, id: `${dataset.id}:${finding.code}:${finding.row ?? 0}`, kind: 'finding', title: finding.code, summary: finding.message, sourceHash: dataset.sourceFileHash, locator: finding.row ? `row:${finding.row}` : undefined, createdAt: snapshot.generatedAt }))
      }
      cards.push(EngineeringEvidenceCardV1.parse({ schemaVersion: 1, id: dataset.id, kind: 'status', title: dataset.sourceFileName, summary: `${dataset.observationCount.toLocaleString()} 条观测 · ${dataset.status}`, sourceHash: dataset.sourceFileHash, createdAt: snapshot.generatedAt }))
    }
    for (const analysis of snapshot.analyses) {
      cards.push(EngineeringEvidenceCardV1.parse({ schemaVersion: 1, id: analysis.id, kind: 'trend', title: analysis.algorithmVersion, summary: `${analysis.resultCount.toLocaleString()} 条趋势与阈值分析结果`, sourceHash: analysis.inputHash, createdAt: snapshot.generatedAt }))
      cards.push(EngineeringEvidenceCardV1.parse({ schemaVersion: 1, id: `${analysis.id}:metric`, kind: 'metric', title: '分析覆盖范围', summary: `本次运行覆盖 ${analysis.resultCount.toLocaleString()} 个监测项/测点组合`, sourceHash: analysis.inputHash, createdAt: snapshot.generatedAt }))
    }
    for (const citation of snapshot.citations) cards.push(EngineeringEvidenceCardV1.parse({ schemaVersion: 1, id: citation.id, kind: 'citation', title: citation.sourceType, summary: citation.source, locator: citation.locator, createdAt: snapshot.generatedAt }))
    const manifests = this.engineering.getProjectOverview(projectId).manifests
    for (const manifest of manifests.slice(0, 10)) {
      for (const output of manifest.outputs.slice(0, 10)) cards.push(EngineeringEvidenceCardV1.parse({ schemaVersion: 1, id: `${manifest.id}:${output.path}`, kind: 'artifact', title: output.path.split('/').pop() ?? output.path, summary: `${output.mediaType} · ${output.sizeBytes.toLocaleString()} bytes · ${manifest.reviewStatus}`, sourceHash: output.sha256, locator: output.path, createdAt: manifest.finalizedAt ?? snapshot.generatedAt }))
    }
    return cards.slice(0, 100)
  }
}

function cryptoRandomId(): string {
  return randomUUID()
}
