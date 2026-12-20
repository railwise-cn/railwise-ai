import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RuntimeBanner } from './RuntimeBanner'

describe('RuntimeBanner', () => {
  it('renders a details affordance when technical details are available', () => {
    const html = renderToStaticMarkup(createElement(RuntimeBanner, {
      message: 'Runtime request failed.',
      detail: 'Code: provider_unavailable\n\nMessage:\nprovider failed',
      logPath: '/tmp/workwise/logs',
      runtimeReady: true,
      stageInsetClass: 'px-4',
      t: (key: string) => key,
      onOpenLogDir: vi.fn(),
      onOpenSettings: vi.fn(),
      onRetryConnection: vi.fn()
    }))

    expect(html).toContain('Runtime request failed.')
    expect(html).toContain('runtimeErrorDetails')
    expect(html).not.toContain('runtimeErrorLogPath')
    expect(html).not.toContain('/tmp/workwise/logs')
    expect(html).not.toContain('windowsMenuOpenLogDir')
    expect(html).not.toContain('openSettings')
  })

  it('shows openSettings alongside details when showSettingsAction is enabled even while runtime is ready', () => {
    const html = renderToStaticMarkup(createElement(RuntimeBanner, {
      message: 'Your model account has insufficient balance.',
      detail: 'Code: http_402\n\nMessage:\nInsufficient Balance',
      logPath: '/tmp/workwise/logs',
      runtimeReady: true,
      showSettingsAction: true,
      inConversation: true,
      stageInsetClass: 'px-3.5',
      t: (key: string) => key,
      onOpenLogDir: vi.fn(),
      onOpenSettings: vi.fn(),
      onRetryConnection: vi.fn()
    }))

    expect(html).toContain('Your model account has insufficient balance.')
    expect(html).toContain('runtimeErrorDetails')
    expect(html).toContain('openSettings')
    expect(html).not.toContain('retryConnection')
  })
})
