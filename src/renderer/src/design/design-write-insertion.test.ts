import { describe, expect, it } from 'vitest'
import {
  formatLinkedDesignFigureMarkdown,
  hasLinkedDesignFigure,
  insertDesignMarkdownIntoWrite,
  syncLinkedDesignFiguresInMarkdown
} from './design-write-insertion'
import type { WriteEditorSelectionState } from '../components/write/WriteMarkdownEditor'

function selection(
  from: number,
  to: number,
  text = ''
): WriteEditorSelectionState {
  return {
    text,
    charCount: Math.max(0, to - from),
    ranges: [{
      from,
      to,
      startLine: 1,
      startColumn: from + 1,
      endLine: 1,
      endColumn: to + 1,
      text,
      charCount: Math.max(0, to - from)
    }]
  }
}

describe('insertDesignMarkdownIntoWrite', () => {
  it('inserts at the saved caret with Markdown block spacing', () => {
    expect(insertDesignMarkdownIntoWrite(
      'Alpha\n\nOmega',
      selection(5, 5),
      '![Design](img/design.png)'
    )).toEqual({
      ok: true,
      content: 'Alpha\n\n![Design](img/design.png)\n\nOmega'
    })
  })

  it('places the image after the paragraph containing a selection', () => {
    expect(insertDesignMarkdownIntoWrite(
      'Alpha paragraph\nNext paragraph',
      selection(0, 5, 'Alpha'),
      '![Design](img/design.png)'
    )).toEqual({
      ok: true,
      content: 'Alpha paragraph\n\n![Design](img/design.png)\n\nNext paragraph'
    })
  })

  it('rejects a stale selection rather than guessing an insertion point', () => {
    expect(insertDesignMarkdownIntoWrite(
      'Changed paragraph',
      selection(0, 5, 'Alpha'),
      '![Design](img/design.png)'
    )).toEqual({ ok: false, reason: 'stale_selection' })
  })

  it('appends when Write has no saved selection or caret', () => {
    expect(insertDesignMarkdownIntoWrite(
      'Alpha',
      { text: '', ranges: [], charCount: 0 },
      '![Design](img/design.png)'
    )).toEqual({
      ok: true,
      content: 'Alpha\n\n![Design](img/design.png)\n'
    })
  })

  it('formats linked SVG figure blocks and syncs all matching references cleanly on re-export', () => {
    const snippet = formatLinkedDesignFigureMarkdown({
      docId: 'doc_ctrl_01',
      page: 'page_1',
      caption: '地铁2号线控制网布设示意图',
      markdownPath: 'img/ctrl-v1.svg'
    })
    expect(snippet).toBe(
      '<!-- railwise-design-ref: docId=doc_ctrl_01 page=page_1 -->\n![图：地铁2号线控制网布设示意图](img/ctrl-v1.svg)\n'
    )

    const scheme = [
      '# 监测方案',
      '',
      snippet.trimEnd(),
      '',
      '其他图件：',
      '<!-- railwise-design-ref: docId=doc_other page=page_1 -->',
      '![图：其他图件](img/other.svg)',
      '',
      '附录再次引用：',
      '<!-- railwise-design-ref: docId=doc_ctrl_01 page=page_2 -->',
      '![图：控制网复测图](img/ctrl-p2.svg)'
    ].join('\n')

    expect(hasLinkedDesignFigure(scheme, 'doc_ctrl_01')).toBe(true)
    expect(hasLinkedDesignFigure(scheme, 'doc_ctrl_01', 'page_1')).toBe(true)
    expect(hasLinkedDesignFigure(scheme, 'doc_ctrl_01', 'page_9')).toBe(false)

    // Syncing by docId alone updates every linked reference for that document
    const syncedAll = syncLinkedDesignFiguresInMarkdown(scheme, 'doc_ctrl_01', 'img/ctrl-v2.svg')
    expect(syncedAll.updatedCount).toBe(2)
    expect(syncedAll.content).toContain('![图：地铁2号线控制网布设示意图](img/ctrl-v2.svg)')
    expect(syncedAll.content).toContain('![图：控制网复测图](img/ctrl-v2.svg)')
    expect(syncedAll.content).toContain('![图：其他图件](img/other.svg)')

    // Syncing scoped by page only updates the matching page anchor
    const syncedPage1 = syncLinkedDesignFiguresInMarkdown(scheme, 'doc_ctrl_01', 'img/ctrl-p1-v3.svg', {
      page: 'page_1'
    })
    expect(syncedPage1.updatedCount).toBe(1)
    expect(syncedPage1.content).toContain('![图：地铁2号线控制网布设示意图](img/ctrl-p1-v3.svg)')
    expect(syncedPage1.content).toContain('![图：控制网复测图](img/ctrl-p2.svg)')
  })
})
