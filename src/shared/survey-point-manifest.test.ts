import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createDesignDocument, createDesignElement } from './design-document'
import {
  createControlNetworkSchematicDoc,
  createMonitoringLayoutSchematicDoc,
  createSurveySymbolElement,
  createTunnelCrossSectionSchematicDoc
} from './survey-design-symbols'
import {
  extractSurveyPointManifest,
  formatDesignFigureManifestMarker,
  formatDesignFigureManifestSidecarPath,
  manifestToInitialMonitoringLedger,
  parseDesignFigureManifestMarker,
  parseSurveyPointManifest,
  reconcileManifestWithMarkdown,
  sha256Hex
} from './survey-point-manifest'

describe('survey-point-manifest', () => {
  it('computes exact FIPS 180-4 SHA-256 matching node:crypto across ASCII and UTF-8 strings', () => {
    for (const sample of ['', 'abc', '地铁保护区监测布点平面图 CJ-01 K12+350', 'x'.repeat(2048)]) {
      const expected = createHash('sha256').update(sample, 'utf8').digest('hex')
      expect(sha256Hex(sample)).toBe(expected)
    }
  })

  it('extracts deterministic SurveyPointManifestV1 from monitoring layout schematic while excluding legends and title block', () => {
    const doc = createMonitoringLayoutSchematicDoc({ title: '既有线监测布点图', scale: 500 })
    const m1 = extractSurveyPointManifest(doc, {
      sourceFigurePath: 'img/monitoring-layout.svg',
      generatedAt: '2026-12-22T01:00:00.000Z',
      scaleDenominator: 500,
      coordOrigin: { northM: 3100000, eastM: 500000 }
    })
    const m2 = extractSurveyPointManifest(doc, {
      sourceFigurePath: 'img/monitoring-layout.svg',
      generatedAt: '2026-12-22T09:30:00.000Z',
      scaleDenominator: 500,
      coordOrigin: { northM: 3100000, eastM: 500000 }
    })

    expect(m1.schemaVersion).toBe(1)
    expect(m1.sourceDesignDocumentId).toBe(doc.id)
    expect(m1.sourceFigurePath).toBe('img/monitoring-layout.svg')
    expect(m1.points).toHaveLength(10)
    expect(m1.countByCategory).toEqual({
      CJ: 3,
      CX: 2,
      JL: 2,
      SW: 1,
      WY: 1,
      ZL: 1
    })
    // Deterministic SHA-256 digest ignores generatedAt timestamp
    expect(m1.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(m1.sha256).toBe(m2.sha256)
    // Coordinates projected from scale denominator
    expect(m1.points.every((p) => typeof p.north === 'number' && typeof p.east === 'number')).toBe(true)
    // Round-trip schema parser validation
    expect(parseSurveyPointManifest(JSON.parse(JSON.stringify(m1)))).toEqual(m1)
  })

  it('extracts control network and tunnel cross-section points accurately without double-counting companion text labels', () => {
    const ctrlDoc = createControlNetworkSchematicDoc({ scale: 1000 })
    const ctrlManifest = extractSurveyPointManifest(ctrlDoc)
    // 7 control points (CP0-01, CPI-01, CPI-02, CPII-01..03, BM-01) + 1 gyro edge symbol
    expect(ctrlManifest.countByCategory.CP0).toBe(1)
    expect(ctrlManifest.countByCategory.CPI).toBe(2)
    expect(ctrlManifest.countByCategory.CPII).toBe(3)
    expect(ctrlManifest.countByCategory.BM).toBe(1)
    expect(ctrlManifest.points.map((p) => p.pointId)).toEqual(
      expect.arrayContaining(['CP0-01', 'CPI-01', 'CPI-02', 'CPII-01', 'CPII-02', 'CPII-03', 'BM-01'])
    )

    const secDoc = createTunnelCrossSectionSchematicDoc()
    const secManifest = extractSurveyPointManifest(secDoc)
    expect(secManifest.points).toHaveLength(8)
    expect(secManifest.points.map((p) => p.pointId)).toEqual(
      expect.arrayContaining(['GD-01', 'SL-L', 'SL-R', 'YJ-L', 'YJ-R', 'DC-01', 'GG-L', 'GG-R'])
    )
  })

  it('extracts survey-* hyphenated symbols, tagged point elements, mileage, and explicit N/E/H coordinates', () => {
    const doc = createDesignDocument({ name: '自定义布点图' })
    const page = doc.pages[0]!

    const sym = createSurveySymbolElement('settlement-point', {
      x: 200,
      y: 180,
      name: 'CJ-10 K12+350 N=3456.12 E=512.34 H=14.25'
    })
    sym.presetName = 'survey-settlement-point'

    const tagged = createDesignElement('ellipse', {
      x: 420,
      y: 240,
      w: 20,
      h: 20,
      name: 'point:WY-08 DK3+120 N=3480.5 E=530.2'
    })

    const hiddenSym = createSurveySymbolElement('water-level', {
      x: 600,
      y: 260,
      name: 'SW-99'
    })
    hiddenSym.hidden = true

    page.elements = [sym, tagged, hiddenSym]
    const manifest = extractSurveyPointManifest(doc)
    expect(manifest.points).toHaveLength(2)
    expect(manifest.points).toEqual([
      expect.objectContaining({
        pointId: 'CJ-10',
        category: 'CJ',
        sectionMileage: 'K12+350',
        north: 3456.12,
        east: 512.34,
        elevation: 14.25
      }),
      expect.objectContaining({
        pointId: 'WY-08',
        category: 'WY',
        sectionMileage: 'DK3+120',
        north: 3480.5,
        east: 530.2
      })
    ])
  })

  it('formats and parses design-figure and legacy railwise-design-ref sidecar markers', () => {
    expect(formatDesignFigureManifestSidecarPath('img/layout-a1b2c3d4.svg')).toBe('img/layout-a1b2c3d4.points.json')
    expect(formatDesignFigureManifestSidecarPath('img/layout-a1b2c3d4.png')).toBe('img/layout-a1b2c3d4.points.json')
    expect(formatDesignFigureManifestSidecarPath('img/layout-a1b2c3d4.points.json')).toBe('img/layout-a1b2c3d4.points.json')

    const marker = formatDesignFigureManifestMarker({
      docId: 'doc_1',
      page: 'page_1',
      figurePath: 'img/plan-1234abcd.svg',
      manifestPath: 'img/plan-1234abcd.points.json',
      sha256: 'a'.repeat(64),
      pointCount: 10
    })
    expect(marker).toContain('<!-- design-figure:')
    expect(marker).toContain('manifest=img/plan-1234abcd.points.json')

    const md = [
      '# 方案',
      marker,
      '![图：布点平面图](img/plan-1234abcd.svg)',
      '',
      '<!-- railwise-design-ref: docId=doc_legacy page=p2 -->',
      '![图：旧版控制网图](img/legacy-ctrl.svg)'
    ].join('\n')

    const parsed = parseDesignFigureManifestMarker(md)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({
      kind: 'design-figure',
      docId: 'doc_1',
      page: 'page_1',
      figurePath: 'img/plan-1234abcd.svg',
      manifestPath: 'img/plan-1234abcd.points.json',
      sha256: 'a'.repeat(64),
      pointCount: 10,
      hasExplicitManifest: true,
      line: 2
    })
    expect(parsed[1]).toMatchObject({
      kind: 'railwise-design-ref',
      docId: 'doc_legacy',
      page: 'p2',
      figurePath: 'img/legacy-ctrl.svg',
      manifestPath: 'img/legacy-ctrl.points.json',
      hasExplicitManifest: false,
      line: 5
    })
  })

  it('reconciles drawing manifest against Writing scheme text, point ranges, and category tables', () => {
    const doc = createMonitoringLayoutSchematicDoc()
    const manifest = extractSurveyPointManifest(doc, { sourceFigurePath: 'img/layout.svg' })

    const alignedMarkdown = [
      '# 地铁保护区第三方监测方案',
      '依据 GB 50026-2020 及 GB 50911-2013 执行。',
      '布设沉降测点 CJ-01～CJ-03、静力水准 JL-01~JL-02、测斜孔 CX-01至CX-02、水平位移 WY-01、支撑轴力 ZL-01、地下水位 SW-01。',
      '',
      '| 编号 | 监测项目 | 测点数 | 监测频率 |',
      '| --- | --- | --- | --- |',
      '| CJ | 竖向沉降监测 | 3 | 1次/天 |',
      '| JL | 静力水准监测 | 2 | 1次/小时 |',
      '| CX | 深层测斜监测 | 2 | 1次/天 |',
      '| WY | 水平位移监测 | 1 | 1次/天 |',
      '| ZL | 支撑轴力监测 | 1 | 1次/天 |',
      '| SW | 地下水位监测 | 1 | 1次/天 |',
      '| 合计 | — | 10 | — |'
    ].join('\n')

    const aligned = reconcileManifestWithMarkdown(manifest, alignedMarkdown)
    expect(aligned.ok).toBe(true)
    expect(aligned.matchedPoints).toHaveLength(10)
    expect(aligned.missingInText).toEqual([])
    expect(aligned.extraInText).toEqual([])
    expect(aligned.categoryCountMismatches).toEqual([])

    const driftedMarkdown = [
      '# 地铁保护区第三方监测方案',
      '布设沉降测点 CJ-01、CJ-02、CJ-04。',
      '其余包括 JL-01、JL-02、CX-01、CX-02、WY-01、ZL-01。',
      '',
      '| 编号 | 监测项目 | 测点数 |',
      '| --- | --- | --- |',
      '| CJ | 竖向沉降监测 | 5 |',
      '| JL | 静力水准监测 | 2 |',
      '| CX | 深层测斜监测 | 2 |',
      '| WY | 水平位移监测 | 1 |',
      '| ZL | 支撑轴力监测 | 1 |',
      '| SW | 地下水位监测 | 1 |'
    ].join('\n')

    const drifted = reconcileManifestWithMarkdown(manifest, driftedMarkdown)
    expect(drifted.ok).toBe(false)
    expect(drifted.missingInText).toEqual(expect.arrayContaining(['CJ-03', 'SW-01']))
    expect(drifted.extraInText).toEqual(['CJ-04'])
    expect(drifted.categoryCountMismatches).toEqual([
      { category: 'CJ', drawingCount: 3, textCount: 5, delta: -2 }
    ])
  })

  it('converts SurveyPointManifestV1 into initial monitoring ledger records for Engineering workspace', () => {
    const doc = createMonitoringLayoutSchematicDoc()
    const manifest = extractSurveyPointManifest(doc, {
      sourceFigurePath: 'img/layout.svg',
      scaleDenominator: 500
    })

    const ledger = manifestToInitialMonitoringLedger(manifest)
    expect(ledger).toHaveLength(10)
    const zl = ledger.find((r) => r.pointId === 'ZL-01')
    expect(zl).toMatchObject({
      pointId: 'ZL-01',
      point: 'ZL-01',
      category: 'ZL',
      monitoringItem: 'ZL',
      monitoringItemName: '支撑轴力监测',
      unit: 'kN',
      status: 'planned',
      initialValue: null,
      sourceDesignDocumentId: doc.id,
      sourceFigurePath: 'img/layout.svg',
      manifestSha256: manifest.sha256
    })
    const sw = ledger.find((r) => r.pointId === 'SW-01')
    expect(sw?.unit).toBe('m')
    const cj = ledger.find((r) => r.pointId === 'CJ-01')
    expect(cj?.unit).toBe('mm')
  })
})
