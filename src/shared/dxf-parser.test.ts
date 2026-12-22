import { describe, expect, it } from 'vitest'
import {
  createDesignElement,
  createDesignPage
} from './design-document'
import { createSurveySymbolElement } from './survey-design-symbols'
import {
  AUTOCAD_ACI_PALETTE,
  cleanDxfMtext,
  exportDesignPageToDxf,
  getAutoCadAciHex,
  hexToNearestAci,
  interpolateBulgeSegment,
  parseAsciiDxfScene,
  resolveDxfColorHex
} from './dxf-parser'

describe('dxf-parser: BULGE (组码 42) 圆弧段精确插值', () => {
  it('将双顶点闭合 LWPOLYLINE (bulge=1) 精确插值为平滑盾构圆环而非直线弦', () => {
    // Classic AutoCAD shield tunnel ring: 2 vertices at (R, 0) and (-R, 0) with bulge=1 on both
    const R = 3.1
    const tunnelRingDxf = [
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'LWPOLYLINE',
      '8', 'SHIELD_RING',
      '62', '5',
      '90', '2',
      '70', '1',
      '10', String(R), '20', '0', '42', '1',
      '10', String(-R), '20', '0', '42', '1',
      '0', 'ENDSEC',
      '0', 'EOF'
    ].join('\n')

    const scene = parseAsciiDxfScene(tunnelRingDxf)
    expect(scene.entities).toHaveLength(1)
    const ring = scene.entities[0]!
    expect(ring.kind).toBe('polyline')
    if (ring.kind !== 'polyline') return
    expect(ring.closed).toBe(true)
    // Smooth circle interpolation produces dozens of points, never 2 flat chord endpoints
    expect(ring.points.length).toBeGreaterThan(36)
    // Every interpolated point lies exactly on the circle of radius R centered at (0, 0)
    for (const pt of ring.points) {
      expect(Math.hypot(pt.x, pt.y)).toBeCloseTo(R, 4)
    }
    // Preserves exact arc center metadata for OSNAP center snap
    expect(ring.bulgeArcs).toHaveLength(2)
    expect(ring.bulgeArcs![0]!.cx).toBeCloseTo(0, 4)
    expect(ring.bulgeArcs![0]!.cy).toBeCloseTo(0, 4)
    expect(ring.bulgeArcs![0]!.r).toBeCloseTo(R, 4)
  })

  it('同时支持正值逆时针与负值顺时针四分之一圆弧 BULGE 插值', () => {
    const qCcw = interpolateBulgeSegment({ x: 10, y: 0 }, { x: 0, y: 10 }, Math.SQRT2 - 1)
    expect(qCcw.arc).not.toBeNull()
    expect(qCcw.arc!.cx).toBeCloseTo(0, 4)
    expect(qCcw.arc!.cy).toBeCloseTo(0, 4)
    expect(qCcw.arc!.r).toBeCloseTo(10, 4)
    expect(qCcw.arc!.ccw).toBe(true)

    const qCw = interpolateBulgeSegment({ x: 0, y: 10 }, { x: 10, y: 0 }, -(Math.SQRT2 - 1))
    expect(qCw.arc).not.toBeNull()
    expect(qCw.arc!.cx).toBeCloseTo(0, 4)
    expect(qCw.arc!.cy).toBeCloseTo(0, 4)
    expect(qCw.arc!.ccw).toBe(false)
  })
})

describe('dxf-parser: 256 色 AutoCAD ACI 调色板与 BYLAYER 颜色继承', () => {
  it('提供完整 256 色 ACI 调色板与 24-bit TrueColor / BYLAYER / BYBLOCK 解析', () => {
    expect(AUTOCAD_ACI_PALETTE).toHaveLength(256)
    expect(getAutoCadAciHex(1)).toBe('#FF0000')
    expect(getAutoCadAciHex(5)).toBe('#0000FF')
    expect(getAutoCadAciHex(30)).toMatch(/^#[0-9A-F]{6}$/)
    expect(getAutoCadAciHex(252)).toBe('#848484')

    // BYLAYER (256) inherits from LAYER table color
    const byLayerHex = resolveDxfColorHex(256, { layerColor: 30, forLightBackground: false })
    expect(byLayerHex).toBe(getAutoCadAciHex(30))

    // BYBLOCK (0) inherits from parent INSERT color
    const byBlockHex = resolveDxfColorHex(0, { parentColor: 140, layerColor: 1, forLightBackground: false })
    expect(byBlockHex).toBe(getAutoCadAciHex(140))

    // TrueColor overrides ACI
    expect(resolveDxfColorHex(1, { trueColor: 0x0d9488 })).toBe('#0D9488')
    expect(hexToNearestAci('FF0000')).toBe(1)
  })

  it('解析 TABLES/LAYER 并让省略组码 62 的实体继承图层色', () => {
    const dxf = [
      '0', 'SECTION',
      '2', 'TABLES',
      '0', 'TABLE',
      '2', 'LAYER',
      '0', 'LAYER', '2', 'TRACK_CENTER', '70', '0', '62', '30',
      '0', 'LAYER', '2', 'HIDDEN_REF', '70', '0', '62', '-4',
      '0', 'ENDTAB',
      '0', 'ENDSEC',
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'LINE', '8', 'TRACK_CENTER', '10', '0', '20', '0', '11', '100', '21', '0',
      '0', 'ENDSEC',
      '0', 'EOF'
    ].join('\n')

    const scene = parseAsciiDxfScene(dxf)
    expect(scene.layerTable['TRACK_CENTER']).toMatchObject({ color: 30, off: false })
    expect(scene.layerTable['HIDDEN_REF']).toMatchObject({ color: 4, off: true })
    expect(scene.entities[0]!.color).toBe(30) // inherited from LAYER table
  })
})

describe('dxf-parser: MTEXT 格式码清洗、ELLIPSE、SOLID 与递归 INSERT', () => {
  it('清洗 AutoCAD MTEXT 复杂格式控制符与特殊符号', () => {
    const raw = '{\\fSimSun|b1|i0;\\H2.5x;\\C1;K12+350 断面\\P\\W0.8;外径 %%c6200mm \\S+2^-1; %%p0.5%%d}'
    const cleaned = cleanDxfMtext(raw)
    expect(cleaned).toContain('K12+350 断面')
    expect(cleaned).toContain('外径 Ø6200mm')
    expect(cleaned).toContain('+2/-1')
    expect(cleaned).toContain('±0.5°')
    expect(cleaned).not.toContain('\\f')
    expect(cleaned).not.toContain('\\H')
    expect(cleaned).not.toContain('{')
  })

  it('解析 ELLIPSE、SOLID 与多层递归 INSERT（并拦截循环块引用防止栈溢出）', () => {
    const dxf = [
      '0', 'SECTION',
      '2', 'BLOCKS',
      // Leaf block
      '0', 'BLOCK', '2', 'BOLT', '10', '0', '20', '0',
      '0', 'CIRCLE', '8', '0', '62', '0', '10', '1', '20', '0', '40', '0.5',
      '0', 'ENDBLK',
      // Parent block inserting leaf block rotated 90deg
      '0', 'BLOCK', '2', 'RING_SEG', '10', '0', '20', '0',
      '0', 'INSERT', '8', '0', '62', '0', '2', 'BOLT', '10', '10', '20', '0', '41', '2', '42', '2', '50', '90',
      '0', 'ENDBLK',
      // Cyclic self-referencing block (must not stack overflow)
      '0', 'BLOCK', '2', 'LOOP_A', '10', '0', '20', '0',
      '0', 'INSERT', '8', '0', '2', 'LOOP_A', '10', '0', '20', '0',
      '0', 'ENDBLK',
      '0', 'ENDSEC',
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'INSERT', '8', 'SEGMENTS', '62', '3', '2', 'RING_SEG', '10', '100', '20', '50', '41', '1', '42', '1', '50', '0',
      '0', 'INSERT', '8', 'SEGMENTS', '2', 'LOOP_A', '10', '0', '20', '0',
      '0', 'ELLIPSE', '8', 'ARCH', '62', '4', '10', '20', '20', '20', '11', '10', '21', '0', '40', '0.5', '41', '0', '42', '6.283185',
      '0', 'SOLID', '8', 'FILL', '62', '2', '10', '0', '20', '0', '11', '10', '21', '0', '12', '0', '22', '5', '13', '10', '23', '5',
      '0', 'MTEXT', '8', 'ANNO', '62', '7', '10', '5', '20', '5', '40', '2', '1', '{\\fArial;\\H1.2x;测点 %%c10}',
      '0', 'ENDSEC',
      '0', 'EOF'
    ].join('\n')

    const scene = parseAsciiDxfScene(dxf)
    const boltCircle = scene.entities.find((e) => e.kind === 'circle')
    expect(boltCircle).toBeDefined()
    if (boltCircle?.kind === 'circle') {
      // BOLT circle (1,0) * scale 2 -> (2,0) rotated +90deg -> (0,2) + (10,0) = (10,2) + (100,50) = (110, 52)
      expect(boltCircle.cx).toBeCloseTo(110, 4)
      expect(boltCircle.cy).toBeCloseTo(52, 4)
      expect(boltCircle.r).toBeCloseTo(1, 4)
      expect(boltCircle.layer).toBe('SEGMENTS')
      expect(boltCircle.color).toBe(3)
    }

    const ellipse = scene.entities.find((e) => e.kind === 'ellipse')
    expect(ellipse).toBeDefined()
    if (ellipse?.kind === 'ellipse') {
      expect(ellipse.points.length).toBeGreaterThan(20)
    }

    const solid = scene.entities.find((e) => e.kind === 'solid')
    expect(solid).toBeDefined()
    if (solid?.kind === 'solid') {
      // AutoCAD SOLID Z-order fixed to counter-clockwise perimeter: (0,0)-(10,0)-(10,5)-(0,5)
      expect(solid.points).toEqual([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 5 },
        { x: 0, y: 5 }
      ])
    }

    const mtext = scene.entities.find((e) => e.kind === 'text')
    expect(mtext?.kind === 'text' && mtext.text).toBe('测点 Ø10')
  })
})

describe('dxf-parser: AutoCAD AC1027 反向导出与解析往返一致性', () => {
  it('导出标准 AC1027 DXF（含测绘符号 BLOCK/INSERT、圆角 BULGE、图层分色与 TEXT）并可无损重新解析', () => {
    const page = createDesignPage({ format: 'ppt169', name: '地保监测平面图' })
    const roundedBox = createDesignElement('rect', {
      id: 'el_box',
      x: 100,
      y: 100,
      w: 240,
      h: 120,
      rx: 16,
      ry: 16,
      stroke: '1E3A5F',
      strokeWidth: 2,
      zIndex: 0
    })
    const circle = createDesignElement('ellipse', {
      id: 'el_circle',
      x: 500,
      y: 200,
      w: 120,
      h: 120,
      stroke: 'DC2626',
      zIndex: 1
    })
    const symbol = createSurveySymbolElement('settlement-point', {
      x: 700,
      y: 300,
      zIndex: 2
    })
    symbol.surveyMeta = {
      symbolId: 'settlement-point',
      pointId: 'DBC-01',
      category: '变形监测点',
      layer: 'MONITOR_CJ'
    }
    const label = createDesignElement('text', {
      id: 'el_title',
      x: 120,
      y: 40,
      w: 300,
      h: 40,
      text: 'K12+350 监测点布置图',
      fontSize: 20,
      fill: '0F172A',
      zIndex: 3
    })
    page.elements = [roundedBox, circle, symbol, label]

    const dxf = exportDesignPageToDxf(page, { scaleDenominator: 500 })
    expect(dxf).toContain('$ACADVER\n1\nAC1027')
    expect(dxf).toContain('MONITOR_CJ')
    expect(dxf).toContain('RW_SURVEY_SETTLEMENT_POINT')
    expect(dxf).toContain('INSERT')
    expect(dxf).toContain('DBC-01')

    // Round-trip parse exported AC1027 DXF
    const reparsed = parseAsciiDxfScene(dxf)
    expect(reparsed.entities.length).toBeGreaterThanOrEqual(5)
    expect(reparsed.entities.some((e) => e.kind === 'circle')).toBe(true)
    expect(reparsed.entities.some((e) => e.kind === 'polyline' && (e.bulgeArcs?.length ?? 0) === 4)).toBe(true)
    expect(reparsed.entities.some((e) => e.kind === 'text' && e.text === 'DBC-01')).toBe(true)
    expect(reparsed.entities.some((e) => e.kind === 'text' && e.text.includes('K12+350'))).toBe(true)
    expect(reparsed.layers).toContain('MONITOR_CJ')
  })
})
