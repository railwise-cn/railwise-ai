// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { WorkspaceSecondaryNavigation } from './WorkspaceSecondaryNavigation'

type ActiveRoute = ComponentProps<typeof WorkspaceSecondaryNavigation>['activeRoute']

const labelsByRoute: Partial<Record<ActiveRoute, string>> = {
  write: 'Write',
  plugins: 'Skills &amp; connectors',
  schedule: 'Scheduled tasks',
  flow: 'Workflows',
  design: 'Design'
}

function props(activeRoute: ActiveRoute): ComponentProps<typeof WorkspaceSecondaryNavigation> {
  return {
    activeRoute,
    onWriteOpen: vi.fn(),
    toolCapabilities: {
      flow: { enabled: true, available: true, status: 'available' },
      schedule: { enabled: true, available: true, status: 'available' },
      design: { enabled: true, available: true, status: 'available' }
    },
    onOpenPlugins: vi.fn(),
    onScheduleOpen: vi.fn(),
    onFlowOpen: vi.fn(),
    onDesignOpen: vi.fn()
  }
}

describe('WorkspaceSecondaryNavigation', () => {
  beforeEach(async () => {
    window.localStorage?.clear()
    await i18n.changeLanguage('en')
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  })

  it.each<ActiveRoute>(['chat', 'engineering', 'tasks', 'write', 'plugins', 'schedule', 'flow', 'design'])(
    'keeps primary items and a labeled Tools toggle on the %s route without ghost buttons when collapsed',
    (activeRoute) => {
      const html = renderToStaticMarkup(createElement(WorkspaceSecondaryNavigation, props(activeRoute)))
      const isToolRoute = ['schedule', 'flow', 'design'].includes(activeRoute)

      expect(html).toContain('Write')
      expect(html).toContain('Skills &amp; connectors')
      expect(html).toContain('data-testid="nav-tools-toggle"')
      expect(html).toContain(`aria-expanded="${isToolRoute ? 'true' : 'false'}"`)

      if (isToolRoute) {
        expect(html).toContain('Scheduled tasks')
        expect(html).toContain('Workflows')
        expect(html).toContain('Design')
      } else {
        expect(html).not.toContain('id="workspace-tools-menu"')
        expect(html).not.toContain('data-testid="nav-schedule"')
        expect(html).not.toContain('data-testid="nav-flow"')
        expect(html).not.toContain('data-testid="nav-design"')
      }

      const currentLabel = labelsByRoute[activeRoute]
      expect(html.match(/aria-current="page"/g)?.length ?? 0).toBe(currentLabel ? 1 : 0)
      if (currentLabel) expect(html).toMatch(new RegExp(`aria-current="page"[^>]*>[\\s\\S]*?${currentLabel}`))
    }
  )

  it('expands the Tools group via nav-tools-toggle and routes every persistent sidebar tool through its callback', async () => {
    const callbacks = props('write')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    await act(async () => root.render(createElement(WorkspaceSecondaryNavigation, callbacks)))

    // Collapsed by default: only Write, Plugins, and Tools toggle exist in the DOM (no ghost buttons)
    const collapsedButtons = container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Workspace tools"] button')
    expect(collapsedButtons).toHaveLength(3)
    for (const button of collapsedButtons) {
      expect((button.getAttribute('aria-label') || button.textContent || '').trim()).not.toBe('')
    }

    const toolsToggle = container.querySelector<HTMLButtonElement>('[data-testid="nav-tools-toggle"]')!
    expect(toolsToggle.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('#workspace-tools-menu')).toBeNull()

    // Expand Tools group
    await act(async () => toolsToggle.click())
    expect(toolsToggle.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('#workspace-tools-menu')).not.toBeNull()

    const expandedButtons = container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Workspace tools"] button')
    expect(expandedButtons).toHaveLength(6)
    expect([...expandedButtons].map(button => button.textContent)).not.toContain('Tasks')

    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="nav-write"]')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="nav-plugins"]')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="nav-schedule"]')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="nav-flow"]')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="nav-design"]')!.click())

    expect(callbacks.onWriteOpen).toHaveBeenCalledOnce()
    expect(callbacks.onOpenPlugins).toHaveBeenCalledOnce()
    expect(callbacks.onScheduleOpen).toHaveBeenCalledOnce()
    expect(callbacks.onFlowOpen).toHaveBeenCalledOnce()
    expect(callbacks.onDesignOpen).toHaveBeenCalledOnce()

    // Collapsing again unmounts child tool buttons cleanly
    await act(async () => toolsToggle.click())
    expect(toolsToggle.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('#workspace-tools-menu')).toBeNull()

    await act(async () => root.unmount())
    container.remove()
  })

  it('keeps Plugins visible as a sibling before the collapsible Tools group in DOM order', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceSecondaryNavigation, props('plugins')))
    expect(html).toContain('aria-current="page"')
    expect(html.indexOf('Skills &amp; connectors')).toBeLessThan(html.indexOf('data-testid="nav-tools-toggle"'))
  })

  it('hides explicitly unavailable execution entries while keeping configuration discoverable', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceSecondaryNavigation, {
      ...props('chat'), toolCapabilities: { flow: { enabled: true, available: false, status: 'unavailable' } }
    }))
    expect(html).not.toContain('nav-tools-toggle')
    expect(html).not.toContain('workspace-tools-menu')
    expect(html).toContain('Skills &amp; connectors')
    expect(html).toContain('Write')
  })

  it('keeps Tools discoverable while runtime capabilities are not yet loaded (offline/starting)', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceSecondaryNavigation, { ...props('flow'), toolCapabilities: undefined }))
    expect(html).toContain('Workflows')
    expect(html).toContain('Scheduled tasks')
    expect(html).toContain('>Design<')
  })
})
