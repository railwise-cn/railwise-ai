// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateDesignDocumentStructure } from '@shared/design-document'
import {
  WorkspaceDxfPreview,
  convertDxfSceneToDesignDocument,
  parseAsciiDxfScene,
  serializeDxfSceneToSvg
} from './WorkspaceDxfPreview'

const SAMPLE_ENGINEERING_DXF = [
  '0', 'SECTION',
  '2', 'BLOCKS',
  '0', 'BLOCK',
  '2', 'CPIII_MARK',
  '10', '0',
  '20', '0',
  '0', 'CIRCLE', '8', '0', '62', '0', '10', '0', '20', '0', '40', '2',
  '0', 'LINE', '8', '0', '62', '0', '10', '-2', '20', '0', '11', '2', '21', '0',
  '0', 'ENDBLK',
  '0', 'BLOCK',
  '2', '*D1',
  '10', '0',
  '20', '0',
  '0', 'LINE', '8', 'DIM_LAYER', '62', '4', '10', '0', '20', '35', '11', '50', '21', '35',
  '0', 'TEXT', '8', 'DIM_LAYER', '62', '4', '10', '25', '20', '36', '40', '2', '1', '50.00m',
  '0', 'ENDBLK',
  '0', 'ENDSEC',
  '0', 'SECTION',
  '2', 'ENTITIES',
  // ARC
  '0', 'ARC', '8', 'TUNNEL_ARC', '62', '5', '10', '25', '20', '15', '40', '12', '50', '0', '51', '180',
  // SPLINE (cubic control points)
  '0', 'SPLINE', '8', 'ALIGNMENT', '62', '3', '70', '0', '71', '3',
  '10', '0', '20', '0',
  '10', '15', '20', '22',
  '10', '35', '20', '22',
  '10', '50', '20', '0',
  // INSERT (scale 2x, rotate 90deg, translate to (10, 10))
  '0', 'INSERT', '8', 'CONTROL_NET', '62', '1', '2', 'CPIII_MARK', '10', '10', '20', '10', '41', '2', '42', '2', '50', '90',
  // HATCH (polyline boundary loop)
  '0', 'HATCH', '8', 'PIT_HATCH', '62', '2', '2', 'ANSI31', '91', '1',
  '92', '2', '72', '0', '73', '1', '93', '4',
  '10', '5', '20', '5',
  '10', '20', '20', '5',
  '10', '20', '20', '15',
  '10', '5', '20', '15',
  '75', '0', '76', '1', '98', '1', '10', '12', '20', '10',
  // DIMENSION (synthetic definition points without block)
  '0', 'DIMENSION', '8', 'DIMENSIONS', '62', '6',
  '10', '40', '20', '28',
  '11', '20', '20', '30',
  '13', '0', '23', '0',
  '14', '40', '24', '0',
  '42', '40.0',
  '1', '<> m',
  // DIMENSION referencing *D1 block
  '0', 'DIMENSION', '8', 'DIM_LAYER', '62', '4', '2', '*D1',
  '10', '50', '20', '35', '13', '0', '23', '0', '14', '50', '24', '0',
  '0', 'ENDSEC',
  '0', 'EOF'
].join('\n')

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount()
    })
    root = null
  }
  if (container) {
    container.remove()
    container = null
  }
  vi.restoreAllMocks()
})

describe('WorkspaceDxfPreview upgraded CAD parser & vector serialization', () => {
  it('parses ARC, SPLINE, BLOCKS+INSERT with scale/rotation, HATCH, and DIMENSION entities', () => {
    const scene = parseAsciiDxfScene(SAMPLE_ENGINEERING_DXF)

    // ARC
    const arcs = scene.entities.filter((e) => e.kind === 'arc')
    expect(arcs).toHaveLength(1)
    expect(arcs[0]).toMatchObject({
      layer: 'TUNNEL_ARC',
      cx: 25,
      cy: 15,
      r: 12,
      startAngle: 0,
      endAngle: 180
    })

    // SPLINE evaluated into smooth curve points
    const splines = scene.entities.filter((e) => e.kind === 'spline')
    expect(splines).toHaveLength(1)
    expect(splines[0]!.points.length).toBeGreaterThan(10)
    expect(splines[0]!.points[0]!.x).toBeCloseTo(0, 3)
    expect(splines[0]!.points.at(-1)!.x).toBeCloseTo(50, 3)

    // INSERT expanded CPIII_MARK (1 circle + 1 line) with 2x scale, 90deg CCW rotation, layer/color inheritance
    const blockCircles = scene.entities.filter(
      (e): e is Extract<typeof e, { kind: 'circle' }> => e.kind === 'circle' && e.layer === 'CONTROL_NET'
    )
    expect(blockCircles).toHaveLength(1)
    expect(blockCircles[0]!.cx).toBeCloseTo(10, 4)
    expect(blockCircles[0]!.cy).toBeCloseTo(10, 4)
    expect(blockCircles[0]!.r).toBeCloseTo(4, 4) // r=2 * scale=2
    expect(blockCircles[0]!.color).toBe(1) // inherited BYBLOCK color

    const blockLines = scene.entities.filter(
      (e): e is Extract<typeof e, { kind: 'line' }> => e.kind === 'line' && e.layer === 'CONTROL_NET'
    )
    expect(blockLines).toHaveLength(1)
    // (-2,0)->(2,0) scaled 2x -> (-4,0)->(4,0), rotated +90deg -> (0,-4)->(0,4), translated +(10,10) -> (10,6)->(10,14)
    expect(blockLines[0]!.x1).toBeCloseTo(10, 4)
    expect(blockLines[0]!.y1).toBeCloseTo(6, 4)
    expect(blockLines[0]!.x2).toBeCloseTo(10, 4)
    expect(blockLines[0]!.y2).toBeCloseTo(14, 4)

    // HATCH polyline boundary loop (excluding seed point 12,10)
    const hatches = scene.entities.filter((e) => e.kind === 'hatch')
    expect(hatches).toHaveLength(1)
    expect(hatches[0]!.loops).toHaveLength(1)
    expect(hatches[0]!.loops[0]).toHaveLength(4)

    // Synthetic DIMENSION entity with <> replacement
    const dims = scene.entities.filter((e) => e.kind === 'dimension')
    expect(dims).toHaveLength(1)
    expect(dims[0]!.text).toBe('40.00 m')
    expect(dims[0]!.measurement).toBe(40)

    // Block-backed *D1 DIMENSION expanded into LINE + TEXT
    expect(scene.entities.some((e) => e.kind === 'text' && e.text === '50.00m')).toBe(true)
  })

  it('serializes SVG honoring layer visibility and pan/zoom crop, and converts to valid DesignDocumentV1', () => {
    const scene = parseAsciiDxfScene(SAMPLE_ENGINEERING_DXF)
    const fullSvg = serializeDxfSceneToSvg(scene, { title: '工程底图' })
    expect(fullSvg).toContain('<svg')
    expect(fullSvg).toContain('A ') // ARC path
    expect(fullSvg).toContain('fill-opacity="0.14"') // HATCH translucent fill
    expect(fullSvg).toContain('40.00 m') // DIMENSION measurement text
    expect(fullSvg).toContain('50.00m')

    // Hide HATCH and DIMENSIONS layers
    const filteredSvg = serializeDxfSceneToSvg(scene, {
      hiddenLayers: new Set(['PIT_HATCH', 'DIMENSIONS']),
      zoom: 2,
      pan: { x: 40, y: -20 }
    })
    expect(filteredSvg).not.toContain('fill-opacity="0.14"')
    expect(filteredSvg).not.toContain('40.00 m')
    expect(filteredSvg).toContain('A ')

    // Convert visible entities to DesignDocumentV1
    const designDoc = convertDxfSceneToDesignDocument(scene, {
      title: '隧道底图草图',
      hiddenLayers: new Set(['DIM_LAYER'])
    })
    expect(validateDesignDocumentStructure(designDoc)).toBe(true)
    expect(designDoc.pages[0]!.elements.length).toBeGreaterThan(5)
  })

  it('renders the 3 engineering handoff toolbar buttons and invokes write/design callbacks cleanly', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const onInsertToWrite = vi.fn()
    const onOpenInDesign = vi.fn()

    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(WorkspaceDxfPreview, {
          result: {
            ok: true,
            path: '/tmp/tunnel.dxf',
            content: SAMPLE_ENGINEERING_DXF,
            size: SAMPLE_ENGINEERING_DXF.length,
            truncated: false
          },
          language: 'dxf',
          fileName: 'tunnel.dxf',
          onInsertToWrite,
          onOpenInDesign
        })
      )
    })

    const exportBtn = container.querySelector('[data-testid="dxf-export-svg-btn"]') as HTMLButtonElement
    const writeBtn = container.querySelector('[data-testid="dxf-insert-write-btn"]') as HTMLButtonElement
    const designBtn = container.querySelector('[data-testid="dxf-send-design-btn"]') as HTMLButtonElement
    expect(exportBtn).toBeInstanceOf(HTMLButtonElement)
    expect(writeBtn).toBeInstanceOf(HTMLButtonElement)
    expect(designBtn).toBeInstanceOf(HTMLButtonElement)

    await act(async () => {
      writeBtn.click()
    })
    expect(onInsertToWrite).toHaveBeenCalledOnce()
    expect(onInsertToWrite.mock.calls[0]![0].svg).toContain('<svg')

    await act(async () => {
      designBtn.click()
    })
    expect(onOpenInDesign).toHaveBeenCalledOnce()
    expect(validateDesignDocumentStructure(onOpenInDesign.mock.calls[0]![0])).toBe(true)

    const saveWorkspaceFileAs = vi.fn(
      async (_payload: { suggestedName: string; dataBase64: string; mimeType: string }) => ({
        ok: true as const,
        path: '/tmp/tunnel.svg'
      })
    )
    Object.defineProperty(window, 'workwise', {
      configurable: true,
      value: { saveWorkspaceFileAs }
    })
    await act(async () => {
      exportBtn.click()
    })
    expect(saveWorkspaceFileAs).toHaveBeenCalledOnce()
    expect(saveWorkspaceFileAs.mock.calls[0]![0]).toMatchObject({
      suggestedName: 'tunnel.svg',
      mimeType: 'image/svg+xml'
    })
    Reflect.deleteProperty(window, 'workwise')
  })

  it('parses edge-based HATCH boundaries containing lines and circular arcs', () => {
    const edgeHatchDxf = [
      '0', 'SECTION',
      '2', 'ENTITIES',
      '0', 'HATCH', '8', 'LINING_HATCH', '62', '4', '2', 'SOLID',
      '91', '1',
      '92', '0',
      '93', '2',
      '72', '1', '10', '0', '20', '0', '11', '10', '21', '0',
      '72', '2', '10', '5', '20', '0', '40', '5', '50', '0', '51', '180', '73', '1',
      '75', '0',
      '0', 'ENDSEC',
      '0', 'EOF'
    ].join('\n')
    const scene = parseAsciiDxfScene(edgeHatchDxf)
    expect(scene.entities).toHaveLength(1)
    expect(scene.entities[0]!.kind).toBe('hatch')
    if (scene.entities[0]!.kind === 'hatch') {
      expect(scene.entities[0]!.loops).toHaveLength(1)
      expect(scene.entities[0]!.loops[0]!.length).toBeGreaterThan(5)
    }
  })
})
