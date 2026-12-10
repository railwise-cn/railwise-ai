import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SurveyService } from '../../engineering/survey-service.js'
import { importWorkwiseSurveyNetwork } from '../../engineering/survey-test-helpers.js'
import { EngineeringService } from '../../engineering/engineering-service.js'
import { EngineeringContextService } from '../../engineering/engineering-context-service.js'
import { EngineeringAiRepository } from '../../engineering/engineering-ai-repository.js'
import { EngineeringAiOrchestrator } from '../../engineering/engineering-ai-orchestrator.js'
import type { ToolHostContext } from '../../ports/tool-host.js'
import { buildEngineeringConversationTools, SURVEY_DETERMINISTIC_CONVERSATION_TOOLS } from './engineering-conversation-tools.js'
import { LocalToolHost } from './local-tool-host.js'

describe('Survey continuous conversation capabilities', () => {
  let survey: SurveyService
  let engineering: EngineeringService
  let repository: EngineeringAiRepository
  let orchestrator: EngineeringAiOrchestrator
  let host: LocalToolHost
  let context: ToolHostContext
  let projectId: string
  const thread = { domain: 'engineering', projectId: '', workspace: '', turns: [] as Array<{ id: string; status: string }> }
  const turns = { startTurn: vi.fn(), recordCompletedTurn: vi.fn() }
  const runTurn = vi.fn()
  const calculate = vi.fn(async () => ({ output: {} }))

  beforeEach(async () => {
    vi.clearAllMocks()
    const root = await mkdtemp(join(tmpdir(), 'survey-conversation-'))
    engineering = new EngineeringService({ rootDir: join(root, 'runtime') })
    projectId = engineering.createProject({ name: 'conversation', workspace: root, expectedRevision: 0, idempotencyKey: 'conversation-project' }).id
    survey = new SurveyService({ rootDir: join(root, 'runtime'), getProject: id => engineering.getProject(id) })
    await importWorkwiseSurveyNetwork(survey, { projectId, expectedRevision: 1, idempotencyKey: 'conversation-network', networkType: 'leveling', network: {
      knownPoints: [{ id: 'BM', pointClass: 'known', height: 10, known: true }], unknownPoints: [{ id: 'P', pointClass: 'unknown', height: 10.1, known: false }],
      observations: [{ id: 'BM-P', type: 'height-difference', from: 'BM', to: 'P', value: 0.1, unit: 'm', sigma: 0.001, sigmaUnit: 'm' }]
    } })
    repository = new EngineeringAiRepository({ rootDir: join(root, 'runtime') })
    Object.assign(thread, { domain: 'engineering', projectId, workspace: root, turns: [{ id: 'question-turn', status: 'running' }] })
    const threadStore = { get: vi.fn(async () => thread) }
    turns.startTurn.mockResolvedValue({ threadId: 'survey-thread', turnId: 'execution-turn' })
    orchestrator = new EngineeringAiOrchestrator({ engineering, context: new EngineeringContextService(engineering, undefined, survey), repository, threadStore: threadStore as never, turns: turns as never, runTurn })
    const provider = buildEngineeringConversationTools(threadStore as never, () => orchestrator)
    host = new LocalToolHost({ tools: [...provider.tools, LocalToolHost.defineTool({ name: 'survey_calculator', description: 'test calculator', inputSchema: {}, policy: 'auto', execute: calculate })] })
    context = { threadId: 'survey-thread', turnId: 'question-turn', workspace: root, allowedToolNames: (await orchestrator.conversationPolicy('survey-thread', projectId, 'question-turn')).allowedToolNames, approvalPolicy: 'on-request', abortSignal: new AbortController().signal, awaitApproval: async () => 'deny' }
  })
  afterEach(() => { repository.close(); survey.close(); engineering.close() })

  it('answers from bounded project context without starting a plan or calculation', async () => {
    expect((await host.listTools(context)).map((tool) => tool.name)).toEqual([
      'survey_read_context',
      'survey_request_plan',
      'survey_propose_project_change',
      'survey_coord_transform',
      ...SURVEY_DETERMINISTIC_CONVERSATION_TOOLS
    ])
    expect((await host.execute({ callId: 'read', toolName: 'survey_read_context', arguments: {} }, context)).item).toMatchObject({ output: { context: { projectId } } })
    expect(repository.latestPlan('survey-thread', projectId)).toBeNull()
    expect(turns.startTurn).not.toHaveBeenCalled()
    expect(calculate).not.toHaveBeenCalled()
    await expect(host.execute({ callId: 'calculate', toolName: 'survey_calculator', arguments: {} }, context)).rejects.toThrow()
    expect(calculate).not.toHaveBeenCalled()
  })

  it('requires recorded weighting units before comparing statistical scales or interpreting precision', async () => {
    const policy = await orchestrator.conversationPolicy('survey-thread', projectId, 'question-turn')
    expect(policy.instruction).toContain('Use recorded weightingSemantics and scale units')
    expect(policy.instruction).toContain('only these may be compared to dimensionless 1')
    expect(policy.instruction).toContain('L0=1 metre')
    expect(policy.instruction).toContain('not per kilometre')
    expect(policy.instruction).toContain('nominal fallback numbers are not assessed precision')
    expect(policy.instruction).toContain('Historical units and weighting without recorded metadata remain unknown')
    expect(policy.instruction).toContain('Variance is a squared scale; never confuse its order of magnitude with the standard-deviation order')
  })

  it('persists project suggestions without writes or token exposure and applies only after confirmation', async () => {
    const result = await host.execute({ callId: 'suggest', toolName: 'survey_propose_project_change', arguments: { reason: 'Use the reviewed vertical datum', patch: { taskContext: { verticalDatum: 'Synthetic datum' } } } }, context)
    expect(result.item).toMatchObject({ output: { applied: false, confirmationRequired: true } })
    expect(engineering.getProject(projectId)?.revision).toBe(1)
    const [entry] = await orchestrator.projectSuggestions('survey-thread', projectId)
    expect(entry!.suggestion).toMatchObject({ expectedRevision: 1, status: 'pending', before: { taskContext: null } })
    expect(JSON.stringify(result)).not.toContain(entry!.token)
    await expect(orchestrator.decideProjectChange(entry!.suggestion.id, { token: 'forged-token', decision: 'apply' })).rejects.toThrow(/confirmation/)
    thread.turns = []
    const applied = await orchestrator.decideProjectChange(entry!.suggestion.id, { token: entry!.token, decision: 'apply' })
    expect(applied.status).toBe('applied')
    expect(engineering.getProject(projectId)).toMatchObject({ revision: 2, taskContext: { verticalDatum: 'Synthetic datum' } })
    await orchestrator.decideProjectChange(entry!.suggestion.id, { token: entry!.token, decision: 'apply' })
    expect(engineering.getProject(projectId)?.revision).toBe(2)
    expect(turns.startTurn).not.toHaveBeenCalled()
    expect(calculate).not.toHaveBeenCalled()
  })

  it('rejects stale suggestions and never overwrites a manual project edit', async () => {
    const suggestion = await orchestrator.proposeProjectChange('survey-thread', 'question-turn', { reason: 'Rename', patch: { name: 'Suggested name' } })
    const entry = repository.projectSuggestion(suggestion.id)!
    engineering.updateProject(projectId, { name: 'Manual name', expectedRevision: 1, idempotencyKey: 'manual-project-edit' })
    thread.turns = []
    await expect(orchestrator.decideProjectChange(suggestion.id, { token: entry.token, decision: 'apply' })).rejects.toThrow(/changed/)
    expect(engineering.getProject(projectId)).toMatchObject({ name: 'Manual name', revision: 2 })
    expect(repository.projectSuggestion(suggestion.id)?.suggestion.status).toBe('stale')
  })

  it('supports rejection without a mutation and rejects proposal side effects', async () => {
    await expect(orchestrator.proposeProjectChange('survey-thread', 'question-turn', { reason: 'Move', patch: { workspace: '/another-project' } })).rejects.toThrow()
    const suggestion = await orchestrator.proposeProjectChange('survey-thread', 'question-turn', { reason: 'Rename', patch: { name: 'Suggested name' } })
    const entry = repository.projectSuggestion(suggestion.id)!
    thread.turns = []
    expect((await orchestrator.decideProjectChange(suggestion.id, { token: entry.token, decision: 'reject' })).status).toBe('rejected')
    await expect(orchestrator.decideProjectChange(suggestion.id, { token: entry.token, decision: 'apply' })).rejects.toThrow(/pending/)
    expect(engineering.getProject(projectId)?.revision).toBe(1)
  })

  it('saves a pending plan without leaking its approval token or starting work', async () => {
    const result = await host.execute({ callId: 'plan', toolName: 'survey_request_plan', arguments: { goal: 'Adjust this network', steps: [{ tool: 'survey_calculator', title: 'Adjust network' }] } }, context)
    const plan = repository.latestPlan('survey-thread', projectId)!
    expect(plan.status).toBe('awaiting_approval')
    expect(plan.steps).toEqual([expect.objectContaining({ tool: 'survey_calculator', approval: 'pending', inputHash: plan.contextHash })])
    expect(JSON.stringify(result)).not.toContain(repository.approvalForPlan(plan.id, plan.revision)!.token)
    expect(turns.recordCompletedTurn).not.toHaveBeenCalled()
    expect(runTurn).not.toHaveBeenCalled()
    expect(calculate).not.toHaveBeenCalled()
    await expect(orchestrator.startPlan(plan.id, { contextHash: plan.contextHash, expectedRevision: plan.revision, idempotencyKey: 'start-without-approval' })).rejects.toThrow()

    thread.turns = []
    const approval = repository.approvalForPlan(plan.id, plan.revision)!
    const approved = orchestrator.approvePlan(plan.id, { expectedRevision: plan.revision, contextHash: plan.contextHash, stepIds: approval.stepIds, token: approval.token, idempotencyKey: 'approve-conversation-plan' })
    runTurn.mockImplementation(() => {
      expect(repository.planForTurn('survey-thread', 'execution-turn')?.status).toBe('started')
    })
    await orchestrator.startPlan(plan.id, { expectedRevision: approved.revision, contextHash: approved.contextHash, idempotencyKey: 'start-conversation-plan' })
    expect((await orchestrator.conversationPolicy('survey-thread', projectId, 'execution-turn')).allowedToolNames).toEqual(['survey_read_context', 'survey_read_evidence', 'survey_calculator'])
    expect((await orchestrator.conversationPolicy('survey-thread', projectId, 'next-question')).allowedToolNames).not.toContain('survey_calculator')
    expect(turns.startTurn).toHaveBeenCalledWith(expect.objectContaining({ engineeringExecution: true }))
  })

  it('reports the real invalid-model plan and accepts a corrected draft in the same turn without rewriting history', async () => {
    const network = survey.listNetworks(projectId)[0]!
    const goal = 'Validate, adjust and export a public synthetic network'
    const invalidSteps = [
      { tool: 'survey_network_validate', title: 'Validate', parameters: { networkId: network.id, expectedRevision: 1, sourceSha256: 'not-a-tool-parameter' } },
      { tool: 'survey_calculator', title: 'Adjust', parameters: { networkId: network.id }, parameterBindings: [{ parameter: 'expectedRevision', stepId: 'step-1', output: 'network.revision' }] },
      { tool: 'report_export', title: 'Export', parameters: { format: 'docx', draft: true }, parameterBindings: [{ parameter: 'adjustmentIds', stepId: 'step-2', output: 'run.id', asArray: true }] }
    ]
    const invalid = await host.execute({ callId: 'invalid-plan', toolName: 'survey_request_plan', arguments: { goal, steps: invalidSteps } }, context)
    expect(invalid.item).toMatchObject({ isError: true, output: { readyForApproval: false, executed: false, parameterIssues: [
      { stepId: 'step-1', code: 'invalid-parameters', fields: ['sourceSha256'] },
      { stepId: 'step-3', code: 'invalid-parameters', fields: expect.arrayContaining(['projectId', 'expectedRevision', 'format', 'draft']) }
    ] } })
    const blocked = repository.latestPlan('survey-thread', projectId)!
    const original = JSON.stringify(blocked)
    expect(orchestrator.getPlan(blocked.id)?.parameterIssues).toHaveLength(2)
    const approval = repository.approvalForPlan(blocked.id, blocked.revision)!
    expect(() => orchestrator.approvePlan(blocked.id, { expectedRevision: 1, contextHash: blocked.contextHash, stepIds: approval.stepIds, token: approval.token, idempotencyKey: 'blocked-approval' })).toThrow(/incomplete/)

    const steps = [
      { ...invalidSteps[0], parameters: { networkId: network.id, expectedRevision: 1 } },
      invalidSteps[1],
      { ...invalidSteps[2], parameters: { projectId, expectedRevision: 1 } }
    ]
    const repaired = await host.execute({ callId: 'corrected-plan', toolName: 'survey_request_plan', arguments: { goal, steps } }, context)
    expect(repaired.item).not.toMatchObject({ isError: true })
    expect(repaired.item).toMatchObject({ output: { readyForApproval: true, executed: false, parameterIssues: [], plan: { status: 'awaiting_approval' } } })
    const next = repository.latestPlan('survey-thread', projectId)!
    expect(next.id).not.toBe(blocked.id)
    expect(JSON.stringify(repository.getPlan(blocked.id))).toBe(original)
    const replay = await host.execute({ callId: 'retry-corrected', toolName: 'survey_request_plan', arguments: { steps: steps.map(step => ({ ...step, parameters: Object.fromEntries(Object.entries(step!.parameters).reverse()) })), goal } }, context)
    expect(replay.item).toMatchObject({ output: { plan: { id: next.id } } })
    expect(JSON.stringify([invalid, repaired, replay])).not.toContain(approval.token)
    expect(runTurn).not.toHaveBeenCalled()
    expect(survey.getNetwork(network.id)?.revision).toBe(network.revision)
  })

  it.each([false, true])('blocks a leveling plan using control_network before approval (bound network: %s)', async bound => {
    const network = survey.listNetworks(projectId)[0]!
    const validate = { tool: 'survey_network_validate', title: 'Validate', parameters: { networkId: network.id, expectedRevision: 1 } }
    const wrong = { tool: 'control_network', title: 'Leveling', parameters: { ...(bound ? {} : { networkId: network.id }), method: 'leveling' }, parameterBindings: [
      { parameter: 'expectedRevision', stepId: 'step-1', output: 'network.revision' },
      ...(bound ? [{ parameter: 'networkId', stepId: 'step-1', output: 'network.id' }] : [])
    ] }
    const result = await host.execute({ callId: 'gsi-invalid', toolName: 'survey_request_plan', arguments: { goal: 'Synthetic GSI leveling', steps: [validate, wrong] } }, context)
    expect(result.item).toMatchObject({ isError: true, output: { readyForApproval: false, parameterIssues: expect.arrayContaining([
      { stepId: 'step-2', code: 'invalid-parameters', fields: ['method'] },
      { stepId: 'step-2', code: 'invalid-parameters', fields: ['networkId'] }
    ]) } })
    const blocked = repository.latestPlan('survey-thread', projectId)!
    const original = JSON.stringify(blocked)
    const approval = repository.approvalForPlan(blocked.id, blocked.revision)!
    expect(() => orchestrator.approvePlan(blocked.id, { expectedRevision: 1, contextHash: blocked.contextHash, stepIds: approval.stepIds, token: approval.token, idempotencyKey: 'gsi-blocked' })).toThrow(/incomplete/)
    // Removing the invalid method does not make the wrong tool admissible.
    const mismatch = await host.execute({ callId: 'gsi-mismatch', toolName: 'survey_request_plan', arguments: { goal: 'Synthetic GSI leveling', steps: [validate, { ...wrong, parameters: bound ? {} : { networkId: network.id } }] } }, context)
    expect(mismatch.item).toMatchObject({ isError: true, output: { readyForApproval: false, parameterIssues: [{ stepId: 'step-2', code: 'invalid-parameters', fields: ['networkId'] }] } })
    const repaired = await host.execute({ callId: 'gsi-repaired', toolName: 'survey_request_plan', arguments: { goal: 'Synthetic GSI leveling', steps: [validate, { ...wrong, tool: 'survey_calculator', parameters: bound ? {} : { networkId: network.id } }] } }, context)
    expect(repaired.item).toMatchObject({ output: { readyForApproval: true, parameterIssues: [] } })
    expect(JSON.stringify(repository.getPlan(blocked.id))).toBe(original)
    expect(runTurn).not.toHaveBeenCalled()
    expect(survey.getNetwork(network.id)?.revision).toBe(1)
  })

  it('advertises distinct tool literal fields and supports binding required values', async () => {
    const planTool = (await host.listTools(context)).find(tool => tool.name === 'survey_request_plan')!
    const schema = planTool.inputSchema as { properties: { steps: { items: { anyOf: Array<{ properties: { tool: { const: string }; parameters: { properties: Record<string, unknown>; additionalProperties: boolean; required?: string[] } } }> } } } }
    const variants = schema.properties.steps.items.anyOf
    const validate = variants.find(item => item.properties.tool.const === 'survey_network_validate')!.properties.parameters
    expect(Object.keys(validate.properties).sort()).toEqual(['expectedRevision', 'networkId'])
    expect(validate.additionalProperties).toBe(false)
    expect(validate.required).toBeUndefined()
    const report = variants.find(item => item.properties.tool.const === 'report_export')!.properties.parameters
    expect(Object.keys(report.properties)).toEqual(expect.arrayContaining(['projectId', 'expectedRevision', 'adjustmentIds']))
    expect(report.properties).not.toHaveProperty('format')
    expect(report.properties).not.toHaveProperty('draft')
  })

  it.each(['domain', 'projectId', 'workspace'])('rejects mismatched %s before accessing project data', async (field) => {
    thread[field as 'domain' | 'projectId' | 'workspace'] = 'other'
    await expect(orchestrator.readConversationContext('survey-thread', projectId)).rejects.toThrow(/thread|scoped/)
    expect((await host.execute({ callId: 'wrong-plan', toolName: 'survey_request_plan', arguments: { goal: 'Adjust', steps: [{ tool: 'survey_calculator', title: 'Adjust' }] } }, context)).item).toMatchObject({ isError: true })
    expect(runTurn).not.toHaveBeenCalled()
  })

  it('rejects prompt-injected operations and a plan from a finished turn', async () => {
    expect((await host.execute({ callId: 'unsafe', toolName: 'survey_request_plan', arguments: { goal: 'run shell', steps: [{ tool: 'shell', title: 'execute' }] } }, context)).item).toMatchObject({ isError: true })
    thread.turns = [{ id: 'question-turn', status: 'completed' }]
    expect((await host.execute({ callId: 'finished', toolName: 'survey_request_plan', arguments: { goal: 'Adjust', steps: [{ tool: 'survey_calculator', title: 'Adjust' }] } }, context)).item).toMatchObject({ isError: true, output: { error: expect.stringContaining('active conversation') } })
    expect(repository.latestPlan('survey-thread', projectId)).toBeNull()
  })

  it('rejects selected network or result IDs outside the current project', async () => {
    await expect(orchestrator.readConversationContext('survey-thread', projectId, { networkId: 'other-network' })).rejects.toThrow(/current Survey project/)
    await expect(orchestrator.readConversationContext('survey-thread', projectId, { adjustmentId: 'other-result' })).rejects.toThrow(/current Survey project/)
  })

  it('registers and executes all 10 deterministic standards and field-math conversation tools', async () => {
    const enabledContext: ToolHostContext = {
      ...context,
      allowedToolNames: undefined,
      engineeringConversationEnabled: true
    }
    const listed = await host.listTools(enabledContext)
    const names = listed.map((tool) => tool.name)
    for (const toolName of SURVEY_DETERMINISTIC_CONVERSATION_TOOLS) {
      expect(names).toContain(toolName)
      const spec = listed.find((t) => t.name === toolName)!
      expect(spec.inputSchema.type).toBe('object')
    }

    const q = await host.execute({ callId: 't1', toolName: 'survey_query_standards', arguments: { code: 'TB 10601-2022', query: 'CPIII 1.0mm' } }, enabledContext)
    expect(q.item).toMatchObject({ output: { totalMatches: expect.any(Number) } })

    const v = await host.execute({ callId: 't2', toolName: 'survey_verify_citation', arguments: { code: 'GB 50026-2007' } }, enabledContext)
    expect(v.item).toMatchObject({ output: { status: 'superseded', supersededBy: 'GB 50026-2020' } })

    const stakeout = await host.execute({
      callId: 't3',
      toolName: 'survey_polar_stakeout',
      arguments: {
        station: { id: 'S1', x: 100, y: 200 },
        backsight: { id: 'BS', x: 200, y: 200 },
        targets: [{ id: 'T1', x: 100, y: 250 }]
      }
    }, enabledContext)
    expect(stakeout.item).toMatchObject({ output: { axisOrder: 'NE', targets: [expect.objectContaining({ azimuthDeg: 90, horizontalAngleDeg: 90, horizontalDistanceM: 50 })] } })

    const chainage = await host.execute({
      callId: 't4',
      toolName: 'survey_chainage_offset',
      arguments: {
        alignment: [{ chainageM: 0, x: 0, y: 0 }, { chainageM: 100, x: 100, y: 0 }],
        targets: [{ id: 'P1', x: 30, y: -4 }]
      }
    }, enabledContext)
    expect(chainage.item).toMatchObject({ output: { results: [expect.objectContaining({ chainageM: 30, signedOffsetM: -4, side: 'left' })] } })

    const shield = await host.execute({
      callId: 't5',
      toolName: 'survey_shield_guidance',
      arguments: {
        ringNumber: 120,
        headPosition: { x: 105, y: 50.03, z: -10 },
        tailPosition: { x: 95, y: 50.01, z: -10 },
        designAxis: { x: 100, y: 50, z: -10, azimuthDeg: 0, gradePermille: 0 }
      }
    }, enabledContext)
    expect(shield.item).toMatchObject({ output: { centerDeviation: { horizontalMm: 20 }, trend: { horizontal: 'diverging' } } })

    const section = await host.execute({
      callId: 't6',
      toolName: 'survey_cross_section_check',
      arguments: {
        sectionId: 'DK1+200',
        designRadiusM: 3.1,
        clearanceRadiusM: 2.95,
        measuredProfile: [{ angleDeg: 0, radiusM: 3.15 }, { angleDeg: 90, radiusM: 2.9 }]
      }
    }, enabledContext)
    expect(section.item).toMatchObject({ output: { clearanceEncroachmentCount: 1, overallStatus: 'fail' } })

    const incl = await host.execute({
      callId: 't7',
      toolName: 'survey_inclinometer_check',
      arguments: {
        pointId: 'CX-01',
        excavationDepthM: 12,
        pitSafetyGrade: 1,
        directProfile: [{ depthM: 2, cumulativeMm: 38 }, { depthM: 12, cumulativeMm: 0 }]
      }
    }, enabledContext)
    expect(incl.item).toMatchObject({ output: { gb50497Check: { limit03PctHMm: 36, status: 'alarm' } } })

    const axial = await host.execute({
      callId: 't8',
      toolName: 'survey_axial_force_check',
      arguments: {
        pointId: 'ZL-01',
        strutType: 'steel',
        designForceKn: 1000,
        readings: [{ timestamp: '2026-05-01T00:00:00Z', value: 750 }]
      }
    }, enabledContext)
    expect(axial.item).toMatchObject({ output: { overallAlertTier: 'warning_70' } })

    const water = await host.execute({
      callId: 't9',
      toolName: 'survey_water_level_check',
      arguments: {
        wellId: 'SW-01',
        groundElevationM: 5,
        initialLevelM: 3,
        records: [{ timestamp: '2026-05-01T00:00:00Z', levelM: 1.8 }]
      }
    }, enabledContext)
    expect(water.item).toMatchObject({ output: { maxDrawdownM: 1.2, overallStatus: 'alarm' } })

    const consistency = await host.execute({
      callId: 't10',
      toolName: 'survey_scheme_consistency_check',
      arguments: {
        documentText: '依据 GB 50026-2007 编制方案。',
        workloadTable: [{ item: '结构沉降', pointCount: 3, pointIdPrefix: 'DB' }],
        layoutTable: [{ item: '结构沉降', pointIds: ['DB01', 'DB02'], pointIdPrefix: 'DB' }]
      }
    }, enabledContext)
    expect(consistency.item).toMatchObject({ output: { passed: false, summary: { errorCount: 2 } } })

    const preest = await host.execute({
      callId: 't11',
      toolName: 'survey_preestimate_network',
      arguments: {
        knownPoints: [{ id: 'A', x: 0, y: 0 }, { id: 'B', x: 0, y: 500 }],
        unknownPoints: [{ id: 'P', x: 433.0127, y: 250 }],
        observations: [
          { type: 'angle', from: 'A', to: 'B', target: 'P', rounds: 2 },
          { type: 'angle', from: 'B', to: 'A', target: 'P', rounds: 2 }
        ],
        instrumentSpec: { angleSigmaArcsec: 1.0, distanceConstMm: 1.0, distancePpm: 1.0 },
        planeGradeId: 'metro-precision'
      }
    }, enabledContext)
    expect(preest.item).toMatchObject({ output: { valid: true, rankDeficient: false, gradeCompliance: { passed: true } } })

    const breakthrough = await host.execute({
      callId: 't12',
      toolName: 'survey_predict_breakthrough',
      arguments: {
        tunnelLengthM: 2000,
        shaftTransferMethod: 'gyro-theodolite',
        shaftAzimuthErrorArcsec: 8,
        legCount: 10,
        angleErrorArcsec: 2.5,
        gyroEdgeCount: 0
      }
    }, enabledContext)
    expect(breakthrough.item).toMatchObject({
      output: {
        lateralPassed: false,
        recommendedMinGyroEdges: 2,
        whatIfGyroTable: expect.arrayContaining([expect.objectContaining({ gyroEdgeCount: 2, lateralPassed: true })])
      }
    })

    const scheme = await host.execute({
      callId: 't13',
      toolName: 'survey_design_monitoring_scheme',
      arguments: {
        projectName: '地铁保护区下穿监测方案',
        lineType: 'underground-shield',
        externalWorkType: 'shield-crossing',
        minClearanceM: 4.5,
        influenceLengthM: 120
      }
    }, enabledContext)
    expect(scheme.item).toMatchObject({
      output: {
        protectionGrade: '特级',
        protectionGradeCode: 'special',
        projectProfile: { signoffRoles: { preparedBy: '', checkedBy: '', reviewedBy: '', approvedBy: '' } }
      }
    })

    const curve = await host.execute({
      callId: 't14',
      toolName: 'survey_alignment_curve_calc',
      arguments: {
        horizontal: {
          jdX: 1000,
          jdY: 2000,
          jdChainageM: 1500,
          startAzimuthDeg: 30,
          deflectionAngleDeg: 40,
          turnDirection: 'right',
          radiusM: 400,
          spiralLength1M: 80
        },
        vertical: {
          vpiChainageM: 1500,
          vpiElevationM: 25,
          grade1Permille: 12,
          grade2Permille: -8,
          radiusM: 4000
        },
        exportFormat: 'leica-gsi'
      }
    }, enabledContext)
    expect(curve.item).toMatchObject({
      output: {
        horizontal: { elements: { endAzimuthDeg: 70 } },
        vertical: { curveType: 'crest' },
        exportFormat: 'leica-gsi',
        controllerExportText: expect.stringContaining('*110001+')
      }
    })
  })
})
