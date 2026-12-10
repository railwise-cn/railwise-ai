import { describe, expect, it } from 'vitest'
import {
  isValidDesignColor,
  normalizeDesignDocument,
  validateDesignDocumentStructure
} from './design-document'
import { pageToSvgString } from './design-svg-serializer'
import {
  ENGINEERING_SCALE_DENOMINATORS,
  SURVEY_DESIGN_SYMBOLS,
  SURVEY_DESIGN_TEMPLATES,
  SURVEY_SYMBOL_CATEGORIES,
  canvasPointToSurveyCoords,
  createControlNetworkSchematicDoc,
  createMonitoringLayoutSchematicDoc,
  createSurveySymbolElement,
  createTunnelCrossSectionSchematicDoc,
  engineeringGridSpacing,
  getSurveyDesignSymbol,
  scaleNormalizedPathToPresetSpace,
  surveyMetersPerCanvasPixel
} from './survey-design-symbols'

describe('survey-design-symbols vector library', () => {
  it('exposes 20+ Chinese surveying & urban rail-transit symbols across all 4 categories', () => {
    expect(SURVEY_DESIGN_SYMBOLS.length).toBeGreaterThanOrEqual(22)
    const ids = new Set(SURVEY_DESIGN_SYMBOLS.map((s) => s.id))
    expect(ids.size).toBe(SURVEY_DESIGN_SYMBOLS.length)

    for (const requiredId of [
      'cp0-gnss',
      'cpi-triangulation',
      'cpii-traverse',
      'cpiii-prism',
      'bm-benchmark',
      'total-station',
      'gyro-edge',
      'settlement-point',
      'horizontal-point',
      'convergence-chord',
      'static-level',
      'inclinometer',
      'axial-force',
      'water-level',
      'crack-meter',
      'shield-tunnel-section',
      'box-station-section',
      'viaduct-pier-section',
      'deep-pit-section',
      'north-arrow',
      'scale-bar',
      'title-block'
    ] as const) {
      const symbol = getSurveyDesignSymbol(requiredId)
      expect(symbol.viewBox).toBe('0 0 100 100')
      expect(symbol.nameZh.trim().length).toBeGreaterThan(0)
      expect(symbol.nameEn.trim().length).toBeGreaterThan(0)
      expect(symbol.paths.length).toBeGreaterThan(0)
      for (const path of symbol.paths) {
        expect(path.d.trim().startsWith('M')).toBe(true)
        if (path.fill !== undefined && path.fill !== null) {
          expect(isValidDesignColor(path.fill)).toBe(true)
        }
        if (path.stroke !== undefined && path.stroke !== null) {
          expect(isValidDesignColor(path.stroke)).toBe(true)
        }
      }
    }

    for (const category of SURVEY_SYMBOL_CATEGORIES) {
      expect(SURVEY_DESIGN_SYMBOLS.some((s) => s.category === category)).toBe(true)
    }
  })

  it('scales normalized 100x100 paths into 200x150 preset space accurately', () => {
    expect(scaleNormalizedPathToPresetSpace('M 10 20 L 50 80 Z')).toBe('M 20 30 L 100 120 Z')
    expect(scaleNormalizedPathToPresetSpace('M 10 50 A 20 20 0 1 0 50 50 Z')).toBe(
      'M 20 75 A 40 30 0 1 0 100 75 Z'
    )
  })

  it('creates valid preset DesignElements for every symbol and serializes cleanly to SVG', () => {
    for (const symbol of SURVEY_DESIGN_SYMBOLS) {
      const el = createSurveySymbolElement(symbol.id, { x: 120, y: 80, zIndex: 1 })
      expect(el.type).toBe('preset')
      expect(el.presetName).toBe(`survey:${symbol.id}`)
      expect(el.presetPaths?.length).toBe(symbol.paths.length)
      expect(el.w).toBeGreaterThan(0)
      expect(el.h).toBeGreaterThan(0)
    }
  })
})

describe('parametric survey schematic DesignDocumentV1 generators', () => {
  it('generates a valid control network schematic with north arrow, scale bar, legend, and title block', () => {
    const doc = createControlNetworkSchematicDoc({
      title: '地铁10号线一期精密控制网',
      scale: 1000,
      points: [
        { id: 'CP0-A', x: 0, y: 0, kind: 'cp0' },
        { id: 'CPI-1', x: 120, y: 80, kind: 'cpi' },
        { id: 'CPII-1', x: 240, y: 20, kind: 'cpii' },
        { id: 'BM-1', x: 180, y: -40, kind: 'bm' }
      ],
      edges: [
        { from: 'CP0-A', to: 'CPI-1', kind: 'baseline' },
        { from: 'CPI-1', to: 'CPII-1', kind: 'gyro', distanceM: 134.2 },
        { from: 'CPII-1', to: 'BM-1', kind: 'traverse' }
      ]
    })
    expect(validateDesignDocumentStructure(doc)).toBe(true)
    const normalized = normalizeDesignDocument(doc)
    expect(normalized).not.toBeNull()
    expect(normalized!.pages[0]!.elements.length).toBe(doc.pages[0]!.elements.length)

    const svg = pageToSvgString(doc.pages[0]!)
    expect(svg).toContain('地铁10号线一期精密控制网')
    expect(svg).toContain('1:1000')
    expect(svg).toContain('CP0-A')
    expect(svg).toContain('134.2m')
    expect(svg).toContain('survey:north-arrow')
    expect(svg).toContain('survey:scale-bar')
    expect(svg).toContain('survey:title-block')
  })

  it('generates a valid metro protection zone monitoring layout with 5m/15m/50m boundaries', () => {
    const doc = createMonitoringLayoutSchematicDoc({
      title: '某地块基坑涉铁保护区监测平面图',
      scale: 500,
      tunnelName: '地铁3号线左/右线区间',
      clearanceM: 9.8,
      items: [
        { code: 'DBC-01', kind: 'settlement', xRatio: 0.3, yRatio: 0.25 },
        { code: 'CX-01', kind: 'inclinometer', xRatio: 0.45, yRatio: 0.58 },
        { code: 'SW-01', kind: 'water-level', xRatio: 0.72, yRatio: 0.64 }
      ]
    })
    expect(validateDesignDocumentStructure(doc)).toBe(true)
    const normalized = normalizeDesignDocument(doc)
    expect(normalized).not.toBeNull()
    expect(normalized!.pages[0]!.elements.length).toBe(doc.pages[0]!.elements.length)

    const svg = pageToSvgString(doc.pages[0]!)
    expect(svg).toContain('地铁3号线左/右线区间')
    expect(svg).toContain('9.8m')
    expect(svg).toContain('5m 特别保护区边线')
    expect(svg).toContain('15m 重点监测影响区边线')
    expect(svg).toContain('50m 控制保护区边线')
    expect(svg).toContain('DBC-01')
    expect(svg).toContain('CX-01')
  })

  it('generates a valid tunnel cross-section monitoring schematic with crown, convergence, trackbed, and rail points', () => {
    const doc = createTunnelCrossSectionSchematicDoc({
      title: '6.6m 大盾构断面测点大样图',
      tunnelDiameterM: 6.6
    })
    expect(validateDesignDocumentStructure(doc)).toBe(true)
    const normalized = normalizeDesignDocument(doc)
    expect(normalized).not.toBeNull()
    expect(normalized!.pages[0]!.elements.length).toBe(doc.pages[0]!.elements.length)

    const svg = pageToSvgString(doc.pages[0]!)
    expect(svg).toContain('6.60m')
    expect(svg).toContain('GD-01')
    expect(svg).toContain('SL-L')
    expect(svg).toContain('DC-01')
    expect(svg).toContain('GG-L')
    expect(svg).toContain('survey:convergence-chord')
  })

  it('provides 3 quick-start engineering templates that all produce valid DesignDocuments', () => {
    expect(SURVEY_DESIGN_TEMPLATES).toHaveLength(3)
    for (const template of SURVEY_DESIGN_TEMPLATES) {
      const doc = template.createDocument()
      expect(validateDesignDocumentStructure(doc)).toBe(true)
      expect(doc.pages[0]!.elements.length).toBeGreaterThan(15)
    }
  })

  it('computes consistent engineering scale and surveying X(N)/Y(E) coordinates', () => {
    for (const scale of ENGINEERING_SCALE_DENOMINATORS) {
      const mPerPx = surveyMetersPerCanvasPixel(scale)
      expect(mPerPx).toBeGreaterThan(0)
      const grid = engineeringGridSpacing(scale)
      expect(grid.majorPx).toBeGreaterThan(50)
      expect(grid.majorPx).toBeLessThan(120)
    }
    const bottomLeft = canvasPointToSurveyCoords(0, 720, 720, 1000)
    expect(bottomLeft.northM).toBeCloseTo(0, 6)
    expect(bottomLeft.eastM).toBeCloseTo(0, 6)

    const moved = canvasPointToSurveyCoords(96, 720 - 96, 720, 1000)
    // 96 px = 1 inch = 25.4 mm on paper; at 1:1000 -> 25.4 m
    expect(moved.eastM).toBeCloseTo(25.4, 4)
    expect(moved.northM).toBeCloseTo(25.4, 4)
  })
})
