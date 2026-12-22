import { describe, expect, it } from 'vitest'
import {
  generateMonitoringSpecialReport,
  MONITORING_SPECIAL_REPORT_CATALOG,
  type MonitoringSpecialReportType
} from './monitoring-special-reports.js'
import { runMonitoringSignalPipeline } from './monitoring-signal-engine.js'
import { runMultiModelForecast } from './monitoring-forecast-engine.js'
import { fitPeckGaussianTrough } from './monitoring-profile-tqi.js'
import { evaluateGb50911BenchmarkStability } from './monitoring-datum-stability.js'

describe('monitoring-special-reports (9-Type Monitoring Special Report Matrix & Write Handoff)', () => {
  it('exposes all 9 required monitoring special report types and generates Markdown + embedded SVGs + Write handoff payload', () => {
    expect(MONITORING_SPECIAL_REPORT_CATALOG).toHaveLength(9)
    const types: MonitoringSpecialReportType[] = [
      'daily',
      'weekly',
      'monthly',
      'quarterly',
      'annual',
      'crossing_express',
      'initial_acceptance',
      'alarm_clearance',
      'datum_stability'
    ]
    expect(MONITORING_SPECIAL_REPORT_CATALOG.map((c) => c.type)).toEqual(types)

    const signalResult = runMonitoringSignalPipeline({
      pointId: 'DB-01',
      samples: Array.from({ length: 16 }, (_, i) => ({
        day: i * 5,
        value: -0.12 * i * 5 + 0.15 * Math.sin(i * 0.6),
        temperatureC: 15 + 6 * Math.sin(i * 0.6)
      }))
    })
    const forecastResult = runMultiModelForecast({
      pointId: 'DB-01',
      samples: Array.from({ length: 12 }, (_, i) => ({
        day: i * 5,
        value: -14 * (1 - Math.exp(-0.03 * i * 5))
      }))
    })
    const peckResult = fitPeckGaussianTrough({
      samples: [-10, -5, 0, 5, 10].map((x) => ({
        positionM: x,
        settlementMm: -12 * Math.exp(-(x * x) / (2 * 25))
      }))
    })
    const gb50911Result = evaluateGb50911BenchmarkStability({
      m0Mm: 0.5,
      epoch1: [
        { pointId: 'BM1', elevationM: 10.0 },
        { pointId: 'BM2', elevationM: 11.0 },
        { pointId: 'BM3', elevationM: 12.0 }
      ],
      epoch2: [
        { pointId: 'BM1', elevationM: 10.0001 },
        { pointId: 'BM2', elevationM: 10.9999 },
        { pointId: 'BM3', elevationM: 11.9965 }
      ]
    })

    for (const reportType of types) {
      const rep = generateMonitoringSpecialReport({
        reportType,
        projectName: '地铁 6 号线保护区监测项目',
        lineSection: '上行线 K12+100~K12+500',
        reportPeriodStart: '2026-06-01',
        reportPeriodEnd: '2026-06-30',
        pointRows: [
          {
            pointId: 'DB-01',
            monitoringItem: '道床沉降',
            currentMm: -8.2,
            periodDeltaMm: -0.35,
            cumulativeMm: -8.2,
            rateMmPerDay: -0.35,
            severity: 'yellow'
          }
        ],
        initialValueRows: [
          {
            pointId: 'DB-01',
            monitoringItem: '道床沉降',
            reading1Mm: 100.1,
            reading2Mm: 100.2,
            reading3Mm: 100.15,
            maxDiscrepancyMm: 0.1,
            limitMm: 0.5,
            initialValueMm: 100.15,
            passed: true
          }
        ],
        alarmItems: [
          {
            alarmId: 'ALM-001',
            sectionId: 'K12+200',
            pointId: 'DB-01',
            monitoringItem: '道床沉降',
            state: 'cleared',
            currentSeverity: 'normal',
            peakSeverity: 'orange',
            latestCumulativeMm: -8.2,
            latestRateMmPerDay: -0.2,
            triggeredAtIso: '2026-06-10T08:00:00Z',
            clearedAtIso: '2026-06-15T08:00:00Z'
          }
        ],
        signalResult: reportType === 'monthly' ? signalResult : undefined,
        forecastResult: reportType === 'monthly' ? forecastResult : undefined,
        peckResult: reportType === 'monthly' ? peckResult : undefined,
        gb50911Result: reportType === 'datum_stability' ? gb50911Result : undefined
      })

      expect(rep.reportType).toBe(reportType)
      expect(rep.markdown).toContain('地铁 6 号线保护区监测项目')
      expect(rep.markdown).toContain('AI 辅助审阅声明')
      expect(rep.writeWorkspaceHandoff.fileName.endsWith('.md')).toBe(true)
      expect(rep.writeWorkspaceHandoff.markdown).toBe(rep.markdown)
      if (reportType === 'monthly') {
        expect(rep.embeddedCharts).toHaveLength(3)
        expect(rep.markdown).toContain('<svg ')
      }
      if (reportType === 'datum_stability') {
        expect(rep.markdown).toContain('BM3')
        expect(rep.markdown).toContain('不稳定')
      }
    }
  })
})
