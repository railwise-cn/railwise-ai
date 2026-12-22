import { useState, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Circle,
  Diamond,
  Eye,
  EyeOff,
  Folder,
  Frame,
  GitBranch,
  GripVertical,
  Image,
  Layers,
  Lock,
  Minus,
  Square,
  Trash2,
  Type,
  Unlock
} from 'lucide-react'
import type { DesignElement } from '@shared/design-document'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { getCadUnderlayRuntime } from '../../design/design-cad-underlay'

/**
 * 图层面板：显示当前页的元素列表（zIndex 倒序，上层在前）与锁定式 CAD 底图图层。
 *
 * 功能：
 * - 点击选中 / Ctrl+Cmd 多选
 * - 拖拽图层行重排 zIndex（实时上下插入指示线）+ 上移/下移层级按钮（Cmd+] / Cmd+[）
 * - 切换锁定 / 隐藏
 * - CAD 矢量底图图层显隐、透明度与独立 DXF 图层开关
 */
export function DesignLayersPanel(): ReactElement {
  const { t } = useTranslation('common')
  const {
    elements,
    cadUnderlays,
    selectedElementIds,
    selectElement,
    addToSelection,
    removeFromSelection,
    updateElement,
    reorderElementZOrder,
    bringForward,
    sendBackward,
    updateCadUnderlay,
    removeCadUnderlay
  } = useDesignWorkspaceStore(
    useShallow((s) => {
      const page = s.getActivePage()
      return {
        elements: page?.elements ?? [],
        cadUnderlays: page?.cadUnderlays ?? [],
        selectedElementIds: s.selectedElementIds,
        selectElement: s.selectElement,
        addToSelection: s.addToSelection,
        removeFromSelection: s.removeFromSelection,
        updateElement: s.updateElement,
        reorderElementZOrder: s.reorderElementZOrder,
        bringForward: s.bringForward,
        sendBackward: s.sendBackward,
        updateCadUnderlay: s.updateCadUnderlay,
        removeCadUnderlay: s.removeCadUnderlay
      }
    })
  )

  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null)

  const sortedElements = [...elements].sort((a, b) => b.zIndex - a.zIndex)
  const selectedIdSet = new Set(selectedElementIds)

  // Compute group nesting depth for subtle indentation
  const parentByChild = new Map<string, string>()
  for (const el of elements) {
    if (el.type === 'group') {
      for (const childId of el.childIds ?? []) parentByChild.set(childId, el.id)
    }
  }
  const depthOf = (id: string): number => {
    let depth = 0
    let cur = parentByChild.get(id)
    while (cur && depth < 4) {
      depth += 1
      cur = parentByChild.get(cur)
    }
    return depth
  }

  const handleClick = (element: DesignElement, event: React.MouseEvent): void => {
    if (event.ctrlKey || event.metaKey) {
      if (selectedIdSet.has(element.id)) {
        removeFromSelection(element.id)
      } else {
        addToSelection(element.id)
      }
    } else {
      selectElement(element.id)
    }
  }

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-ds-border-muted px-3 py-2.5">
        <span className="text-[12.5px] font-semibold text-ds-ink">{t('designLayers')}</span>
        {selectedElementIds.length > 0 ? (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid="design-layer-move-up"
              onClick={() => bringForward()}
              className="flex h-6 w-6 items-center justify-center rounded text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
              title={t('designBringForward', { defaultValue: '上移一层 (Cmd+])' })}
              aria-label={t('designBringForward', { defaultValue: '上移一层 (Cmd+])' })}
            >
              <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
            <button
              type="button"
              data-testid="design-layer-move-down"
              onClick={() => sendBackward()}
              className="flex h-6 w-6 items-center justify-center rounded text-ds-faint transition hover:bg-ds-hover hover:text-ds-ink"
              title={t('designSendBackward', { defaultValue: '下移一层 (Cmd+[)' })}
              aria-label={t('designSendBackward', { defaultValue: '下移一层 (Cmd+[)' })}
            >
              <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {sortedElements.length === 0 && cadUnderlays.length === 0 ? (
          <div className="flex h-full items-center justify-center p-4 text-center text-[12px] text-ds-faint">
            {t('designLayersEmpty')}
          </div>
        ) : (
          <>
            {sortedElements.map((element) => {
              const isSelected = selectedIdSet.has(element.id)
              const depth = depthOf(element.id)
              const isDropBefore = dropTarget?.id === element.id && dropTarget.position === 'before'
              const isDropAfter = dropTarget?.id === element.id && dropTarget.position === 'after'
              return (
                <div
                  key={element.id}
                  data-testid={`design-layer-row-${element.id}`}
                  draggable
                  onDragStart={(event) => {
                    setDraggedId(element.id)
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/plain', element.id)
                  }}
                  onDragEnd={() => {
                    setDraggedId(null)
                    setDropTarget(null)
                  }}
                  onDragOver={(event) => {
                    event.preventDefault()
                    if (!draggedId || draggedId === element.id) return
                    const rect = event.currentTarget.getBoundingClientRect()
                    const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
                    setDropTarget({ id: element.id, position })
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    const sourceId = draggedId || event.dataTransfer.getData('text/plain')
                    if (sourceId && sourceId !== element.id) {
                      const position = dropTarget?.id === element.id ? dropTarget.position : 'before'
                      reorderElementZOrder(sourceId, element.id, position)
                    }
                    setDraggedId(null)
                    setDropTarget(null)
                  }}
                  onClick={(event) => handleClick(element, event)}
                  style={{ paddingLeft: `${10 + depth * 12}px` }}
                  className={`relative flex cursor-pointer items-center gap-1.5 pr-3 py-1.5 transition ${
                    isSelected ? 'bg-accent/10' : 'hover:bg-ds-hover/40'
                  } ${element.hidden ? 'opacity-50' : ''} ${draggedId === element.id ? 'opacity-40' : ''}`}
                >
                  {isDropBefore ? (
                    <span className="pointer-events-none absolute inset-x-2 top-0 h-0.5 rounded bg-accent" />
                  ) : null}
                  {isDropAfter ? (
                    <span className="pointer-events-none absolute inset-x-2 bottom-0 h-0.5 rounded bg-accent" />
                  ) : null}
                  <GripVertical className="h-3 w-3 shrink-0 cursor-grab text-ds-faint/60" strokeWidth={1.8} />
                  <span className="flex shrink-0 items-center justify-center text-ds-faint">
                    {layerIcon(element.type)}
                  </span>
                  <span className={`min-w-0 flex-1 truncate text-[12px] ${isSelected ? 'text-accent' : 'text-ds-ink'}`}>
                    {element.name ?? elementLabel(element)}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      updateElement(element.id, { locked: !element.locked })
                    }}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ds-faint transition hover:text-ds-ink"
                    title={element.locked ? t('designUnlock') : t('designLock')}
                  >
                    {element.locked ? <Lock className="h-3 w-3" strokeWidth={2} /> : <Unlock className="h-3 w-3" strokeWidth={1.8} />}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      updateElement(element.id, { hidden: !element.hidden })
                    }}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-ds-faint transition hover:text-ds-ink"
                    title={element.hidden ? t('designShow') : t('designHide')}
                  >
                    {element.hidden ? <EyeOff className="h-3 w-3" strokeWidth={2} /> : <Eye className="h-3 w-3" strokeWidth={1.8} />}
                  </button>
                </div>
              )
            })}

            {cadUnderlays.length > 0 ? (
              <div className="mt-2 border-t border-ds-border-muted pt-2">
                <div className="flex items-center gap-1.5 px-3 py-1 text-[10.5px] font-semibold uppercase tracking-wide text-ds-faint">
                  <Layers className="h-3 w-3" strokeWidth={1.8} />
                  <span>{t('designCadUnderlays', { defaultValue: '锁定 CAD 底图图层' })}</span>
                </div>
                {cadUnderlays.map((underlay) => {
                  const runtime = getCadUnderlayRuntime(underlay)
                  const hiddenSet = new Set(underlay.hiddenLayers ?? [])
                  const dxfLayers = runtime?.scene.layers ?? []
                  return (
                    <div
                      key={underlay.id}
                      data-testid={`design-cad-underlay-item-${underlay.id}`}
                      className="mx-2 my-1 rounded-lg border border-ds-border-muted bg-ds-main p-2"
                    >
                      <div className="flex items-center gap-1.5">
                        <Lock className="h-3 w-3 shrink-0 text-amber-600" strokeWidth={2} />
                        <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-ds-ink" title={underlay.name}>
                          {underlay.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCadUnderlay(underlay.id, { visible: !underlay.visible })}
                          className="flex h-5 w-5 items-center justify-center rounded text-ds-faint hover:text-ds-ink"
                          title={underlay.visible ? t('designHide') : t('designShow')}
                        >
                          {underlay.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeCadUnderlay(underlay.id)}
                          className="flex h-5 w-5 items-center justify-center rounded text-ds-faint hover:text-red-600"
                          title={t('delete', { defaultValue: '移除底图' })}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                      <div className="mt-1.5 flex items-center gap-2 text-[10.5px] text-ds-faint">
                        <span>{t('designOpacity')}</span>
                        <input
                          type="range"
                          min={0.1}
                          max={1}
                          step={0.05}
                          value={underlay.opacity}
                          onChange={(e) => updateCadUnderlay(underlay.id, { opacity: Number(e.target.value) })}
                          className="h-1 flex-1"
                        />
                        <span className="w-8 text-right tabular-nums">{Math.round(underlay.opacity * 100)}%</span>
                      </div>
                      {dxfLayers.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {dxfLayers.slice(0, 16).map((layerName) => {
                            const isHidden = hiddenSet.has(layerName)
                            return (
                              <button
                                key={layerName}
                                type="button"
                                onClick={() => {
                                  const next = new Set(hiddenSet)
                                  if (next.has(layerName)) next.delete(layerName)
                                  else next.add(layerName)
                                  updateCadUnderlay(underlay.id, { hiddenLayers: [...next] })
                                }}
                                className={`max-w-[100px] truncate rounded border px-1.5 py-0.5 text-[10px] transition ${
                                  isHidden
                                    ? 'border-ds-border-muted bg-ds-subtle text-ds-faint line-through'
                                    : 'border-ds-border bg-ds-card text-ds-ink hover:border-accent'
                                }`}
                              >
                                {layerName}
                              </button>
                            )
                          })}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}

function layerIcon(type: DesignElement['type']): ReactElement {
  switch (type) {
    case 'rect': return <Square className="h-3.5 w-3.5" strokeWidth={1.8} />
    case 'ellipse': return <Circle className="h-3.5 w-3.5" strokeWidth={1.8} />
    case 'line': return <Minus className="h-3.5 w-3.5" strokeWidth={1.8} />
    case 'connector': return <GitBranch className="h-3.5 w-3.5" strokeWidth={1.8} />
    case 'text': return <Type className="h-3.5 w-3.5" strokeWidth={1.8} />
    case 'image': return <Image className="h-3.5 w-3.5" strokeWidth={1.8} />
    case 'path': return <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.8} />
    case 'preset': return <Diamond className="h-3.5 w-3.5" strokeWidth={1.8} />
    case 'group': return <Folder className="h-3.5 w-3.5" strokeWidth={1.8} />
    default: return <Frame className="h-3.5 w-3.5" strokeWidth={1.8} />
  }
}

function elementLabel(element: DesignElement): string {
  if (element.type === 'text' && element.text) {
    return element.text.slice(0, 20)
  }
  if (element.type === 'preset' && element.presetName) {
    return element.presetName
  }
  if (element.type === 'connector') {
    return '智能连线'
  }
  return element.type
}
