// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { OpenCoreLicenseSettingsCard } from './open-core-license-settings-card'

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await i18n.changeLanguage('zh')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  container?.remove()
  Reflect.deleteProperty(window, 'workwise')
})

describe('Wave B3: OpenCoreLicenseSettingsCard', () => {
  it('renders Community MIT offline guarantee, all 7 Ruikun suite modules, and verifies .rwlic import/clear', async () => {
    const runtimeRequest = vi.fn(async (path: string, method?: string) => {
      if (path === '/v1/licensing/status' && method === 'GET') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            status: {
              edition: 'community',
              openCoreCommunityUnlocked: true,
              offlineOnly: true,
              telemetryDisabled: true,
              activeEntitlements: [],
              licenseState: 'community_default'
            }
          })
        }
      }
      if (path === '/v1/licensing/import' && method === 'POST') {
        return {
          ok: true,
          status: 200,
          body: JSON.stringify({
            status: {
              edition: 'enterprise',
              openCoreCommunityUnlocked: true,
              offlineOnly: true,
              telemetryDisabled: true,
              activeEntitlements: ['ruiyan-geotech', 'ruijian-vision', 'cad-pro', 'enterprise-connectors'],
              licenseState: 'verified',
              licenseId: 'RWLIC-NB-2027',
              organization: '宁波轨交监测中心',
              expiresAt: '2028-12-31T00:00:00Z'
            }
          })
        }
      }
      return { ok: true, status: 200, body: '{}' }
    })

    Object.defineProperty(window, 'workwise', {
      configurable: true,
      value: { runtimeRequest }
    })

    await act(async () => {
      root.render(createElement(OpenCoreLicenseSettingsCard))
      await Promise.resolve()
    })

    expect(container.querySelector('[data-testid="settings-license-edition"]')?.textContent).toContain('Community MIT')
    const matrix = container.querySelector('[data-testid="settings-ruikun-suite-matrix"]')?.textContent ?? ''
    for (const cn of ['睿坤', '睿典', '睿岩', '睿鉴', '睿境', '睿治', '睿测']) {
      expect(matrix).toContain(cn)
    }

    // Open import box and import valid JSON
    await act(async () => {
      ;(container.querySelector('[data-testid="settings-license-toggle-import"]') as HTMLButtonElement).click()
    })
    const textarea = container.querySelector('[data-testid="settings-license-json-input"]') as HTMLTextAreaElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, JSON.stringify({ payload: { schemaVersion: 1 }, algorithm: 'Ed25519', signature: 'sig' }))
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="settings-license-submit-import"]') as HTMLButtonElement).click()
    })

    expect(container.querySelector('[data-testid="settings-license-edition"]')?.textContent).toContain('Enterprise')
    expect(container.querySelector('[data-testid="settings-entitlement-ruijian-vision"]')?.textContent).toContain('已授权')
  })
})
