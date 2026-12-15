import { contextBridge, ipcRenderer } from 'electron'

export type CuaDragHelperState = {
  pane: 'accessibility' | 'screen'
  appName: string
  iconDataUrl: string
  accessibilityGranted: boolean
  screenRecordingGranted: boolean
  needsRestart: boolean
  completed: boolean
  busy: boolean
  statusMessage: string
  locale: 'zh' | 'en'
}

const api = {
  ready: (): Promise<CuaDragHelperState> => ipcRenderer.invoke('cua-drag-helper:get-state'),
  startDrag: (): void => {
    ipcRenderer.send('cua-drag-helper:start-drag')
  },
  openSettings: (pane: 'accessibility' | 'screen'): Promise<void> =>
    ipcRenderer.invoke('cua-drag-helper:open-settings', { pane }),
  resetPermission: (pane: 'accessibility' | 'screen'): Promise<void> =>
    ipcRenderer.invoke('cua-drag-helper:reset-permission', { pane }),
  revealInFinder: (): Promise<void> => ipcRenderer.invoke('cua-drag-helper:reveal-in-finder'),
  relaunch: (): Promise<void> => ipcRenderer.invoke('cua-drag-helper:relaunch'),
  close: (): Promise<void> => ipcRenderer.invoke('cua-drag-helper:close'),
  onState: (listener: (state: CuaDragHelperState) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: CuaDragHelperState): void => {
      listener(state)
    }
    ipcRenderer.on('cua-drag-helper:state', handler)
    return () => ipcRenderer.removeListener('cua-drag-helper:state', handler)
  }
}

contextBridge.exposeInMainWorld('cuaDragHelper', api)
