import { contextBridge, ipcRenderer } from 'electron'

export type CuaHudState = {
  phase: 'observing' | 'acting'
  appName?: string
  statusText: string
  deliveryMode: 'background' | 'foreground'
  reducedMotion: boolean
}

const api = {
  ready: (): Promise<CuaHudState | null> => ipcRenderer.invoke('cua-hud:get-state'),
  stop: (): Promise<void> => ipcRenderer.invoke('cua-hud:stop'),
  restoreApp: (): Promise<void> => ipcRenderer.invoke('cua-hud:restore'),
  dismiss: (): Promise<void> => ipcRenderer.invoke('cua-hud:dismiss'),
  onState: (listener: (state: CuaHudState) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: CuaHudState): void => {
      listener(state)
    }
    ipcRenderer.on('cua-hud:state', handler)
    return () => ipcRenderer.removeListener('cua-hud:state', handler)
  }
}

contextBridge.exposeInMainWorld('cuaHud', api)
