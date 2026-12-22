import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesignCadUnderlay } from '@shared/design-document'
import {
  clearCadUnderlayRuntime,
  createCadUnderlayTransform,
  getCadUnderlayRuntime,
  queryCadUnderlaysOsnap,
  registerCadUnderlaySource,
  renderCadUnderlaysToCanvas
} from './design-cad-underlay'

const SAMPLE_UNDERLAY_DXF = [
  '0', 'SECTION',
  '2', 'TABLES',
  '0', 'TABLE',
  '2', 'LAYER',
  '0', 'LAYER', '2', 'TUNNEL', '70', '0', '62', '5',
  '0', 'LAYER', '2', 'AUX', '70', '0', '62', '8',
  '0', 'ENDTAB',
  '0', 'ENDSEC',
  '0', 'SECTION',
  '2', 'ENTITIES',
  '0', 'CIRCLE', '8', 'TUNNEL', '10', '50', '20', '50', '40', '25',
  '0', 'LINE', '8', 'AUX', '10', '0', '20', '0', '11', '100', '21', '100',
  '0', 'ENDSEC',
  '0', 'EOF'
].join('\n')

afterEach(() => {
  clearCadUnderlayRuntime()
})

describe('design-cad-underlay: 锁定 CAD 底图缓存、投影、OSNAP 与 Canvas2D 渲染', () => {
  it('构建双向世界坐标 ↔ 画布页面坐标投影并支持页面坐标 OSNAP 捕捉', () => {
    const underlay: DesignCadUnderlay = {
      id: 'cad_test_1',
      name: 'Tunnel Plan',
      dxfContent: SAMPLE_UNDERLAY_DXF,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      visible: true,
      opacity: 0.9
    }
    const runtime = getCadUnderlayRuntime(underlay)
    expect(runtime).not.toBeNull()
    expect(runtime!.scene.entities).toHaveLength(2)

    const tf = createCadUnderlayTransform(runtime!.scene, underlay, 1280, 720)
    const centerPage = tf.worldToPage(50, 50)
    const roundTrip = tf.pageToWorld(centerPage.x, centerPage.y)
    expect(roundTrip.x).toBeCloseTo(50, 4)
    expect(roundTrip.y).toBeCloseTo(50, 4)

    // Query OSNAP near tunnel center in page coordinates
    const snap = queryCadUnderlaysOsnap([underlay], centerPage.x + 2, centerPage.y - 2, 1280, 720, 12, {
      enabledModes: new Set(['center'])
    })
    expect(snap).not.toBeNull()
    expect(snap!.mode).toBe('center')
    expect(snap!.x).toBeCloseTo(centerPage.x, 3)
    expect(snap!.y).toBeCloseTo(centerPage.y, 3)
  })

  it('通过离屏 Canvas2D 渲染可见底图实体并遵守 hiddenLayers 与视口剔除', () => {
    registerCadUnderlaySource('cad_render_1', SAMPLE_UNDERLAY_DXF)
    const stroke = vi.fn()
    const arc = vi.fn()
    const moveTo = vi.fn()
    const lineTo = vi.fn()
    const mockCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo,
      lineTo,
      arc,
      stroke,
      fill: vi.fn(),
      fillText: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      globalAlpha: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      lineWidth: 1,
      strokeStyle: '#000',
      fillStyle: '#000',
      font: '',
      textAlign: 'left'
    }
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => mockCtx)
    } as unknown as HTMLCanvasElement

    const underlay: DesignCadUnderlay = {
      id: 'cad_render_1',
      name: 'Tunnel',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      visible: true,
      opacity: 0.75,
      hiddenLayers: ['AUX']
    }

    const stats = renderCadUnderlaysToCanvas(fakeCanvas, [underlay], 1280, 720, {
      canvasScale: 1,
      devicePixelRatio: 2
    })
    expect(stats.underlayCount).toBe(1)
    expect(stats.drawnEntities).toBe(1) // AUX layer hidden; only TUNNEL circle drawn
    expect(arc).toHaveBeenCalledTimes(1)
    expect(stroke).toHaveBeenCalledTimes(1)
    expect(fakeCanvas.width).toBe(2560) // 1280 * dpr 2
    expect(fakeCanvas.height).toBe(1440)
  })
})
