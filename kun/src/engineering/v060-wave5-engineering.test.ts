import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EngineeringService } from './engineering-service.js'
import { renderMonitoringTrendChart } from './engineering-trend-chart.js'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('v0.6.0 Wave 5 engineering trend chart & multi-epoch merge', () => {
  it('preserves top/bottom Y-axis padding headroom without slicing peak markers', () => {
    const { svg } = renderMonitoringTrendChart(
      [
        { id: '1', monitoringItem: '沉降', point: 'S01', timestamp: '2026-08-01', value: 2, unit: 'mm' },
        { id: '2', monitoringItem: '沉降', point: 'S01', timestamp: '2026-08-02', value: 10, unit: 'mm' }
      ],
      { name: '测试工程', unit: 'mm' }
    )
    const ys = [...svg.matchAll(/<circle data-role="observation" cx="[^"]+" cy="([^"]+)"/g)].map((m) => Number(m[1]))
    expect(ys).toHaveLength(2)
    // TOP = 100, BOTTOM = 320; peak value (10) must NOT be clipped directly onto y = 100
    expect(Math.min(...ys)).toBeGreaterThan(100)
    expect(Math.max(...ys)).toBeLessThan(320)
  })

  it('paginates >10 monitoring points, overlays thresholds, and supports dark theme', () => {
    const obs = Array.from({ length: 15 }, (_, idx) => [
      { id: `p${idx}-1`, monitoringItem: '沉降', point: `S${String(idx + 1).padStart(2, '0')}`, timestamp: '2026-08-01', value: idx + 1, unit: 'mm' },
      { id: `p${idx}-2`, monitoringItem: '沉降', point: `S${String(idx + 1).padStart(2, '0')}`, timestamp: '2026-08-02', value: (idx + 1) * 1.2, unit: 'mm' }
    ]).flat()

    const page1 = renderMonitoringTrendChart(obs, { name: '多测点监测', unit: 'mm' }, {
      paginate: true,
      page: 1,
      pageSize: 10,
      thresholds: { warning: 8, alarm: 12 },
      theme: 'dark'
    })
    expect(page1.pagination).toEqual({
      page: 1,
      pageSize: 10,
      totalPages: 2,
      totalSeries: 15,
      displayedSeries: 10
    })
    expect(page1.svg).toContain('fill="#0f172a"')
    expect(page1.svg).toContain('data-role="threshold-line"')
    expect(page1.svg).toContain('data-threshold="warning"')
    expect(page1.svg).toContain('data-threshold="alarm"')
    // Highest-risk point S15 must be ranked onto page 1
    expect(page1.svg).toContain('S15')

    const page2 = renderMonitoringTrendChart(obs, { name: '多测点监测', unit: 'mm' }, {
      paginate: true,
      page: 2,
      pageSize: 10
    })
    expect(page2.pagination?.displayedSeries).toBe(5)
    expect(page2.svg).toContain('S01')
  })

  it('creates charts for >10-point datasets without failing and merges multi-epoch CSVs with replay integrity', async () => {
    const root = await makeTempDir('ww-v060-eng-')
    const service = new EngineeringService({ rootDir: join(root, 'runtime') })
    try {
      const project = service.createProject({
        name: '多期次地铁沉降监测',
        workspace: root,
        monitoringType: '沉降',
        unit: 'mm',
        thresholds: { warning: 10, alarm: 20 },
        expectedRevision: 0,
        idempotencyKey: 'wave5-proj-1'
      })

      const epoch1Lines = ['monitoringItem,point,time,value,unit']
      const epoch2Lines = ['monitoringItem,point,time,value,unit']
      for (let i = 1; i <= 14; i++) {
        const pt = `DB${String(i).padStart(2, '0')}`
        epoch1Lines.push(`沉降,${pt},2026-08-01,${(i * 0.5).toFixed(2)},mm`)
        epoch2Lines.push(`沉降,${pt},2026-08-05,${(i * 1.1).toFixed(2)},mm`)
      }
      // Include one exact overlapping row in epoch2 to verify deduplication
      epoch2Lines.push('沉降,DB01,2026-08-01,0.50,mm')

      const merged = await service.mergeDatasets({
        projectId: project.id,
        expectedRevision: project.revision,
        idempotencyKey: 'wave5-merge-1',
        name: 'august-epochs',
        files: [
          { name: 'epoch-2.csv', dataBase64: Buffer.from(epoch2Lines.join('\n')).toString('base64') },
          { name: 'epoch-1.csv', dataBase64: Buffer.from(epoch1Lines.join('\n')).toString('base64') }
        ]
      })

      expect(merged.sourceFileName).toBe('august-epochs.json')
      // 14 points * 2 epochs = 28 unique observations (overlap row deduped)
      expect(merged.observationCount).toBe(28)
      expect(merged.timeRange).toEqual({ start: '2026-08-01', end: '2026-08-05' })

      const series = service.getDatasetSeries(merged.id)
      expect(series.items).toHaveLength(1)
      expect(series.items[0]!.points).toHaveLength(14)
      expect(series.items[0]!.points[0]!.point).toBe('DB14')
      expect(series.items[0]!.points[0]!.samples[0]!.timestamp).toBe('2026-08-01')
      expect(series.items[0]!.points[0]!.samples[1]!.cumulative).toBeCloseTo(14 * 1.1 - 14 * 0.5, 4)

      const analysis = service.createAnalysis({
        projectId: project.id,
        datasetId: merged.id,
        expectedRevision: merged.revision,
        idempotencyKey: 'wave5-analysis-1'
      })
      const chart = await service.createChart({
        analysisId: analysis.id,
        chartType: 'trend',
        expectedRevision: 0,
        idempotencyKey: 'wave5-chart-1'
      })
      expect(chart.validation).toBe('valid')

      const preview = await service.previewReport({
        projectId: project.id,
        datasetId: merged.id,
        analysisId: analysis.id,
        expectedRevision: merged.revision,
        idempotencyKey: 'wave5-preview-1'
      })
      expect(preview.charts.length).toBeGreaterThanOrEqual(1)

      const manifest = await service.finalize({
        projectId: project.id,
        datasetId: merged.id,
        analysisId: analysis.id,
        acknowledgeWarnings: true,
        expectedRevision: merged.revision,
        idempotencyKey: 'wave5-finalize-1'
      })
      const replay = await service.replayMonitoringDeliverable(project.id, manifest.id)
      expect(replay.status).toBe('passed')
      expect(replay.reasonCode).toBe('matched')
    } finally {
      service.close()
    }
  })
})
