import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { unzipSync } from 'fflate'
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
  evaluateSlabTrackFineAdjustment,
  evaluateSubgradeSettlementPrediction,
  evaluateTunnelDsmsConvergence,
  reconstructTunnelSaaSection
} from './hsr-settlement-and-tunnel-saa.js'
import { renderHsrLevelingLoopPng } from './survey-network-png.js'
import { ingestUniversalSurveyFiles } from './survey-universal-import.js'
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

  it('fixes pre-release gaps: DOCX multi-image rIds, non-HSR default import & re-export decoupling, manual fieldbook/meteo/bridgeTrig persistence, split-group .suc merge, and standard-aware special analysis', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-audit-gaps-'))
    const engineering = new EngineeringService({ rootDir: join(root, 'runtime') })
    const survey = new SurveyService({
      rootDir: join(root, 'runtime'),
      getProject: (id) => engineering.getProject(id)
    })

    // Gap #2 & #4: Non-HSR project import WITHOUT explicit planeGradePreset defaults to order-1-traverse,
    // stays decoupled from HSR CPIII wording, embeds distinct PNG images in DOCX (Gap #1), and preserves decoupling on exportControlPackageArchive!
    const project = engineering.createProject({
      name: '工业园区一期控制网',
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
      idempotencyKey: 'gap-non-hsr-proj'
    })

    const in2 = [
      '5.0,3.0,3.0',
      'K1,1000.000,2000.000',
      'K2,1150.000,2000.000',
      '',
      'K1',
      'K2,L,0.0000',
      'P1,L,30.0000',
      'P1,S,80.0000',
      'P2,L,60.0000',
      'P2,S,90.0000',
      '',
      'K2',
      'K1,L,0.0000',
      'P1,L,325.0000',
      'P1,S,95.2110',
      'P2,L,305.0000',
      'P2,S,112.1400'
    ].join('\n')
    const in1 = [
      '1.0',
      'BM1,10.0000',
      'BM2,10.5000',
      'BM1,P1,0.2500,0.5',
      'P1,P2,0.1200,0.4',
      'P2,BM2,0.1302,0.5'
    ].join('\n')

    // Omit planeGradePreset intentionally to prove Gap #2 default resolution!
    const imported = await survey.importControlPackage({
      projectId: project.id,
      folderName: '工业园区一期控制网',
      expectedRevision: 0,
      idempotencyKey: 'gap-non-hsr-import',
      files: [
        { name: 'plane.in2', dataBase64: Buffer.from(in2, 'utf8').toString('base64') },
        { name: 'height.in1', dataBase64: Buffer.from(in1, 'utf8').toString('base64') }
      ]
    })
    expect(imported.package?.planeGradePreset).toBe('order-1-traverse')
    expect(imported.package?.hsrLayoutAudit).toBeNull()

    // Re-export archive (Gap #2): must preserve non-HSR decoupling & generate non-HSR report + leveling loop PNG (Gap #8)
    const exported = await survey.exportControlPackageArchive({
      projectId: project.id,
      idempotencyKey: 'gap-non-hsr-export'
    })
    const exportedNames = exported.package.archiveFiles.map((f) => f.fileName)
    expect(exportedNames).toContain('高程水准网闭合环示意图.png')
    expect(exportedNames).not.toContain('CPIII测点信息表.csv')

    const reportMdPath = join(root, '工业园区一期控制网', '04_严密平差报告', '控制网严密平差计算书.md')
    const reportMd = await readFile(reportMdPath, 'utf8')
    expect(reportMd).not.toContain('高速铁路无砟轨道')
    expect(reportMd).toContain('GB 50026')

    // Gap #1: Verify DOCX embeds multiple DISTINCT media files with distinct rIds!
    const docxPath = join(root, '工业园区一期控制网', '04_严密平差报告', '控制网严密平差报告.docx')
    const docxFiles = unzipSync(await readFile(docxPath))
    const mediaKeys = Object.keys(docxFiles).filter((k) => k.startsWith('word/media/') && k.endsWith('.png'))
    expect(mediaKeys.length).toBeGreaterThanOrEqual(2)
    const firstMediaBytes = Buffer.from(docxFiles[mediaKeys[0]!]!)
    const secondMediaBytes = Buffer.from(docxFiles[mediaKeys[1]!]!)
    expect(firstMediaBytes.equals(secondMediaBytes)).toBe(false)
    const relsXml = Buffer.from(docxFiles['word/_rels/document.xml.rels']!).toString('utf8')
    expect(relsXml).toContain('rIdNetImg')
    expect(relsXml).toContain('rIdImg2')

    // Gap #3: Multi-station meteorology merge + manual fieldbook + bridgeTrig + dualZone persistence across configures!
    const manualProj = engineering.createProject({
      name: '手录控制网持久化验证',
      taskType: 'traverse-network',
      taskContext: { surveyTier: 'control-datum', scenarioId: 'general-plane-control', standard: 'GB 50026-2020' },
      monitoringType: 'displacement',
      unit: 'm',
      workspace: root,
      expectedRevision: 0,
      idempotencyKey: 'gap-manual-proj'
    })
    const step1Manual = await survey.configureControlPackage({
      projectId: manualProj.id,
      expectedRevision: 0,
      idempotencyKey: 'gap-manual-1',
      manualPlaneObservations: [
        { id: 'mo-1', station: 'K1', target: 'K2', type: 'direction', value: 0 },
        { id: 'mo-2', station: 'K1', target: 'P1', type: 'direction', value: Math.PI / 4 },
        { id: 'mo-3', station: 'K1', target: 'P1', type: 'distance', value: 141.4214 },
        { id: 'mo-4', station: 'K2', target: 'K1', type: 'direction', value: 0 },
        { id: 'mo-5', station: 'K2', target: 'P1', type: 'direction', value: (7 * Math.PI) / 4 },
        { id: 'mo-6', station: 'K2', target: 'P1', type: 'distance', value: 141.4214 }
      ],
      knownPoints: [
        { id: 'K1', x: 1000, y: 2000 },
        { id: 'K2', x: 1200, y: 2000 }
      ],
      stationMeteorology: [{ stationId: 'K1', temperatureC: 22, pressureHpa: 1012 }],
      bridgeTrigTransfers: [
        {
          fromId: 'BM1',
          toId: 'P1',
          rounds: [
            {
              roundNo: 1,
              backsightSlopeDistM: 120.0,
              backsightZenithDeg: 90.0,
              backsightPrismHeightM: 1.5,
              foresightSlopeDistM: 125.0,
              foresightZenithDeg: 88.5,
              foresightPrismHeightM: 1.5
            }
          ]
        }
      ],
      autoAdjust: true
    })
    expect(step1Manual.package.planeObservations?.length).toBe(6)
    expect(step1Manual.package.stationMeteorologyInputs).toHaveLength(1)
    expect(step1Manual.package.bridgeTrigTransferInputs).toHaveLength(1)

    // Subsequent configure with a 2nd station meteorology & NO manualPlaneObservations must NOT crash or wipe earlier data!
    const step2Manual = await survey.configureControlPackage({
      projectId: manualProj.id,
      expectedRevision: 0,
      idempotencyKey: 'gap-manual-2',
      stationMeteorology: [{ stationId: 'K2', temperatureC: 24, pressureHpa: 1010 }],
      autoAdjust: true
    })
    expect(step2Manual.package.planeObservations?.length).toBe(6)
    expect(step2Manual.package.stationMeteorologyInputs?.map((m) => m.stationId).sort()).toEqual(['K1', 'K2'])
    expect(step2Manual.package.bridgeTrigTransferInputs).toHaveLength(1)

    // Gap #8: Split-group .suc auto-merge & leveling loop PNG rendering
    const makeSuc = (station: string, targets: Array<[string, number, number]>) => {
      const fl = targets.map(
        ([id, deg, dist]) => `${id.padEnd(12)}, ${deg.toFixed(6)}, 90.000000, ${dist.toFixed(6)}, 0.0000, 0.0`
      )
      const flClose = `${targets[0]![0].padEnd(12)}, ${targets[0]![1].toFixed(6)}, 90.000000, ${targets[0]![2].toFixed(6)}, 0.0000, 0.0`
      const fr = [...targets].reverse().map(
        ([id, deg, dist]) => `${id.padEnd(12)}, ${((deg + 180) % 360).toFixed(6)}, 270.000000, ${dist.toFixed(6)}, 0.0000, 0.0`
      )
      const frOpen = `${targets[0]![0].padEnd(12)}, ${((targets[0]![1] + 180) % 360).toFixed(6)}, 270.000000, ${targets[0]![2].toFixed(6)}, 0.0000, 0.0`
      return [
        `${station.padEnd(12)},1,${targets.length},   0.000,1013.25,20.00`,
        'Start,2026-05-01 08:00:00Z,TPS1200',
        '1',
        ...fl,
        flClose,
        frOpen,
        ...fr,
        'End,2026-05-01 08:15:00Z,TPS1200'
      ].join('\n')
    }
    const mergedBundle = await ingestUniversalSurveyFiles({
      files: [
        {
          fileName: 'ST01_grpA.suc',
          bytes: Buffer.from(makeSuc('ST01', [['P1', 0, 50], ['P2', 40, 60]]), 'utf8')
        },
        {
          fileName: 'ST01_grpB.suc',
          bytes: Buffer.from(makeSuc('ST01', [['P1', 15, 50], ['P3', 95, 70]]), 'utf8')
        }
      ]
    })
    const st01Targets = new Set(mergedBundle.planeObservations.filter((o) => o.station === 'ST01').map((o) => o.target))
    expect([...st01Targets].sort()).toEqual(['P1', 'P2', 'P3'])

    const loopPng = renderHsrLevelingLoopPng({
      points: [
        { id: 'BM1', isFixed: true, height: 10, mhMm: 0 },
        { id: 'P1', isFixed: false, height: 10.25, mhMm: 0.4 },
        { id: 'P2', isFixed: false, height: 10.37, mhMm: 0.5 },
        { id: 'BM2', isFixed: true, height: 10.5, mhMm: 0 }
      ],
      observations: [
        { from: 'BM1', to: 'P1', residualMm: -0.05, routeLengthKm: 0.5 },
        { from: 'P1', to: 'P2', residualMm: 0.04, routeLengthKm: 0.4 },
        { from: 'P2', to: 'BM2', residualMm: -0.03, routeLengthKm: 0.5 }
      ],
      closures: [{ label: 'L1', closureMm: 0.2, limitMm: 4.5, passed: true }],
      isHsrCpiii: false
    })
    expect(loopPng).not.toBeNull()
    expect(loopPng!.pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')

    // Gap #6: Standard-aware Settlement, Tunnel SAA/DSMS, and Track Smoothness evaluations
    const sampleSeries = [
      {
        pointId: 'S01',
        samples: [
          { day: 0, settlementMm: 0, loadRatio: 0.6 },
          { day: 30, settlementMm: 8.5, loadRatio: 1.0 },
          { day: 60, settlementMm: 14.2, loadRatio: 1.0 },
          { day: 100, settlementMm: 18.0, loadRatio: 1.0 },
          { day: 150, settlementMm: 20.5, loadRatio: 1.0 }
        ]
      }
    ]
    const hsrSettle = evaluateSubgradeSettlementPrediction({
      settlementStandard: 'hsr-tb10601',
      structureType: 'subgrade',
      pointSeries: sampleSeries
    })
    const hwySettle = evaluateSubgradeSettlementPrediction({
      settlementStandard: 'highway-jtg',
      structureType: 'subgrade',
      pointSeries: sampleSeries
    })
    expect(hsrSettle.pointEvaluations[0]!.postSettlementLimitMm).toBe(15)
    expect(hwySettle.pointEvaluations[0]!.postSettlementLimitMm).toBe(100)
    expect(hsrSettle.pointEvaluations[0]!.observedSamples).toHaveLength(5)
    expect(hwySettle.summaryMarkdown).toContain('JTG')

    const metroDsms = evaluateTunnelDsmsConvergence({
      chordName: 'K1+100',
      tunnelStandard: 'metro-gb50308',
      ultimateAllowanceMm: 60,
      samples: [
        { day: 0, chordLengthM: 10.0 },
        { day: 1, chordLengthM: 9.9965 } // 3.5 mm/d -> Alarm I under GB 50308 (>=3.0), Warning II under railway-75 (>=2.0)
      ]
    })
    const railDsms = evaluateTunnelDsmsConvergence({
      chordName: 'K1+100',
      tunnelStandard: 'railway-75',
      ultimateAllowanceMm: 60,
      samples: [
        { day: 0, chordLengthM: 10.0 },
        { day: 1, chordLengthM: 9.9965 }
      ]
    })
    expect(metroDsms.managementTier).toBe('I-停工加固')
    expect(railDsms.managementTier).toBe('II-加强支护')

    const saaMetro = reconstructTunnelSaaSection({
      sectionName: 'K1+100',
      tunnelStandard: 'metro-gb50308',
      baselineAnglesDeg: [80, 40, 0, -40, -80],
      currentEpoch: { epochLabel: 'E1', segmentAnglesDeg: [80, 39.9, 0, -39.9, -80] }
    })
    expect(saaMetro.summaryZh).toContain('GB/T 50308')

    const trackRows = [
      { mileageM: 0, gaugeDevMm: 1.4, crossLevelDevMm: 0.5, profileDevMm: 0.2, alignmentDevMm: 0.2 },
      { mileageM: 6, gaugeDevMm: 1.3, crossLevelDevMm: 0.5, profileDevMm: 0.2, alignmentDevMm: 0.2 }
    ]
    const hsrTrack = evaluateSlabTrackFineAdjustment(trackRows, { trackStandard: 'hsr-tb10601' })
    const metroTrack = evaluateSlabTrackFineAdjustment(trackRows, { trackStandard: 'metro-gb50308' })
    expect(hsrTrack.passed).toBe(false)
    expect(metroTrack.passed).toBe(true)

    survey.close()
    engineering.close()
  })
})
