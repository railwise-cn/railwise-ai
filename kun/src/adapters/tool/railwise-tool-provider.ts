import { createHash } from 'node:crypto'
import { surveyAdjustmentToolNetworks } from '../../engineering/engineering-plan-tools.js'
import type { EngineeringService } from '../../engineering/engineering-service.js'
import type { EngineeringSurveyAdjustmentAdmissionV1 } from '../../contracts/engineering-ai.js'
import type { SurveyAdjustmentRead, SurveyRawSourceIntegrity, SurveyService, SurveySourceEligibility } from '../../engineering/survey-service.js'
import type { CapabilityToolProvider } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import type { EngineeringAiOrchestrator } from '../../engineering/engineering-ai-orchestrator.js'
import { surveyAiAdjustmentSemantics } from '../../engineering/survey-ai-adjustment-semantics.js'
import { SurveyNetworkReimportRequest } from '../../contracts/survey.js'
import {
  SURVEY_STANDARDS_CATALOG_VERSION,
  extractSectionFromCitation,
  extractStandardCodesFromText,
  listSurveyStandards,
  querySurveyStandards,
  verifyStandardCitation,
  type SurveyStandardCategory
} from '../../engineering/survey-standards-catalog.js'
import { z } from 'zod'

/**
 * Compatibility bridge for the reviewed RailWise tool IDs. The aliases call
 * the same deterministic EngineeringService used by the GUI, so a model can
 * explain results without becoming the source of numeric truth.
 */
export function buildRailwiseToolProviders(service: EngineeringService, survey?: SurveyService, getPlanGate?: () => Pick<EngineeringAiOrchestrator, 'authorizeToolCall' | 'recordToolResult' | 'recordToolFailure'>): CapabilityToolProvider[] {
  const datasetSummary = (dataset: Awaited<ReturnType<EngineeringService['importDataset']>>) => ({
    id: dataset.id,
    projectId: dataset.projectId,
    sourceFileName: dataset.sourceFileName,
    sourceFileHash: dataset.sourceFileHash,
    rowCount: dataset.rowCount,
    observationCount: dataset.observationCount,
    status: dataset.status,
    revision: dataset.revision,
    unknownColumns: dataset.unknownColumns,
    findings: dataset.findings.map((finding) => ({ id: finding.id, code: finding.code, severity: finding.severity, status: finding.status, row: finding.row, message: finding.message, suggestion: finding.suggestion }))
  })
  const make = (
    name: string,
    description: string,
    inputSchema: Record<string, unknown>,
    execute: (args: Record<string, unknown>) => Promise<{ output: unknown; isError?: boolean }>,
    options: boolean | { approvedOnly?: boolean; aliasOf?: string } = false
  ) => {
    const approvedOnly = typeof options === 'boolean' ? options : options.approvedOnly === true
    const aliasOf = typeof options === 'object' ? options.aliasOf : undefined
    return LocalToolHost.defineTool({
      name,
      description,
      inputSchema,
      policy: 'auto',
      ...(aliasOf ? { aliasOf } : {}),
      ...(approvedOnly
        ? { shouldAdvertise: (context: { allowedToolNames?: readonly string[] }) => context.allowedToolNames?.includes(name) === true }
        : {
            shouldAdvertiseInCatalog: aliasOf
              ? (context) =>
                  context?.engineeringToolsActive !== false &&
                  context?.allowedToolNames?.includes(name) === true &&
                  context.allowedToolNames.includes(aliasOf) !== true
              : (context) =>
                  context?.engineeringToolsActive !== false ||
                  context?.allowedToolNames?.includes(name) === true
          }),
      execute: async (args, context) => {
        const gate = getPlanGate?.()
        const authorization = await gate?.authorizeToolCall(context.threadId, context.turnId, name, args)
        if (approvedOnly && !authorization) throw new Error('source reimport requires an approved engineering plan')
        try {
          const result = await execute(authorization?.parameters ?? args)
          if (authorization) {
            if (result.isError) gate!.recordToolFailure(authorization)
            else gate!.recordToolResult(authorization, result.output)
          }
          return result
        } catch (error) {
          if (authorization) gate!.recordToolFailure(authorization)
          throw error
        }
      }
    })
  }
  const analysis = async (args: Record<string, unknown>) => {
    if (typeof args.projectId !== 'string' || typeof args.datasetId !== 'string') return { output: { error: 'projectId and datasetId are required' }, isError: true }
    return { output: { analysis: service.createAnalysis({ projectId: args.projectId, datasetId: args.datasetId, expectedRevision: Number(args.expectedRevision ?? 0), idempotencyKey: String(args.idempotencyKey ?? `railwise-${args.datasetId}`) }) } }
  }
  const chart = async (args: Record<string, unknown>) => {
    if (typeof args.analysisId !== 'string') return { output: { error: 'analysisId is required' }, isError: true }
    return { output: { chart: await service.createChart({ analysisId: args.analysisId, chartType: String(args.chartType ?? 'trend'), expectedRevision: 0, idempotencyKey: String(args.idempotencyKey ?? `railwise-chart-${args.analysisId}`) }) } }
  }
  const surveyNetworkSummary = (network: NonNullable<ReturnType<SurveyService['getNetwork']>>) => ({
    id: network.id,
    projectId: network.projectId,
    networkType: network.networkType,
    transformType: network.transformType,
    coordinateSystem: network.coordinateSystem,
    verticalDatum: network.verticalDatum,
    pointCount: network.knownPoints.length + network.unknownPoints.length,
    observationCount: network.observations.length,
    qualityStatus: network.qualityStatus,
    revision: network.revision,
    findings: network.findings.slice(0, 200).map((finding) => ({ code: finding.code, severity: finding.severity, status: finding.status, message: finding.message, suggestion: finding.suggestion, row: finding.row }))
  })
  const currentSurveyAdjustmentAdmission = (
    rawSourceIntegrity: SurveyRawSourceIntegrity | undefined,
    sourceEligibility: SurveySourceEligibility | undefined
  ): EngineeringSurveyAdjustmentAdmissionV1 => {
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
  const adjustmentSummary = (adjustment: ReturnType<SurveyService['createAdjustment']> & Pick<SurveyAdjustmentRead, 'rawSourceIntegrity' | 'sourceEligibility'>) => ({
    run: adjustment.run,
    result: {
      id: adjustment.result.id,
      networkId: adjustment.result.networkId,
      strategyId: adjustment.result.strategyId,
      transformType: adjustment.result.transformType,
      algorithmVersion: adjustment.result.algorithmVersion,
      validation: adjustment.result.validation,
      observationCount: adjustment.result.observationCount,
      unknownCount: adjustment.result.unknownCount,
      redundancy: adjustment.result.redundancy,
      degreesOfFreedom: adjustment.result.degreesOfFreedom,
      linearUnit: adjustment.result.linearUnit,
      angularUnit: adjustment.result.angularUnit,
      varianceFactorEstimated: adjustment.result.varianceFactorEstimated,
      statisticalSummary: adjustment.result.statisticalSummary ?? null,
      closure: adjustment.result.closure,
      closureUnits: adjustment.result.closureUnits,
      ...surveyAiAdjustmentSemantics(adjustment.result, survey?.getProfessionalReview(adjustment.run.id)),
      parameters: adjustment.result.parameters,
      parameterUnits: adjustment.result.parameterUnits,
      solverDiagnostics: adjustment.result.solverDiagnostics,
      points: adjustment.result.points.slice(0, 200),
      observations: adjustment.result.observations.slice(0, 200),
      qualityFindings: adjustment.result.qualityFindings.slice(0, 200),
      inputHash: adjustment.result.inputHash,
      createdAt: adjustment.result.createdAt
    },
    boundedOutput: {
      pointsReturned: Math.min(adjustment.result.points.length, 200),
      pointsTotal: adjustment.result.points.length,
      observationsReturned: Math.min(adjustment.result.observations.length, 200),
      observationsTotal: adjustment.result.observations.length,
      covarianceStored: Boolean(adjustment.result.covariance?.length)
    },
    // Result validation is immutable historical evidence. This current state
    // is what governs whether the result may be used by a new operation.
    sourceAdmission: currentSurveyAdjustmentAdmission(adjustment.rawSourceIntegrity, adjustment.sourceEligibility)
  })
  const validateSurveyNetwork = async (args: Record<string, unknown>) => {
    if (!survey || typeof args.networkId !== 'string') return { output: { error: 'survey validation is unavailable; networkId is required' }, isError: true }
    try {
      const network = survey.validateNetwork(args.networkId, { expectedRevision: Number(args.expectedRevision ?? 0), idempotencyKey: String(args.idempotencyKey ?? `railwise-validate-${args.networkId}`) })
      return { output: { network: surveyNetworkSummary(network) }, ...(network.qualityStatus === 'blocked' ? { isError: true } : {}) }
    } catch (error) { return { output: { error: error instanceof Error ? error.message : String(error) }, isError: true } }
  }
  const readSurveyAdjustment = async (args: Record<string, unknown>) => {
    if (!survey || typeof args.networkId !== 'string') return { output: { error: 'survey adjustment read is unavailable; networkId is required' }, isError: true }
    const network = survey.getNetwork(args.networkId)
    if (!network) return { output: { error: `survey network not found: ${args.networkId}` }, isError: true }
    const stored = typeof args.adjustmentId === 'string' ? survey.getAdjustment(args.adjustmentId) : survey.listAdjustments(network.projectId).find((candidate) => candidate.run.networkId === network.id)
    if (!stored?.result || stored.run.networkId !== network.id || stored.run.projectId !== network.projectId) return { output: { error: `survey adjustment not found for network: ${network.id}` }, isError: true }
    return { output: adjustmentSummary({
      run: stored.run,
      result: stored.result,
      rawSourceIntegrity: stored.rawSourceIntegrity,
      sourceEligibility: stored.sourceEligibility
    }) }
  }
  const adjustmentFor = (allowedTypes?: readonly string[]) => async (args: Record<string, unknown>) => {
    if (!survey || typeof args.networkId !== 'string') return { output: { error: 'survey adjustment is unavailable; networkId is required' }, isError: true }
    try {
      const network = survey.getNetwork(args.networkId)
      if (!network) return { output: { error: `survey network not found: ${args.networkId}` }, isError: true }
      if (allowedTypes && !allowedTypes.includes(network.networkType)) {
        return { output: { error: `tool does not support ${network.networkType}; expected ${allowedTypes.join(', ')}` }, isError: true }
      }
      const created = survey.createAdjustment({ networkId: args.networkId, expectedRevision: Number(args.expectedRevision ?? 0), method: typeof args.method === 'string' ? args.method : undefined, idempotencyKey: String(args.idempotencyKey ?? `railwise-adjustment-${args.networkId}`) })
      const current = survey.getAdjustment(created.run.id)
      return {
        output: adjustmentSummary({
          ...created,
          rawSourceIntegrity: current?.rawSourceIntegrity,
          sourceEligibility: current?.sourceEligibility
        }),
        ...(created.run.status !== 'completed' || created.result.validation !== 'valid' ? { isError: true } : {})
      }
    } catch (error) { return { output: { error: error instanceof Error ? error.message : String(error) }, isError: true } }
  }
  const report = async (args: Record<string, unknown>) => {
    if (typeof args.projectId !== 'string') return { output: { error: 'projectId is required' }, isError: true }
    const adjustmentIds = Array.isArray(args.adjustmentIds) ? args.adjustmentIds.filter((id): id is string => typeof id === 'string') : undefined
    const deformationIds = Array.isArray(args.deformationIds) ? args.deformationIds.filter((id): id is string => typeof id === 'string') : undefined
    return { output: await service.previewReport({ projectId: args.projectId, datasetId: args.datasetId, ...(typeof args.analysisId === 'string' ? { analysisId: args.analysisId } : {}), ...(adjustmentIds?.length ? { adjustmentIds } : {}), ...(deformationIds?.length ? { deformationIds } : {}), expectedRevision: Number(args.expectedRevision ?? 0), idempotencyKey: String(args.idempotencyKey ?? `railwise-report-${createHash('sha256').update(JSON.stringify([args.projectId, args.datasetId, args.analysisId, adjustmentIds, deformationIds])).digest('hex')}`) }) }
  }
  const reportSchema = { type: 'object', properties: { projectId: { type: 'string' }, datasetId: { type: 'string' }, analysisId: { type: 'string' }, adjustmentIds: { type: 'array', items: { type: 'string' } }, deformationIds: { type: 'array', items: { type: 'string' } }, expectedRevision: { type: 'integer' } }, required: ['projectId'], anyOf: [{ required: ['datasetId'] }, { required: ['adjustmentIds'], properties: { adjustmentIds: { minItems: 1 } } }, { required: ['deformationIds'], properties: { deformationIds: { minItems: 1 } } }] }
  const tools = [
    make('survey_network_reimport', 'Only after explicit plan approval, reimport the authenticated saved original source as a NEW leveling/height-control network with the user-declared height datum and one known starting-point height. Preserve the old network/results. No new observations, raw bytes, file paths or calculated values may be supplied. Bind later networkId/expectedRevision to this step network.id/network.revision.', z.toJSONSchema(SurveyNetworkReimportRequest.omit({ idempotencyKey: true })), async args => {
      if (!survey) return { output: { error: 'survey source reimport is unavailable' }, isError: true }
      return { output: { network: surveyNetworkSummary(await survey.reimportHeightNetwork(args)) } }
    }, true),
    make('monitoring_csv', 'Normalize a managed monitoring dataset without sending raw rows to a model.', { type: 'object', properties: { projectId: { type: 'string' }, datasetId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['projectId', 'datasetId'] }, analysis),
    make('railwise.monitoring_csv', 'RailWise namespaced alias for monitoring_csv.', { type: 'object', properties: { projectId: { type: 'string' }, datasetId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['projectId', 'datasetId'] }, analysis, { aliasOf: 'monitoring_csv' }),
    make('deformation_rate', 'Calculate deterministic monitoring change rates and trends.', { type: 'object', properties: { projectId: { type: 'string' }, datasetId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['projectId', 'datasetId'] }, analysis),
    make('railwise.deformation_rate', 'RailWise namespaced alias for deformation_rate.', { type: 'object', properties: { projectId: { type: 'string' }, datasetId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['projectId', 'datasetId'] }, analysis, { aliasOf: 'deformation_rate' }),
    make('monitoring_data_first_check', 'Run deterministic quality checks for a monitoring dataset.', { type: 'object', properties: { datasetId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['datasetId'] }, async (args) => ({ output: { dataset: datasetSummary(service.validateDataset({ datasetId: args.datasetId, expectedRevision: Number(args.expectedRevision ?? 0), idempotencyKey: String(args.idempotencyKey ?? `railwise-check-${args.datasetId}`) })) } })),
    make('railwise.monitoring_data_first_check', 'RailWise namespaced alias for monitoring_data_first_check.', { type: 'object', properties: { datasetId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['datasetId'] }, async (args) => ({ output: { dataset: datasetSummary(service.validateDataset({ datasetId: args.datasetId, expectedRevision: Number(args.expectedRevision ?? 0), idempotencyKey: String(args.idempotencyKey ?? `railwise-check-${args.datasetId}`) })) } }), { aliasOf: 'monitoring_data_first_check' }),
    make('chart_generator', 'Generate a validated SVG monitoring trend chart.', { type: 'object', properties: { analysisId: { type: 'string' }, chartType: { type: 'string' } }, required: ['analysisId'] }, chart),
    make('railwise.chart_generator', 'RailWise namespaced alias for chart_generator.', { type: 'object', properties: { analysisId: { type: 'string' }, chartType: { type: 'string' } }, required: ['analysisId'] }, chart, { aliasOf: 'chart_generator' }),
    make('report_export', 'Export DOCX/PDF/XLSX from a monitoring dataset or selected survey results. Survey-only delivery does not require monitoring data.', reportSchema, report),
    make('railwise.report_export', 'RailWise namespaced alias for report_export.', reportSchema, report, { aliasOf: 'report_export' }),
    make('excel_export', 'Export the XLSX evidence package from a monitoring dataset or selected survey results.', reportSchema, report),
    make('railwise.excel_export', 'RailWise namespaced alias for excel_export.', reportSchema, report, { aliasOf: 'excel_export' }),
    make(
      'standard_query',
      'Query the verified offline rail-transit and surveying standards catalog (TB 10601-2022, TB 10101-2018, GB/T 50308-2017, GB 50911-2013, CJJ/T 202-2013, GB 50026-2020, GB 50497-2019, GB/T 12897-2006, GB/T 12898-2009, JGJ 8-2016, GB/T 24356-2023). Flags superseded norms such as GB 50026-2007 and never fabricates unlisted clauses.',
      {
        type: 'object',
        properties: {
          source: { type: 'string', description: 'Standard code, citation text, or search query (backward-compatible).' },
          query: { type: 'string', description: 'Keyword query in Chinese or English.' },
          keywords: { type: 'array', items: { type: 'string' }, description: 'Optional keyword list.' },
          code: { type: 'string', description: 'Optional standard code filter (e.g., TB 10601-2022, GB 50026-2020).' },
          section: { type: 'string', description: 'Optional exact clause/section locator (e.g., 3.6.7).' },
          category: { type: 'string', description: 'Optional standard category filter.' },
          mandatoryOnly: { type: 'boolean', description: 'Return only mandatory clauses when true.' },
          limit: { type: 'integer', minimum: 1, maximum: 20 }
        }
      },
      async (args) => {
        const rawSource = typeof args.source === 'string' ? args.source.trim() : ''
        const rawQuery = typeof args.query === 'string' ? args.query.trim() : ''
        const rawCode = typeof args.code === 'string' ? args.code.trim() : ''
        const rawSection = typeof args.section === 'string' ? args.section.trim() : ''
        const keywords = Array.isArray(args.keywords)
          ? args.keywords.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          : undefined
        const category = typeof args.category === 'string' ? (args.category.trim() as SurveyStandardCategory) : undefined
        const mandatoryOnly = args.mandatoryOnly === true
        const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : undefined

        if (!rawSource && !rawQuery && !rawCode && !category && !keywords?.length && !mandatoryOnly) {
          const catalog = listSurveyStandards()
          return {
            output: {
              catalogVersion: catalog.catalogVersion,
              status: 'listed',
              catalog
            }
          }
        }

        const sourceCodes = extractStandardCodesFromText(rawSource || rawQuery)
        const targetCode = rawCode || (sourceCodes.length === 1 ? sourceCodes[0] : '')
        const targetSection = rawSection || extractSectionFromCitation(rawSource || rawQuery)
        const verification = targetCode ? verifyStandardCitation({ code: targetCode, ...(targetSection ? { section: targetSection } : {}) }) : undefined

        const searchResult = querySurveyStandards({
          query: rawQuery || (rawSource && rawSource !== targetCode ? rawSource : undefined),
          keywords,
          code: targetCode || undefined,
          category,
          mandatoryOnly,
          limit
        })

        const topMatch = searchResult.matches[0]
        const status =
          verification?.status === 'superseded'
            ? 'superseded'
            : verification?.status === 'active'
              ? 'active'
              : verification && targetSection && verification.status === 'not_found'
                ? 'not_found'
                : topMatch
                  ? 'matched'
                  : 'not_found'

        const citeId = `cite_${createHash('sha256').update(JSON.stringify([rawSource, rawQuery, targetCode, targetSection, topMatch?.id ?? 'none'])).digest('hex').slice(0, 12)}`
        const citation = {
          id: citeId,
          sourceType: 'standard' as const,
          source: verification?.canonicalCitation ?? topMatch?.canonicalCitation ?? (rawSource || targetCode || rawQuery),
          normalizedCode: verification?.normalizedCode ?? topMatch?.code,
          locator: verification?.clause?.section ?? targetSection ?? topMatch?.section ?? (status === 'superseded' ? 'superseded-standard' : 'not-found-in-offline-catalog'),
          status,
          verified: status === 'active' || status === 'matched',
          ...(verification?.supersededBy ? { supersededBy: verification.supersededBy } : {}),
          ...(verification?.replacementSuggestion ? { replacementSuggestion: verification.replacementSuggestion } : {})
        }

        return {
          output: {
            catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
            status,
            citation,
            ...(verification ? { verification } : {}),
            ...(searchResult.supersededWarning ? { supersededWarning: searchResult.supersededWarning } : {}),
            totalMatches: searchResult.totalMatches,
            matches: searchResult.matches
          }
        }
      }
    ),
    make(
      'tool_norm_cite',
      'Verify and normalize a rail-transit or surveying standard citation against the offline standards catalog. Detects active vs superseded editions (e.g., GB 50026-2007 -> GB 50026-2020) and returns status=not_found without fabricating unverified clauses.',
      {
        type: 'object',
        properties: {
          source: { type: 'string', description: 'Citation text or standard code to verify and normalize.' },
          code: { type: 'string', description: 'Optional explicit standard code.' },
          section: { type: 'string', description: 'Optional explicit clause/section number.' }
        }
      },
      async (args) => {
        const rawSource = typeof args.source === 'string' ? args.source.trim() : ''
        const rawCode = typeof args.code === 'string' ? args.code.trim() : ''
        const rawSection = typeof args.section === 'string' ? args.section.trim() : ''
        const extracted = extractStandardCodesFromText(rawSource)
        const code = rawCode || extracted[0] || rawSource
        const section = rawSection || extractSectionFromCitation(rawSource)
        const verification = code
          ? verifyStandardCitation({ code, ...(section ? { section } : {}) })
          : {
              catalogVersion: SURVEY_STANDARDS_CATALOG_VERSION,
              queriedCode: '',
              normalizedCode: '',
              status: 'not_found' as const,
              verified: false,
              standardFound: false,
              message: '未提供有效的规范编号或引用文本。'
            }
        const citeId = `cite_${createHash('sha256').update(JSON.stringify([rawSource, verification.normalizedCode, section ?? ''])).digest('hex').slice(0, 12)}`
        return {
          output: {
            catalogVersion: verification.catalogVersion,
            verification,
            citation: {
              id: citeId,
              sourceType: verification.standardFound ? 'standard' : 'other',
              source: rawSource || code,
              normalizedCode: verification.normalizedCode,
              canonicalCitation: verification.canonicalCitation ?? null,
              ...(verification.queriedSection ? { section: verification.queriedSection } : {}),
              status: verification.status,
              verified: verification.verified,
              ...(verification.clause ? { clauseSummary: verification.clause.summary, tolerances: verification.clause.tolerances } : {}),
              ...(verification.supersededBy ? { supersededBy: verification.supersededBy } : {}),
              ...(verification.replacementSuggestion ? { replacementSuggestion: verification.replacementSuggestion } : {})
            }
          }
        }
      }
    ),
    make('survey_network_validate', 'Validate a bounded survey-network summary without running an adjustment or returning raw observations.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, validateSurveyNetwork),
    make('survey_adjustment_read', 'Read the latest bounded deterministic result for a survey network with current source-admission evidence. A historical-non-admissible result is readable evidence only and must not be used for a new calculation, deformation analysis, or formal delivery. Use recorded weightingSemantics and units: absolute prior models give dimensionless scales; relative leveling weights give m/m2 for the 1-m reference route. Missing legacy units remain unknown. Relative weights without redundancy provide no absolute point precision. Use statisticalSummary and each residualStatistic for method, scale, availability and scope. Screening threshold 3 is not a significance test or standards conformity. precision.passed is a legacy numerical flag only.', { type: 'object', properties: { networkId: { type: 'string' }, adjustmentId: { type: 'string' } }, required: ['networkId'] }, readSurveyAdjustment),
    make('survey_calculator', 'Adjust a leveling or height-control network deterministically. All observations must use one weighting basis: absolute prior sigma, relative route lengths, or an explicit equal-weight assumption when every route length is absent. Read recorded weightingSemantics and scale units; relative weights are not absolute prior precision and their normalized residuals are not sigma multiples.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' }, method: { type: 'string' } }, required: ['networkId'] }, adjustmentFor(surveyAdjustmentToolNetworks.survey_calculator)),
    make('control_network', 'Adjust a traverse, plane-control, triangulation or GNSS network through the shared survey Runtime.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor(surveyAdjustmentToolNetworks.control_network)),
    make('cpiii_adjustment', 'Adjust only a CPIII free-station or resection network deterministically.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor(surveyAdjustmentToolNetworks.cpiii_adjustment)),
    make('coord_transform', 'Run only a configured coordinate transformation network.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor(surveyAdjustmentToolNetworks.coord_transform)),
    make('distance_calculator', 'Use the survey Runtime distance reduction pipeline.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor()),
    make('angle_convert', 'Use the survey Runtime angle conversion and adjustment pipeline.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor()),
    make('railwise.survey_network_validate', 'RailWise alias for survey_network_validate.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, validateSurveyNetwork, { aliasOf: 'survey_network_validate' }),
    make('railwise.survey_adjustment_read', 'RailWise alias for survey_adjustment_read.', { type: 'object', properties: { networkId: { type: 'string' }, adjustmentId: { type: 'string' } }, required: ['networkId'] }, readSurveyAdjustment, { aliasOf: 'survey_adjustment_read' }),
    make('railwise.survey_calculator', 'RailWise alias for leveling and height-control adjustment.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor(surveyAdjustmentToolNetworks.survey_calculator), { aliasOf: 'survey_calculator' }),
    make('railwise.control_network', 'RailWise alias for traverse, plane-control, triangulation and GNSS adjustment.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor(surveyAdjustmentToolNetworks.control_network), { aliasOf: 'control_network' }),
    make('railwise.cpiii_adjustment', 'RailWise alias for CPIII adjustment.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor(surveyAdjustmentToolNetworks.cpiii_adjustment), { aliasOf: 'cpiii_adjustment' }),
    make('railwise.coord_transform', 'RailWise alias for coordinate transformation.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor(surveyAdjustmentToolNetworks.coord_transform), { aliasOf: 'coord_transform' }),
    make('railwise.distance_calculator', 'RailWise alias for distance_calculator.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor(), { aliasOf: 'distance_calculator' }),
    make('railwise.angle_convert', 'RailWise alias for angle_convert.', { type: 'object', properties: { networkId: { type: 'string' }, expectedRevision: { type: 'integer' } }, required: ['networkId'] }, adjustmentFor(), { aliasOf: 'angle_convert' })
  ]
  return [{ id: 'railwise', kind: 'built-in', enabled: true, available: true, tools }]
}
