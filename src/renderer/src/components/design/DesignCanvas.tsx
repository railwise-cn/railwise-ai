import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { Maximize2, Minus, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatSvgColor, type DesignElement, type DesignPage } from '@shared/design-document'
import {
  canvasPointToSurveyCoords,
  engineeringGridSpacing,
  type EngineeringScaleDenominator
} from '@shared/survey-design-symbols'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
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
import { DesignElementRenderer } from './DesignElementRenderer'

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

/**
 * SVG 画布渲染 + 交互组件。
 *
 * 渲染当前活跃页面的所有元素到 <svg>。
 * 元素按 zIndex 升序渲染（zIndex 大的在上面）。
 * 选中元素显示蓝色包围框。
 *
 * 支持交互：
 * - 点击选中 / Ctrl+Cmd 多选 / 点空白取消选中
 * - 拖拽元素移动（mousedown → mousemove → mouseup）
 * - 可选工程比例尺网格叠加与实时 X(N) / Y(E) m 坐标读数
 *
 * 坐标系：viewBox = "0 0 page.width page.height"，
 * 与 PPT Master 一致（✅ canvas_contract.py 确认任意正整数尺寸）。
 * 拖拽时用 getScreenCTM().inverse() 把屏幕坐标转换为 SVG 坐标（✅ SVG 标准 API）。
 */
export function DesignCanvas({
  engineeringGridEnabled,
  engineeringScale
}: DesignCanvasProps = {}): ReactElement | null {
  const { t } = useTranslation('common')
  const document = useDesignWorkspaceStore((s) => s.document)
  const activePageId = useDesignWorkspaceStore((s) => s.activePageId)
  const selectedElementIds = useDesignWorkspaceStore((s) => s.selectedElementIds)
  const assetDataUrls = useDesignWorkspaceStore((s) => s.assetDataUrls)
  const selectElement = useDesignWorkspaceStore((s) => s.selectElement)
  const clearSelection = useDesignWorkspaceStore((s) => s.clearSelection)
  const addToSelection = useDesignWorkspaceStore((s) => s.addToSelection)
  const removeFromSelection = useDesignWorkspaceStore((s) => s.removeFromSelection)
  const updateElement = useDesignWorkspaceStore((s) => s.updateElement)
  const beginTransientChange = useDesignWorkspaceStore((s) => s.beginTransientChange)
  const endTransientChange = useDesignWorkspaceStore((s) => s.endTransientChange)

  const sharedGrid = useDesignEngineeringGrid()
  const gridEnabled = engineeringGridEnabled ?? sharedGrid.enabled
  const gridScale = engineeringScale ?? sharedGrid.scale

  const svgRef = useRef<SVGSVGElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  // 拖拽状态：记录起始 SVG 坐标 + 元素初始 x/y（按 elementId 索引）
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
    elementId: string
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
  const activePage: DesignPage | undefined = document && activePageId
    ? document.pages.find((item) => item.id === activePageId)
    : undefined
  const activePageWidth = activePage?.width
  const activePageHeight = activePage?.height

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
  }, [activePageId, document?.id])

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
    // DOMPoint 是浏览器原生 API，用 getScreenCTM().inverse() 转换
    const pt = new DOMPoint(clientX, clientY)
    const transformed = pt.matrixTransform(ctm.inverse())
    return { x: transformed.x, y: transformed.y }
  }, [activePageHeight, activePageWidth])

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
      updateElement(resize.elementId, { x: newBounds.x, y: newBounds.y, w: newBounds.w, h: newBounds.h })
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
  }, [beginTransientChange, isDragging, isResizing, isRotating, screenToSvg, updateElement])

  const finishPointerInteraction = useCallback((): void => {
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
  }, [endTransientChange])

  // Capture pointer events on window during drag/resize/rotate/pan so fast drags outside canvas never stick or abort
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

  const sortedElements = [...page.elements].sort((a, b) => a.zIndex - b.zIndex)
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

  const handleBackgroundClick = (event: React.MouseEvent<SVGSVGElement>): void => {
    // A click that starts on an element also bubbles to the root SVG. Treat
    // only the SVG's own empty area as background; otherwise the selection
    // made during the element's mousedown would be cleared immediately.
    if (event.target !== event.currentTarget) return
    clearSelection()
  }

  const handleViewportMouseDown = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (event.button !== 0 && event.button !== 1) return
    const target = event.target
    const isEmptyViewport = target === event.currentTarget
    const isCanvasBackground = target === svgRef.current
    if (!isEmptyViewport && !isCanvasBackground) return
    if (editingTextId) commitInlineTextEdit()
    panStateRef.current = {
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPan: pan,
      moved: false
    }
    setIsPanning(true)
    setPointerActive(true)
    event.preventDefault()
  }

  const handleElementMouseDown = (element: DesignElement, event: React.MouseEvent): void => {
    if (editingTextId && editingTextId !== element.id) commitInlineTextEdit()
    // Ctrl/Cmd+Click 切换选中；普通点击如果未选中则单选
    if (event.ctrlKey || event.metaKey) {
      if (selectedIdSet.has(element.id)) {
        removeFromSelection(element.id)
      } else {
        addToSelection(element.id)
      }
    } else if (!selectedIdSet.has(element.id)) {
      selectElement(element.id)
    }

    // 锁定的元素不可拖拽
    if (element.locked) return

    const currentSelectedIds = useDesignWorkspaceStore.getState().selectedElementIds
    const currentSelectedSet = new Set(currentSelectedIds)
    const svgPos = screenToSvg(event.clientX, event.clientY)
    const elementStarts = new Map<string, { x: number; y: number }>()
    const idsToDrag = currentSelectedSet.has(element.id)
      ? currentSelectedIds
      : [element.id]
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

  // 手柄 mousedown：开始 resize（仅单选时）
  const handleResizeMouseDown = (element: DesignElement, handle: ResizeHandle, event: React.MouseEvent): void => {
    event.stopPropagation()
    if (element.locked) return
    resizeStateRef.current = {
      handle,
      startBounds: { x: element.x, y: element.y, w: element.w, h: element.h },
      startPointerSvg: screenToSvg(event.clientX, event.clientY),
      rotation: element.rotation ?? 0,
      elementId: element.id
    }
    dragStateRef.current = null
    setPointerActive(true)
  }

  // 旋转手柄 mousedown：开始旋转（仅单选时）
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
    if (showEngineeringGrid) {
      const pos = screenToSvg(event.clientX, event.clientY)
      setPointerSvgPos({
        x: Math.max(0, Math.min(page.width, pos.x)),
        y: Math.max(0, Math.min(page.height, pos.y))
      })
    }
    if (pointerActive) return
    processPointerMove(event.clientX, event.clientY, event.shiftKey)
  }

  const handleMouseUp = (): void => {
    if (pointerActive) return
    finishPointerInteraction()
  }

  const scale = manualScale ?? fitScale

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

  return (
    <div
      ref={viewportRef}
      className={`ds-no-drag relative min-h-0 flex-1 overflow-hidden bg-ds-subtle/30 ${
        isPanning ? 'cursor-grabbing' : 'cursor-grab'
      }`}
      onMouseDown={handleViewportMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onWheel={handleWheel}
      style={{ touchAction: 'none', userSelect: editingTextId ? 'text' : 'none' }}
    >
      <div
        className="absolute left-1/2 top-1/2 shadow-[0_8px_32px_rgba(15,23,42,0.12)]"
        style={{
          lineHeight: 0,
          width: page.width * scale,
          height: page.height * scale,
          transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px))`
        }}
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${page.width} ${page.height}`}
          preserveAspectRatio="xMidYMid meet"
          style={{
            display: 'block',
            width: '100%',
            height: '100%',
            background: formatSvgColor(page.background) ?? '#FFFFFF',
            cursor: isPanning || isDragging ? 'grabbing' : 'grab'
          }}
          onClick={handleBackgroundClick}
        >
          {showFidelity ? (
            <image
              href={fidelityUrl}
              x={0}
              y={0}
              width={page.width}
              height={page.height}
              preserveAspectRatio="xMidYMid meet"
            />
          ) : sortedElements.map((element) => {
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
                />
                {isSelected && !isEditingThis ? (
                  <SelectionOverlay
                    element={element}
                    showHandles={selectedElementIds.length === 1}
                    onResizeMouseDown={handleResizeMouseDown}
                    onRotateMouseDown={handleRotateMouseDown}
                  />
                ) : null}
              </g>
            )
          })}
          {/* 工程比例尺坐标网格叠加层（仅在开启工程比例尺网格模式时渲染） */}
          {showEngineeringGrid && gridMetrics ? (
            <EngineeringGridOverlay
              width={page.width}
              height={page.height}
              majorPx={gridMetrics.majorPx}
              majorMeters={gridMetrics.majorMeters}
            />
          ) : null}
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
              className="resize-none rounded border-2 border-accent bg-white/90 px-1 py-0.5 leading-snug outline-none shadow-md dark:bg-slate-900/90"
            />
          )
        })()}
      </div>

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

      <div className="ds-no-drag absolute bottom-3 right-3 z-10 flex items-center gap-1 rounded-lg border border-ds-border bg-ds-card p-1 text-ds-muted shadow-sm">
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

/**
 * 选中元素的蓝色包围框 + 8 向缩放手柄。
 * showHandles=true（单选）时显示手柄；false（多选）只显示包围框。
 */
function SelectionOverlay({
  element,
  showHandles,
  onResizeMouseDown,
  onRotateMouseDown
}: {
  element: DesignElement
  showHandles: boolean
  onResizeMouseDown: (element: DesignElement, handle: ResizeHandle, event: React.MouseEvent) => void
  onRotateMouseDown: (element: DesignElement, event: React.MouseEvent) => void
}): ReactElement {
  const bounds: ElementBounds = { x: element.x, y: element.y, w: element.w, h: element.h }
  const padding = 1
  const transform = element.rotation !== 0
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
      {showHandles
        ? (
          <>
            {/* 旋转手柄连接线 */}
            <line
              x1={bounds.x + bounds.w / 2}
              y1={bounds.y - padding}
              x2={rotPos.x}
              y2={rotPos.y}
              stroke="#2563EB"
              strokeWidth={1.5}
            />
            {/* 旋转手柄（圆形） */}
            <circle
              cx={rotPos.x}
              cy={rotPos.y}
              r={handleSize / 2 + 1}
              fill="#FFFFFF"
              stroke="#2563EB"
              strokeWidth={1.5}
              style={{ pointerEvents: 'all', cursor: 'grab' }}
              onMouseDown={(event) => onRotateMouseDown(element, event)}
            />
            {/* 8 向缩放手柄 */}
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
                  style={{ pointerEvents: 'all', cursor: cursorForHandle(handle) }}
                  onMouseDown={(event) => onResizeMouseDown(element, handle, event)}
                />
              )
            })}
          </>
        )
        : null}
    </g>
  )
}
