import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CapabilityRegistry } from '../adapters/tool/capability-registry.js'
import { buildEngineeringConversationTools } from '../adapters/tool/engineering-conversation-tools.js'
import { LocalToolHost } from '../adapters/tool/local-tool-host.js'
import { EngineeringService } from './engineering-service.js'
import { EngineeringContextService } from './engineering-context-service.js'
import { EngineeringAiOrchestrator } from './engineering-ai-orchestrator.js'
import { EngineeringAiRepository } from './engineering-ai-repository.js'
import { SurveyService } from './survey-service.js'
import { PLANE_GRADE_STANDARDS, HEIGHT_GRADE_STANDARDS } from './survey-grade-standards.js'
import {
  ENGINEERING_SCENARIO_CATALOG,
  resolveEngineeringScenario,
  shouldEnableHsrCpiiiDeliverables
} from './survey-scenario-catalog.js'

describe('Universal engineering scenario taxonomy & unified Agent Harness', () => {
  it('classifies all 3 tiers and 12 universal scenarios cleanly without HSR leakage', () => {
    const all = Object.values(ENGINEERING_SCENARIO_CATALOG)
    expect(all).toHaveLength(12)
    expect(new Set(all.map((s) => s.tier))).toEqual(
      new Set(['control-datum', 'construction-special', 'deformation-monitoring'])
    )

    // Extended universal national & highway grade standards exist
    expect(PLANE_GRADE_STANDARDS['grade-2-plane'].standardCode).toContain('GB 50026')
    expect(PLANE_GRADE_STANDARDS['order-3-traverse'].traverseRelativeClosureDenom).toBe(5_000)
    expect(PLANE_GRADE_STANDARDS['highway-tunnel-traverse'].standardCode).toContain('JTG')
    expect(HEIGHT_GRADE_STANDARDS['trig-height-grade-2'].closurePerSqrtKmMm).toBe(12)
    expect(HEIGHT_GRADE_STANDARDS['municipal-ordinary-leveling'].closurePerSqrtKmMm).toBe(40)

    const pitScenario = resolveEngineeringScenario({
      name: '某大厦深基坑支护监测',
      taskType: 'deformation',
      monitoringType: 'settlement'
    })
    expect(pitScenario.id).toBe('foundation-pit-slope')
    expect(pitScenario.tier).toBe('deformation-monitoring')
    expect(pitScenario.enableHsrCpiiiTables).toBe(false)
    expect(pitScenario.disallowedSkillIds).toContain('di-bao-monitoring')

    const municipalPlane = resolveEngineeringScenario({
      name: '市政道路一级导线控制网',
      taskType: 'traverse-network',
      planeGradePreset: 'order-1-traverse'
    })
    expect(municipalPlane.id).toBe('general-plane-control')
    expect(municipalPlane.enableHsrCpiiiTables).toBe(false)
    expect(
      shouldEnableHsrCpiiiDeliverables({
        scenarioId: municipalPlane.id,
        planeGradePreset: 'order-1-traverse'
      })
    ).toBe(false)

    const hsrScenario = resolveEngineeringScenario({
      name: '京沪高铁 CPIII 建网复测',
      taskType: 'control-network',
      planeGradePreset: 'cpiii-1sec'
    })
    expect(hsrScenario.id).toBe('hsr-railway-cp')
    expect(hsrScenario.enableHsrCpiiiTables).toBe(true)
    expect(
      shouldEnableHsrCpiiiDeliverables({
        scenarioId: hsrScenario.id,
        planeGradePreset: 'cpiii-1sec'
      })
    ).toBe(true)
  })

  it('keeps non-HSR control-network archives free of CPIII-only files and surfaces archive paths in survey_read_context', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-universal-survey-'))
    const engineering = new EngineeringService({ rootDir: join(root, 'runtime') })
    const survey = new SurveyService({
      rootDir: join(root, 'runtime'),
      getProject: (id) => engineering.getProject(id)
    })
    const context = new EngineeringContextService(engineering, undefined, survey)
    const repository = new EngineeringAiRepository({ rootDir: join(root, 'runtime') })
    const threadStore = {
      get: vi.fn(async () => ({
        id: 'thr-uni',
        domain: 'engineering' as const,
        projectId: project.id,
        workspace: root,
        turns: []
      }))
    }
    const orchestrator = new EngineeringAiOrchestrator({
      context,
      engineering,
      repository,
      threadStore: threadStore as never,
      turns: {} as never,
      runTurn: vi.fn()
    })

    const project = engineering.createProject({
      name: '市政园区一级导线网',
      taskType: 'traverse-network',
      taskContext: {
        surveyTier: 'control-datum',
        scenarioId: 'general-plane-control',
        standard: 'GB 50026-2020'
      },
      monitoringType: 'displacement',
      unit: 'm',
      workspace: root,
      expectedRevision: 0,
      idempotencyKey: 'uni-plane-proj-01'
    })

    const cosaIn2 = [
      '5.0,3.0,3.0',
      'K1,1000.000,2000.000',
      'K2,1200.000,2000.000',
      '',
      'K1',
      'K2,L,0.0000',
      'P1,L,45.0000',
      'P1,S,141.4214',
      '',
      'K2',
      'K1,L,0.0000',
      'P1,L,315.0000',
      'P1,S,141.4214'
    ].join('\n')

    const imported = await survey.importControlPackage({
      projectId: project.id,
      folderName: '市政园区一级导线网',
      expectedRevision: 0,
      idempotencyKey: 'uni-plane-pkg-01',
      planeGradePreset: 'order-1-traverse',
      files: [
        {
          name: 'traverse.in2',
          dataBase64: Buffer.from(cosaIn2, 'utf8').toString('base64')
        }
      ]
    })

    expect(imported.package).not.toBeNull()
    const pkg = imported.package!
    const archiveNames = pkg.archiveFiles.map((f) => f.fileName)
    expect(pkg.hsrLayoutAudit).toBeNull()
    expect(archiveNames).toContain('平面控制点平差坐标成果表.csv')
    expect(archiveNames).toContain('控制网严密平差成果全表.xlsx')
    expect(archiveNames).not.toContain('CPIII测量成果独立评估送审核查表.md')
    expect(archiveNames).not.toContain('CPIII测点信息表.csv')
    expect(archiveNames).not.toContain('高铁布网与上级点联测合规审查表.csv')

    // Fast-path survey_read_context includes scenario + archive index + top points/residuals
    const evidence = (await orchestrator.readConversationContext('thr-uni', project.id)) as {
      scenario?: { id: string; standardCode: string }
      controlNetworkPackage?: {
        archiveFilesIndex?: Array<{ fileName: string; relativePath: string }>
        knownPoints?: Array<{ id: string }>
        planeSummary?: { topWeakestPoints?: Array<{ id: string }> }
      }
    }
    expect(evidence.scenario?.id).toBe('general-plane-control')
    expect(evidence.controlNetworkPackage?.archiveFilesIndex?.some((f) => f.fileName === '控制网严密平差计算书.md')).toBe(
      true
    )
    expect(evidence.controlNetworkPackage?.knownPoints?.map((k) => k.id)).toEqual(expect.arrayContaining(['K1', 'K2']))
    expect(evidence.controlNetworkPackage?.planeSummary?.topWeakestPoints?.length).toBeGreaterThan(0)

    // Unified harness policy exposes full general tools while blocking unapproved Typed-Plan-only tools
    const policy = await orchestrator.conversationPolicy('thr-uni', project.id, 'turn-consult')
    expect(policy.unifiedHarnessMode).toBe(true)
    expect(policy.scenarioId).toBe('general-plane-control')
    expect(policy.allowedToolNames).toEqual(
      expect.arrayContaining(['bash', 'user_input', 'create_plan', 'survey_read_context', 'survey_configure_control_package'])
    )
    expect(policy.disallowedToolNames).toContain('report_export')
    expect(policy.disallowedToolNames).toContain('survey_calculator')
    expect(policy.instruction).toContain('GB 50026')
    expect(policy.instruction).toContain('Fast-path efficiency')

    // CapabilityRegistry in unified harness mode advertises survey tools + bash + create_plan + user_input,
    // blocks disallowed Typed-Plan tools, and supports Plan mode with read-only survey context!
    const convProvider = buildEngineeringConversationTools(threadStore as never, () => orchestrator, undefined, survey)
    const registry = new CapabilityRegistry([
      convProvider,
      {
        id: 'builtin',
        kind: 'built-in',
        enabled: true,
        available: true,
        tools: [
          LocalToolHost.defineTool({ name: 'bash', description: 'bash', inputSchema: {}, policy: 'auto', execute: async () => ({ output: {} }) }),
          LocalToolHost.defineTool({ name: 'create_plan', description: 'plan', inputSchema: {}, policy: 'auto', execute: async () => ({ output: {} }) }),
          LocalToolHost.defineTool({ name: 'report_export', description: 'export', inputSchema: {}, policy: 'auto', execute: async () => ({ output: {} }) })
        ]
      }
    ])

    const agentTools = await registry.listTools({
      threadId: 'thr-uni',
      turnId: 'turn-consult',
      workspace: root,
      threadMode: 'agent',
      engineeringConversationEnabled: true,
      disallowedToolNames: policy.disallowedToolNames,
      approvalPolicy: 'on-request',
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow'
    })
    const agentNames = agentTools.map((t) => t.name)
    expect(agentNames).toEqual(
      expect.arrayContaining(['bash', 'create_plan', 'survey_read_context', 'survey_configure_control_package'])
    )
    expect(agentNames).not.toContain('report_export')

    const planTools = await registry.listTools({
      threadId: 'thr-uni',
      turnId: 'turn-plan',
      workspace: root,
      threadMode: 'plan',
      engineeringConversationEnabled: true,
      disallowedToolNames: policy.disallowedToolNames,
      approvalPolicy: 'on-request',
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow'
    })
    const planNames = planTools.map((t) => t.name)
    expect(planNames).toEqual(expect.arrayContaining(['create_plan', 'survey_read_context']))
    expect(planNames).not.toContain('bash')
    expect(planNames).not.toContain('survey_configure_control_package')

    repository.close()
    survey.close()
    engineering.close()
  })
})
