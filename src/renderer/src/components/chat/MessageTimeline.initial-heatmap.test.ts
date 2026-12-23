import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import i18n from '../../i18n'
import { MessageTimelineEmptyHero } from './message-timeline-empty'

function renderHero(options: {
  route?: 'chat' | 'claw'
  ready?: boolean
  hasWorkspace?: boolean
  runtimeError?: string | null
} = {}): string {
  return renderToStaticMarkup(
    createElement(MessageTimelineEmptyHero, {
      route: options.route ?? 'chat',
      ready: options.ready ?? true,
      hasWorkspace: options.hasWorkspace ?? true,
      runtimeError: options.runtimeError ?? null,
      activeClawChannel: null,
      onPickWorkspace: () => undefined,
      onRetry: () => undefined,
      onOpenSettings: () => undefined,
      onSelectSuggestion: () => undefined
    })
  )
}

describe('MessageTimeline initial heatmap empty hero routing', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('shows the Chat Launchpad with collapsible usage stats for eligible initial chat states', () => {
    const html = renderHero()

    expect(html).toContain('What would you like to accomplish today?')
    expect(html).toContain('View usage &amp; activity')
    expect(html).not.toContain('Start a new conversation')
  })

  it('keeps offline, missing-workspace, and Claw empty states gated away from the heatmap', () => {
    const offlineHtml = renderHero({ ready: false })
    expect(offlineHtml).toContain('Connecting to the local assistant')
    expect(offlineHtml).toContain('ds-runtime-wake-logo')
    expect(offlineHtml).toContain('ds-work-logo')
    expect(renderHero({ hasWorkspace: false })).toContain('Choose working directory')
    const clawHtml = renderHero({ route: 'claw' })
    expect(clawHtml).toContain('Connect your phone to continue conversations anywhere')
    expect(clawHtml).toContain('ds-claw-empty-work-logo')
    expect(clawHtml).toContain('ds-work-logo')
    expect(clawHtml).not.toContain('RailWise AI Runtime usage')
  })

  it('shows the runtime error in the offline hero when one is available', () => {
    const html = renderHero({
      ready: false,
      runtimeError: i18n.t('common:runtimePortConflict')
    })

    expect(html).toContain('Another program is using the local service connection.')
  })
})
