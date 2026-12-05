import { describe, expect, it } from 'vitest'
import { createDesignDocument, createDesignElement } from '@shared/design-document'
import { computePathLocalTransform, elementToSvgString } from '@shared/design-svg-serializer'
import { useDesignWorkspaceStore } from './design-workspace-store'
import { selectActiveCanvasCommandsForLatestRequest } from './design-command-consumer'
import { computeResizedBounds } from './design-resize'
import { computeSnap } from './design-snap'
import { parseNativePptxProposal, type NativePptxSnapshot } from '../components/design/native-pptx-model'
import type { PptxElement } from 'pptx-vanilla-viewer'

describe('v0.6.0 Wave 3 Design UI, Canvas & AI proposal regressions', () => {
  it('setActivePage does not dirty document revision or mark saveState idle', () => {
    const doc = createDesignDocument({ name: 'Multi-page' })
    useDesignWorkspaceStore.getState().loadDocument(doc, { persistedRevision: doc.revision })
    useDesignWorkspaceStore.getState().addPage()
    const afterAdd = useDesignWorkspaceStore.getState()
    const secondPageId = afterAdd.document!.pages[1].id
    const firstPageId = afterAdd.document!.pages[0].id
    useDesignWorkspaceStore.getState().markSaved(afterAdd.document!)

    const revBefore = useDesignWorkspaceStore.getState().document!.revision
    useDesignWorkspaceStore.getState().setActivePage(firstPageId)
    expect(useDesignWorkspaceStore.getState().document!.revision).toBe(revBefore)
    expect(useDesignWorkspaceStore.getState().saveState).toBe('saved')

    useDesignWorkspaceStore.getState().setActivePage(secondPageId)
    expect(useDesignWorkspaceStore.getState().document!.revision).toBe(revBefore)
    expect(useDesignWorkspaceStore.getState().saveState).toBe('saved')
  })

  it('addPresetElement commits in a single undoable step and strips baked default fill for fill inheritance', () => {
    const doc = createDesignDocument({ name: 'Preset Test' })
    useDesignWorkspaceStore.getState().loadDocument(doc, { persistedRevision: doc.revision })

    useDesignWorkspaceStore.getState().addPresetElement({
      presetName: 'rightArrow',
      pathData: 'M 0 30 L 140 30 L 140 0 L 200 75 L 140 150 L 140 120 L 0 120 Z',
      presetPaths: [{ d: 'M 0 30 L 140 30 L 140 0 L 200 75 L 140 150 L 140 120 L 0 120 Z', fill: '1E3A5F' }],
      x: 100,
      y: 100,
      w: 200,
      h: 150
    })
    const created = useDesignWorkspaceStore.getState().getActivePage()!.elements[0]
    expect(created).toBeTruthy()
    // Baked default fill stripped so changing element.fill recolors the shape!
    expect(created.presetPaths?.[0].fill).toBeUndefined()
    useDesignWorkspaceStore.getState().updateElement(created.id, { fill: 'FF5500' })
    const updated = useDesignWorkspaceStore.getState().getActivePage()!.elements.find((e) => e.id === created.id)!
    const svg = elementToSvgString(updated)
    expect(svg).toContain('fill="#FF5500"')

    // Undo recolor -> still exists; undo addPresetElement -> single step removes it cleanly
    useDesignWorkspaceStore.getState().undo()
    expect(useDesignWorkspaceStore.getState().getActivePage()!.elements).toHaveLength(1)
    useDesignWorkspaceStore.getState().undo()
    expect(useDesignWorkspaceStore.getState().getActivePage()!.elements).toHaveLength(0)
  })

  it('selectActiveCanvasCommandsForLatestRequest returns ALL valid commands from the latest turn in order', () => {
    const makeCmd = (key: string) => ({
      schema: 'workwise.design.command' as const,
      version: 1 as const,
      idempotencyKey: key,
      workspaceRoot: '/ws',
      documentId: 'doc_1',
      pageId: 'page_1',
      expectedRevision: 1,
      operations: [{ kind: 'add' as const, element: createDesignElement('rect', { x: 0, y: 0, w: 10, h: 10 }) }]
    })
    const selected = selectActiveCanvasCommandsForLatestRequest(
      [makeCmd('k1'), makeCmd('k2')],
      {
        workspaceRoot: '/ws',
        documentId: 'doc_1',
        pageId: 'page_1'
      }
    )
    expect(selected.commands.map((c) => c.idempotencyKey)).toEqual(['k1', 'k2'])
  })

  it('serializes multiline text with <tspan> and transforms dragged/resized path elements', () => {
    const textEl = createDesignElement('text', {
      x: 40,
      y: 60,
      w: 300,
      h: 120,
      text: '第一行\n第二行\n第三行',
      fontSize: 20,
      lineHeight: 1.5,
      letterSpacing: 1.5,
      fill: '112233'
    })
    const textSvg = elementToSvgString(textEl)
    expect(textSvg).toContain('<tspan x="40" dy="0">第一行</tspan>')
    expect(textSvg).toContain('<tspan x="40" dy="30">第二行</tspan>')
    expect(textSvg).toContain('letter-spacing="1.5"')

    const pathEl = createDesignElement('path', {
      x: 200,
      y: 150,
      w: 200,
      h: 100,
      pathData: 'M 0 0 L 100 0 L 100 100 Z',
      fill: '0D9488'
    })
    const pathTransform = computePathLocalTransform(pathEl.pathData, pathEl.x, pathEl.y, pathEl.w, pathEl.h)
    expect(pathTransform).toContain('translate(200 150)')
    expect(pathTransform).toContain('scale(2 1)')
    expect(elementToSvgString(pathEl)).toContain('translate(200 150)')
  })

  it('supports Shift aspect-ratio lock, rotated resize, and deduplicated snap lines', () => {
    const start = { x: 100, y: 100, w: 200, h: 100 }
    const locked = computeResizedBounds('se', start, 100, 10, { preserveAspectRatio: true })
    expect(locked.w).toBe(300)
    expect(locked.h).toBe(150)

    const rotated90 = computeResizedBounds('e', start, 0, 50, { rotation: 90 })
    // At 90deg clockwise, dragging +Y maps to local +X (east), increasing width by 50
    expect(rotated90.w).toBe(250)
    expect(rotated90.h).toBe(100)

    // Snap lines should only keep the best-distance alignment instead of accumulating worse candidates
    const snap = computeSnap(
      { x: 99, y: 50, w: 100, h: 100 },
      [
        { x: 103, y: 50, w: 60, h: 100 }, // delta = 4
        { x: 101, y: 50, w: 70, h: 100 }, // delta = 2
        { x: 100, y: 50, w: 80, h: 100 }  // delta = 1 (best left edge only)
      ],
      1280,
      720
    )
    expect(snap.dx).toBe(1)
    expect(snap.lines.filter((l) => l.orientation === 'vertical')).toHaveLength(1)
    expect(snap.lines.find((l) => l.orientation === 'vertical')?.position).toBe(100)
  })

  it('parses NativePptxProposal from prose-wrapped JSON and supports additions, deletions, and slideOps', () => {
    const el1: PptxElement = { id: 't1', type: 'text', text: 'Old', x: 10, y: 10, width: 200, height: 40 }
    const el2: PptxElement = { id: 't2', type: 'text', text: 'Remove me', x: 10, y: 80, width: 200, height: 40 }
    const snap: NativePptxSnapshot = {
      documentId: 'doc_p',
      slideId: 's1',
      slideIndex: 0,
      revision: 1,
      selectedIds: [],
      preview: '',
      slide: { id: 's1', elements: [el1, el2] }
    }
    const aiReply = [
      'Sure, here is the proposed slide update:',
      JSON.stringify({
        summary: 'Update title, add note, remove old text, insert slide',
        updates: [{ elementId: 't1', patch: { text: 'New Title' } }],
        additions: [{ type: 'text', name: 'Callout', x: 100, y: 200, width: 300, height: 60, text: 'Added callout' }],
        deletions: ['t2'],
        slideOps: [{ kind: 'add', afterIndex: 0 }]
      }),
      'Let me know if you want further edits.'
    ].join('\n')

    const parsed = parseNativePptxProposal(aiReply, snap)
    expect(parsed.updates).toHaveLength(1)
    expect(parsed.additions).toHaveLength(1)
    expect(parsed.additions![0].text).toBe('Added callout')
    expect(parsed.deletions).toEqual(['t2'])
    expect(parsed.slideOps).toEqual([{ kind: 'add', afterIndex: 0 }])
  })
})
