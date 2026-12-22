// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDesignDocument,
  createDesignElement,
  createDesignPage
} from '@shared/design-document'
import { pageToSvgStringV2 } from './design-svg'
import { exportPagesToPdfBytes, exportPagesToSvgBundle } from './design-export'
import {
  applyVisualAuditAutoFix,
  runDesignVisualAudit,
  simulateCanvasCommandsOnPage
} from './design-visual-audit'
import { useDesignWorkspaceStore } from './design-workspace-store'
import { parseEngineeringCoordInput } from '../components/design/DesignCanvas'
import { DesignAlignToolbar } from '../components/design/DesignAlignToolbar'
import { DesignPageBar } from '../components/design/DesignPageBar'
import { DesignLayersPanel } from '../components/design/DesignLayersPanel'

let container: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  useDesignWorkspaceStore.getState().closeDocument()
  useDesignWorkspaceStore.getState().createNewDocument({ name: 'V2 Suite' })
})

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
  useDesignWorkspaceStore.getState().closeDocument()
  vi.restoreAllMocks()
})

describe('V2 SVG 序列化：渐变、阴影、端符、圆角、智能连线与真嵌套 <g> 分组', () => {
  it('导出完整 V2 <defs> 与嵌套 <g data-design-group="true">（不重复平铺子元素）', () => {
    const page = createDesignPage({ format: 'ppt169' })
    const r1 = createDesignElement('rect', {
      id: 'el_r1',
      x: 40,
      y: 60,
      w: 160,
      h: 90,
      rx: 14,
      ry: 14,
      stroke: '1E3A5F',
      strokeWidth: 2,
      strokeDasharray: 'dashed',
      gradient: {
        type: 'linear',
        angle: 90,
        stops: [
          { offset: 0, color: '1E3A5F' },
          { offset: 100, color: '38BDF8' }
        ]
      },
      shadow: { offsetX: 0, offsetY: 4, blur: 8, color: '0F172A', opacity: 0.2 },
      zIndex: 0
    })
    const r2 = createDesignElement('rect', {
      id: 'el_r2',
      x: 360,
      y: 200,
      w: 140,
      h: 80,
      fill: '059669',
      zIndex: 1
    })
    const group = createDesignElement('group', {
      id: 'el_grp',
      x: 40,
      y: 60,
      w: 160,
      h: 90,
      opacity: 0.75,
      childIds: [r1.id],
      zIndex: 2
    })
    const conn = createDesignElement('connector', {
      id: 'el_conn',
      fromElementId: r1.id,
      toElementId: r2.id,
      routing: 'orthogonal',
      markerStart: 'dot',
      markerEnd: 'arrow',
      stroke: 'DC2626',
      strokeWidth: 2,
      zIndex: 3
    })
    page.elements = [r1, r2, group, conn]

    const svg = pageToSvgStringV2(page)
    expect(svg).toContain('<defs>')
    expect(svg).toContain('<linearGradient id="grad_el_r1"')
    expect(svg).toContain('<filter id="shadow_el_r1"')
    expect(svg).toContain('<marker id="marker_el_conn_start"')
    expect(svg).toContain('<marker id="marker_el_conn_end"')
    expect(svg).toContain('rx="14" ry="14"')
    expect(svg).toContain('stroke-dasharray="8 4"')
    expect(svg).toContain('data-design-group="true"')
    expect(svg).toContain('opacity="0.75"')
    // r1 is nested inside the group and should appear exactly once as a <rect ... rx="14">
    expect(svg.match(/rx="14"/g)).toHaveLength(1)
  })
})

describe('V2 Store：对齐分布、等宽等高、层级重排、联合缩放与智能连线自动重算', () => {
  it('节点移动后自动重算关联 connector 路径，且删除节点时安全解绑连线', () => {
    const store = useDesignWorkspaceStore.getState()
    const a = createDesignElement('rect', { id: 'n_a', x: 50, y: 100, w: 100, h: 60, zIndex: 0 })
    const b = createDesignElement('rect', { id: 'n_b', x: 350, y: 100, w: 100, h: 60, zIndex: 1 })
    const conn = createDesignElement('connector', {
      id: 'n_conn',
      fromElementId: a.id,
      toElementId: b.id,
      routing: 'straight',
      zIndex: 2
    })
    store.addElement(a)
    store.addElement(b)
    store.addElement(conn)

    const initialPath = useDesignWorkspaceStore.getState().getActivePage()!.elements.find((e) => e.id === conn.id)!.pathData
    expect(initialPath).toBe('M 150 130 L 350 130')

    // Move node b downward -> connector route recomputes automatically!
    store.updateElement(b.id, { y: 260 })
    const movedPath = useDesignWorkspaceStore.getState().getActivePage()!.elements.find((e) => e.id === conn.id)!.pathData
    expect(movedPath).toBe('M 150 130 L 350 290')

    // Delete node b -> connector detaches cleanly without crashing
    store.removeElement(b.id)
    const detached = useDesignWorkspaceStore.getState().getActivePage()!.elements.find((e) => e.id === conn.id)!
    expect(detached.toElementId).toBeUndefined()
  })

  it('支持 6 向对齐、水平/垂直等距分布、等宽等高、图层拖拽重排与层级上下移', () => {
    const store = useDesignWorkspaceStore.getState()
    const e1 = createDesignElement('rect', { id: 'a1', x: 20, y: 40, w: 60, h: 40, zIndex: 0 })
    const e2 = createDesignElement('rect', { id: 'a2', x: 110, y: 100, w: 80, h: 50, zIndex: 1 })
    const e3 = createDesignElement('rect', { id: 'a3', x: 300, y: 200, w: 100, h: 60, zIndex: 2 })
    store.addElement(e1)
    store.addElement(e2)
    store.addElement(e3)
    store.selectElements([e1.id, e2.id, e3.id])

    store.alignSelectedElements('top')
    expect(useDesignWorkspaceStore.getState().getActivePage()!.elements.every((e) => e.y === 40)).toBe(true)

    store.distributeSelectedElements('horizontal')
    const afterDist = useDesignWorkspaceStore.getState().getActivePage()!.elements
    const mid = afterDist.find((e) => e.id === e2.id)!
    // span = 400 - 20 = 380, totalWidth = 240, gap = 70 -> a2.x = 20 + 60 + 70 = 150
    expect(mid.x).toBe(150)

    store.matchSelectedSize('width')
    expect(useDesignWorkspaceStore.getState().getActivePage()!.elements.every((e) => e.w === 60)).toBe(true)

    // Layer z-order drag reorder: bring bottom-most a1 before top-most a3
    store.reorderElementZOrder(e1.id, e3.id, 'before')
    const afterReorder = useDesignWorkspaceStore.getState().getActivePage()!.elements
    expect(afterReorder.find((e) => e.id === e1.id)!.zIndex).toBe(2)

    store.sendBackward([e1.id])
    expect(useDesignWorkspaceStore.getState().getActivePage()!.elements.find((e) => e.id === e1.id)!.zIndex).toBe(1)
  })
})

describe('Visual Critic 视觉自检 + 1 轮自动修补 + 多页 PDF 批量导出 + 工程坐标解析', () => {
  it('检出文本溢出、越界裁切、低对比度与标注重叠并在 1 轮自动修补后显著提分', () => {
    const page = createDesignPage({ format: 'ppt169' })
    page.background = 'FFFFFF'
    page.elements = [
      // Overflowing + low contrast light-gray text on white background
      createDesignElement('text', {
        id: 't_bad',
        x: 100,
        y: 100,
        w: 120,
        h: 20,
        fontSize: 22,
        fill: 'E5E7EB',
        text: '这是一段很长的地铁盾构隧道沉降监测专项技术方案标题文本',
        zIndex: 0
      }),
      // Colliding label right on top of t_bad
      createDesignElement('text', {
        id: 't_overlap',
        x: 105,
        y: 102,
        w: 120,
        h: 28,
        fontSize: 16,
        fill: '0F172A',
        text: '重叠标注',
        zIndex: 1
      }),
      // Out-of-bounds rectangle
      createDesignElement('rect', {
        id: 'r_oob',
        x: 1240,
        y: 680,
        w: 120,
        h: 100,
        fill: '1E3A5F',
        zIndex: 2
      })
    ]

    const report = runDesignVisualAudit(page)
    const kinds = new Set(report.issues.map((i) => i.kind))
    expect(kinds.has('text_overflow')).toBe(true)
    expect(kinds.has('low_contrast')).toBe(true)
    expect(kinds.has('out_of_bounds')).toBe(true)
    expect(kinds.has('label_collision')).toBe(true)

    const fixed = applyVisualAuditAutoFix(page, report)
    expect(fixed.appliedFixes.length).toBeGreaterThanOrEqual(3)
    expect(fixed.patchOperations.length).toBeGreaterThanOrEqual(2)
    const afterReport = runDesignVisualAudit(fixed.page)
    expect(afterReport.score).toBeGreaterThan(report.score)

    // Offscreen command simulation
    const sim = simulateCanvasCommandsOnPage(page, [
      {
        schema: 'workwise.design.command',
        version: 1,
        idempotencyKey: 'sim_1',
        workspaceRoot: '/ws',
        documentId: 'doc_1',
        pageId: page.id,
        expectedRevision: 0,
        operations: [{ kind: 'add', element: createDesignElement('rect', { id: 'added_1', x: 10, y: 10, w: 50, h: 50 }) }]
      }
    ])
    expect(sim.previewPage.elements.some((e) => e.id === 'added_1')).toBe(true)
  })

  it('多页批量导出生成可解析的标准 PDF (pdf-lib) 与 SVG 集合', async () => {
    const p1 = createDesignPage({ format: 'ppt169', name: '封面' })
    p1.elements.push(createDesignElement('rect', { x: 40, y: 40, w: 200, h: 100, fill: '1E3A5F', zIndex: 0 }))
    const p2 = createDesignPage({ format: 'a4', name: '监测平面图' })
    p2.elements.push(createDesignElement('ellipse', { x: 100, y: 100, w: 120, h: 120, fill: '059669', zIndex: 0 }))

    const pdfBytes = await exportPagesToPdfBytes([p1, p2])
    const loadedPdf = await PDFDocument.load(pdfBytes)
    expect(loadedPdf.getPageCount()).toBe(2)

    const svgBundle = exportPagesToSvgBundle('轨道监测图集', [p1, p2])
    expect(svgBundle).toHaveLength(2)
    expect(svgBundle[0]!.svg).toContain('<svg')
    expect(svgBundle[1]!.filename).toContain('02-')
  })

  it('parseEngineeringCoordInput 正确解析 @dx,dy 相对位移与 N,E 工程米制坐标', () => {
    const relPx = parseEngineeringCoordInput('@25,-10', 720, 500, false)
    expect(relPx).toEqual({ kind: 'relative', dxPx: 25, dyPx: -10 })

    const abs = parseEngineeringCoordInput('N=10,E=20', 720, 500, true)
    expect(abs?.kind).toBe('absolute')
    if (abs?.kind === 'absolute') {
      expect(abs.northM).toBe(10)
      expect(abs.eastM).toBe(20)
      expect(abs.svgX).toBeGreaterThan(0)
      expect(abs.svgY).toBeLessThan(720)
    }
  })

  it('DOM 渲染 DesignAlignToolbar、DesignPageBar 实时缩略图与 DesignLayersPanel CAD 底图控件', async () => {
    const store = useDesignWorkspaceStore.getState()
    const e1 = createDesignElement('rect', { id: 'dom_1', x: 40, y: 40, w: 80, h: 40, zIndex: 0 })
    const e2 = createDesignElement('rect', { id: 'dom_2', x: 200, y: 120, w: 80, h: 40, zIndex: 1 })
    store.addElement(e1)
    store.addElement(e2)
    store.selectElements([e1.id, e2.id])
    store.addCadUnderlay({
      id: 'cad_dom',
      name: '站场总平面',
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      visible: true,
      opacity: 0.8
    })

    const doc = useDesignWorkspaceStore.getState().document!
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)

    await act(async () => {
      root!.render(
        createElement(
          'div',
          null,
          createElement(DesignAlignToolbar),
          createElement(DesignLayersPanel),
          createElement(DesignPageBar, {
            document: doc,
            activePageId: doc.pages[0]!.id,
            assetDataUrls: {},
            onAddPage: vi.fn(),
            onSelectPage: vi.fn(),
            onMovePage: vi.fn(),
            onRemovePage: vi.fn()
          })
        )
      )
    })

    expect(container.querySelector('[data-testid="design-align-toolbar"]')).not.toBeNull()
    expect(container.querySelector(`[data-testid="design-page-thumb-${doc.pages[0]!.id}"]`)).not.toBeNull()
    expect(container.querySelector('[data-testid="design-batch-export-btn"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="design-cad-underlay-item-cad_dom"]')).not.toBeNull()

    // Click align left button in DesignAlignToolbar
    const leftBtn = container.querySelector('[data-testid="design-align-left"]') as HTMLButtonElement
    await act(async () => {
      leftBtn.click()
    })
    expect(useDesignWorkspaceStore.getState().getActivePage()!.elements.every((e) => e.x === 40)).toBe(true)
  })
})
