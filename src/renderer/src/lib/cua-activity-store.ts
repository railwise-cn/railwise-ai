import { useSyncExternalStore } from 'react'
import type { CuaActivitySnapshot } from '@shared/managed-cua-driver'

type Listener = () => void

class CuaActivityStore {
  private readonly byThread = new Map<string, CuaActivitySnapshot>()
  private latestGlobal: CuaActivitySnapshot | null = null
  private readonly listeners = new Set<Listener>()
  private version = 0

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (threadId?: string): CuaActivitySnapshot | null => {
    if (threadId) return this.byThread.get(threadId) ?? null
    return this.latestGlobal
  }

  getVersion = (): number => this.version

  setActivity(snapshot: CuaActivitySnapshot): void {
    if (snapshot.phase === 'idle') {
      this.byThread.delete(snapshot.threadId)
      if (this.latestGlobal?.threadId === snapshot.threadId) {
        this.latestGlobal = null
      }
      this.emit()
      void window.workwise?.applyCuaDriverOverlay?.(null)?.catch?.(() => undefined)
      return
    }
    this.byThread.set(snapshot.threadId, snapshot)
    this.latestGlobal = snapshot
    this.emit()
    void window.workwise?.applyCuaDriverOverlay?.(snapshot)?.catch?.(() => undefined)
  }

  clearThread(threadId: string): void {
    if (!this.byThread.has(threadId) && this.latestGlobal?.threadId !== threadId) return
    this.byThread.delete(threadId)
    if (this.latestGlobal?.threadId === threadId) this.latestGlobal = null
    this.emit()
    void window.workwise?.applyCuaDriverOverlay?.(null)?.catch?.(() => undefined)
  }

  clearAll(): void {
    if (this.byThread.size === 0 && !this.latestGlobal) return
    this.byThread.clear()
    this.latestGlobal = null
    this.emit()
    void window.workwise?.applyCuaDriverOverlay?.(null)?.catch?.(() => undefined)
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
