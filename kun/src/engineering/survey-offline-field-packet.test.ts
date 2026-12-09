import { createHash } from 'node:crypto'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { computeLevelingIAngle } from './survey-field-guidance.js'
import {
  OFFLINE_FIELD_PACKET_KIND,
  OFFLINE_FIELD_PACKET_SCHEMA_VERSION,
  OFFLINE_FIELD_RETURN_KIND,
  buildOfflineFieldPacket,
  canonicalizeOfflinePacketJson,
  computeOfflinePacketSha256,
  parseStakeoutPointsCsv,
  signOfflineFieldReturnPacket,
  verifyAndIngestOfflineReturnPacket,
  type OfflineFieldReturnPayloadV1
} from './survey-offline-field-packet.js'

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function nodeSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

describe('survey-offline-field-packet: SHA-256 & canonical JSON determinism', () => {
  it('matches node:crypto SHA-256 bit-for-bit on ASCII, empty, and multi-block UTF-8 Chinese payloads', () => {
    const samples = [
      '',
      'abc',
      'The quick brown fox jumps over the lazy dog',
      '地铁6号线 K12+300~K13+100 地下盾构区间夜班天窗点作业 · 水准仪 i 角 ≤ 15″ · GB/T 50308-2017 & GB 50911-2013',
      '隧道深埋零信号离线数据包校验测试'.repeat(20)
    ]
    for (const sample of samples) {
      expect(computeOfflinePacketSha256(sample)).toBe(nodeSha256(sample))
    }
  })

  it('produces identical canonical JSON and SHA-256 regardless of object key order or undefined properties', () => {
    const a = { z: 1, a: { c: 3, b: 2, omitMe: undefined }, list: [{ y: '东', x: '北' }] }
    const b = { list: [{ x: '北', y: '东' }], a: { b: 2, c: 3 }, z: 1 }
    expect(canonicalizeOfflinePacketJson(a)).toBe(canonicalizeOfflinePacketJson(b))
    expect(computeOfflinePacketSha256(canonicalizeOfflinePacketJson(a))).toBe(
      nodeSha256(canonicalizeOfflinePacketJson(b))
    )
  })
})

describe('survey-offline-field-packet: buildOfflineFieldPacket', () => {
  it('builds deterministic metro tunnel packet with auto-populated standards, checklist, SHA-256, and zero-CDN standalone HTML', () => {
    const input = {
      projectName: '宁波地铁 6 号线保护区监测',
      projectCode: 'NB-M6-2026',
      shiftName: '2026-06-10 夜班天窗点 #1',
      tunnelSection: 'K12+300~K13+100 左线盾构区间',
      operatorName: '张工',
      lineType: 'metro-underground' as const,
      monitoringGrade: 'monitoring-2' as const,
      generatedAtIso: '2026-06-10T14:00:00.000Z',
      stakeoutPoints: [
        { pointId: 'ZDC-01', xNorthM: 3345120.452, yEastM: 512340.128, designElevationM: 12.45, remark: '道床沉降点' },
        { pointId: 'ZSL-01', xNorthM: 3345150.105, yEastM: 512341.004, designElevationM: 15.82, remark: '拱顶收敛断面' }
      ]
    }

    const built1 = buildOfflineFieldPacket(input)
    const built2 = buildOfflineFieldPacket(input)

    expect(built1.manifestSha256).toBe(built2.manifestSha256)
    expect(built1.manifestSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(built1.packetJson.schemaVersion).toBe(OFFLINE_FIELD_PACKET_SCHEMA_VERSION)
    expect(built1.packetJson.packetKind).toBe(OFFLINE_FIELD_PACKET_KIND)
    expect(built1.packetJson.manifestSha256).toBe(built1.manifestSha256)

    // Verify manifestSha256 against node:crypto directly over canonical payload excluding manifestSha256
    const { manifestSha256: _sig, ...payloadWithoutSig } = built1.packetJson
    expect(built1.manifestSha256).toBe(nodeSha256(canonicalizeOfflinePacketJson(payloadWithoutSig)))

    // Auto-populated checklist & current-edition standards from survey-standards-catalog.ts
    expect(built1.packetJson.checklistItems.length).toBeGreaterThanOrEqual(8)
    expect(built1.packetJson.checklistItems.some((c) => c.title.includes('天窗点'))).toBe(true)
    expect(built1.packetJson.checklistItems.some((c) => c.title.includes('i 角'))).toBe(true)
    expect(built1.packetJson.standardsSummary.length).toBeGreaterThanOrEqual(5)
    expect(built1.packetJson.standardsSummary.some((s) => s.code === 'GB/T 50308-2017')).toBe(true)
    expect(built1.packetJson.standardsSummary.some((s) => s.code === 'GB 50911-2013')).toBe(true)
    // Zero superseded standards
    expect(built1.packetJson.standardsSummary.some((s) => s.code.includes('2007') || s.code.includes('2008'))).toBe(false)
    expect(built1.packetJson.offlineTolerances.iAngleLimitArcsec).toBe(15)

    // Standalone HTML zero-CDN and offline PWA requirements
    const html = built1.standaloneHtml
    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('data:application/manifest+json;charset=utf-8,')
    expect(html).toContain('localStorage')
    expect(html).toContain('capture="environment"')
    expect(html).toContain('accept="image/*"')
    expect(html).toContain('导出回传数据包 (.json)')
    expect(html).toContain(built1.manifestSha256)

    // Strict zero-external-URL assertion on <script> and <link> tags AND entire HTML
    const scriptAndLinkTags = html.match(/<(?:script|link)\b[^>]*>/gi) ?? []
    expect(scriptAndLinkTags.length).toBeGreaterThanOrEqual(3)
    for (const tag of scriptAndLinkTags) {
      expect(tag).not.toMatch(/https?:\/\//i)
    }
    expect(html).not.toMatch(/https?:\/\//i)
  })

  it('auto-populates TB 10601-2022 tolerances for HSR deep-buried tunnels and safely escapes </script> in user fields', () => {
    const built = buildOfflineFieldPacket({
      projectName: '沪渝蓉高铁长大隧道 </script><script>alert(1)</script>',
      shiftName: '夜班 #2',
      lineType: 'hsr-tunnel',
      monitoringGrade: 'hsr-cpiii',
      generatedAtIso: '2026-06-11T00:00:00.000Z',
      stakeoutPoints: [
        { pointId: 'CP3-101', xNorthM: 3400100.5, yEastM: 520100.25, designElevationM: 42.123, remark: '洞内</script>点' }
      ]
    })

    expect(built.packetJson.standardsSummary.some((s) => s.code === 'TB 10601-2022')).toBe(true)
    expect(built.packetJson.standardsSummary.some((s) => s.code === 'TB 10101-2018')).toBe(true)
    // Only 1 closing </script> tag should exist in the entire document (our real script terminator)
    const closingScriptCount = (built.standaloneHtml.match(/<\/script>/gi) ?? []).length
    expect(closingScriptCount).toBe(1)
    expect(built.standaloneHtml).not.toMatch(/https?:\/\//i)
  })

  it('parses stakeout CSV snippets flexibly (skipping headers/comments and supporting Chinese commas)', () => {
    const pts = parseStakeoutPointsCsv(
      [
        '# 隧道放样点',
        '点号,X北坐标(m),Y东坐标(m),设计高程(m),备注',
        'ZDC-01, 3345120.452, 512340.128, 12.450, 左线道床沉降',
        'ZSP-02，3345135.200，512340.880，-，边墙水平位移',
        'GJD-03\t3345150.000\t512341.200\t15.900\t拱顶沉降点'
      ].join('\n')
    )
    expect(pts).toHaveLength(3)
    expect(pts[0]).toEqual({
      pointId: 'ZDC-01',
      xNorthM: 3345120.452,
      yEastM: 512340.128,
      designElevationM: 12.45,
      remark: '左线道床沉降'
    })
    expect(pts[1]?.designElevationM).toBeUndefined()
    expect(pts[2]?.pointId).toBe('GJD-03')
  })
})

describe('survey-offline-field-packet: verifyAndIngestOfflineReturnPacket', () => {
  function makeBasePacketAndCompleteReturn() {
    const built = buildOfflineFieldPacket({
      projectName: '地铁 6 号线保护区监测',
      projectCode: 'M6-PROT',
      shiftName: '2026-06-10 夜班天窗点 #1',
      tunnelSection: 'K12+300~K13+100 左线',
      operatorName: '李工',
      lineType: 'metro-underground',
      monitoringGrade: 'monitoring-2',
      generatedAtIso: '2026-06-10T14:00:00.000Z',
      stakeoutPoints: [{ pointId: 'ZDC-01', xNorthM: 3345120.45, yEastM: 512340.12, designElevationM: 12.45 }]
    })

    const returnPayload: OfflineFieldReturnPayloadV1 = {
      schemaVersion: OFFLINE_FIELD_PACKET_SCHEMA_VERSION,
      packetKind: OFFLINE_FIELD_RETURN_KIND,
      parentPacketId: built.packetJson.packetId,
      parentPacketSha256: built.manifestSha256,
      projectName: built.packetJson.projectName,
      projectCode: built.packetJson.projectCode,
      shiftName: built.packetJson.shiftName,
      tunnelSection: built.packetJson.tunnelSection,
      operatorName: '李工',
      lineType: built.packetJson.lineType,
      monitoringGrade: built.packetJson.monitoringGrade,
      exportedAtIso: '2026-06-10T19:30:00.000Z',
      meteorology: {
        temperatureC: 18.6,
        pressureHpa: 1012.4,
        humidityPct: 76,
        tunnelVentilation: '机械通风良好'
      },
      iAngleRecords: [
        {
          instrumentId: 'LVL-01',
          a1Mm: 1520.4,
          b1Mm: 1310.2,
          a2Mm: 1605.0,
          b2Mm: 1396.0,
          distanceM: 50,
          grade: 'monitoring-2',
          previousIAngleArcsec: 3.5,
          reportedIAngleArcsec: 4.95,
          reportedPassed: true
        }
      ],
      checklistResponses: built.packetJson.checklistItems.map((item) => ({
        id: item.id,
        title: item.title,
        mandatory: item.mandatory,
        checked: true,
        checkedAtIso: '2026-06-10T15:10:00.000Z'
      })),
      burialInspections: [
        {
          pointId: 'ZDC-01',
          status: 'intact',
          stable: true,
          protectionCapOk: true,
          sketchCompleted: true,
          photoDataUrl: TINY_PNG_DATA_URL,
          photoCaption: 'ZDC-01 标志近景'
        }
      ],
      stakeoutCompletedIds: ['ZDC-01'],
      fieldNotes: '天窗点作业顺利完成，无异常渗漏水。'
    }

    const signed = signOfflineFieldReturnPacket(returnPayload)
    return { built, returnPayload, signed, signedText: JSON.stringify(signed, null, 2) }
  }

  it('passes full verification, links parent packet SHA-256, matches computeLevelingIAngle, and generates archival Markdown', () => {
    const { built, signedText } = makeBasePacketAndCompleteReturn()
    const report = verifyAndIngestOfflineReturnPacket(signedText, built.manifestSha256)

    expect(report.verdict).toBe('PASS')
    expect(report.schemaValid).toBe(true)
    expect(report.signatureValid).toBe(true)
    expect(report.parentLinkChecked).toBe(true)
    expect(report.parentLinkValid).toBe(true)
    expect(report.blockingFindings).toHaveLength(0)
    expect(report.warningFindings).toHaveLength(0)
    expect(report.completenessGates.meteorologyComplete).toBe(true)
    expect(report.completenessGates.iAngleCheckPresent).toBe(true)
    expect(report.completenessGates.iAngleCheckAllPassed).toBe(true)
    expect(report.completenessGates.safetyChecklistComplete).toBe(true)
    expect(report.completenessGates.burialPhotosComplete).toBe(true)

    // Cross-verify embedded i-angle calculation against canonical computeLevelingIAngle
    const refIAngle = computeLevelingIAngle({
      a1Mm: 1520.4,
      b1Mm: 1310.2,
      a2Mm: 1605.0,
      b2Mm: 1396.0,
      distanceM: 50,
      grade: 'monitoring-2',
      previousIAngleArcsec: 3.5
    })
    const verified = report.iAngleValidations[0]!
    expect(verified.deltaH1Mm).toBe(refIAngle.deltaH1Mm)
    expect(verified.deltaH2Mm).toBe(refIAngle.deltaH2Mm)
    expect(verified.iAngleArcsec).toBe(refIAngle.iAngleArcsec)
    expect(verified.limitArcsec).toBe(refIAngle.limitArcsec)
    expect(verified.dailyDriftArcsec).toBe(refIAngle.dailyDriftArcsec)
    expect(verified.passed).toBe(refIAngle.passed)
    expect(verified.status).toBe(refIAngle.status)
    expect(verified.reportedMismatch).toBe(false)

    // Archival Markdown summary contains key sections
    expect(report.markdownSummary).toContain('# 离线隧道外业回传验收单')
    expect(report.markdownSummary).toContain('`PASS`')
    expect(report.markdownSummary).toContain(built.manifestSha256)
    expect(report.markdownSummary).toContain('LVL-01')
    expect(report.markdownSummary).toContain('ZDC-01')
  })

  it('rejects tampered return packets when any field is altered without re-signing returnSha256', () => {
    const { built, signed } = makeBasePacketAndCompleteReturn()
    const tampered = {
      ...signed,
      meteorology: { ...signed.meteorology, temperatureC: 25.0 }
    }
    const report = verifyAndIngestOfflineReturnPacket(JSON.stringify(tampered), built.manifestSha256)

    expect(report.verdict).toBe('BLOCKED')
    expect(report.schemaValid).toBe(true)
    expect(report.signatureValid).toBe(false)
    expect(report.blockingFindings.some((f) => f.code === 'RETURN_SHA256_MISMATCH')).toBe(true)
    expect(report.computedReturnSha256).not.toBe(report.declaredReturnSha256)
  })

  it('rejects malformed JSON, invalid schema, and mismatched parentPacketSha256', () => {
    const badJson = verifyAndIngestOfflineReturnPacket('{ truncated json')
    expect(badJson.verdict).toBe('BLOCKED')
    expect(badJson.schemaValid).toBe(false)
    expect(badJson.blockingFindings[0]?.code).toBe('INVALID_JSON')

    const badSchema = verifyAndIngestOfflineReturnPacket(JSON.stringify({ schemaVersion: '9.9', foo: 'bar' }))
    expect(badSchema.verdict).toBe('BLOCKED')
    expect(badSchema.schemaValid).toBe(false)
    expect(badSchema.blockingFindings[0]?.code).toBe('SCHEMA_INVALID')

    const { signedText } = makeBasePacketAndCompleteReturn()
    const wrongParentSha = '0'.repeat(64)
    const mismatchParent = verifyAndIngestOfflineReturnPacket(signedText, wrongParentSha)
    expect(mismatchParent.verdict).toBe('BLOCKED')
    expect(mismatchParent.signatureValid).toBe(true)
    expect(mismatchParent.parentLinkChecked).toBe(true)
    expect(mismatchParent.parentLinkValid).toBe(false)
    expect(mismatchParent.blockingFindings.some((f) => f.code === 'PARENT_PACKET_MISMATCH')).toBe(true)
  })

  it('blocks shifts whose embedded leveling i-angle exceeds ±15″ or daily drift ≥ 3″', () => {
    const { built, returnPayload } = makeBasePacketAndCompleteReturn()
    // Δh1 - Δh2 = 4.242 mm over 50 m -> i ≈ 17.50″ > 15″
    const failedIAngleSigned = signOfflineFieldReturnPacket({
      ...returnPayload,
      iAngleRecords: [
        {
          instrumentId: 'LVL-02',
          a1Mm: 1504.242,
          b1Mm: 1400.0,
          a2Mm: 1500.0,
          b2Mm: 1400.0,
          distanceM: 50,
          grade: 'monitoring-2',
          reportedIAngleArcsec: 4.0,
          reportedPassed: true
        }
      ]
    })

    const report = verifyAndIngestOfflineReturnPacket(JSON.stringify(failedIAngleSigned), built.manifestSha256)
    expect(report.verdict).toBe('BLOCKED')
    expect(report.signatureValid).toBe(true)
    expect(report.completenessGates.iAngleCheckAllPassed).toBe(false)
    expect(report.blockingFindings.some((f) => f.code === 'I_ANGLE_EXCEEDED')).toBe(true)
    expect(report.warningFindings.some((f) => f.code === 'I_ANGLE_REPORTED_MISMATCH')).toBe(true)
  })

  it('flags all completeness gates (missing meteorology, missing i-angle, unchecked safety items, missing burial photos)', () => {
    const { built, returnPayload } = makeBasePacketAndCompleteReturn()
    const incompleteSigned = signOfflineFieldReturnPacket({
      ...returnPayload,
      meteorology: { humidityPct: 80 }, // missing temperatureC & pressureHpa
      iAngleRecords: [],
      checklistResponses: returnPayload.checklistResponses.map((item, idx) => ({
        ...item,
        checked: idx > 1 // first 2 safety items unchecked
      })),
      burialInspections: [
        {
          pointId: 'ZDC-01',
          status: 'newly-buried',
          stable: true
          // missing photoDataUrl
        }
      ]
    })

    const report = verifyAndIngestOfflineReturnPacket(JSON.stringify(incompleteSigned), built.manifestSha256)
    expect(report.verdict).toBe('WARNING')
    expect(report.signatureValid).toBe(true)
    expect(report.blockingFindings).toHaveLength(0)

    const codes = new Set(report.warningFindings.map((f) => f.code))
    expect(codes.has('MISSING_METEOROLOGY')).toBe(true)
    expect(codes.has('MISSING_I_ANGLE_CHECK')).toBe(true)
    expect(codes.has('UNCHECKED_SAFETY_ITEMS')).toBe(true)
    expect(codes.has('MISSING_BURIAL_PHOTOS')).toBe(true)

    expect(report.completenessGates.meteorologyComplete).toBe(false)
    expect(report.completenessGates.iAngleCheckPresent).toBe(false)
    expect(report.completenessGates.safetyChecklistComplete).toBe(false)
    expect(report.completenessGates.uncheckedSafetyIds).toHaveLength(2)
    expect(report.completenessGates.burialPhotosComplete).toBe(false)
    expect(report.completenessGates.missingPhotoPointIds).toEqual(['ZDC-01'])

    // Also flag MISSING_BURIAL_PHOTOS when burialInspections is completely empty
    const noBurialSigned = signOfflineFieldReturnPacket({
      ...returnPayload,
      burialInspections: []
    })
    const noBurialReport = verifyAndIngestOfflineReturnPacket(JSON.stringify(noBurialSigned), built.manifestSha256)
    expect(noBurialReport.verdict).toBe('WARNING')
    expect(noBurialReport.warningFindings.some((f) => f.code === 'MISSING_BURIAL_PHOTOS')).toBe(true)
  })

  it('blocks shifts when i-angle daily drift reaches or exceeds 3″ even if |i| ≤ 15″', () => {
    const { built, returnPayload } = makeBasePacketAndCompleteReturn()
    const driftSigned = signOfflineFieldReturnPacket({
      ...returnPayload,
      iAngleRecords: [
        {
          instrumentId: 'LVL-03',
          a1Mm: 1520.4,
          b1Mm: 1310.2,
          a2Mm: 1605.0,
          b2Mm: 1396.0,
          distanceM: 50,
          grade: 'grade-1',
          previousIAngleArcsec: 1.5 // |4.95 - 1.5| = 3.45" >= 3"
        }
      ]
    })
    const report = verifyAndIngestOfflineReturnPacket(JSON.stringify(driftSigned), built.manifestSha256)
    expect(report.verdict).toBe('BLOCKED')
    expect(report.iAngleValidations[0]?.iAnglePassed).toBe(true)
    expect(report.iAngleValidations[0]?.driftPassed).toBe(false)
    expect(report.blockingFindings.some((f) => f.code === 'I_ANGLE_EXCEEDED')).toBe(true)
  })

  it('rejects invalid buildOfflineFieldPacket inputs cleanly', () => {
    expect(() =>
      buildOfflineFieldPacket({
        projectName: '   ',
        shiftName: '夜班',
        lineType: 'metro-underground',
        monitoringGrade: 'monitoring-2',
        stakeoutPoints: []
      })
    ).toThrow(/projectName/)
    expect(() =>
      buildOfflineFieldPacket({
        projectName: '项目A',
        shiftName: '',
        lineType: 'metro-underground',
        monitoringGrade: 'monitoring-2',
        stakeoutPoints: []
      })
    ).toThrow(/shiftName/)
  })

  it('keeps embedded HTML pure-JS SHA-256 and canonicalizer byte-identical to the desktop verifier', () => {
    const { built, returnPayload, signed } = makeBasePacketAndCompleteReturn()
    // Extract the embedded <script> block's sha256Hex + canonicalizeJson functions and verify inside vm
    const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(built.standaloneHtml)
    expect(scriptMatch).not.toBeNull()
    const scriptSrc = scriptMatch![1]!
    const fnEndIdx = scriptSrc.indexOf('function esc(')
    expect(fnEndIdx).toBeGreaterThan(0)
    const startIdx = scriptSrc.indexOf('var K = [')
    expect(startIdx).toBeGreaterThan(0)

    const sandbox = {
      TextEncoder,
      Uint8Array,
      Uint32Array,
      DataView,
      Object,
      Array,
      JSON,
      Math,
      isFinite,
      resultSha: ''
    }
    const snippet =
      scriptSrc.slice(startIdx, fnEndIdx) +
      '\nresultSha = sha256Hex(canonicalizeJson(' +
      JSON.stringify(returnPayload) +
      '));'
    vm.runInNewContext(snippet, sandbox)
    expect(sandbox.resultSha).toBe(signed.returnSha256)
  })
})
