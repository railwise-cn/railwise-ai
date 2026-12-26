import { useSyncExternalStore } from 'react'
import type { ManagedCuaDriverResult, ManagedCuaDriverStatus } from '@shared/managed-cua-driver'

export type CuaDriverStatusSnapshot = {
  status?: ManagedCuaDriverStatus
  runtimeSynced: boolean
  initialized: boolean
}

type Listener = () => void

class CuaDriverStatusStore {
  private snapshot: CuaDriverStatusSnapshot = {
    status: undefined,
    runtimeSynced: true,
    initialized: false
  }
  private readonly listeners = new Set<Listener>()
  private ipcSubscribed = false
  private inflightRefresh: Promise<ManagedCuaDriverResult | undefined> | null = null

  private ensureIpcSubscription(): void {
    if (this.ipcSubscribed || typeof window === 'undefined') return
    if (typeof window.workwise?.onCuaDriverStatusChanged !== 'function') return
    this.ipcSubscribed = true
    window.workwise.onCuaDriverStatusChanged((event) => {
      if (!event?.status) return
      this.applyStatus(event.status, event.runtimeSynced)
    })
  }

  subscribe = (listener: Listener): (() => void) => {
    this.ensureIpcSubscription()
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): CuaDriverStatusSnapshot => this.snapshot

  applyStatus(status: ManagedCuaDriverStatus, runtimeSynced?: boolean): void {
    const prev = this.snapshot
    // Never let a stale lower revision overwrite a newer user configuration.
    if (
      prev.status &&
      typeof status.revision === 'number' &&
      typeof prev.status.revision === 'number' &&
      status.revision < prev.status.revision
    ) {
      return
    }
    const nextSynced = typeof runtimeSynced === 'boolean' ? runtimeSynced : prev.runtimeSynced
    this.snapshot = {
      status,
      runtimeSynced: nextSynced,
      initialized: true
    }
    this.emit()
  }

  applyResult(result: ManagedCuaDriverResult | undefined): void {
    if (!result?.status) return
    const nextSynced =
      typeof result.runtimeSynced === 'boolean'
        ? result.runtimeSynced
        : result.ok !== false
    this.applyStatus(result.status, nextSynced)
  }

  async refresh(): Promise<ManagedCuaDriverResult | undefined> {
    this.ensureIpcSubscription()
    if (typeof window === 'undefined' || typeof window.workwise?.diagnoseCuaDriver !== 'function') {
      return undefined
    }
    if (this.inflightRefresh) return this.inflightRefresh
    const task = window.workwise
      .diagnoseCuaDriver()
      .then((res) => {
        if (res) this.applyResult(res)
        return res
      })
      .finally(() => {
        if (this.inflightRefresh === task) this.inflightRefresh = null
      })
    this.inflightRefresh = task
    return task
  }

  /** Test helper to isolate state between vitest cases. */
  resetForTests(): void {
    this.snapshot = { status: undefined, runtimeSynced: true, initialized: false }
    this.ipcSubscribed = false
    this.inflightRefresh = null
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}

export const cuaDriverStatusStore = new CuaDriverStatusStore()

export function useCuaDriverStatus(): CuaDriverStatusSnapshot {
  return useSyncExternalStore(
    cuaDriverStatusStore.subscribe,
    cuaDriverStatusStore.getSnapshot,
    cuaDriverStatusStore.getSnapshot
  )
}
