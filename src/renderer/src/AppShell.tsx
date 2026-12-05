import { lazy, Suspense, useEffect } from 'react'
import { useChatStore } from './store/chat-store'
import { supportsDesktopTitleBar, WindowsTitleBar } from './components/WindowsTitleBar'
import { registerWriteGuiUpdateSaveGuard } from './write/write-gui-update-save-guard'
import { registerDesignGuiUpdateSaveGuard } from './design/design-workspace-safety'

const Workbench = lazy(() =>
  import('./components/Workbench').then((module) => ({ default: module.Workbench }))
)
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((module) => ({ default: module.SettingsView }))
)
const InitialSetupDialog = lazy(() =>
  import('./components/InitialSetupDialog').then((module) => ({
    default: module.InitialSetupDialog
  }))
)

function RouteFallback(): React.ReactElement {
  return <div className="h-full bg-ds-main" />
}

export default function AppShell(): React.ReactElement {
  // Settings replaces Workbench, so updater protection belongs above both routes.
  useEffect(() => registerWriteGuiUpdateSaveGuard(), [])
  useEffect(() => registerDesignGuiUpdateSaveGuard(), [])
  const route = useChatStore((s) => s.route)
  const boot = useChatStore((s) => s.boot)
  const initialSetupOpen = useChatStore((s) => s.initialSetupOpen)
  const initialSetupMode = useChatStore((s) => s.initialSetupMode)
  const platform = typeof window !== 'undefined' ? window.workwise?.platform ?? 'unknown' : 'unknown'
  const hasDesktopTitleBar = supportsDesktopTitleBar(platform)

  useEffect(() => {
    let frame = 0
    const timer = window.setTimeout(() => {
      frame = window.requestAnimationFrame(() => {
        void boot()
      })
    }, 0)
    return () => {
      window.clearTimeout(timer)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [boot])

  return (
    <div className={hasDesktopTitleBar ? 'ds-app-frame ds-windows-app-frame flex h-full min-h-0 flex-col' : 'ds-app-frame flex h-full min-h-0 flex-col bg-transparent'}>
      {hasDesktopTitleBar ? <WindowsTitleBar platform={platform} /> : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className={route === 'settings' ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}
          aria-hidden={route === 'settings' || undefined}
        >
          <Suspense fallback={<RouteFallback />}>
            <Workbench />
          </Suspense>
        </div>
        {route === 'settings' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <Suspense fallback={<RouteFallback />}>
              <SettingsView />
            </Suspense>
          </div>
        ) : null}
      </div>
      {initialSetupOpen && initialSetupMode === 'preview' ? (
        <Suspense fallback={null}>
          <InitialSetupDialog />
        </Suspense>
      ) : null}
    </div>
  )
}
