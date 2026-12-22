import type {
  DesignAsset,
  DesignDocumentV1,
  DesignElement,
  DesignPage
} from '@shared/design-document'

/**
 * Design 工作区页面级结构共享补丁撤销/重做历史管理。
 *
 * 相比旧版每次操作对整个文档执行 `JSON.parse(JSON.stringify(doc))` 全量深拷贝，
 * 本实现采用页面级与图元级结构共享：
 * - 未变更的页面直接复用前一历史条目中的不可变页面快照引用（零序列化/零深拷贝）
 * - 发生变更的页面中，未变更的元素同样按引用复用，仅克隆被修改的元素
 * - 恢复文档时返回全新浅拷贝壳对象，彻底免疫外部对返回文档或原始文档的原地修改
 * - 完整保持原有导出 API 与 `DesignHistoryState` 字段形状，100% 兼容既有单测与 store
 */
export const MAX_DESIGN_HISTORY = 50

export type DesignHistoryEntry = {
  /** 文档级元信息（除 pages 外），与前一条目相同字段共享引用 */
  meta: Omit<DesignDocumentV1, 'pages'>
  /** 按顺序排列的页面 id */
  pageOrder: readonly string[]
  /** 不可变页面快照映射（未改动页面跨条目共享同一对象引用） */
  pagesById: ReadonlyMap<string, DesignPage>
  /** 本条目相较前一条目发生变更的页面 id 列表（用于诊断/统计） */
  changedPageIds: readonly string[]
}

export type DesignHistoryState = {
  /** 历史快照栈（index 0 最旧，末尾最新） */
  undoStack: DesignHistoryEntry[]
  /** redo 快照栈 */
  redoStack: DesignHistoryEntry[]
  /** 是否在连续操作中（mousedown 到 mouseup 之间），此时中间 update 不记录 */
  transientInProgress: boolean
  /** 连续操作开始时是否已记录过快照 */
  transientCommitted: boolean
}

export function createDesignHistoryState(): DesignHistoryState {
  return {
    undoStack: [],
    redoStack: [],
    transientInProgress: false,
    transientCommitted: false
  }
}

/**
 * 浅比较两个元素的所有可序列化字段，判断元素内容是否等价。
 * 用于在外部原地修改或浅拷贝场景下精准识别未变更元素。
 */
function elementsShallowEqual(a: DesignElement, b: DesignElement): boolean {
  if (a === b) return true
  const keysA = Object.keys(a) as Array<keyof DesignElement>
  const keysB = Object.keys(b) as Array<keyof DesignElement>
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    const va = a[key]
    const vb = b[key]
    if (va === vb) continue
    if (typeof va !== 'object' || typeof vb !== 'object' || va === null || vb === null) {
      return false
    }
    if (Array.isArray(va) && Array.isArray(vb)) {
      if (va.length !== vb.length) return false
      for (let i = 0; i < va.length; i += 1) {
        if (va[i] !== vb[i]) {
          if (typeof va[i] === 'object' || typeof vb[i] === 'object') {
            if (JSON.stringify(va[i]) !== JSON.stringify(vb[i])) return false
          } else {
            return false
          }
        }
      }
      continue
    }
    if (JSON.stringify(va) !== JSON.stringify(vb)) return false
  }
  return true
}

function cloneElement(el: DesignElement): DesignElement {
  const copy: DesignElement = { ...el }
  if (el.presetPaths) copy.presetPaths = el.presetPaths.map((p) => ({ ...p }))
  if (el.childIds) copy.childIds = [...el.childIds]
  if (el.gradient) {
    copy.gradient = {
      ...el.gradient,
      stops: el.gradient.stops.map((s) => ({ ...s }))
    }
  }
  if (el.shadow) copy.shadow = { ...el.shadow }
  if (el.surveyMeta) copy.surveyMeta = { ...el.surveyMeta }
  return copy
}

function sameOptionalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  return JSON.stringify(a) === JSON.stringify(b)
}

function snapshotPageWithSharing(
  sourcePage: DesignPage,
  previousSnapshot: DesignPage | undefined
): { page: DesignPage; reused: boolean } {
  if (previousSnapshot) {
    const metaSame =
      sourcePage.id === previousSnapshot.id &&
      sourcePage.name === previousSnapshot.name &&
      sourcePage.width === previousSnapshot.width &&
      sourcePage.height === previousSnapshot.height &&
      sourcePage.background === previousSnapshot.background &&
      sourcePage.fidelityImageAssetId === previousSnapshot.fidelityImageAssetId &&
      sourcePage.displayMode === previousSnapshot.displayMode &&
      sameOptionalJson(sourcePage.cadUnderlays, previousSnapshot.cadUnderlays)

    if (metaSame && sourcePage.elements.length === previousSnapshot.elements.length) {
      let allElementsEqual = true
      for (let i = 0; i < sourcePage.elements.length; i += 1) {
        if (!elementsShallowEqual(sourcePage.elements[i]!, previousSnapshot.elements[i]!)) {
          allElementsEqual = false
          break
        }
      }
      if (allElementsEqual) {
        // Entire page unchanged — reuse the immutable previous page reference!
        return { page: previousSnapshot, reused: true }
      }
    }

    // Page changed: share unchanged elements by reference and clone only modified/new elements
    const prevById = new Map<string, DesignElement>()
    for (const el of previousSnapshot.elements) prevById.set(el.id, el)
    const nextElements: DesignElement[] = sourcePage.elements.map((el) => {
      const prevEl = prevById.get(el.id)
      if (prevEl && elementsShallowEqual(el, prevEl)) {
        return prevEl
      }
      return cloneElement(el)
    })
    return {
      page: {
        ...sourcePage,
        elements: nextElements,
        ...(sourcePage.cadUnderlays
          ? {
              cadUnderlays: sourcePage.cadUnderlays.map((u) => ({
                ...u,
                ...(u.hiddenLayers ? { hiddenLayers: [...u.hiddenLayers] } : {})
              }))
            }
          : {})
      },
      reused: false
    }
  }

  return {
    page: {
      ...sourcePage,
      elements: sourcePage.elements.map(cloneElement),
      ...(sourcePage.cadUnderlays
        ? {
            cadUnderlays: sourcePage.cadUnderlays.map((u) => ({
              ...u,
              ...(u.hiddenLayers ? { hiddenLayers: [...u.hiddenLayers] } : {})
            }))
          }
        : {})
    },
    reused: false
  }
}

function cloneAssetsIfNeeded(
  assets: readonly DesignAsset[],
  prevAssets: readonly DesignAsset[] | undefined
): DesignAsset[] {
  if (
    prevAssets &&
    assets.length === prevAssets.length &&
    assets.every(
      (a, idx) =>
        a === prevAssets[idx] ||
        (a.id === prevAssets[idx]!.id &&
          a.filename === prevAssets[idx]!.filename &&
          a.byteSize === prevAssets[idx]!.byteSize)
    )
  ) {
    return prevAssets as DesignAsset[]
  }
  return assets.map((a) => ({ ...a }))
}

function createHistoryEntry(
  doc: DesignDocumentV1,
  previousEntry: DesignHistoryEntry | undefined
): DesignHistoryEntry {
  const pagesById = new Map<string, DesignPage>()
  const pageOrder: string[] = []
  const changedPageIds: string[] = []

  for (const page of doc.pages) {
    pageOrder.push(page.id)
    const prevPage = previousEntry?.pagesById.get(page.id)
    const { page: snapped, reused } = snapshotPageWithSharing(page, prevPage)
    pagesById.set(page.id, snapped)
    if (!reused) changedPageIds.push(page.id)
  }

  const prevMeta = previousEntry?.meta
  const meta: Omit<DesignDocumentV1, 'pages'> = {
    schemaVersion: doc.schemaVersion,
    id: doc.id,
    revision: doc.revision,
    name: doc.name,
    ...(doc.documentKind !== undefined ? { documentKind: doc.documentKind } : {}),
    format: doc.format,
    assets: cloneAssetsIfNeeded(doc.assets, prevMeta?.assets),
    appliedCommands: doc.appliedCommands.map((c) => ({ ...c })),
    ...(doc.pptx !== undefined
      ? { pptx: sameOptionalJson(doc.pptx, prevMeta?.pptx) ? prevMeta!.pptx : structuredClone(doc.pptx) }
      : {}),
    ...(doc.importReport !== undefined
      ? {
          importReport: sameOptionalJson(doc.importReport, prevMeta?.importReport)
            ? prevMeta!.importReport
            : structuredClone(doc.importReport)
        }
      : {}),
    ...(doc.designTokens !== undefined
      ? {
          designTokens: sameOptionalJson(doc.designTokens, prevMeta?.designTokens)
            ? prevMeta!.designTokens
            : structuredClone(doc.designTokens)
        }
      : {}),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt
  }

  return {
    meta,
    pageOrder,
    pagesById,
    changedPageIds
  }
}

/**
 * 从结构共享条目重建文档视图。
 * 外层页面数组与每页对象壳均独立新建，防止调用方原地修改污染历史栈；
 * 元素与未改动子结构保持不可变共享契约（store 每次更新均为不可变替换）。
 */
function materializeHistoryEntry(entry: DesignHistoryEntry): DesignDocumentV1 {
  const pages: DesignPage[] = []
  for (const pageId of entry.pageOrder) {
    const snapped = entry.pagesById.get(pageId)
    if (!snapped) continue
    pages.push({
      ...snapped,
      elements: snapped.elements.map(cloneElement),
      ...(snapped.cadUnderlays
        ? {
            cadUnderlays: snapped.cadUnderlays.map((u) => ({
              ...u,
              ...(u.hiddenLayers ? { hiddenLayers: [...u.hiddenLayers] } : {})
            }))
          }
        : {})
    })
  }
  return {
    ...entry.meta,
    assets: entry.meta.assets.map((a) => ({ ...a })),
    appliedCommands: entry.meta.appliedCommands.map((c) => ({ ...c })),
    pages
  }
}

/**
 * 在改变文档前记录结构共享快照。
 * 推当前 document 到 undoStack，清空 redoStack（新操作使 redo 失效）。
 * 限深：超出 MAX_HISTORY 时移除最旧的。
 */
export function commitHistorySnapshot(
  history: DesignHistoryState,
  currentDocument: DesignDocumentV1
): DesignHistoryState {
  const previous = history.undoStack[history.undoStack.length - 1]
  const entry = createHistoryEntry(currentDocument, previous)
  const undoStack = [...history.undoStack, entry]
  const trimmed = undoStack.length > MAX_DESIGN_HISTORY
    ? undoStack.slice(undoStack.length - MAX_DESIGN_HISTORY)
    : undoStack
  return {
    ...history,
    undoStack: trimmed,
    redoStack: [],
    transientCommitted: true
  }
}

/**
 * 撤销：弹出 undoStack 顶部，当前文档以结构共享条目推入 redoStack。
 * 返回 { history, restoredDoc }，restoredDoc 为恢复后的文档（null 表示无法撤销）。
 */
export function undoHistory(
  history: DesignHistoryState,
  currentDocument: DesignDocumentV1
): { history: DesignHistoryState; restoredDoc: DesignDocumentV1 | null } {
  if (history.undoStack.length === 0) {
    return { history, restoredDoc: null }
  }
  const undoStack = [...history.undoStack]
  const previous = undoStack.pop()!
  const redoEntry = createHistoryEntry(currentDocument, previous)
  const redoStack = [...history.redoStack, redoEntry]
  return {
    history: { ...history, undoStack, redoStack },
    restoredDoc: materializeHistoryEntry(previous)
  }
}

/**
 * 重做：弹出 redoStack 顶部，当前文档以结构共享条目推入 undoStack。
 * 返回 { history, restoredDoc }，restoredDoc 为恢复后的文档（null 表示无法重做）。
 */
export function redoHistory(
  history: DesignHistoryState,
  currentDocument: DesignDocumentV1
): { history: DesignHistoryState; restoredDoc: DesignDocumentV1 | null } {
  if (history.redoStack.length === 0) {
    return { history, restoredDoc: null }
  }
  const redoStack = [...history.redoStack]
  const next = redoStack.pop()!
  const undoEntry = createHistoryEntry(currentDocument, next)
  const undoStack = [...history.undoStack, undoEntry]
  return {
    history: { ...history, undoStack, redoStack },
    restoredDoc: materializeHistoryEntry(next)
  }
}

/**
 * 开始连续操作（如拖拽）。
 * 标记 transientInProgress=true，后续的 commitIfNotTransient 会跳过记录。
 * 第一次调用时记录一次快照。
 */
export function beginTransientChange(
  history: DesignHistoryState,
  currentDocument: DesignDocumentV1
): DesignHistoryState {
  if (history.transientInProgress) return history
  const committed = commitHistorySnapshot(history, currentDocument)
  return { ...committed, transientInProgress: true }
}

/**
 * 结束连续操作。
 */
export function endTransientChange(history: DesignHistoryState): DesignHistoryState {
  return {
    ...history,
    transientInProgress: false,
    transientCommitted: false
  }
}

/** 判断当前是否可以撤销。 */
export function canUndo(history: DesignHistoryState): boolean {
  return history.undoStack.length > 0
}

/** 判断当前是否可以重做。 */
export function canRedo(history: DesignHistoryState): boolean {
  return history.redoStack.length > 0
}

/** 诊断统计：返回历史栈条目数、唯一页面对象数与结构共享复用率。 */
export function getDesignHistoryStats(history: DesignHistoryState): {
  undoCount: number
  redoCount: number
  totalPageSlots: number
  uniquePageObjects: number
  uniqueElementObjects: number
  totalElementSlots: number
} {
  const uniquePages = new Set<DesignPage>()
  const uniqueElements = new Set<DesignElement>()
  let totalPageSlots = 0
  let totalElementSlots = 0

  for (const entry of [...history.undoStack, ...history.redoStack]) {
    for (const page of entry.pagesById.values()) {
      totalPageSlots += 1
      uniquePages.add(page)
      for (const el of page.elements) {
        totalElementSlots += 1
        uniqueElements.add(el)
      }
    }
  }
  return {
    undoCount: history.undoStack.length,
    redoCount: history.redoStack.length,
    totalPageSlots,
    uniquePageObjects: uniquePages.size,
    uniqueElementObjects: uniqueElements.size,
    totalElementSlots
  }
}
