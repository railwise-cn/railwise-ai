import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import {
  buildCrossingExpressArtifacts,
  CROSSING_EXPRESS_DRAFT_NOTICE_ZH,
  parseAutomatedTotalStationCrossingCsv,
  parseShanghaiHuahuanStaticLevelCsv,
  runCrossingExpressReport,
  type CrossingExpressReportInput
} from './survey-crossing-express.js'

const BASE_THRESHOLDS = {
  warningCumulativeMm: 8,
  alarmCumulativeMm: 12,
  warningRateMmPerDay: 2.0,
  alarmRateMmPerDay: 3.0
}

describe('survey-crossing-express (Automated Crossing High-Frequency Express Report Engine)', () => {
  it('computes normal combined TPS + static-leveling 4h crossing window with exact positive/negative extremes', () => {
    const input: CrossingExpressReportInput = {
      projectName: '通途西路综合管廊盾构下穿地铁 1 号线监测项目',
      lineSection: '地铁 1 号线上行线 K12+280~K12+420',
      crossingStage: 'approaching',
      windowInterval: '4h',
      windowStartIso: '2026-06-05T08:00:00Z',
      windowEndIso: '2026-06-05T12:00:00Z',
      thresholds: BASE_THRESHOLDS,
      workCondition: '盾构刀盘距既有线上行外边线 8.5m，推进环号 #112',
      totalStationRecords: [
        {
          pointId: 'ZDC-01',
          itemType: 'settlement',
          prevMm: -1.2,
          currentMm: -1.4,
          cumulativeMm: -1.4,
          timestampIso: '2026-06-05T12:00:00Z'
        },
        {
          pointId: 'ZDC-02',
          itemType: 'settlement',
          prevMm: 0.3,
          currentMm: 0.5,
          cumulativeMm: 0.5,
          timestampIso: '2026-06-05T12:00:00Z'
        },
        {
          pointId: 'ZSP-01',
          itemType: 'horizontal',
          prevMm: 1.0,
          currentMm: 1.2,
          cumulativeMm: 2.1,
          timestampIso: '2026-06-05T12:00:00Z'
        },
        {
          pointId: 'ZSP-02',
          itemType: 'horizontal',
          prevMm: -0.9,
          currentMm: -1.1,
          cumulativeMm: -2.4,
          timestampIso: '2026-06-05T12:00:00Z'
        },
        {
          pointId: 'ZSL-01',
          itemType: 'convergence',
          prevMm: -0.5,
          currentMm: -0.7,
          cumulativeMm: -1.8,
          timestampIso: '2026-06-05T12:00:00Z'
        }
      ],
      staticLevelRecords: [
        {
          pointId: 'JLSZ-01',
          prevMm: -2.0,
          currentMm: -2.2,
          cumulativeMm: -2.2,
          temperatureC: 19.4,
          timestampIso: '2026-06-05T12:00:00Z'
        },
        {
          pointId: 'JLSZ-02',
          prevMm: 0.1,
          currentMm: 0.25,
          cumulativeMm: 0.25,
          temperatureC: 20.6,
          timestampIso: '2026-06-05T12:00:00Z'
        }
      ]
    }

    const res = runCrossingExpressReport(input)

    expect(res.effectiveWindowHours).toBe(4)
    expect(res.totalPointCount).toBe(7)
    expect(res.totalStationCount).toBe(5)
    expect(res.staticLevelCount).toBe(2)
    expect(res.overallAlertState).toBe('normal')
    expect(res.cumulativeAlertState).toBe('normal')
    expect(res.rateAlertState).toBe('normal')
    expect(res.hasAlert).toBe(false)
    expect(res.exceededPoints).toHaveLength(0)

    // Verify 4 separate groups (TPS settlement, TPS horizontal, TPS convergence, Static-level settlement)
    expect(res.itemSummaries).toHaveLength(4)
    const tpsSettle = res.itemSummaries.find((s) => s.groupKey === 'total-station:settlement')!
    expect(tpsSettle.maxPositiveCumulative?.pointId).toBe('ZDC-02')
    expect(tpsSettle.maxPositiveCumulative?.cumulativeMm).toBe(0.5)
    expect(tpsSettle.maxNegativeCumulative?.pointId).toBe('ZDC-01')
    expect(tpsSettle.maxNegativeCumulative?.cumulativeMm).toBe(-1.4)
    // -0.2mm in 4h => -1.2 mm/d
    expect(tpsSettle.maxAbsRate?.equivalentDailyRateMmPerDay).toBe(-1.2)

    const staticSum = res.itemSummaries.find((s) => s.groupKey === 'static-level:settlement')!
    expect(staticSum.maxPositiveDelta?.pointId).toBe('JLSZ-02')
    expect(staticSum.maxNegativeDelta?.pointId).toBe('JLSZ-01')
    expect(staticSum.temperatureRangeC).toEqual({ minC: 19.4, maxC: 20.6, meanC: 20 })

    // Verify draft disclaimer & IM bulletin text
    expect(res.expressReportMarkdown).toContain(CROSSING_EXPRESS_DRAFT_NOTICE_ZH)
    expect(res.expressReportMarkdown).toContain('AI 辅助审阅草稿，须经监测工程师复核签认')
    expect(res.expressReportMarkdown).toContain('上海华桓静力水准沉降观测明细')
    expect(res.imBulletinText).toContain('4小时常规加密快报')
    expect(res.imBulletinText).toContain('综合正常')
    expect(res.imBulletinText).toContain('无（全部测点在控制限值以内）')
  })

  it('triggers warning state when either cumulative or equivalent daily rate reaches warning threshold in 2h window', () => {
    const res = runCrossingExpressReport({
      projectName: '地铁 2 号线顶管下穿保护区监测',
      lineSection: '下行线 K8+100~K8+200',
      crossingStage: 'passing-tail',
      windowInterval: '2h',
      windowStartIso: '2026-06-05T12:00:00Z',
      windowEndIso: '2026-06-05T14:00:00Z',
      thresholds: BASE_THRESHOLDS,
      totalStationRecords: [
        {
          // Cumulative warning: -8.6 mm (|8.6| >= 8, < 12); rate = (-0.1 / 2) * 24 = -1.2 mm/d (normal)
          pointId: 'ZDC-11',
          itemType: 'settlement',
          prevMm: -8.5,
          currentMm: -8.6,
          cumulativeMm: -8.6,
          timestampIso: '2026-06-05T14:00:00Z'
        }
      ],
      staticLevelRecords: [
        {
          // Rate warning: -0.2 mm in 2h => -2.4 mm/d (|2.4| >= 2.0, < 3.0); cumulative = -5.2 mm (normal)
          pointId: 'JLSZ-08',
          prevMm: -5.0,
          currentMm: -5.2,
          cumulativeMm: -5.2,
          temperatureC: 18.5,
          timestampIso: '2026-06-05T14:00:00Z'
        }
      ]
    })

    expect(res.effectiveWindowHours).toBe(2)
    expect(res.cumulativeAlertState).toBe('warning')
    expect(res.rateAlertState).toBe('warning')
    expect(res.overallAlertState).toBe('warning')
    expect(res.hasAlert).toBe(true)
    expect(res.exceededPoints).toHaveLength(2)

    const ptCum = res.exceededPoints.find((p) => p.pointId === 'ZDC-11')!
    expect(ptCum.triggerBasis).toEqual(['cumulative'])
    expect(ptCum.alertState).toBe('warning')

    const ptRate = res.exceededPoints.find((p) => p.pointId === 'JLSZ-08')!
    expect(ptRate.equivalentDailyRateMmPerDay).toBe(-2.4)
    expect(ptRate.triggerBasis).toEqual(['rate'])
    expect(ptRate.alertState).toBe('warning')

    expect(res.imBulletinText).toContain('预警（黄色）')
    expect(res.imBulletinText).toContain('ZDC-11')
    expect(res.imBulletinText).toContain('JLSZ-08')
  })

  it('triggers alarm on 15min directly-under high-frequency window with dual-line exceedance sorting', () => {
    const res = runCrossingExpressReport({
      projectName: '盾构正穿既有地铁 4 号线专项监测',
      lineSection: '上行线 K5+500~K5+600',
      crossingStage: 'directly-under',
      windowInterval: '15min',
      windowStartIso: '2026-06-05T14:00:00Z',
      windowEndIso: '2026-06-05T14:15:00Z',
      thresholds: BASE_THRESHOLDS,
      totalStationRecords: [
        {
          // Both cumulative (-13.4 >= 12) and rate (-0.05 / 0.25 * 24 = -4.8 >= 3.0) in ALARM
          pointId: 'ZDC-20',
          itemType: 'settlement',
          prevMm: -13.35,
          currentMm: -13.4,
          cumulativeMm: -13.4,
          timestampIso: '2026-06-05T14:15:00Z'
        },
        {
          // Convergence normal
          pointId: 'ZSL-20',
          itemType: 'convergence',
          prevMm: 1.1,
          currentMm: 1.11,
          cumulativeMm: 1.11,
          timestampIso: '2026-06-05T14:15:00Z'
        }
      ],
      staticLevelRecords: [
        {
          // Warning cumulative (-9.1), normal rate (-0.01 / 0.25 * 24 = -0.96)
          pointId: 'JLSZ-20',
          prevMm: -9.09,
          currentMm: -9.1,
          cumulativeMm: -9.1,
          timestampIso: '2026-06-05T14:15:00Z'
        }
      ]
    })

    expect(res.effectiveWindowHours).toBe(0.25)
    expect(res.cumulativeAlertState).toBe('alarm')
    expect(res.rateAlertState).toBe('alarm')
    expect(res.overallAlertState).toBe('alarm')
    expect(res.hasAlert).toBe(true)
    expect(res.exceededPoints).toHaveLength(2)
    // Alarm point MUST be sorted first ahead of warning point
    expect(res.exceededPoints[0]?.pointId).toBe('ZDC-20')
    expect(res.exceededPoints[0]?.alertState).toBe('alarm')
    expect(res.exceededPoints[0]?.triggerBasis).toEqual(['cumulative', 'rate'])
    expect(res.exceededPoints[0]?.equivalentDailyRateMmPerDay).toBe(-4.8)
    expect(res.exceededPoints[1]?.pointId).toBe('JLSZ-20')
    expect(res.exceededPoints[1]?.alertState).toBe('warning')

    expect(res.imBulletinText).toContain('15分钟高频快报')
    expect(res.imBulletinText).toContain('报警（红色）')
    expect(res.expressReportMarkdown).toContain('已触发报警阈值')
    expect(res.expressReportMarkdown).toContain('正穿/近距下穿关键阶段')
  })

  it('falls back to nominal interval hours when ISO timestamps are identical and rejects invalid thresholds', () => {
    const res = runCrossingExpressReport({
      projectName: '穿后跟踪项目',
      lineSection: 'K1+000',
      crossingStage: 'post-crossing',
      windowInterval: '2h',
      windowStartIso: '2026-06-05T14:00:00Z',
      windowEndIso: '2026-06-05T14:00:00Z',
      thresholds: BASE_THRESHOLDS,
      totalStationRecords: [],
      staticLevelRecords: [
        {
          pointId: 'SL-1',
          prevMm: -1.0,
          currentMm: -1.1,
          cumulativeMm: -1.1,
          timestampIso: '2026-06-05T14:00:00Z'
        }
      ]
    })
    expect(res.effectiveWindowHours).toBe(2)
    expect(res.records[0]?.equivalentDailyRateMmPerDay).toBe(-1.2)

    expect(() =>
      runCrossingExpressReport({
        projectName: '异常阈值项目',
        lineSection: 'K1+000',
        crossingStage: 'approaching',
        windowInterval: '4h',
        windowStartIso: '2026-06-05T08:00:00Z',
        windowEndIso: '2026-06-05T12:00:00Z',
        thresholds: {
          warningCumulativeMm: 15,
          alarmCumulativeMm: 10,
          warningRateMmPerDay: 2,
          alarmRateMmPerDay: 3
        },
        totalStationRecords: [],
        staticLevelRecords: []
      })
    ).toThrow(/warningCumulativeMm/)
  })

  it('parses raw automated total-station and Shanghai Huahuan CSVs and exports A3 landscape .xlsx, .docx, .pdf and DingTalk/Lark cards', async () => {
    const tpsCsv = [
      '测点,监测项目,上期读数,本期读数,累计变化,时间',
      'ZDC-01,沉降,-6.8,-7.4,-7.4,2026-06-05T12:00:00Z',
      'ZSL-01,净空收敛,-2.1,-2.3,-2.3,2026-06-05T12:00:00Z'
    ].join('\n')
    const huahuanCsv = [
      '通道,上期沉降,本期沉降,累计沉降,温度℃,时间',
      'HH-01,-9.8,-10.5,-10.5,21.2,2026-06-05T12:00:00Z',
      'HH-02,-4.0,-4.2,-4.2,20.8,2026-06-05T12:00:00Z'
    ].join('\n')

    const tpsRecords = parseAutomatedTotalStationCrossingCsv(tpsCsv)
    const staticRecords = parseShanghaiHuahuanStaticLevelCsv(huahuanCsv)
    expect(tpsRecords).toHaveLength(2)
    expect(staticRecords).toHaveLength(2)
    expect(staticRecords[0]!.temperatureC).toBe(21.2)

    const report = runCrossingExpressReport({
      projectName: '盾构穿越地铁3号线监测',
      lineSection: '上行线 K9+200~K9+300',
      crossingStage: 'directly-under',
      windowInterval: '2h',
      windowStartIso: '2026-06-05T10:00:00Z',
      windowEndIso: '2026-06-05T12:00:00Z',
      thresholds: BASE_THRESHOLDS,
      totalStationRecords: tpsRecords,
      staticLevelRecords: staticRecords
    })

    const artifacts = await buildCrossingExpressArtifacts(report)
    expect(artifacts.threeColor.overallThreeColor).toBe('red') // HH-01 rate = -0.7/2*24 = -8.4 mm/d >= 3.0
    expect(artifacts.summarySvg).toContain('<svg')
    expect(artifacts.dingtalkCard.msgtype).toBe('actionCard')
    expect(artifacts.larkCard.msg_type).toBe('interactive')

    // Verify A3 landscape XLSX structure
    const xlsxZip = await JSZip.loadAsync(artifacts.xlsxBytes)
    const sheet1Xml = await xlsxZip.file('xl/worksheets/sheet1.xml')!.async('text')
    expect(sheet1Xml).toContain('paperSize="8"')
    expect(sheet1Xml).toContain('orientation="landscape"')

    // Verify A3 landscape DOCX structure
    const docxZip = await JSZip.loadAsync(artifacts.docxBytes)
    const docXml = await docxZip.file('word/document.xml')!.async('text')
    expect(docXml).toContain('w:w="23811"')
    expect(docXml).toContain('w:orient="landscape"')

    // Verify A3 landscape PDF header & MediaBox
    const pdfText = new TextDecoder().decode(artifacts.pdfBytes)
    expect(pdfText.startsWith('%PDF-1.4')).toBe(true)
    expect(pdfText).toContain('1190.55 841.89')
  })
})
