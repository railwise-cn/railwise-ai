// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateDesignDocumentStructure } from '@shared/design-document'
import { SURVEY_DESIGN_SYMBOLS } from '@shared/survey-design-symbols'
import { useDesignWorkspaceStore } from '../../design/design-workspace-store'
import { resetDesignEngineeringGrid, getDesignEngineeringGrid } from './DesignCanvas'
import { DesignNewDocumentDialog } from './DesignNewDocumentDialog'
import { DesignShapeLibraryPanel } from './DesignShapeLibraryPanel'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  resetDesignEngineeringGrid()
  useDesignWorkspaceStore.getState().createNewDocument({ name: 'Test Canvas' })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  resetDesignEngineeringGrid()
  useDesignWorkspaceStore.getState().closeDocument()
})

describe('DesignShapeLibraryPanel surveying symbol library', () => {
  it('exposes all 20+ surveying & rail-transit symbols under 测绘与轨交符号 tab and inserts crisp vectors on click', async () => {
    await act(async () => {
      root.render(
        createElement(DesignShapeLibraryPanel, {
          presetShapes: ['rightArrow', 'star5'],
          onInsertPreset: vi.fn()
        })
      )
    })

    const surveyTab = container.querySelector('[data-testid="design-shape-tab-survey"]') as HTMLButtonElement
    expect(surveyTab).toBeInstanceOf(HTMLButtonElement)
    expect(surveyTab.textContent).toContain('测绘与轨交符号')

    for (const symbol of SURVEY_DESIGN_SYMBOLS) {
      expect(container.querySelector(`[data-testid="survey-symbol-${symbol.id}"]`)).not.toBeNull()
    }

    const cpiiiBtn = container.querySelector('[data-testid="survey-symbol-cpiii-prism"]') as HTMLButtonElement
    await act(async () => {
      cpiiiBtn.click()
    })

    const elements = useDesignWorkspaceStore.getState().getActivePage()!.elements
    expect(elements).toHaveLength(1)
    expect(elements[0]!.type).toBe('preset')
    expect(elements[0]!.presetName).toBe('survey:cpiii-prism')
    expect(elements[0]!.presetPaths?.length).toBeGreaterThan(0)
  })
})

describe('DesignNewDocumentDialog quick-start surveying templates', () => {
  it('renders 3 engineering templates and creates a validated parametric schematic document with matching scale', async () => {
    const onClose = vi.fn()
    const onCreate = vi.fn()

    await act(async () => {
      root.render(
        createElement(DesignNewDocumentDialog, {
          open: true,
          defaultKind: 'free-canvas',
          onClose,
          onCreate
        })
      )
    })

    const ctrlBtn = container.querySelector('[data-testid="design-template-control-network"]') as HTMLButtonElement
    const monBtn = container.querySelector('[data-testid="design-template-monitoring-layout"]') as HTMLButtonElement
    const secBtn = container.querySelector('[data-testid="design-template-tunnel-cross-section"]') as HTMLButtonElement
    expect(ctrlBtn.textContent).toContain('控制网布设示意图 1:1000')
    expect(monBtn.textContent).toContain('地铁保护区监测布点平面图 1:500')
    expect(secBtn.textContent).toContain('隧道断面测点布设大样图 1:100')

    await act(async () => {
      monBtn.click()
    })
    const submitBtn = container.querySelector('[data-testid="design-create-submit-btn"]') as HTMLButtonElement
    await act(async () => {
      submitBtn.click()
    })

    const doc = useDesignWorkspaceStore.getState().document
    expect(doc).not.toBeNull()
    expect(validateDesignDocumentStructure(doc!)).toBe(true)
    expect(doc!.name).toContain('地铁保护区')
    expect(getDesignEngineeringGrid()).toEqual({ enabled: true, scale: 500 })
    expect(onClose).toHaveBeenCalledOnce()
    expect(onCreate).not.toHaveBeenCalled()
  })
})
