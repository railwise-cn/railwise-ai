import type { PointerEvent as ReactPointerEvent } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WorkspaceFileTarget } from '@shared/workspace-file'
import type { AppRoute } from '../store/chat-store-types'
import {
  readBrowserStorageItem,
  removeBrowserStorageItem,
  writeBrowserStorageItem
} from '../lib/browser-storage'
import type { SessionDeliverableEntry } from '../lib/session-deliverables'
import { canonicalFileTargetKey } from '../lib/workspace-file-key'
import { WORKSPACE_FILE_PREVIEW_EVENT, type WorkspaceFilePreviewDetail } from '../lib/workspace-file-preview'
import type { RightPanelMode } from './chat/WorkbenchTopBar'
import { clampPanelWidth, computeWorkbenchLayout, WORKBENCH_NAV_DRAWER_BELOW, WORKBENCH_NAV_MIN, WORKBENCH_NAV_MAX, WORKBENCH_INSPECTOR_MIN, WORKBENCH_INSPECTOR_MAX } from './workbench-layout-model'

const LEFT_PANEL_WIDTH_KEY = 'workwise.layout.leftSidebarWidth'
const LEFT_PANEL_COLLAPSED_KEY = 'workwise.layout.leftSidebarCollapsed'
const RIGHT_PANEL_WIDTH_KEY = 'workwise.layout.rightInspectorWidth'
const RIGHT_PANEL_MODE_KEY = 'workwise.layout.rightPanelMode'
const DISMISSED_DELIVERABLES_KEY = 'workwise.layout.dismissedFileDeliverables.v1'
const LEFT_PANEL_DEFAULT = 264
const RIGHT_PANEL_DEFAULT = 360
const WRITE_ASSISTANT_MIN = 320
const WRITE_ASSISTANT_MAX = 420
export const CODE_PANEL_PREFERRED = 560
const ENGINEERING_FILE_PANEL_PREFERRED = 480
const ENGINEERING_AUTO_TUCK_NAV_BELOW = 1680
const MAX_FILE_PREVIEW_TABS = 24
const MAX_DISMISSED_THREADS = 80
const MAX_DISMISSED_FILES_PER_THREAD = 80

type DismissedDeliverablesStore = Record<string, Record<string, string>>

const EMPTY_DISMISSED_MAP: Record<string, string> = {}

function threadDismissalKey(threadId: string | null): string {
  return threadId ?? '__no_thread__'
}

function readDismissedDeliverablesStore(): DismissedDeliverablesStore {
  const raw = readBrowserStorageItem(DISMISSED_DELIVERABLES_KEY)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const sanitized: DismissedDeliverablesStore = {}
    for (const [threadKey, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const entries: Record<string, string> = {}
      for (const [fileKey, version] of Object.entries(value as Record<string, unknown>)) {
        if (typeof version === 'string' && fileKey) {
          entries[fileKey] = version
        }
      }
      if (Object.keys(entries).length > 0) {
        sanitized[threadKey] = entries
      }
    }
    return sanitized
  } catch {
    return {}
  }
}

function persistDismissedDeliverablesStore(store: DismissedDeliverablesStore): void {
  const threadKeys = Object.keys(store)
  if (threadKeys.length === 0) {
    removeBrowserStorageItem(DISMISSED_DELIVERABLES_KEY)
    return
  }
  const bounded: DismissedDeliverablesStore = {}
  const keptThreadKeys = threadKeys.slice(-MAX_DISMISSED_THREADS)
  for (const threadKey of keptThreadKeys) {
    const entries = Object.entries(store[threadKey] ?? {}).slice(-MAX_DISMISSED_FILES_PER_THREAD)
    if (entries.length > 0) {
      bounded[threadKey] = Object.fromEntries(entries)
    }
  }
  writeBrowserStorageItem(DISMISSED_DELIVERABLES_KEY, JSON.stringify(bounded))
}

function normalizeFilePreviewTarget(
  target: WorkspaceFileTarget,
  fallbackWorkspaceRoot: string
): WorkspaceFileTarget {
  return {
    ...target,
    workspaceRoot: target.workspaceRoot || fallbackWorkspaceRoot
  }
}

export function filePreviewTabKey(
  target: WorkspaceFileTarget,
  fallbackWorkspaceRoot = ''
): string {
  return canonicalFileTargetKey(target, fallbackWorkspaceRoot)
}
function clampWidth(value: number, min: number, max: number): number {
  return clampPanelWidth(value, min, max)
}

function readStoredWidth(key: string, fallback: number): number {
  const raw = readBrowserStorageItem(key)
  if (!raw) return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return fallback
  return Math.round(parsed)
}

function persistWidth(key: string, width: number): void {
  writeBrowserStorageItem(key, String(Math.round(width)))
}

function readStoredBoolean(key: string, fallback: boolean): boolean {
  const raw = readBrowserStorageItem(key)
  if (raw === '1') return true
  if (raw === '0') return false
  return fallback
}

function persistBoolean(key: string, value: boolean): void {
  writeBrowserStorageItem(key, value ? '1' : '0')
}

function readStoredRightPanelMode(): RightPanelMode {
  const raw = readBrowserStorageItem(RIGHT_PANEL_MODE_KEY)
  return raw === 'changes' || raw === 'browser' ? raw : null
}

function persistRightPanelMode(mode: RightPanelMode): void {
  if (mode === 'changes' || mode === 'browser') {
    writeBrowserStorageItem(RIGHT_PANEL_MODE_KEY, mode)
  } else {
    removeBrowserStorageItem(RIGHT_PANEL_MODE_KEY)
  }
}

export type PendingNarrowDeliverableNotice =
  | { kind: 'file'; key: string; target: WorkspaceFileTarget }
  | { kind: 'browser'; key: string; url: string }

export function useWorkbenchLayout({
  activeThreadId,
  latestAutoOpenDevPreviewKey,
  latestAutoOpenDevPreviewUrl,
  latestDevPreviewUrl,
  latestAutoOpenFileDeliverable,
  sessionDeliverables,
  defaultFilePreviewTarget,
  route,
  workspaceRoot,
  writeAssistantOpen
}: {
  activeThreadId: string | null
  latestAutoOpenDevPreviewKey?: string | null
  latestAutoOpenDevPreviewUrl: string | null
  latestDevPreviewUrl: string | null
  latestAutoOpenFileDeliverable?: { key: string; target: WorkspaceFileTarget } | null
  sessionDeliverables?: SessionDeliverableEntry[]
  defaultFilePreviewTarget?: WorkspaceFileTarget | null
  route: AppRoute
  workspaceRoot: string
  writeAssistantOpen: boolean
}) {
  const [rightPanelMode, setRightPanelMode] = useState<RightPanelMode>(readStoredRightPanelMode)
  const [filePreviewTarget, setFilePreviewTargetState] = useState<WorkspaceFileTarget | null>(null)
  const [filePreviewTabs, setFilePreviewTabs] = useState<WorkspaceFileTarget[]>([])
  const filePreviewTabsRef = useRef<WorkspaceFileTarget[]>([])
  const [dismissedDeliverablesStore, setDismissedDeliverablesStore] = useState<DismissedDeliverablesStore>(
    readDismissedDeliverablesStore
  )
  const dismissedDeliverablesStoreRef = useRef<DismissedDeliverablesStore>(dismissedDeliverablesStore)

  const markDeliverablesDismissed = useCallback(
    (items: Array<{ key: string; versionKey?: string }>): void => {
      if (items.length === 0) return
      const tKey = threadDismissalKey(activeThreadId)
      const currentStore = dismissedDeliverablesStoreRef.current
      const prevThreadMap = currentStore[tKey] ?? {}
      const nextThreadMap = { ...prevThreadMap }
      let changed = false
      for (const item of items) {
        const nextToken = item.versionKey ?? '*'
        if (nextThreadMap[item.key] !== nextToken) {
          nextThreadMap[item.key] = nextToken
          changed = true
        }
      }
      if (!changed) return
      const nextStore: DismissedDeliverablesStore = {
        ...currentStore,
        [tKey]: nextThreadMap
      }
      dismissedDeliverablesStoreRef.current = nextStore
      setDismissedDeliverablesStore(nextStore)
      persistDismissedDeliverablesStore(nextStore)
    },
    [activeThreadId]
  )

  const unmarkDeliverableDismissed = useCallback(
    (fileKey: string): void => {
      const tKey = threadDismissalKey(activeThreadId)
      const currentStore = dismissedDeliverablesStoreRef.current
      const prevThreadMap = currentStore[tKey]
      if (!prevThreadMap || !(fileKey in prevThreadMap)) return
      const nextThreadMap = { ...prevThreadMap }
      delete nextThreadMap[fileKey]
      const nextStore: DismissedDeliverablesStore = { ...currentStore }
      if (Object.keys(nextThreadMap).length > 0) {
        nextStore[tKey] = nextThreadMap
      } else {
        delete nextStore[tKey]
      }
      dismissedDeliverablesStoreRef.current = nextStore
      setDismissedDeliverablesStore(nextStore)
      persistDismissedDeliverablesStore(nextStore)
    },
    [activeThreadId]
  )

  const threadDismissedMap =
    dismissedDeliverablesStore[threadDismissalKey(activeThreadId)] ?? EMPTY_DISMISSED_MAP

  const visibleDeliverableEntries = useMemo(() => {
    if (!sessionDeliverables?.length) return []
    return sessionDeliverables.filter((entry) => {
      const key = filePreviewTabKey(entry.target, workspaceRoot)
      const dismissedToken = threadDismissedMap[key]
      if (!dismissedToken) return true
      return dismissedToken !== '*' && dismissedToken !== entry.versionKey
    })
  }, [sessionDeliverables, threadDismissedMap, workspaceRoot])

  const visibleDeliverables = useMemo(
    () => visibleDeliverableEntries.map((entry) => entry.target),
    [visibleDeliverableEntries]
  )

  const effectiveDefaultFilePreviewTarget = useMemo(() => {
    if (sessionDeliverables) {
      return visibleDeliverables[0] ?? null
    }
    if (!defaultFilePreviewTarget) return null
    const key = filePreviewTabKey(defaultFilePreviewTarget, workspaceRoot)
    const dismissedToken = threadDismissedMap[key]
    if (!dismissedToken) return defaultFilePreviewTarget
    if (dismissedToken === '*') return null
    if (
      latestAutoOpenFileDeliverable &&
      filePreviewTabKey(latestAutoOpenFileDeliverable.target, workspaceRoot) === key &&
      dismissedToken === latestAutoOpenFileDeliverable.key
    ) {
      return null
    }
    return defaultFilePreviewTarget
  }, [
    defaultFilePreviewTarget,
    latestAutoOpenFileDeliverable,
    sessionDeliverables,
    threadDismissedMap,
    visibleDeliverables,
    workspaceRoot
  ])

  const fileSidebarBadgeCount = useMemo(() => {
    const keys = new Set<string>()
    for (const item of visibleDeliverables) {
      keys.add(filePreviewTabKey(item, workspaceRoot))
    }
    for (const tab of filePreviewTabs) {
      keys.add(filePreviewTabKey(tab, workspaceRoot))
    }
    return keys.size
  }, [filePreviewTabs, visibleDeliverables, workspaceRoot])

  const setFilePreviewTarget = useCallback((next: WorkspaceFileTarget | null): void => {
    if (!next) {
      setFilePreviewTargetState(null)
      return
    }
    const normalized = normalizeFilePreviewTarget(next, workspaceRoot)
    const nextKey = filePreviewTabKey(normalized, workspaceRoot)
    unmarkDeliverableDismissed(nextKey)
    setFilePreviewTargetState(normalized)
    const current = filePreviewTabsRef.current
    const existingIndex = current.findIndex(
      (item) => filePreviewTabKey(item, workspaceRoot) === nextKey
    )
    let nextTabs: WorkspaceFileTarget[]
    if (existingIndex >= 0) {
      nextTabs = [...current]
      nextTabs[existingIndex] = normalized
    } else {
      const appended = [...current, normalized]
      nextTabs = appended.length > MAX_FILE_PREVIEW_TABS
        ? appended.slice(appended.length - MAX_FILE_PREVIEW_TABS)
        : appended
    }
    filePreviewTabsRef.current = nextTabs
    setFilePreviewTabs(nextTabs)
  }, [unmarkDeliverableDismissed, workspaceRoot])

  const closeFilePreviewTab = useCallback((targetToClose: WorkspaceFileTarget): void => {
    const closeKey = filePreviewTabKey(targetToClose, workspaceRoot)
    const matchingDeliverable = sessionDeliverables?.find(
      (entry) => filePreviewTabKey(entry.target, workspaceRoot) === closeKey
    )
    const matchesLatestAutoOpen = Boolean(
      latestAutoOpenFileDeliverable &&
      filePreviewTabKey(latestAutoOpenFileDeliverable.target, workspaceRoot) === closeKey
    )
    const versionKey =
      matchingDeliverable?.versionKey ??
      (matchesLatestAutoOpen ? latestAutoOpenFileDeliverable?.key : undefined)
    markDeliverablesDismissed([{ key: closeKey, versionKey }])
    if (matchesLatestAutoOpen && latestAutoOpenFileDeliverable) {
      dismissedFileDeliverables.current.set(activeThreadId, latestAutoOpenFileDeliverable.key)
    }
    setPendingDeliverableNotice((current) =>
      current?.kind === 'file' && filePreviewTabKey(current.target, workspaceRoot) === closeKey
        ? null
        : current
    )
    const current = filePreviewTabsRef.current
    const firstIdx = current.findIndex((item) => filePreviewTabKey(item, workspaceRoot) === closeKey)
    const nextTabs = current.filter((item) => filePreviewTabKey(item, workspaceRoot) !== closeKey)
    filePreviewTabsRef.current = nextTabs
    setFilePreviewTabs(nextTabs)
    setFilePreviewTargetState((active) => {
      if (!active || filePreviewTabKey(active, workspaceRoot) !== closeKey) {
        return active
      }
      if (nextTabs.length === 0) return null
      const fallbackIndex = firstIdx >= 0 ? Math.min(firstIdx, nextTabs.length - 1) : nextTabs.length - 1
      return nextTabs[fallbackIndex] ?? null
    })
  }, [activeThreadId, latestAutoOpenFileDeliverable, markDeliverablesDismissed, sessionDeliverables, workspaceRoot])

  const closeAllFilePreviewTabs = useCallback((): void => {
    const toDismiss: Array<{ key: string; versionKey?: string }> = []
    const seen = new Set<string>()
    for (const entry of visibleDeliverableEntries) {
      const key = filePreviewTabKey(entry.target, workspaceRoot)
      if (seen.has(key)) continue
      seen.add(key)
      toDismiss.push({ key, versionKey: entry.versionKey })
    }
    for (const tab of filePreviewTabsRef.current) {
      const key = filePreviewTabKey(tab, workspaceRoot)
      if (seen.has(key)) continue
      seen.add(key)
      toDismiss.push({ key })
    }
    if (defaultFilePreviewTarget && !sessionDeliverables) {
      const key = filePreviewTabKey(defaultFilePreviewTarget, workspaceRoot)
      if (!seen.has(key)) {
        seen.add(key)
        const matchesLatest = Boolean(
          latestAutoOpenFileDeliverable &&
          filePreviewTabKey(latestAutoOpenFileDeliverable.target, workspaceRoot) === key
        )
        toDismiss.push({ key, versionKey: matchesLatest ? latestAutoOpenFileDeliverable?.key : undefined })
      }
    }
    if (toDismiss.length > 0) {
      markDeliverablesDismissed(toDismiss)
    }
    if (latestAutoOpenFileDeliverable) {
      dismissedFileDeliverables.current.set(activeThreadId, latestAutoOpenFileDeliverable.key)
    }
    setPendingDeliverableNotice((current) => (current?.kind === 'file' ? null : current))
    filePreviewTabsRef.current = []
    setFilePreviewTabs([])
    setFilePreviewTargetState(null)
  }, [
    activeThreadId,
    defaultFilePreviewTarget,
    latestAutoOpenFileDeliverable,
    markDeliverablesDismissed,
    sessionDeliverables,
    visibleDeliverableEntries,
    workspaceRoot
  ])
  const [preferredLeftWidth, setLeftSidebarWidth] = useState(() =>
    readStoredWidth(LEFT_PANEL_WIDTH_KEY, LEFT_PANEL_DEFAULT)
  )
  const [preferredLeftCollapsed, setLeftSidebarCollapsed] = useState(() =>
    readStoredBoolean(LEFT_PANEL_COLLAPSED_KEY, false)
  )
  const [preferredRightWidth, setRightSidebarWidth] = useState(() =>
    readStoredWidth(RIGHT_PANEL_WIDTH_KEY, RIGHT_PANEL_DEFAULT)
  )
  const shellRef = useRef<HTMLDivElement | null>(null)
  const [containerWidth, setContainerWidth] = useState(() => window.innerWidth / (Number.parseFloat(getComputedStyle(document.body).zoom) || 1))
  const [compactNavigationOpen, setCompactNavigationOpen] = useState(false)
  const [pendingDeliverableNotice, setPendingDeliverableNotice] = useState<PendingNarrowDeliverableNotice | null>(null)
  const previewThreadId = useRef<string | null>(activeThreadId)
  const autoOpenedPreviewKeyRef = useRef<string | null>(null)
  const autoOpenedFileKeyRef = useRef<string | null>(null)
  const dismissedPreviews = useRef(new Map<string | null, string>())
  const dismissedFileDeliverables = useRef(new Map<string | null, string>())
  const currentPreviewKey = latestAutoOpenDevPreviewKey ?? latestAutoOpenDevPreviewUrl
  const rightPanelVisible = route === 'write'
    ? writeAssistantOpen || rightPanelMode === 'sdd-ai'
    : ['chat', 'claw', 'tasks', 'engineering'].includes(route) && rightPanelMode !== null
  const engineeringAutoTuckNav = route === 'engineering' && rightPanelVisible && containerWidth < ENGINEERING_AUTO_TUCK_NAV_BELOW
  const compactNavigation = containerWidth < WORKBENCH_NAV_DRAWER_BELOW || engineeringAutoTuckNav
  const leftSidebarCollapsed = compactNavigation ? !compactNavigationOpen : preferredLeftCollapsed
  const layout = computeWorkbenchLayout(containerWidth, preferredLeftWidth, preferredRightWidth,
    { leftVisible: !leftSidebarCollapsed && !engineeringAutoTuckNav, rightVisible: rightPanelVisible })
  const leftSidebarWidth = layout.left
  const rightSidebarWidth = layout.right
  const leftSidebarOverlay = layout.leftOverlay || engineeringAutoTuckNav
  const rightSidebarOverlay = layout.rightOverlay
  const activeOverlay = !leftSidebarCollapsed && leftSidebarOverlay ? 'navigation' : rightPanelVisible && rightSidebarOverlay ? 'inspector' : null
  const closeCompactNavigation = (): void => setCompactNavigationOpen(false)

  useEffect(() => { setCompactNavigationOpen(false) }, [compactNavigation, route, activeThreadId, workspaceRoot])

  useEffect(() => {
    if (!rightPanelVisible) return
    if (route === 'write') {
      setRightSidebarWidth((width) => clampWidth(width, WRITE_ASSISTANT_MIN, WRITE_ASSISTANT_MAX))
      return
    }
    setRightSidebarWidth((width) => Math.max(width, 480))
  }, [rightPanelVisible, route])

  useEffect(() => {
    persistWidth(LEFT_PANEL_WIDTH_KEY, preferredLeftWidth)
  }, [preferredLeftWidth])

  useEffect(() => {
    persistBoolean(LEFT_PANEL_COLLAPSED_KEY, preferredLeftCollapsed)
  }, [preferredLeftCollapsed])

  useEffect(() => {
    persistWidth(RIGHT_PANEL_WIDTH_KEY, preferredRightWidth)
  }, [preferredRightWidth])

  useEffect(() => {
    persistRightPanelMode(rightPanelMode)
  }, [rightPanelMode])

  useEffect(() => {
    const onPreview = (event: Event): void => {
      const detail = (event as CustomEvent<WorkspaceFilePreviewDetail>).detail
      if (!detail?.path) return
      setFilePreviewTarget({
        ...detail,
        workspaceRoot: detail.workspaceRoot || workspaceRoot
      })
      const targetWidth = route === 'engineering' ? ENGINEERING_FILE_PANEL_PREFERRED : CODE_PANEL_PREFERRED
      setRightSidebarWidth((width) => Math.max(width, targetWidth))
      setRightPanelMode('file')
    }

    window.addEventListener(WORKSPACE_FILE_PREVIEW_EVENT, onPreview)
    return () => window.removeEventListener(WORKSPACE_FILE_PREVIEW_EVENT, onPreview)
  }, [route, setFilePreviewTarget, workspaceRoot])

  useEffect(() => {
    if (previewThreadId.current === activeThreadId) return
    previewThreadId.current = activeThreadId
    autoOpenedPreviewKeyRef.current = null
    autoOpenedFileKeyRef.current = latestAutoOpenFileDeliverable?.key ?? null
    if (rightPanelMode === 'browser') setRightPanelMode(null)
    setFilePreviewTargetState(null)
    filePreviewTabsRef.current = []
    setFilePreviewTabs([])
    setPendingDeliverableNotice(null)
    if (rightPanelMode === 'file') setRightPanelMode(null)
  }, [activeThreadId, rightPanelMode, latestAutoOpenFileDeliverable?.key])

  useEffect(() => {
    if (!latestAutoOpenFileDeliverable || (route !== 'chat' && route !== 'engineering')) return
    const { key, target } = latestAutoOpenFileDeliverable
    const targetKey = filePreviewTabKey(target, workspaceRoot)
    const persistedDismissal = dismissedDeliverablesStoreRef.current[threadDismissalKey(activeThreadId)]?.[targetKey]
    if (persistedDismissal === '*' || persistedDismissal === key) return
    if (dismissedFileDeliverables.current.get(activeThreadId) === key) return
    if (autoOpenedFileKeyRef.current === key) return
    autoOpenedFileKeyRef.current = key
    const normalizedTarget = {
      ...target,
      workspaceRoot: target.workspaceRoot || workspaceRoot
    }
    setFilePreviewTarget(normalizedTarget)
    // On narrow windows (< 1280px) where the right panel renders as a blocking
    // modal dialog over <main inert>, surface a non-blocking banner instead of
    // hijacking focus and covering the active conversation.
    if (rightSidebarOverlay) {
      setPendingDeliverableNotice({ kind: 'file', key, target: normalizedTarget })
      return
    }
    const targetWidth = route === 'engineering' ? ENGINEERING_FILE_PANEL_PREFERRED : CODE_PANEL_PREFERRED
    setRightSidebarWidth((width) => Math.max(width, targetWidth))
    setRightPanelMode('file')
  }, [activeThreadId, latestAutoOpenFileDeliverable, rightSidebarOverlay, route, setFilePreviewTarget, workspaceRoot])

  useEffect(() => {
    if (!latestAutoOpenDevPreviewUrl || !currentPreviewKey || route !== 'chat') return
    if (dismissedPreviews.current.get(activeThreadId) === currentPreviewKey) return
    if (autoOpenedPreviewKeyRef.current === currentPreviewKey) return
    autoOpenedPreviewKeyRef.current = currentPreviewKey
    setRightPanelMode('browser')
  }, [activeThreadId, currentPreviewKey, latestAutoOpenDevPreviewUrl, route])

  useEffect(() => {
    if (route !== 'write') return
    if (rightPanelMode !== null && rightPanelMode !== 'sdd-ai') setRightPanelMode(null)
  }, [route, rightPanelMode])

  useLayoutEffect(() => {
    const shell = shellRef.current
    const sync = (): void => {
      const width = shell?.clientWidth
      if (width && width > 0) setContainerWidth(width)
    }
    sync()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync)
    if (shell) observer?.observe(shell)
    window.addEventListener('resize', sync)
    return () => { observer?.disconnect(); window.removeEventListener('resize', sync) }
  }, [])

  const toggleRightPanelMode = (nextMode: Exclude<RightPanelMode, null>): void => {
    if (rightPanelMode === 'browser' && currentPreviewKey) dismissedPreviews.current.set(activeThreadId, currentPreviewKey)
    if (nextMode === 'browser' && rightPanelMode !== 'browser') dismissedPreviews.current.delete(activeThreadId)
    if (rightPanelMode === 'file' && latestAutoOpenFileDeliverable) {
      dismissedFileDeliverables.current.set(activeThreadId, latestAutoOpenFileDeliverable.key)
    }
    if (nextMode === 'file' && rightPanelMode !== 'file') {
      if (!filePreviewTarget) {
        const nextTarget = filePreviewTabsRef.current[0] ?? effectiveDefaultFilePreviewTarget
        if (nextTarget) {
          setFilePreviewTarget({
            ...nextTarget,
            workspaceRoot: nextTarget.workspaceRoot || workspaceRoot
          })
        }
      }
      const targetWidth = route === 'engineering' ? ENGINEERING_FILE_PANEL_PREFERRED : CODE_PANEL_PREFERRED
      setRightSidebarWidth((width) => Math.max(width, targetWidth))
    }
    setRightPanelMode((current) => (current === nextMode ? null : nextMode))
  }

  const toggleLeftSidebar = (): void => {
    if (compactNavigation) setCompactNavigationOpen(current => !current)
    else setLeftSidebarCollapsed(current => !current)
  }

  const openDevPreview = (): void => {
    dismissedPreviews.current.delete(activeThreadId)
    autoOpenedPreviewKeyRef.current = currentPreviewKey ?? latestDevPreviewUrl
    setRightPanelMode('browser')
  }

  const closeDevPreview = (): void => {
    if (currentPreviewKey) dismissedPreviews.current.set(activeThreadId, currentPreviewKey)
    setPendingDeliverableNotice((current) => current?.kind === 'browser' ? null : current)
    setRightPanelMode(null)
  }

  const dismissFileDeliverable = (): void => {
    if (latestAutoOpenFileDeliverable) {
      dismissedFileDeliverables.current.set(activeThreadId, latestAutoOpenFileDeliverable.key)
    }
    setPendingDeliverableNotice((current) => current?.kind === 'file' ? null : current)
  }

  const openPendingDeliverableNotice = (): void => {
    if (!pendingDeliverableNotice) return
    const notice = pendingDeliverableNotice
    setPendingDeliverableNotice(null)
    if (notice.kind === 'file') {
      dismissedFileDeliverables.current.delete(activeThreadId)
      setFilePreviewTarget(notice.target)
      const targetWidth = route === 'engineering' ? ENGINEERING_FILE_PANEL_PREFERRED : CODE_PANEL_PREFERRED
      setRightSidebarWidth((width) => Math.max(width, targetWidth))
      setRightPanelMode('file')
    } else {
      openDevPreview()
    }
  }

  const dismissPendingDeliverableNotice = (): void => {
    if (!pendingDeliverableNotice) return
    if (pendingDeliverableNotice.kind === 'file') {
      dismissedFileDeliverables.current.set(activeThreadId, pendingDeliverableNotice.key)
    } else {
      dismissedPreviews.current.set(activeThreadId, pendingDeliverableNotice.key)
    }
    setPendingDeliverableNotice(null)
  }

  const dragCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => dragCleanup.current?.(), [])
  const beginPanelDrag = (event: ReactPointerEvent<HTMLDivElement>, onDelta: (delta: number) => void): void => {
    event.preventDefault()
    dragCleanup.current?.()
    const startX = event.clientX
    const previousCursor = document.body.style.cursor
    const previousSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    document.body.dataset.workbenchResizing = 'true'
    const onMove = (move: PointerEvent): void => {
      const shell = shellRef.current
      // Pointer coordinates are visual pixels; stored widths are layout pixels.
      const measured = shell && shell.clientWidth > 0 ? shell.getBoundingClientRect().width / shell.clientWidth : 0
      const scale = measured > 0 ? measured : Number.parseFloat(getComputedStyle(document.body).zoom) || 1
      onDelta((move.clientX - startX) / scale)
    }
    const stop = (): void => {
      document.body.style.cursor = previousCursor
      document.body.style.userSelect = previousSelect
      delete document.body.dataset.workbenchResizing
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      if (dragCleanup.current === stop) dragCleanup.current = null
    }
    dragCleanup.current = stop
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
  }

  const beginLeftResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (leftSidebarCollapsed || leftSidebarOverlay || event.button !== 0) return
    const startLeft = leftSidebarWidth, startRight = rightSidebarWidth
    beginPanelDrag(event, delta => {
      const next = computeWorkbenchLayout(shellRef.current?.clientWidth ?? containerWidth, startLeft + delta, startRight,
        { leftVisible: true, rightVisible: rightPanelVisible })
      setLeftSidebarWidth(next.left)
      setRightSidebarWidth(next.right)
    })
  }

  const beginRightResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !rightPanelVisible || rightSidebarOverlay) return
    const startLeft = leftSidebarWidth, startRight = rightSidebarWidth
    beginPanelDrag(event, delta => {
      const next = computeWorkbenchLayout(shellRef.current?.clientWidth ?? containerWidth, startLeft, startRight - delta,
        { leftVisible: !leftSidebarCollapsed, rightVisible: true })
      setLeftSidebarWidth(next.left)
      setRightSidebarWidth(next.right)
    })
  }

  return {
    beginLeftResize,
    beginRightResize,
    closeDevPreview,
    closeCompactNavigation,
    dismissFileDeliverable,
    dismissPendingDeliverableNotice,
    openPendingDeliverableNotice,
    pendingDeliverableNotice,
    activeOverlay,
    leftSidebarOverlay,
    rightSidebarOverlay,
    filePreviewTabs,
    filePreviewTarget,
    visibleDeliverables,
    fileSidebarBadgeCount,
    closeFilePreviewTab,
    closeAllFilePreviewTabs,
    leftSidebarCollapsed,
    leftSidebarWidth,
    openDevPreview,
    resizeLeftBy: (delta: number) => setLeftSidebarWidth(clampWidth(leftSidebarWidth + delta, WORKBENCH_NAV_MIN, WORKBENCH_NAV_MAX)),
    resizeRightBy: (delta: number) => setRightSidebarWidth(clampWidth(rightSidebarWidth + delta, WORKBENCH_INSPECTOR_MIN, WORKBENCH_INSPECTOR_MAX)),
    rightPanelMode,
    rightPanelVisible,
    rightSidebarWidth,
    setFilePreviewTarget,
    setRightPanelMode,
    setRightSidebarWidth,
    shellRef,
    toggleLeftSidebar,
    toggleRightPanelMode
  }
}
