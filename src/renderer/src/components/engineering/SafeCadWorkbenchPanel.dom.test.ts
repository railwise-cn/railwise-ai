// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SafeCadWorkbenchPanel } from './SafeCadWorkbenchPanel'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  container?.remove()
})

describe('Wave B2: SafeCadWorkbenchPanel DOM workflow', () => {
  it('enforces 2-step Plan(previewToken) -> Apply -> UndoGroup rollback with zero native <select> leaks', async () => {
    const mockPlan = {
      planId: 'cadplan_test_1',
      undoGroupId: 'RW_UNDO_20270102_TEST01',
      previewToken: 'rwcad_prev_1234567890abcdef_token',
      planDigestSha256: 'a'.repeat(64),
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      title: '测试基坑监测平面图',
      backend: 'dxf-offline' as const,
      comHostApp: 'AutoCAD' as const,
      targetFileName: 'pit.dxf',
      entityCount: 38,
      layers: ['RW-BM', 'RW-DBC'],
      svgPreview: '<svg viewBox="0 0 760 440"><rect width="760" height="440"/></svg>',
      dxfByteLength: 2048,
      disclaimer: 'AI 辅助制图声明'
    }

    const runtimeRequest = vi.fn(async (path: string, method?: string) => {
      if (path === '/v1/engineering/cad/undo-groups' && method === 'GET') {
        return { undoGroups: [] }
      }
      if (path === '/v1/engineering/cad/plan' && method === 'POST') {
        return { plan: mockPlan }
      }
      if (path === '/v1/engineering/cad/apply' && method === 'POST') {
        return {
          ok: true,
          undoGroup: {
            undoGroupId: mockPlan.undoGroupId,
            planId: mockPlan.planId,
            title: mockPlan.title,
            backend: 'dxf-offline',
            comHostApp: 'AutoCAD',
            entityCount: 38,
            appliedAt: new Date().toISOString(),
            status: 'applied',
            writtenFilePath: '/tmp/pit.dxf'
          },
          dxfContent: '0\nSECTION\n2\nEOF\n',
          writtenFilePath: '/tmp/pit.dxf'
        }
      }
      if (path.includes('/rollback') && method === 'POST') {
        return {
          ok: true,
          restoredFile: true,
          undoGroup: {
            undoGroupId: mockPlan.undoGroupId,
            planId: mockPlan.planId,
            title: mockPlan.title,
            backend: 'dxf-offline',
            comHostApp: 'AutoCAD',
            entityCount: 38,
            appliedAt: new Date().toISOString(),
            rolledBackAt: new Date().toISOString(),
            status: 'rolled_back'
          }
        }
      }
      return {}
    })

    await act(async () => {
      root.render(
        createElement(SafeCadWorkbenchPanel, {
          projectName: '宁波地铁基坑项目',
          workspaceRoot: '/tmp/work',
          isZh: true,
          runtimeReady: true,
          runtimeRequest: runtimeRequest as never
        })
      )
    })

    // Zero native <select> elements
    expect(container.querySelectorAll('select').length).toBe(0)

    // Apply button disabled before previewToken is minted
    const applyBtn = container.querySelector('[data-testid="safe-cad-apply-btn"]') as HTMLButtonElement
    expect(applyBtn).toBeTruthy()
    expect(applyBtn.disabled).toBe(true)

    // Add a standard CX block, then stage plan
    const addCxBtn = container.querySelector('[data-testid="safe-cad-add-node-CX"]') as HTMLButtonElement
    const planBtn = container.querySelector('[data-testid="safe-cad-plan-btn"]') as HTMLButtonElement
    await act(async () => {
      addCxBtn.click()
    })
    await act(async () => {
      planBtn.click()
    })

    const badge = container.querySelector('[data-testid="safe-cad-token-badge"]')
    expect(badge?.textContent).toContain('RW_UNDO_20270102_TEST01')
    expect((container.querySelector('[data-testid="safe-cad-apply-btn"]') as HTMLButtonElement).disabled).toBe(false)

    // Apply with verified previewToken
    await act(async () => {
      ;(container.querySelector('[data-testid="safe-cad-apply-btn"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="safe-cad-undo-list"]')?.textContent).toContain('RW_UNDO_20270102_TEST01')

    // Rollback UndoGroup
    await act(async () => {
      ;(container.querySelector('[data-testid="safe-cad-rollback-RW_UNDO_20270102_TEST01"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="safe-cad-undo-list"]')?.textContent).toContain('已回滚')
  })
})
