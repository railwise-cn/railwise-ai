import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import {
  Circle,
  Crosshair,
  Download,
  GitBranch,
  Layers,
  Maximize2,
  Minus,
  MousePointer2,
  Pentagon,
  Plus,
  Ruler,
  Square,
  Type
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  computeConnectorRoute,
  createDesignElement,
  formatSvgColor,
  generateDesignElementId,
  nextZIndex,
  type DesignCadUnderlay,
  type DesignElement,
  type DesignElementType,
  type DesignPage
} from '@shared/design-document'
import { exportDesignPageToDxf } from '@shared/dxf-parser'
import {
  canvasPointToSurveyCoords,
  engineeringGridSpacing,
  surveyMetersPerCanvasPixel,
  type EngineeringScaleDenominator
} from '@shared/survey-design-symbols'
import { useDesignWorkspaceStore, type DesignTool } from '../../design/design-workspace-store'
import {
  designCanvasFitScale,
  moveDesignCanvasPan,
  stepDesignCanvasScale,
  type DesignCanvasPan
} from '../../design/design-canvas-viewport'
import {
  RESIZE_HANDLES,
  computeResizedBounds,
  cursorForHandle,
  handlePosition,
  type ElementBounds,
  type ResizeHandle
} from '../../design/design-resize'
import { computeRotation, rotationHandlePosition } from '../../design/design-rotate'
import { computeSnap, type SnapLine } from '../../design/design-snap'
import { buildGroupTreeIndex } from '../../design/design-svg'
import {
  DesignCadSpatialIndex,
  OSNAP_MODES,
  type OsnapMode,
  type OsnapPoint
} from '../../design/design-spatial-index'
import {
  queryCadUnderlaysOsnap,
  registerCadUnderlaySource,
  renderCadUnderlaysToCanvas
} from '../../design/design-cad-underlay'
import {
  designExportFileStem,
  encodeUtf8Base64,
  triggerBrowserBlobDownload
} from '../../design/design-export'
import { DesignAlignToolbar } from './DesignAlignToolbar'
import { DesignElementRenderer, DesignSvgDefs } from './DesignElementRenderer'

// ---------------------------------------------------------------------------
// 工程比例尺与坐标网格共享状态（供 DesignCanvasToolbar 与 DesignCanvas 联动）
// ---------------------------------------------------------------------------

export type DesignEngineeringGridState = {
  enabled: boolean
  scale: EngineeringScaleDenominator
}

const DEFAULT_ENGINEERING_GRID_STATE: DesignEngineeringGridState = {
  enabled: false,
  scale: 500
}

let engineeringGridState: DesignEngineeringGridState = { ...DEFAULT_ENGINEERING_GRID_STATE }
const engineeringGridListeners = new Set<() => void>()

function emitEngineeringGridChange(): void {
  for (const listener of engineeringGridListeners) listener()
}

export function getDesignEngineeringGrid(): DesignEngineeringGridState {
  return engineeringGridState
}

export function setDesignEngineeringGrid(patch: Partial<DesignEngineeringGridState>): void {
  const next: DesignEngineeringGridState = {
    enabled: patch.enabled ?? engineeringGridState.enabled,
    scale: patch.scale ?? engineeringGridState.scale
  }
  if (next.enabled === engineeringGridState.enabled && next.scale === engineeringGridState.scale) {
    return
  }
  engineeringGridState = next
  emitEngineeringGridChange()
}

export function toggleDesignEngineeringGrid(): void {
  setDesignEngineeringGrid({ enabled: !engineeringGridState.enabled })
}

export function resetDesignEngineeringGrid(): void {
  engineeringGridState = { ...DEFAULT_ENGINEERING_GRID_STATE }
  emitEngineeringGridChange()
}

function subscribeEngineeringGrid(listener: () => void): () => void {
  engineeringGridListeners.add(listener)
  return () => {
    engineeringGridListeners.delete(listener)
  }
}

export function useDesignEngineeringGrid(): DesignEngineeringGridState {
  return useSyncExternalStore(
    subscribeEngineeringGrid,
    getDesignEngineeringGrid,
    getDesignEngineeringGrid
  )
}

export type DesignCanvasProps = {
  engineeringGridEnabled?: boolean
  engineeringScale?: EngineeringScaleDenominator
}

const DRAW_TOOLS = new Set<DesignTool>(['rect', 'ellipse', 'line', 'connector', 'text'])

const OSNAP_LABELS: Record<OsnapMode, string> = {
  endpoint: '端点',
  midpoint: '中点',
  center: '圆心',
  intersection: '交点',
  perpendicular: '垂足'
}

function computePolygonAreaPx2(points: ReadonlyArray<{ x: number; y: number }>): number {
  if (points.length < 3) return 0
  let sum = 0
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!
    const b = points[(i + 1) % points.length]!
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) / 2
}

function elementAxisBounds(
  el: DesignElement,
  allElements: ReadonlyArray<DesignElement>
): ElementBounds {
  if (el.type === 'connector') {
    return computeConnectorRoute(el, allElements).bounds
  }
  if (el.type === 'line') {
    const minX = Math.min(el.x, el.x + el.w)
    const minY = Math.min(el.y, el.y + el.h)
    return { x: minX, y: minY, w: Math.max(1, Math.abs(el.w)), h: Math.max(1, Math.abs(el.h)) }
  }
  return { x: el.x, y: el.y, w: el.w, h: el.h }
}

function boundsIntersect(a: ElementBounds, b: ElementBounds): boolean {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y
}

function findHitElementAtPoint(
  x: number,
  y: number,
  elements: ReadonlyArray<DesignElement>,
  padding = 12
): DesignElement | undefined {
  const candidates = [...elements]
    .filter((el) => !el.hidden && el.type !== 'connector' && el.type !== 'group')
    .sort((a, b) => b.zIndex - a.zIndex)
  for (const el of candidates) {
    const b = elementAxisBounds(el, elements)
    if (
      x >= b.x - padding &&
      x <= b.x + b.w + padding &&
      y >= b.y - padding &&
      y <= b.y + b.h + padding
    ) {
      return el
    }
  }
  return undefined
}

/**
 * 解析右下角工程坐标直录框输入：
 * - `@dx,dy`：相对位移（工程网格开启时单位为米，否则为像素）
 * - `N,E` 或 `N=120.5,E=85.2`：绝对工程米制坐标（换算为 SVG 像素坐标）
 */
export function parseEngineeringCoordInput(
  raw: string,
  pageHeight: number,
  scaleDenominator: EngineeringScaleDenominator,
  engineeringGridOn: boolean
):
  | { kind: 'relative'; dxPx: number; dyPx: number }
  | { kind: 'absolute'; svgX: number; svgY: number; northM: number; eastM: number }
  | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const mPerPx = surveyMetersPerCanvasPixel(scaleDenominator)

  if (trimmed.startsWith('@')) {
    const parts = trimmed.slice(1).split(/[,\s]+/).filter(Boolean)
    if (parts.length < 2) return null
    const a = Number.parseFloat(parts[0]!)
    const b = Number.parseFloat(parts[1]!)
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null
    if (engineeringGridOn) {
      return {
        kind: 'relative',
        dxPx: a / mPerPx,
        dyPx: -b / mPerPx
      }
    }
    return { kind: 'relative', dxPx: a, dyPx: b }
  }

  // Named N=..., E=... or plain N, E pair
  const namedN = trimmed.match(/[nNxX]\s*[:=]\s*([-+]?\d*\.?\d+)/)
  const namedE = trimmed.match(/[eEyY]\s*[:=]\s*([-+]?\d*\.?\d+)/)
  let northM: number
  let eastM: number
  if (namedN && namedE) {
    northM = Number.parseFloat(namedN[1]!)
    eastM = Number.parseFloat(namedE[1]!)
  } else {
    const parts = trimmed.split(/[,\s]+/).filter(Boolean)
    if (parts.length < 2) return null
    northM = Number.parseFloat(parts[0]!)
    eastM = Number.parseFloat(parts[1]!)
  }
  if (!Number.isFinite(northM) || !Number.isFinite(eastM)) return null
  return {
    kind: 'absolute',
    svgX: eastM / mPerPx,
    svgY: pageHeight - northM / mPerPx,
    northM,
    eastM
  }
}

/**
 * 混合渲染矢量画布 + 工程 CAD 交互组件：
 * - 底层高 DPI Canvas2D 锁定 CAD 底图图层（四叉树剔除，60fps 缩放/平移）
 * - 顶层可编辑 SVG 矢量图元（真嵌套 <g> 分组、V2 圆角/虚线/端符/渐变/投影/智能连线）
 * - 框选多选、拖拽绘制、多选联合变换框 + 浮动对齐栏、OSNAP 捕捉、测距/测面积、工程坐标直录与 AC1027 DXF 导出
 */
export function DesignCanvas({
  engineeringGridEnabled,
  engineeringScale
}: DesignCanvasProps = {}): ReactElement | null {
  const { t } = useTranslation('common')
  const document = useDesignWorkspaceStore((s) => s.document)
  const activePageId = useDesignWorkspaceStore((s) => s.activePageId)
  const selectedElementIds = useDesignWorkspaceStore((s) => s.selectedElementIds)
  const activeTool = useDesignWorkspaceStore((s) => s.activeTool)
  const assetDataUrls = useDesignWorkspaceStore((s) => s.assetDataUrls)
  const selectElement = useDesignWorkspaceStore((s) => s.selectElement)
  const selectElements = useDesignWorkspaceStore((s) => s.selectElements)
  const clearSelection = useDesignWorkspaceStore((s) => s.clearSelection)
  const addToSelection = useDesignWorkspaceStore((s) => s.addToSelection)
  const removeFromSelection = useDesignWorkspaceStore((s) => s.removeFromSelection)
  const addElement = useDesignWorkspaceStore((s) => s.addElement)
  const updateElement = useDesignWorkspaceStore((s) => s.updateElement)
  const scaleSelectedElements = useDesignWorkspaceStore((s) => s.scaleSelectedElements)
  const setActiveTool = useDesignWorkspaceStore((s) => s.setActiveTool)
  const bringForward = useDesignWorkspaceStore((s) => s.bringForward)
  const sendBackward = useDesignWorkspaceStore((s) => s.sendBackward)
  const bringToFront = useDesignWorkspaceStore((s) => s.bringToFront)
  const sendToBack = useDesignWorkspaceStore((s) => s.sendToBack)
  const addCadUnderlay = useDesignWorkspaceStore((s) => s.addCadUnderlay)
  const beginTransientChange = useDesignWorkspaceStore((s) => s.beginTransientChange)
  const endTransientChange = useDesignWorkspaceStore((s) => s.endTransientChange)

  const sharedGrid = useDesignEngineeringGrid()
  const gridEnabled = engineeringGridEnabled ?? sharedGrid.enabled
  const gridScale = engineeringScale ?? sharedGrid.scale

  const svgRef = useRef<SVGSVGElement | null>(null)
  const cadCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const dxfFileInputRef = useRef<HTMLInputElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)

  const dragStateRef = useRef<{
    startSvgX: number
    startSvgY: number
    elementStarts: Map<string, { x: number; y: number }>
  } | null>(null)
  const resizeStateRef = useRef<{
    handle: ResizeHandle
    startBounds: ElementBounds
    startPointerSvg: { x: number; y: number }
    rotation: number
    elementId: string | null
    multiSelect: boolean
    lastAppliedBounds: ElementBounds
  } | null>(null)
  const rotateStateRef = useRef<{
    elementId: string
    centerX: number
    centerY: number
  } | null>(null)
  const panStateRef = useRef<{
    startClientX: number
    startClientY: number
    startPan: DesignCanvasPan
    moved: boolean
  } | null>(null)
  const marqueeStateRef = useRef<{
    startX: number
    startY: number
    additive: boolean
    moved: boolean
  } | null>(null)
  const drawStateRef = useRef<{
    tool: DesignElementType
    startX: number
    startY: number
    fromElementId?: string
  } | null>(null)
  const suppressNextBgClickRef = useRef(false)

  const [isDragging, setIsDragging] = useState(false)
  const [isResizing, setIsResizing] = useState(false)
  const [isRotating, setIsRotating] = useState(false)
  const [isPanning, setIsPanning] = useState(false)
  const [pointerActive, setPointerActive] = useState(false)
  const [pointerSvgPos, setPointerSvgPos] = useState<{ x: number; y: number } | null>(null)
  const [editingTextId, setEditingTextId] = useState<string | null>(null)
  const [editingTextDraft, setEditingTextDraft] = useState('')
  const inlineTextRef = useRef<HTMLTextAreaElement | null>(null)
  const [fitScale, setFitScale] = useState(1)
  const [manualScale, setManualScale] = useState<number | null>(null)
  const [pan, setPan] = useState<DesignCanvasPan>({ x: 0, y: 0 })
  const [snapLines, setSnapLines] = useState<SnapLine[]>([])
  const [marqueeRect, setMarqueeRect] = useState<ElementBounds | null>(null)
  const [drawDraft, setDrawDraft] = useState<{
    tool: DesignElementType
    x1: number
    y1: number
    x2: number
    y2: number
  } | null>(null)
  const [osnapEnabled, setOsnapEnabled] = useState(true)
  const [activeOsnap, setActiveOsnap] = useState<OsnapPoint | null>(null)
  const [measurePoints, setMeasurePoints] = useState<Array<{ x: number; y: number }>>([])
  const [coordEntry, setCoordEntry] = useState('')
  const [canvasNotice, setCanvasNotice] = useState<string | null>(null)

  const activePage: DesignPage | undefined = document && activePageId
    ? document.pages.find((item) => item.id === activePageId)
    : undefined
  const activePageWidth = activePage?.width
  const activePageHeight = activePage?.height
  const scale = manualScale ?? fitScale

  // Build spatial index over current page's vector elements for O(log N) OSNAP
  const elementSpatialIndex = useMemo(() => {
    if (!activePage) return null
    const index = new DesignCadSpatialIndex({
      minX: -200,
      minY: -200,
      maxX: activePage.width + 200,
      maxY: activePage.height + 200
    })
    for (const el of activePage.elements) {
      index.insertDesignElement(el)
    }
    return index
  }, [activePage])

  // Render locked CAD underlays to high-DPI Canvas2D layer
  useEffect(() => {
    const canvas = cadCanvasRef.current
    if (!canvas || !activePage) return
    const underlays = activePage.cadUnderlays ?? []
    if (underlays.length === 0) {
      const ctx = canvas.getContext('2d')
      ctx?.clearRect(0, 0, canvas.width, canvas.height)
      return
    }
    renderCadUnderlaysToCanvas(canvas, underlays, activePage.width, activePage.height, {
      canvasScale: scale
    })
  }, [activePage, scale])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || !activePageId || !activePageWidth || !activePageHeight) return
    const updateFitScale = (): void => {
      const bounds = viewport.getBoundingClientRect()
      setFitScale(
        designCanvasFitScale(bounds.width, bounds.height, activePageWidth, activePageHeight)
      )
    }
    updateFitScale()
    const observer = new ResizeObserver(updateFitScale)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [activePageHeight, activePageId, activePageWidth, document?.id])

  useEffect(() => {
    setManualScale(null)
    setPan({ x: 0, y: 0 })
    panStateRef.current = null
    setIsPanning(false)
    setEditingTextId(null)
    setPointerSvgPos(null)
    setMeasurePoints([])
    setActiveOsnap(null)
  }, [activePageId, document?.id])

  // Cmd+] / Cmd+[ z-order shortcuts + Esc cancels active drawing/measurement
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return
      }
      const mod = event.ctrlKey || event.metaKey
      if (mod && event.key === ']') {
        event.preventDefault()
        if (event.shiftKey) bringToFront()
        else bringForward()
      } else if (mod && event.key === '[') {
        event.preventDefault()
        if (event.shiftKey) sendToBack()
        else sendBackward()
      } else if (event.key === 'Escape') {
        if (measurePoints.length > 0 || activeTool !== 'select') {
          setMeasurePoints([])
          setDrawDraft(null)
          drawStateRef.current = null
          setActiveTool('select')
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeTool, bringForward, bringToFront, measurePoints.length, sendBackward, sendToBack, setActiveTool])

  useEffect(() => {
    if (editingTextId && inlineTextRef.current) {
      inlineTextRef.current.focus()
      inlineTextRef.current.select()
    }
  }, [editingTextId])

  const screenToSvg = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const svg = svgRef.current
    if (!svg) return { x: 0, y: 0 }
    const ctm = typeof svg.getScreenCTM === 'function' ? svg.getScreenCTM() : null
    if (!ctm) {
      const rect = svg.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0 && activePageWidth && activePageHeight) {
        return {
          x: ((clientX - rect.left) / rect.width) * activePageWidth,
          y: ((clientY - rect.top) / rect.height) * activePageHeight
        }
      }
      return { x: 0, y: 0 }
    }
    const pt = new DOMPoint(clientX, clientY)
    const transformed = pt.matrixTransform(ctm.inverse())
    return { x: transformed.x, y: transformed.y }
  }, [activePageHeight, activePageWidth])

  const resolveOsnap = useCallback(
    (
      svgPos: { x: number; y: number },
      fromPoint?: { x: number; y: number } | null
    ): OsnapPoint | null => {
      if (!osnapEnabled || !activePage) return null
      const snapRadius = 12 / Math.max(0.35, scale)
      const enabledModes = new Set<OsnapMode>(OSNAP_MODES)
      let best: OsnapPoint | null = null

      if (activePage.cadUnderlays?.length) {
        const cadHit = queryCadUnderlaysOsnap(
          activePage.cadUnderlays,
          svgPos.x,
          svgPos.y,
          activePage.width,
          activePage.height,
          snapRadius,
          { enabledModes, fromPagePoint: fromPoint ?? null }
        )
        if (cadHit) best = cadHit
      }

      if (elementSpatialIndex) {
        const elHit = elementSpatialIndex.queryNearestSnap(svgPos.x, svgPos.y, snapRadius, {
          enabledModes,
          fromPoint: fromPoint ?? null
        })
        if (elHit && (!best || elHit.distance < best.distance)) {
          best = elHit
        }
      }
      return best
    },
    [activePage, elementSpatialIndex, osnapEnabled, scale]
  )

  const commitInlineTextEdit = useCallback((): void => {
    if (!editingTextId) return
    const targetId = editingTextId
    const nextText = editingTextDraft
    setEditingTextId(null)
    const currentPage = useDesignWorkspaceStore.getState().getActivePage()
    const target = currentPage?.elements.find((el) => el.id === targetId)
    if (target && target.type === 'text' && !target.locked && (target.text ?? '') !== nextText) {
      updateElement(targetId, { text: nextText })
    }
  }, [editingTextDraft, editingTextId, updateElement])

  const processPointerMove = useCallback((clientX: number, clientY: number, shiftKey: boolean): void => {
    const panState = panStateRef.current
    if (panState) {
      const deltaX = clientX - panState.startClientX
      const deltaY = clientY - panState.startClientY
      if (Math.abs(deltaX) + Math.abs(deltaY) > 2) panState.moved = true
      setPan(moveDesignCanvasPan(panState.startPan, deltaX, deltaY))
      return
    }

    const marquee = marqueeStateRef.current
    if (marquee) {
      const svgPos = screenToSvg(clientX, clientY)
      const dx = svgPos.x - marquee.startX
      const dy = svgPos.y - marquee.startY
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) marquee.moved = true
      setMarqueeRect({
        x: Math.min(marquee.startX, svgPos.x),
        y: Math.min(marquee.startY, svgPos.y),
        w: Math.abs(dx),
        h: Math.abs(dy)
      })
      return
    }

    const draw = drawStateRef.current
    if (draw) {
      const rawPos = screenToSvg(clientX, clientY)
      const osnap = resolveOsnap(rawPos, { x: draw.startX, y: draw.startY })
      setActiveOsnap(osnap)
      const targetPos = osnap ? { x: osnap.x, y: osnap.y } : rawPos
      setDrawDraft({
        tool: draw.tool,
        x1: draw.startX,
        y1: draw.startY,
        x2: targetPos.x,
        y2: targetPos.y
      })
      return
    }

    const rotate = rotateStateRef.current
    if (rotate) {
      if (!isRotating) {
        setIsRotating(true)
        beginTransientChange()
      }
      const svgPos = screenToSvg(clientX, clientY)
      const newRotation = computeRotation(rotate.centerX, rotate.centerY, svgPos.x, svgPos.y, shiftKey)
      updateElement(rotate.elementId, { rotation: newRotation })
      return
    }

    const resize = resizeStateRef.current
    if (resize) {
      if (!isResizing) {
        setIsResizing(true)
        beginTransientChange()
      }
      const svgPos = screenToSvg(clientX, clientY)
      const newBounds = computeResizedBounds(
        resize.handle,
        resize.startBounds,
        svgPos.x - resize.startPointerSvg.x,
        svgPos.y - resize.startPointerSvg.y,
        { rotation: resize.rotation, preserveAspectRatio: shiftKey }
      )
      if (resize.multiSelect) {
        scaleSelectedElements(resize.lastAppliedBounds, newBounds)
        resize.lastAppliedBounds = newBounds
      } else if (resize.elementId) {
        updateElement(resize.elementId, { x: newBounds.x, y: newBounds.y, w: newBounds.w, h: newBounds.h })
      }
      return
    }

    const drag = dragStateRef.current
    if (!drag) return
    if (!isDragging) {
      setIsDragging(true)
      beginTransientChange()
    }
    const currentPage = useDesignWorkspaceStore.getState().getActivePage()
    if (!currentPage) return
    const svgPos = screenToSvg(clientX, clientY)
    const dx = svgPos.x - drag.startSvgX
    const dy = svgPos.y - drag.startSvgY

    let snapDx = 0
    let snapDy = 0
    if (drag.elementStarts.size === 1) {
      const [entry] = drag.elementStarts
      if (entry) {
        const [elId, start] = entry
        const origEl = currentPage.elements.find((e) => e.id === elId)
        if (origEl) {
          const newBounds = { x: start.x + dx, y: start.y + dy, w: origEl.w, h: origEl.h }
          const otherBounds = currentPage.elements
            .filter((e) => !drag.elementStarts.has(e.id))
            .map((e) => ({ x: e.x, y: e.y, w: e.w, h: e.h }))
          const snap = computeSnap(newBounds, otherBounds, currentPage.width, currentPage.height)
          snapDx = snap.dx
          snapDy = snap.dy
          setSnapLines(snap.lines)
        }
      }
    }

    for (const [elementId, start] of drag.elementStarts) {
      updateElement(elementId, {
        x: Math.round(start.x + dx + snapDx),
        y: Math.round(start.y + dy + snapDy)
      })
    }
  }, [beginTransientChange, isDragging, isResizing, isRotating, resolveOsnap, scaleSelectedElements, screenToSvg, updateElement])

  const finishPointerInteraction = useCallback((): void => {
    const marquee = marqueeStateRef.current
    if (marquee) {
      marqueeStateRef.current = null
      if (marquee.moved && marqueeRect) {
        suppressNextBgClickRef.current = true
        const currentPage = useDesignWorkspaceStore.getState().getActivePage()
        if (currentPage) {
          const { rootElements } = buildGroupTreeIndex(currentPage.elements)
          const hitIds = rootElements
            .filter((el) => !el.hidden && boundsIntersect(elementAxisBounds(el, currentPage.elements), marqueeRect))
            .map((el) => el.id)
          if (marquee.additive) {
            const merged = [...new Set([...useDesignWorkspaceStore.getState().selectedElementIds, ...hitIds])]
            selectElements(merged)
          } else {
            selectElements(hitIds)
          }
        }
      }
      setMarqueeRect(null)
    }

    const draw = drawStateRef.current
    if (draw) {
      drawStateRef.current = null
      const draft = drawDraft
      setDrawDraft(null)
      const currentPage = useDesignWorkspaceStore.getState().getActivePage()
      if (currentPage) {
        const x1 = draft?.x1 ?? draw.startX
        const y1 = draft?.y1 ?? draw.startY
        const x2 = draft?.x2 ?? draw.startX
        const y2 = draft?.y2 ?? draw.startY
        const dist = Math.hypot(x2 - x1, y2 - y1)
        const z = nextZIndex(currentPage.elements)
        if (draw.tool === 'line') {
          const w = dist < 4 ? 180 : Math.round(x2 - x1)
          const h = dist < 4 ? 0 : Math.round(y2 - y1)
          addElement(createDesignElement('line', {
            x: Math.round(x1),
            y: Math.round(y1),
            w: w === 0 && h === 0 ? 180 : w,
            h,
            zIndex: z
          }))
        } else if (draw.tool === 'connector') {
          const endHit = findHitElementAtPoint(x2, y2, currentPage.elements, 14)
          const toElementId = endHit && endHit.id !== draw.fromElementId ? endHit.id : undefined
          const w = dist < 4 ? 180 : Math.round(x2 - x1)
          const h = dist < 4 ? 60 : Math.round(y2 - y1)
          addElement(createDesignElement('connector', {
            x: Math.round(x1),
            y: Math.round(y1),
            w: w === 0 ? 1 : w,
            h: h === 0 ? 1 : h,
            ...(draw.fromElementId ? { fromElementId: draw.fromElementId } : {}),
            ...(toElementId ? { toElementId } : {}),
            zIndex: z
          }))
        } else {
          const left = dist < 4 ? Math.round(x1) : Math.round(Math.min(x1, x2))
          const top = dist < 4 ? Math.round(y1) : Math.round(Math.min(y1, y2))
          const w = dist < 4 ? (draw.tool === 'text' ? 220 : 180) : Math.max(12, Math.round(Math.abs(x2 - x1)))
          const h = dist < 4 ? (draw.tool === 'text' ? 48 : 110) : Math.max(12, Math.round(Math.abs(y2 - y1)))
          addElement(createDesignElement(draw.tool, { x: left, y: top, w, h, zIndex: z }))
        }
        suppressNextBgClickRef.current = true
        setActiveTool('select')
      }
    }

    panStateRef.current = null
    setIsPanning(false)
    setPointerActive(false)
    const wasDragging = dragStateRef.current !== null
    const wasResizing = resizeStateRef.current !== null
    const wasRotating = rotateStateRef.current !== null
    dragStateRef.current = null
    resizeStateRef.current = null
    rotateStateRef.current = null
    setIsDragging(false)
    setIsResizing(false)
    setIsRotating(false)
    if (wasDragging || wasResizing || wasRotating) endTransientChange()
    setSnapLines([])
  }, [addElement, drawDraft, endTransientChange, marqueeRect, selectElements, setActiveTool])

  useEffect(() => {
    if (!pointerActive) return
    const onWindowMove = (event: MouseEvent): void => {
      processPointerMove(event.clientX, event.clientY, event.shiftKey)
    }
    const onWindowUp = (): void => {
      finishPointerInteraction()
    }
    window.addEventListener('mousemove', onWindowMove)
    window.addEventListener('mouseup', onWindowUp)
    window.addEventListener('blur', onWindowUp)
    return () => {
      window.removeEventListener('mousemove', onWindowMove)
      window.removeEventListener('mouseup', onWindowUp)
      window.removeEventListener('blur', onWindowUp)
    }
  }, [finishPointerInteraction, pointerActive, processPointerMove])

  if (!document || !activePageId) return null
  const page = activePage
  if (!page) return null

  const { rootElements } = buildGroupTreeIndex(page.elements)
  const selectedIdSet = new Set(selectedElementIds)
  const fidelityUrl =
    page.displayMode === 'fidelity' && page.fidelityImageAssetId
      ? assetDataUrls[page.fidelityImageAssetId]
      : undefined
  const showFidelity = Boolean(fidelityUrl)
  const showEngineeringGrid = gridEnabled && !showFidelity
  const gridMetrics = showEngineeringGrid ? engineeringGridSpacing(gridScale) : null
  const liveSurveyCoords = showEngineeringGrid
    ? canvasPointToSurveyCoords(
        pointerSvgPos?.x ?? 0,
        pointerSvgPos?.y ?? page.height,
        page.height,
        gridScale
      )
    : null

  // Compute unified multi-select bounding box when 2+ unlocked elements are selected
  const multiSelectBounds: ElementBounds | null = (() => {
    if (showFidelity || selectedElementIds.length < 2) return null
    const els = selectedElementIds
      .map((id) => page.elements.find((e) => e.id === id))
      .filter((e): e is DesignElement => Boolean(e && !e.hidden))
    if (els.length < 2) return null
    const boxes = els.map((e) => elementAxisBounds(e, page.elements))
    const minX = Math.min(...boxes.map((b) => b.x))
    const minY = Math.min(...boxes.map((b) => b.y))
    const maxX = Math.max(...boxes.map((b) => b.x + b.w))
    const maxY = Math.max(...boxes.map((b) => b.y + b.h))
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) }
  })()

  const isMeasureMode = activeTool === 'measure-distance' || activeTool === 'measure-area'
  const isDrawMode = DRAW_TOOLS.has(activeTool)
  const mPerPx = surveyMetersPerCanvasPixel(gridScale)

  const handleBackgroundClick = (event: React.MouseEvent<SVGSVGElement>): void => {
    if (suppressNextBgClickRef.current) {
      suppressNextBgClickRef.current = false
      return
    }
    if (event.target !== event.currentTarget) return
    if (isMeasureMode) return
    clearSelection()
  }

  const handleViewportMouseDown = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (event.button !== 0 && event.button !== 1) return
    const target = event.target
    const isEmptyViewport = target === event.currentTarget
    const isCanvasBackground = target === svgRef.current
    if (!isEmptyViewport && !isCanvasBackground && !isDrawMode && !isMeasureMode) return
    if (editingTextId) commitInlineTextEdit()

    // Middle-click or dragging outside page -> Pan viewport
    if (event.button === 1 || isEmptyViewport) {
      panStateRef.current = {
        startClientX: event.clientX,
        startClientY: event.clientY,
        startPan: pan,
        moved: false
      }
      setIsPanning(true)
      setPointerActive(true)
      event.preventDefault()
      return
    }

    if (showFidelity) return

    const rawPos = screenToSvg(event.clientX, event.clientY)
    const osnap = resolveOsnap(rawPos, measurePoints[measurePoints.length - 1] ?? null)
    const snappedPos = osnap ? { x: osnap.x, y: osnap.y } : rawPos

    if (isMeasureMode) {
      setMeasurePoints((prev) => [...prev, snappedPos])
      event.preventDefault()
      return
    }

    if (isDrawMode) {
      const tool = activeTool as DesignElementType
      const fromHit = tool === 'connector'
        ? findHitElementAtPoint(snappedPos.x, snappedPos.y, page.elements, 14)
        : undefined
      drawStateRef.current = {
        tool,
        startX: snappedPos.x,
        startY: snappedPos.y,
        fromElementId: fromHit?.id
      }
      setDrawDraft({ tool, x1: snappedPos.x, y1: snappedPos.y, x2: snappedPos.x, y2: snappedPos.y })
      setPointerActive(true)
      event.preventDefault()
      return
    }

    // Left-drag on empty SVG page in select mode -> Marquee box selection
    if (isCanvasBackground) {
      marqueeStateRef.current = {
        startX: rawPos.x,
        startY: rawPos.y,
        additive: event.shiftKey || event.ctrlKey || event.metaKey,
        moved: false
      }
      setPointerActive(true)
      event.preventDefault()
    }
  }

  const handleElementMouseDown = (element: DesignElement, event: React.MouseEvent): void => {
    if (isDrawMode || isMeasureMode) {
      // Allow drawing/measuring directly over elements (e.g. connector start on element!)
      return
    }
    if (editingTextId && editingTextId !== element.id) commitInlineTextEdit()
    if (event.ctrlKey || event.metaKey) {
      if (selectedIdSet.has(element.id)) {
        removeFromSelection(element.id)
      } else {
        addToSelection(element.id)
      }
    } else if (!selectedIdSet.has(element.id)) {
      selectElement(element.id)
    }

    if (element.locked) return

    const currentSelectedIds = useDesignWorkspaceStore.getState().selectedElementIds
    const currentSelectedSet = new Set(currentSelectedIds)
    const svgPos = screenToSvg(event.clientX, event.clientY)
    const elementStarts = new Map<string, { x: number; y: number }>()
    const idsToDrag = currentSelectedSet.has(element.id) ? currentSelectedIds : [element.id]
    for (const id of idsToDrag) {
      const el = page.elements.find((e) => e.id === id)
      if (el && !el.locked) {
        elementStarts.set(id, { x: el.x, y: el.y })
      }
    }
    dragStateRef.current = {
      startSvgX: svgPos.x,
      startSvgY: svgPos.y,
      elementStarts
    }
    setPointerActive(true)
    event.stopPropagation()
  }

  const handleElementDoubleClick = (element: DesignElement, event: React.MouseEvent): void => {
    event.stopPropagation()
    if (element.type !== 'text' || element.locked) return
    dragStateRef.current = null
    setPointerActive(false)
    selectElement(element.id)
    setEditingTextId(element.id)
    setEditingTextDraft(element.text ?? '')
  }

  const handleResizeMouseDown = (element: DesignElement, handle: ResizeHandle, event: React.MouseEvent): void => {
    event.stopPropagation()
    if (element.locked) return
    const startBounds = { x: element.x, y: element.y, w: element.w, h: element.h }
    resizeStateRef.current = {
      handle,
      startBounds,
      startPointerSvg: screenToSvg(event.clientX, event.clientY),
      rotation: element.rotation ?? 0,
      elementId: element.id,
      multiSelect: false,
      lastAppliedBounds: startBounds
    }
    dragStateRef.current = null
    setPointerActive(true)
  }

  const handleMultiResizeMouseDown = (handle: ResizeHandle, event: React.MouseEvent): void => {
    event.stopPropagation()
    if (!multiSelectBounds) return
    resizeStateRef.current = {
      handle,
      startBounds: multiSelectBounds,
      startPointerSvg: screenToSvg(event.clientX, event.clientY),
      rotation: 0,
      elementId: null,
      multiSelect: true,
      lastAppliedBounds: multiSelectBounds
    }
    dragStateRef.current = null
    setPointerActive(true)
  }

  const handleRotateMouseDown = (element: DesignElement, event: React.MouseEvent): void => {
    event.stopPropagation()
    if (element.locked) return
    rotateStateRef.current = {
      elementId: element.id,
      centerX: element.x + element.w / 2,
      centerY: element.y + element.h / 2
    }
    dragStateRef.current = null
    setPointerActive(true)
  }

  const handleMouseMove = (event: React.MouseEvent): void => {
    const pos = screenToSvg(event.clientX, event.clientY)
    if (showEngineeringGrid || isMeasureMode) {
      setPointerSvgPos({
        x: Math.max(0, Math.min(page.width, pos.x)),
        y: Math.max(0, Math.min(page.height, pos.y))
      })
    }
    if (osnapEnabled && (isDrawMode || isMeasureMode || (page.cadUnderlays?.length ?? 0) > 0)) {
      const fromPt = drawStateRef.current
        ? { x: drawStateRef.current.startX, y: drawStateRef.current.startY }
        : measurePoints[measurePoints.length - 1] ?? null
      setActiveOsnap(resolveOsnap(pos, fromPt))
    } else if (activeOsnap) {
      setActiveOsnap(null)
    }
    if (pointerActive) return
    processPointerMove(event.clientX, event.clientY, event.shiftKey)
  }

  const handleMouseUp = (): void => {
    if (pointerActive) return
    finishPointerInteraction()
  }

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    event.preventDefault()
    if (event.ctrlKey || event.metaKey) {
      const next = stepDesignCanvasScale(scale, event.deltaY > 0 ? -1 : 1)
      setManualScale(next)
      return
    }
    setPan((current) => moveDesignCanvasPan(current, -event.deltaX, -event.deltaY))
  }

  const changeScale = (direction: -1 | 1): void => {
    setManualScale(stepDesignCanvasScale(scale, direction))
  }

  const fitCanvas = (): void => {
    setManualScale(null)
    setPan({ x: 0, y: 0 })
  }

  const handleExportDxf = async (): Promise<void> => {
    try {
      const dxfText = exportDesignPageToDxf(page, { scaleDenominator: gridScale })
      const suggestedName = `${designExportFileStem(document.name)}-${designExportFileStem(page.name)}.dxf`
      if (typeof window.workwise?.saveWorkspaceFileAs === 'function') {
        const saved = await window.workwise.saveWorkspaceFileAs({
          suggestedName,
          dataBase64: encodeUtf8Base64(dxfText),
          mimeType: 'application/dxf'
        })
        if (saved.ok) setCanvasNotice(`已导出标准 AC1027 DXF：${suggestedName}`)
        else if (!saved.canceled) setCanvasNotice(saved.message || 'DXF 导出失败')
        return
      }
      triggerBrowserBlobDownload(new Blob([dxfText], { type: 'application/dxf;charset=utf-8' }), suggestedName)
      setCanvasNotice(`已导出标准 AC1027 DXF：${suggestedName}`)
    } catch (error) {
      setCanvasNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const handleImportDxfUnderlayFile = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const dxfText = await file.text()
      const underlayId = `cad_${generateDesignElementId()}`
      const runtime = registerCadUnderlaySource(underlayId, dxfText)
      const underlay: DesignCadUnderlay = {
        id: underlayId,
        name: file.name.replace(/\.dxf$/i, ''),
        sourceFileName: file.name,
        // Persist inline DXF when compact; larger CAD drawings stay cached in renderer runtime
        ...(dxfText.length <= 200_000 ? { dxfContent: dxfText } : {}),
        scale: 1,
        offsetX: 0,
        offsetY: 0,
        visible: true,
        opacity: 0.85,
        entityCount: runtime.scene.entities.length
      }
      addCadUnderlay(underlay)
      setCanvasNotice(`已载入锁定 CAD 底图「${file.name}」(${runtime.scene.entities.length} 图元，Canvas2D 60fps 渲染)`)
    } catch (error) {
      setCanvasNotice(error instanceof Error ? error.message : String(error))
    }
  }

  const handleCoordEntrySubmit = (event: React.FormEvent): void => {
    event.preventDefault()
    const parsed = parseEngineeringCoordInput(coordEntry, page.height, gridScale, gridEnabled)
    if (!parsed) {
      setCanvasNotice('请输入 @dx,dy 或 N,E 坐标（例如 @10,-5 或 120.5,85.2）')
      return
    }
    if (isMeasureMode) {
      const last = measurePoints[measurePoints.length - 1] ?? { x: 0, y: page.height }
      const nextPt = parsed.kind === 'relative'
        ? { x: last.x + parsed.dxPx, y: last.y + parsed.dyPx }
        : { x: parsed.svgX, y: parsed.svgY }
      setMeasurePoints((prev) => [...prev, nextPt])
      setCoordEntry('')
      return
    }
    if (selectedElementIds.length > 0) {
      beginTransientChange()
      for (const id of selectedElementIds) {
        const el = page.elements.find((item) => item.id === id)
        if (!el || el.locked) continue
        if (parsed.kind === 'relative') {
          updateElement(id, { x: Math.round(el.x + parsed.dxPx), y: Math.round(el.y + parsed.dyPx) })
        } else {
          updateElement(id, { x: Math.round(parsed.svgX - el.w / 2), y: Math.round(parsed.svgY - el.h / 2) })
        }
      }
      endTransientChange()
      setCanvasNotice(
        parsed.kind === 'relative'
          ? `已按相对位移 (${Math.round(parsed.dxPx)}, ${Math.round(parsed.dyPx)})px 移动选中元素`
          : `已定位至 N=${parsed.northM.toFixed(2)}m, E=${parsed.eastM.toFixed(2)}m`
      )
      setCoordEntry('')
      return
    }
    // No selection: drop a survey point marker at the entered coordinate
    const pt = parsed.kind === 'relative'
      ? { x: page.width / 2 + parsed.dxPx, y: page.height / 2 + parsed.dyPx }
      : { x: parsed.svgX, y: parsed.svgY }
    addElement(createDesignElement('ellipse', {
      name: parsed.kind === 'absolute' ? `N${parsed.northM.toFixed(1)} E${parsed.eastM.toFixed(1)}` : '坐标点',
      x: Math.round(pt.x - 6),
      y: Math.round(pt.y - 6),
      w: 12,
      h: 12,
      fill: 'DC2626',
      stroke: 'FFFFFF',
      strokeWidth: 1.5,
      zIndex: nextZIndex(page.elements),
      ...(parsed.kind === 'absolute'
        ? { surveyMeta: { northM: parsed.northM, eastM: parsed.eastM } }
        : {})
    }))
    setCoordEntry('')
  }

  const measureSummary = useMemo(() => {
    if (!isMeasureMode || measurePoints.length === 0) return null
    const pts = pointerSvgPos ? [...measurePoints, pointerSvgPos] : measurePoints
    let totalPx = 0
    for (let i = 0; i + 1 < pts.length; i += 1) {
      totalPx += Math.hypot(pts[i + 1]!.x - pts[i]!.x, pts[i + 1]!.y - pts[i]!.y)
    }
    const totalMeters = totalPx * mPerPx
    const areaPx2 = activeTool === 'measure-area' ? computePolygonAreaPx2(pts) : 0
    const areaM2 = areaPx2 * mPerPx * mPerPx
    return { pts, totalPx, totalMeters, areaPx2, areaM2 }
  }, [activeTool, isMeasureMode, mPerPx, measurePoints, pointerSvgPos])

  const canvasCursor = isPanning
    ? 'grabbing'
    : isDrawMode || isMeasureMode
      ? 'crosshair'
      : isDragging
        ? 'grabbing'
        : 'default'

  return (
    <div
      ref={viewportRef}
      className={`ds-no-drag relative min-h-0 flex-1 overflow-hidden bg-ds-subtle/30 ${
        isPanning ? 'cursor-grabbing' : isDrawMode || isMeasureMode ? 'cursor-crosshair' : 'cursor-default'
      }`}
      onMouseDown={handleViewportMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onWheel={handleWheel}
      style={{ touchAction: 'none', userSelect: editingTextId ? 'text' : 'none' }}
    >
      {/* 主画布舞台（必须位于 DOM 最前以保障 canvas SVG 查询顺序与焦点优先级） */}
      <div
        className="absolute left-1/2 top-1/2 shadow-[0_8px_32px_rgba(15,23,42,0.12)]"
        style={{
          lineHeight: 0,
          width: page.width * scale,
          height: page.height * scale,
          transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px))`,
          background: formatSvgColor(page.background) ?? '#FFFFFF'
        }}
      >
        {/* 底层：高 DPI 离屏 Canvas2D 锁定式 CAD 矢量底图图层 */}
        {(page.cadUnderlays?.length ?? 0) > 0 && !showFidelity ? (
          <canvas
            ref={cadCanvasRef}
            data-testid="design-cad-underlay-canvas"
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none'
            }}
          />
        ) : null}

        {/* 顶层：可交互 SVG 矢量画布 */}
        <svg
          ref={svgRef}
          viewBox={`0 0 ${page.width} ${page.height}`}
          preserveAspectRatio="xMidYMid meet"
          style={{
            position: 'relative',
            display: 'block',
            width: '100%',
            height: '100%',
            background: (page.cadUnderlays?.length ?? 0) > 0 && !showFidelity
              ? 'transparent'
              : (formatSvgColor(page.background) ?? '#FFFFFF'),
            cursor: canvasCursor
          }}
          onClick={handleBackgroundClick}
          onDoubleClick={() => {
            if (isMeasureMode && measurePoints.length > 0) {
              setActiveTool('select')
            }
          }}
        >
          {!showFidelity ? <DesignSvgDefs elements={page.elements} /> : null}
          {showFidelity ? (
            <image
              href={fidelityUrl}
              x={0}
              y={0}
              width={page.width}
              height={page.height}
              preserveAspectRatio="xMidYMid meet"
            />
          ) : rootElements.map((element) => {
            const isSelected = selectedIdSet.has(element.id)
            const isEditingThis = editingTextId === element.id
            return (
              <g
                key={element.id}
                onMouseDown={(event) => handleElementMouseDown(element, event)}
                onDoubleClick={(event) => handleElementDoubleClick(element, event)}
                style={{ cursor: element.locked ? 'default' : isDragging ? 'grabbing' : 'grab', opacity: isEditingThis ? 0.15 : undefined }}
              >
                <DesignElementRenderer
                  element={element}
                  assetDataUrl={element.imageAssetId ? assetDataUrls[element.imageAssetId] : undefined}
                  assetDataUrls={assetDataUrls}
                  allElements={page.elements}
                />
                {isSelected && !isEditingThis ? (
                  <SelectionOverlay
                    element={element}
                    allElements={page.elements}
                    showHandles={selectedElementIds.length === 1}
                    onResizeMouseDown={handleResizeMouseDown}
                    onRotateMouseDown={handleRotateMouseDown}
                  />
                ) : null}
              </g>
            )
          })}

          {/* 多选联合变换框 */}
          {multiSelectBounds ? (
            <g data-testid="design-multiselect-bbox" style={{ pointerEvents: 'none' }}>
              <rect
                x={multiSelectBounds.x - 2}
                y={multiSelectBounds.y - 2}
                width={multiSelectBounds.w + 4}
                height={multiSelectBounds.h + 4}
                fill="none"
                stroke="#2563EB"
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
              {RESIZE_HANDLES.map((handle) => {
                const pos = handlePosition(handle, multiSelectBounds)
                return (
                  <rect
                    key={`multi-${handle}`}
                    x={pos.x - 4}
                    y={pos.y - 4}
                    width={8}
                    height={8}
                    fill="#FFFFFF"
                    stroke="#2563EB"
                    strokeWidth={1.5}
                    style={{ cursor: cursorForHandle(handle), pointerEvents: 'all' }}
                    onMouseDown={(event) => handleMultiResizeMouseDown(handle, event)}
                  />
                )
              })}
            </g>
          ) : null}

          {/* 工程比例尺坐标网格叠加层 */}
          {showEngineeringGrid && gridMetrics ? (
            <EngineeringGridOverlay
              width={page.width}
              height={page.height}
              majorPx={gridMetrics.majorPx}
              majorMeters={gridMetrics.majorMeters}
            />
          ) : null}

          {/* 框选多选矩形 */}
          {marqueeRect && marqueeRect.w > 2 && marqueeRect.h > 2 ? (
            <rect
              data-testid="design-marquee-box"
              x={marqueeRect.x}
              y={marqueeRect.y}
              width={marqueeRect.w}
              height={marqueeRect.h}
              fill="#2563EB"
              fillOpacity={0.1}
              stroke="#2563EB"
              strokeWidth={1.2}
              strokeDasharray="4 3"
              style={{ pointerEvents: 'none' }}
            />
          ) : null}

          {/* 拖拽绘制草图预览 */}
          {drawDraft ? (
            <g data-testid="design-draw-preview" style={{ pointerEvents: 'none' }}>
              {drawDraft.tool === 'line' || drawDraft.tool === 'connector' ? (
                <line
                  x1={drawDraft.x1}
                  y1={drawDraft.y1}
                  x2={drawDraft.x2}
                  y2={drawDraft.y2}
                  stroke="#2563EB"
                  strokeWidth={2}
                  strokeDasharray="5 3"
                />
              ) : drawDraft.tool === 'ellipse' ? (
                <ellipse
                  cx={(drawDraft.x1 + drawDraft.x2) / 2}
                  cy={(drawDraft.y1 + drawDraft.y2) / 2}
                  rx={Math.abs(drawDraft.x2 - drawDraft.x1) / 2}
                  ry={Math.abs(drawDraft.y2 - drawDraft.y1) / 2}
                  fill="#2563EB"
                  fillOpacity={0.08}
                  stroke="#2563EB"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                />
              ) : (
                <rect
                  x={Math.min(drawDraft.x1, drawDraft.x2)}
                  y={Math.min(drawDraft.y1, drawDraft.y2)}
                  width={Math.abs(drawDraft.x2 - drawDraft.x1)}
                  height={Math.abs(drawDraft.y2 - drawDraft.y1)}
                  fill="#2563EB"
                  fillOpacity={0.08}
                  stroke="#2563EB"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                />
              )}
            </g>
          ) : null}

          {/* 交互式测距 / 测面积叠层 */}
          {measureSummary && measureSummary.pts.length >= 1 ? (
            <g data-testid="design-measure-overlay" style={{ pointerEvents: 'none' }}>
              {activeTool === 'measure-area' && measureSummary.pts.length >= 3 ? (
                <polygon
                  points={measureSummary.pts.map((p) => `${p.x},${p.y}`).join(' ')}
                  fill="#0284C7"
                  fillOpacity={0.14}
                  stroke="#0284C7"
                  strokeWidth={1.6}
                  strokeDasharray="5 3"
                />
              ) : (
                <polyline
                  points={measureSummary.pts.map((p) => `${p.x},${p.y}`).join(' ')}
                  fill="none"
                  stroke="#0284C7"
                  strokeWidth={1.8}
                  strokeDasharray="5 3"
                />
              )}
              {measurePoints.map((pt, idx) => (
                <circle
                  key={`mp-${idx}`}
                  cx={pt.x}
                  cy={pt.y}
                  r={3.5}
                  fill="#FFFFFF"
                  stroke="#0284C7"
                  strokeWidth={1.8}
                />
              ))}
            </g>
          ) : null}

          {/* OSNAP 对象捕捉视觉准星 */}
          {activeOsnap && !showFidelity ? <OsnapReticle snap={activeOsnap} /> : null}

          {/* 对齐吸附参考线 */}
          {snapLines.map((line, i) => line.orientation === 'vertical'
            ? <line key={`snap-${i}`} x1={line.position} y1={line.start} x2={line.position} y2={line.end} stroke="#E11D48" strokeWidth={1} strokeDasharray="3 3" style={{ pointerEvents: 'none' }} />
            : <line key={`snap-${i}`} x1={line.start} y1={line.position} x2={line.end} y2={line.position} stroke="#E11D48" strokeWidth={1} strokeDasharray="3 3" style={{ pointerEvents: 'none' }} />
          )}
        </svg>

        {(() => {
          const editingEl = editingTextId ? page.elements.find((e) => e.id === editingTextId) : null
          if (!editingEl || editingEl.type !== 'text') return null
          return (
            <textarea
              ref={inlineTextRef}
              value={editingTextDraft}
              onChange={(event) => setEditingTextDraft(event.target.value)}
              onBlur={commitInlineTextEdit}
              onMouseDown={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (event.key === 'Escape') {
                  setEditingTextId(null)
                } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  commitInlineTextEdit()
                }
              }}
              style={{
                position: 'absolute',
                left: editingEl.x * scale,
                top: editingEl.y * scale,
                width: Math.max(80, editingEl.w * scale),
                minHeight: Math.max(32, editingEl.h * scale),
                fontSize: (editingEl.fontSize ?? 24) * scale,
                fontFamily: editingEl.fontFamily ?? undefined,
                fontWeight: editingEl.fontWeight ?? 'normal',
                lineHeight: editingEl.lineHeight ?? 1.35,
                textAlign: editingEl.textAlign ?? 'left',
                color: formatSvgColor(editingEl.fill) ?? '#1A1A2E',
                transform: editingEl.rotation ? `rotate(${editingEl.rotation}deg)` : undefined
              }}
              className="resize-none rounded border-2 border-accent bg-white/95 px-1 py-0.5 leading-snug outline-none shadow-md dark:bg-slate-900/95"
            />
          )
        })()}
      </div>

      {/* 顶部左侧：拖拽绘制 / OSNAP / 测距测面积 / CAD 底图 / 导出 DXF 浮动工具条（不透明工作卡片） */}
      {!showFidelity ? (
        <div
          data-testid="design-cad-dock"
          className="ds-no-drag absolute left-3 top-3 z-10 flex flex-wrap items-center gap-0.5 rounded-lg border border-ds-border bg-ds-card p-1 shadow-sm"
          onMouseDown={(event) => event.stopPropagation()}
        >
          {([
            { tool: 'select' as DesignTool, icon: MousePointer2, label: '选择 / 框选 (V)' },
            { tool: 'rect' as DesignTool, icon: Square, label: '拖拽绘制矩形' },
            { tool: 'ellipse' as DesignTool, icon: Circle, label: '拖拽绘制椭圆' },
            { tool: 'line' as DesignTool, icon: Minus, label: '拖拽绘制线段' },
            { tool: 'connector' as DesignTool, icon: GitBranch, label: '拖拽绘制智能连线' },
            { tool: 'text' as DesignTool, icon: Type, label: '拖拽绘制文本框' }
          ]).map(({ tool, icon: Icon, label }) => (
            <button
              key={tool}
              type="button"
              data-testid={`design-draw-tool-${tool}`}
              onClick={() => {
                setMeasurePoints([])
                setActiveTool(tool)
              }}
              className={`flex h-7 w-7 items-center justify-center rounded-md transition ${
                activeTool === tool
                  ? 'bg-accent/15 text-accent'
                  : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
              }`}
              title={label}
              aria-label={label}
            >
              <Icon className="h-3.5 w-3.5" strokeWidth={1.85} />
            </button>
          ))}

          <span className="mx-0.5 h-4 w-px bg-ds-border-muted" />

          <button
            type="button"
            data-testid="design-osnap-toggle"
            aria-pressed={osnapEnabled}
            onClick={() => setOsnapEnabled((v) => !v)}
            className={`flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition ${
              osnapEnabled
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
            }`}
            title="对象捕捉 OSNAP（端点 / 中点 / 圆心 / 交点 / 垂足）"
          >
            <Crosshair className="h-3.5 w-3.5" strokeWidth={1.85} />
            <span>OSNAP</span>
          </button>

          <button
            type="button"
            data-testid="design-measure-distance-btn"
            onClick={() => {
              setMeasurePoints([])
              setActiveTool(activeTool === 'measure-distance' ? 'select' : 'measure-distance')
            }}
            className={`flex h-7 w-7 items-center justify-center rounded-md transition ${
              activeTool === 'measure-distance'
                ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
            }`}
            title="交互式测距工具"
            aria-label="交互式测距工具"
          >
            <Ruler className="h-3.5 w-3.5" strokeWidth={1.85} />
          </button>
          <button
            type="button"
            data-testid="design-measure-area-btn"
            onClick={() => {
              setMeasurePoints([])
              setActiveTool(activeTool === 'measure-area' ? 'select' : 'measure-area')
            }}
            className={`flex h-7 w-7 items-center justify-center rounded-md transition ${
              activeTool === 'measure-area'
                ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                : 'text-ds-muted hover:bg-ds-hover hover:text-ds-ink'
            }`}
            title="交互式多边形测面积工具"
            aria-label="交互式多边形测面积工具"
          >
            <Pentagon className="h-3.5 w-3.5" strokeWidth={1.85} />
          </button>

          <span className="mx-0.5 h-4 w-px bg-ds-border-muted" />

          <input
            ref={dxfFileInputRef}
            type="file"
            accept=".dxf"
            className="hidden"
            onChange={(event) => void handleImportDxfUnderlayFile(event)}
          />
          <button
            type="button"
            data-testid="design-import-cad-underlay-btn"
            onClick={() => dxfFileInputRef.current?.click()}
            className="flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-ds-muted transition hover:bg-ds-hover hover:text-ds-ink"
            title="导入 DXF 作为锁定 CAD 矢量底图（60fps Canvas2D 渲染）"
          >
            <Layers className="h-3.5 w-3.5" strokeWidth={1.85} />
            <span>CAD 底图</span>
          </button>
          <button
            type="button"
            data-testid="design-export-dxf-btn"
            onClick={() => void handleExportDxf()}
            className="flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-ds-muted transition hover:bg-accent/12 hover:text-accent"
            title="导出标准 AutoCAD AC1027 DXF（含测绘符号 BLOCK/INSERT 与分层分色）"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.85} />
            <span>导出 DXF</span>
          </button>
        </div>
      ) : null}

      {/* 顶部居中：多选对齐与分布工具栏 */}
      {!showFidelity && selectedElementIds.length >= 2 ? (
        <div className="absolute left-1/2 top-3 z-20 -translate-x-1/2">
          <DesignAlignToolbar />
        </div>
      ) : null}

      {/* 测量实时 HUD */}
      {measureSummary ? (
        <div
          data-testid="design-measure-hud"
          className="ds-no-drag absolute left-3 top-14 z-10 flex items-center gap-2 rounded-lg border border-sky-300 bg-ds-card px-2.5 py-1.5 font-mono text-[11px] text-ds-ink shadow-sm dark:border-sky-800"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <span className="font-sans font-semibold text-sky-600 dark:text-sky-400">
            {activeTool === 'measure-area' ? '测面积' : '测距'} (1:{gridScale})
          </span>
          <span>长度: {measureSummary.totalMeters.toFixed(2)} m ({Math.round(measureSummary.totalPx)} px)</span>
          {activeTool === 'measure-area' && measureSummary.pts.length >= 3 ? (
            <span>面积: {measureSummary.areaM2.toFixed(2)} m²</span>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setMeasurePoints([])
              setActiveTool('select')
            }}
            className="rounded px-1.5 py-0.5 font-sans text-[10.5px] text-ds-faint hover:bg-ds-hover hover:text-ds-ink"
          >
            清除
          </button>
        </div>
      ) : null}

      {canvasNotice ? (
        <div
          role="status"
          className="ds-no-drag absolute right-3 top-3 z-20 flex max-w-xs items-center gap-2 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 text-[11px] text-ds-ink shadow-md"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <span className="min-w-0 flex-1 truncate">{canvasNotice}</span>
          <button
            type="button"
            onClick={() => setCanvasNotice(null)}
            className="shrink-0 text-ds-faint hover:text-ds-ink"
          >
            ×
          </button>
        </div>
      ) : null}

      {/* 左下角：工程比例尺坐标实时读数 */}
      {showEngineeringGrid && gridMetrics && liveSurveyCoords ? (
        <div
          data-testid="design-engineering-coord-readout"
          className="ds-no-drag pointer-events-none absolute bottom-3 left-3 z-10 flex items-center gap-2 rounded-lg border border-ds-border bg-ds-card px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-ds-ink shadow-sm"
        >
          <span className="rounded bg-accent/12 px-1.5 py-0.5 font-sans text-[10.5px] font-semibold text-accent">
            1:{gridScale}
          </span>
          <span className="text-ds-faint">网格 {gridMetrics.majorMeters}m</span>
          <span>
            X(N): {liveSurveyCoords.northM.toFixed(2)} m
          </span>
          <span>
            Y(E): {liveSurveyCoords.eastM.toFixed(2)} m
          </span>
        </div>
      ) : null}

      {/* 右下角：工程坐标直录框 (@dx,dy 或 N,E) + 缩放控件 */}
      <div
        className="ds-no-drag absolute bottom-3 right-3 z-10 flex items-center gap-1.5"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {!showFidelity ? (
          <form
            onSubmit={handleCoordEntrySubmit}
            data-testid="design-coord-entry-form"
            className="flex h-9 items-center gap-1 rounded-lg border border-ds-border bg-ds-card px-2 shadow-sm"
          >
            <input
              type="text"
              data-testid="design-coord-entry-input"
              value={coordEntry}
              onChange={(event) => setCoordEntry(event.target.value)}
              placeholder="@dx,dy 或 N,E"
              aria-label="工程坐标直录 (@dx,dy 或 N,E)"
              title="输入 @dx,dy 相对位移或 N,E 米制坐标后按回车定位"
              className="w-28 bg-transparent font-mono text-[11px] text-ds-ink outline-none placeholder:text-ds-faint"
            />
            <button
              type="submit"
              className="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-accent transition hover:bg-accent/10"
            >
              定位
            </button>
          </form>
        ) : null}

        <div className="flex items-center gap-1 rounded-lg border border-ds-border bg-ds-card p-1 text-ds-muted shadow-sm">
          <button
            type="button"
            onClick={() => changeScale(-1)}
            className="flex h-7 w-7 items-center justify-center rounded-md transition hover:bg-ds-hover hover:text-ds-ink"
            title={t('designZoomOut')}
            aria-label={t('designZoomOut')}
          >
            <Minus className="h-3.5 w-3.5" strokeWidth={1.9} />
          </button>
          <span className="min-w-12 text-center text-[11px] tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => changeScale(1)}
            className="flex h-7 w-7 items-center justify-center rounded-md transition hover:bg-ds-hover hover:text-ds-ink"
            title={t('designZoomIn')}
            aria-label={t('designZoomIn')}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.9} />
          </button>
          <button
            type="button"
            onClick={fitCanvas}
            className="flex h-7 w-7 items-center justify-center rounded-md transition hover:bg-ds-hover hover:text-ds-ink"
            title={t('designFitCanvas')}
            aria-label={t('designFitCanvas')}
          >
            <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
        </div>
      </div>
    </div>
  )
}

function OsnapReticle({ snap }: { snap: OsnapPoint }): ReactElement {
  const { x, y, mode } = snap
  return (
    <g data-testid="design-osnap-reticle" style={{ pointerEvents: 'none' }}>
      {mode === 'endpoint' ? (
        <rect x={x - 5} y={y - 5} width={10} height={10} fill="none" stroke="#10B981" strokeWidth={1.8} />
      ) : mode === 'midpoint' ? (
        <polygon
          points={`${x},${y - 6} ${x - 5.5},${y + 4.5} ${x + 5.5},${y + 4.5}`}
          fill="none"
          stroke="#06B6D4"
          strokeWidth={1.8}
        />
      ) : mode === 'center' ? (
        <circle cx={x} cy={y} r={5.5} fill="none" stroke="#F59E0B" strokeWidth={1.8} />
      ) : mode === 'intersection' ? (
        <path
          d={`M ${x - 5} ${y - 5} L ${x + 5} ${y + 5} M ${x + 5} ${y - 5} L ${x - 5} ${y + 5}`}
          stroke="#E11D48"
          strokeWidth={1.8}
        />
      ) : (
        <path
          d={`M ${x - 5} ${y + 5} L ${x + 5} ${y + 5} M ${x} ${y + 5} L ${x} ${y - 5} M ${x} ${y + 1} L ${x + 4} ${y + 1} L ${x + 4} ${y + 5}`}
          fill="none"
          stroke="#9333EA"
          strokeWidth={1.6}
        />
      )}
      <text
        x={x + 8}
        y={y - 6}
        fontSize={10}
        fontFamily="system-ui, sans-serif"
        fill="#0F172A"
        stroke="#FFFFFF"
        strokeWidth={2.5}
        paintOrder="stroke"
      >
        {OSNAP_LABELS[mode]}
      </text>
    </g>
  )
}

function EngineeringGridOverlay({
  width,
  height,
  majorPx,
  majorMeters
}: {
  width: number
  height: number
  majorPx: number
  majorMeters: number
}): ReactElement {
  const verticalTicks: Array<{ x: number; label: string }> = []
  const horizontalTicks: Array<{ y: number; label: string }> = []
  const safeStep = Math.max(24, majorPx)

  for (let idx = 1; idx * safeStep < width; idx += 1) {
    verticalTicks.push({
      x: idx * safeStep,
      label: `E+${idx * majorMeters}m`
    })
  }
  for (let idx = 1; idx * safeStep < height; idx += 1) {
    horizontalTicks.push({
      y: height - idx * safeStep,
      label: `N+${idx * majorMeters}m`
    })
  }

  return (
    <g data-testid="design-engineering-grid" style={{ pointerEvents: 'none' }}>
      {verticalTicks.map((tick) => (
        <g key={`v-${tick.label}`}>
          <line
            x1={tick.x}
            y1={0}
            x2={tick.x}
            y2={height}
            stroke="#0284C7"
            strokeWidth={0.8}
            strokeOpacity={0.22}
            strokeDasharray="4 4"
          />
          <text
            x={tick.x + 3}
            y={height - 6}
            fill="#0369A1"
            fillOpacity={0.7}
            fontSize={9.5}
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            {tick.label}
          </text>
        </g>
      ))}
      {horizontalTicks.map((tick) => (
        <g key={`h-${tick.label}`}>
          <line
            x1={0}
            y1={tick.y}
            x2={width}
            y2={tick.y}
            stroke="#0284C7"
            strokeWidth={0.8}
            strokeOpacity={0.22}
            strokeDasharray="4 4"
          />
          <text
            x={5}
            y={tick.y - 3}
            fill="#0369A1"
            fillOpacity={0.7}
            fontSize={9.5}
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
          >
            {tick.label}
          </text>
        </g>
      ))}
    </g>
  )
}

function SelectionOverlay({
  element,
  allElements,
  showHandles,
  onResizeMouseDown,
  onRotateMouseDown
}: {
  element: DesignElement
  allElements: ReadonlyArray<DesignElement>
  showHandles: boolean
  onResizeMouseDown: (element: DesignElement, handle: ResizeHandle, event: React.MouseEvent) => void
  onRotateMouseDown: (element: DesignElement, event: React.MouseEvent) => void
}): ReactElement {
  const bounds: ElementBounds = elementAxisBounds(element, allElements)
  const padding = 1
  const transform = element.rotation !== 0 && element.type !== 'connector'
    ? `rotate(${element.rotation} ${element.x + element.w / 2} ${element.y + element.h / 2})`
    : undefined
  const handleSize = 8
  const rotPos = rotationHandlePosition(bounds)

  return (
    <g {...(transform ? { transform } : {})} style={{ pointerEvents: 'none' }}>
      <rect
        x={bounds.x - padding}
        y={bounds.y - padding}
        width={bounds.w + padding * 2}
        height={bounds.h + padding * 2}
        fill="none"
        stroke="#2563EB"
        strokeWidth={1.5}
      />
      {showHandles && !element.locked && element.type !== 'connector' ? (
        <>
          <line
            x1={bounds.x + bounds.w / 2}
            y1={bounds.y}
            x2={rotPos.x}
            y2={rotPos.y}
            stroke="#2563EB"
            strokeWidth={1.2}
          />
          <circle
            cx={rotPos.x}
            cy={rotPos.y}
            r={5}
            fill="#FFFFFF"
            stroke="#2563EB"
            strokeWidth={1.5}
            style={{ cursor: 'grab', pointerEvents: 'all' }}
            onMouseDown={(event) => onRotateMouseDown(element, event)}
          />
          {RESIZE_HANDLES.map((handle) => {
            const pos = handlePosition(handle, bounds)
            return (
              <rect
                key={handle}
                x={pos.x - handleSize / 2}
                y={pos.y - handleSize / 2}
                width={handleSize}
                height={handleSize}
                fill="#FFFFFF"
                stroke="#2563EB"
                strokeWidth={1.5}
                style={{ cursor: cursorForHandle(handle), pointerEvents: 'all' }}
                onMouseDown={(event) => onResizeMouseDown(element, handle, event)}
              />
            )
          })}
        </>
      ) : null}
    </g>
  )
}
