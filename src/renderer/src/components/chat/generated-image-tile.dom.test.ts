// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GeneratedFilesPanel } from './message-timeline-bubbles'
import { cuaDriverStatusStore } from '../../lib/cua-driver-status-store'
import type { ToolBlock } from '../../agent/types'
import type { ManagedCuaDriverStatus } from '@shared/managed-cua-driver'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2mQAAAAASUVORK5CYII='
const SAMPLE_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`

describe('Generated image tile lightbox, download fallback, and CUA status store', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    cuaDriverStatusStore.resetForTests()
    // JSDOM does not implement HTMLDialogElement.prototype.showModal by default.
    if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '')
      }
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open')
      }
    }
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    delete (window as { workwise?: unknown }).workwise
    vi.restoreAllMocks()
  })

  it('opens an interactive lightbox on image click and always passes dataBase64 fallback when downloading', async () => {
    const saveWorkspaceFileAs = vi.fn(async () => ({ ok: true as const, path: '/Users/demo/poster.png' }))
    ;(window as unknown as { workwise: Record<string, unknown> }).workwise = {
      saveWorkspaceFileAs,
      openWorkspaceFile: vi.fn(async () => ({ ok: false, message: 'File not found: illustrations/assets/poster.jpg' })),
      revealWorkspaceFile: vi.fn(async () => ({ ok: true }))
    }

    const block: ToolBlock = {
      id: 'tool_img_1',
      kind: 'tool',
      status: 'success',
      summary: 'generate_image',
      meta: {
        generatedFiles: [
          {
            id: 'att_poster_1',
            name: 'ancient_gate_tower_isometric_poster.jpg',
            mimeType: 'image/png',
            relativePath: 'illustrations/assets/ancient_gate_tower_isometric_poster.jpg',
            previewUrl: SAMPLE_DATA_URL,
            width: 1536,
            height: 2048
          }
        ]
      }
    }

    await act(async () => {
      root.render(
        createElement(GeneratedFilesPanel, {
          blocks: [block],
          workspaceRoot: '/tmp/default_workspace',
          activeThreadId: 'thr_poster'
        })
      )
    })

    // Clicking the image opens the lightbox modal dialog.
    const openBtn = container.querySelector('[data-testid="generated-image-open-btn"]') as HTMLButtonElement | null
    expect(openBtn).not.toBeNull()
    expect(container.querySelector('[data-testid="generated-image-lightbox"]')).toBeNull()

    await act(async () => {
      openBtn!.click()
    })

    const lightbox = container.querySelector('[data-testid="generated-image-lightbox"]') as HTMLDialogElement | null
    expect(lightbox).not.toBeNull()
    expect(lightbox?.getAttribute('closedby')).toBe('any')
    expect(lightbox?.textContent).toContain('1536 × 2048')

    // Clicking Download passes BOTH sourcePath AND dataBase64 fallback so missing disk files never fail.
    const downloadBtn = container.querySelector('[data-testid="generated-image-download-btn"]') as HTMLButtonElement | null
    expect(downloadBtn).not.toBeNull()
    await act(async () => {
      downloadBtn!.click()
    })

    expect(saveWorkspaceFileAs).toHaveBeenCalledWith(expect.objectContaining({
      suggestedName: 'ancient_gate_tower_isometric_poster.jpg',
      sourcePath: 'illustrations/assets/ancient_gate_tower_isometric_poster.jpg',
      workspaceRoot: '/tmp/default_workspace',
      dataBase64: SAMPLE_PNG_BASE64
    }))
  })

  it('ignores stale lower-revision CUA status updates so UI state never flickers back', () => {
    const base = (overrides: Partial<ManagedCuaDriverStatus>): ManagedCuaDriverStatus => ({
      enabled: false,
      userDisabled: true,
      source: 'managed',
      executionMode: 'act',
      deliveryPreference: 'foreground',
      showVisualOverlay: true,
      showLivePreview: true,
      blockedAppIds: [],
      appGrants: [],
      state: 'disabled',
      revision: 1,
      permissions: {
        platform: 'win32',
        accessibility: 'not_applicable',
        screenRecording: 'not_applicable',
        uiAutomationReady: true,
        ready: true
      },
      systemInstallation: { found: false },
      ...overrides
    })

    cuaDriverStatusStore.applyStatus(base({ enabled: false, userDisabled: true, state: 'disabled', revision: 4 }), true)
    // Stale lower-revision status arriving late must be ignored.
    cuaDriverStatusStore.applyStatus(base({ enabled: true, userDisabled: false, state: 'ready', revision: 2 }), true)

    expect(cuaDriverStatusStore.getSnapshot().status?.enabled).toBe(false)
    expect(cuaDriverStatusStore.getSnapshot().status?.revision).toBe(4)
  })
})
