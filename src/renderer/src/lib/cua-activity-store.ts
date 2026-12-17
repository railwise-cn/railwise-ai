import { useSyncExternalStore } from 'react'
import type { CuaActivitySnapshot } from '@shared/managed-cua-driver'

export type CuaStepTrailEntry = {
  id: string
  summary: string
  phase: 'observing' | 'acting'
  at: string
}

export type CuaThreadSessionState = {
  current: CuaActivitySnapshot | null
  completed: boolean
  steps: CuaStepTrailEntry[]
  lastPreviewImagePath?: string
  lastWindowBounds?: CuaActivitySnapshot['windowBounds']
  lastImageSize?: CuaActivitySnapshot['imageSize']
}

type Listener = () => void

const MAX_TRAIL_STEPS = 6

function syncDesktopOverlay(snapshot: CuaActivitySnapshot | null): void {
  if (typeof window === 'undefined') return
  void window.workwise?.applyCuaDriverOverlay?.(snapshot)?.catch?.(() => undefined)
}

class CuaActivityStore {
  private readonly byThread = new Map<string, CuaThreadSessionState>()
  private latestGlobalThreadId: string | null = null
  private readonly listeners = new Set<Listener>()
  private version = 0

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSession = (threadId?: string): CuaThreadSessionState | null => {
    const id = threadId ?? this.latestGlobalThreadId ?? undefined
    if (!id) return null
    return this.byThread.get(id) ?? null
  }

  getSnapshot = (threadId?: string): CuaActivitySnapshot | null => {
    const session = this.getSession(threadId)
    if (!session || session.completed) return null
    return session.current
  }

  getVersion = (): number => this.version

  setActivity(snapshot: CuaActivitySnapshot): void {
    if (snapshot.phase === 'idle') {
      this.clearThread(snapshot.threadId, snapshot.turnId)
      return
    }
    const prev = this.byThread.get(snapshot.threadId)
    const resetTrail = Boolean(
      !prev ||
      prev.completed ||
      (prev.current?.turnId && snapshot.turnId && prev.current.turnId !== snapshot.turnId) ||
      snapshot.phase === 'setup_needed'
    )
    const steps: CuaStepTrailEntry[] = resetTrail ? [] : [...(prev?.steps ?? [])]
    if ((snapshot.phase === 'observing' || snapshot.phase === 'acting') && snapshot.actionSummary) {
      const last = steps[steps.length - 1]
      if (!last || last.summary !== snapshot.actionSummary) {
        steps.push({
          id: `${snapshot.updatedAt}-${steps.length}`,
          summary: snapshot.actionSummary,
          phase: snapshot.phase,
          at: snapshot.updatedAt
        })
        if (steps.length > MAX_TRAIL_STEPS) {
          steps.splice(0, steps.length - MAX_TRAIL_STEPS)
        }
      }
    }
    const sameWindow = !prev?.current?.windowId || !snapshot.windowId || prev.current.windowId === snapshot.windowId
    const lastPreviewImagePath =
      snapshot.previewImagePath ??
      (!resetTrail && sameWindow ? prev?.lastPreviewImagePath : undefined)
    const lastWindowBounds =
      snapshot.windowBounds ??
      (!resetTrail && sameWindow ? prev?.lastWindowBounds : undefined)
    const lastImageSize =
      snapshot.imageSize ??
      (!resetTrail && sameWindow ? prev?.lastImageSize : undefined)

    this.byThread.set(snapshot.threadId, {
      current: snapshot,
      completed: false,
      steps,
      ...(lastPreviewImagePath ? { lastPreviewImagePath } : {}),
      ...(lastWindowBounds ? { lastWindowBounds } : {}),
      ...(lastImageSize ? { lastImageSize } : {})
    })
    this.latestGlobalThreadId = snapshot.threadId
    this.emit()
    syncDesktopOverlay(snapshot)
  }

  /**
   * Called when a turn finishes normally: immediately dismisses any desktop
   * overlay (preventing stale ghost cursors) while keeping a clean, dismissible
   * completed-session card inside the thread so the user can inspect the result.
   */
  completeThread(threadId: string, turnId?: string): void {
    const prev = this.byThread.get(threadId)
    const effectiveTurnId = turnId ?? prev?.current?.turnId
    // Always clear any desktop HUD pill when a turn settles, passing turnId so
    // Main suppresses any delayed/buffered SSE frames from this completed turn.
    syncDesktopOverlay({
      sessionId: prev?.current?.sessionId ?? `cua_${threadId}`,
      threadId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      phase: 'idle',
      updatedAt: new Date().toISOString()
    })
    if (!prev || !prev.current) return
    if (prev.current.phase === 'setup_needed') {
      return
    }
    this.byThread.set(threadId, {
      ...prev,
      completed: true
    })
    this.emit()
  }

  clearThread(threadId: string, turnId?: string): void {
    const prev = this.byThread.get(threadId)
    const effectiveTurnId = turnId ?? prev?.current?.turnId
    const existed = this.byThread.delete(threadId)
    if (this.latestGlobalThreadId === threadId) {
      this.latestGlobalThreadId = null
    }
    syncDesktopOverlay({
      sessionId: prev?.current?.sessionId ?? `cua_${threadId}`,
      threadId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      phase: 'idle',
      updatedAt: new Date().toISOString()
    })
    if (existed) {
      this.emit()
    }
  }

  clearAll(): void {
    const hadEntries = this.byThread.size > 0 || this.latestGlobalThreadId !== null
    this.byThread.clear()
    this.latestGlobalThreadId = null
    if (hadEntries) {
      syncDesktopOverlay(null)
      this.emit()
    }
  }

  private emit(): void {
    this.version += 1
    for (const listener of this.listeners) {
      listener()
    }
  }
}

export const cuaActivityStore = new CuaActivityStore()

export function useCuaActivity(threadId?: string): CuaActivitySnapshot | null {
  useSyncExternalStore(cuaActivityStore.subscribe, cuaActivityStore.getVersion, cuaActivityStore.getVersion)
  return cuaActivityStore.getSnapshot(threadId)
}

export function useCuaSessionState(threadId?: string): CuaThreadSessionState | null {
  useSyncExternalStore(cuaActivityStore.subscribe, cuaActivityStore.getVersion, cuaActivityStore.getVersion)
  return cuaActivityStore.getSession(threadId)
}
