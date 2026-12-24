// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import {
  acceptAllInlineDiffHunksInView,
  acceptInlineDiffHunkInView,
  buildInlineDiffExtension,
  computeInlineDiffHunks,
  inlineDiffStateField,
  navigateInlineDiffHunkInView,
  rejectAllInlineDiffHunksInView,
  rejectInlineDiffHunkInView,
  setInlineDiffHunksEffect
} from './inline-diff-plugin'
import {
  buildCitationPillExtension,
  parseCitationsInText,
  setCitationSourcesEffect,
  setStandardAuditEffect
} from './citation-pill-plugin'
import {
  applyTsvPasteToTable,
  deleteTableColumn,
  deleteTableRow,
  insertTableColumn,
  insertTableRow,
  parseGfmTable,
  serializeGfmTable,
  TableGridEditorWidget
} from './table-grid-editor'
import {
  buildWriteCommentHighlightExtension,
  resolveTrackedCommentAnchors,
  setWriteCommentsEffect,
  writeCommentStateField
} from './comment-highlight-plugin'
import {
  filterWriteSlashCommands,
  resolveWorkspaceEngineeringSlashCommand
} from './slash-commands'
import {
  adjustSectionHeadingLevels,
  computeDocumentMetrics,
  parseMarkdownOutline,
  reorderMarkdownSection,
  WriteOutlineRail
} from '../components/write/WriteOutlineRail'

let container: HTMLDivElement
let root: Root | null = null
let activeView: EditorView | null = null

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
})

afterEach(async () => {
  if (activeView) {
    activeView.destroy()
    activeView = null
  }
  if (root) {
    const r = root
    root = null
    await act(async () => r.unmount())
  }
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('inline-diff-plugin (CM6 word-level Track Changes)', () => {
  it('computes word-level hunks, renders delete/insert decorations and supports per-hunk accept/reject/refine + aggregate actions', () => {
    const original = '沉降控制值为 10mm，监测频率每日 1 次。'
    const proposed = '沉降控制值为 8mm，监测频率每日 2 次。'
    const hunks = computeInlineDiffHunks(original, proposed, {
      rationale: '按一级保护区加严标准',
      sourceRefs: ['spec/gb50911.pdf']
    })

    expect(hunks.length).toBeGreaterThanOrEqual(2)
    expect(hunks.every((h) => h.status === 'pending')).toBe(true)

    const onRefine = vi.fn()
    activeView = new EditorView({
      state: EditorState.create({
        doc: original,
        extensions: [buildInlineDiffExtension({ onRefineHunk: onRefine })]
      }),
      parent: container
    })

    activeView.dispatch({ effects: setInlineDiffHunksEffect.of(hunks) })
    expect(container.querySelectorAll('.cm-inline-diff-del').length).toBeGreaterThanOrEqual(1)
    expect(container.querySelectorAll('.cm-inline-diff-ins').length).toBeGreaterThanOrEqual(1)

    // Click per-hunk refine button
    const refineBtn = container.querySelector<HTMLButtonElement>(`[data-testid="inline-diff-refine-${hunks[0]!.hunkId}"]`)
    expect(refineBtn).not.toBeNull()
    refineBtn!.click()
    expect(onRefine).toHaveBeenCalledOnce()

    // Navigate between hunks
    const nextHunk = navigateInlineDiffHunkInView(activeView, 'next')
    expect(nextHunk).not.toBeNull()

    // Accept first hunk only; document updates and second hunk remains pending with remapped offsets
    expect(acceptInlineDiffHunkInView(activeView, hunks[0]!.hunkId)).toBe(true)
    expect(activeView.state.doc.toString()).toContain('8mm')
    expect(activeView.state.doc.toString()).toContain('1 次')

    // Reject second hunk; text stays unchanged
    expect(rejectInlineDiffHunkInView(activeView, hunks[1]!.hunkId)).toBe(true)
    expect(activeView.state.doc.toString()).toContain('1 次')
    expect(activeView.state.field(inlineDiffStateField).hunks.every((h) => h.status !== 'pending')).toBe(true)

    // Reset and verify acceptAll applies every hunk atomically
    activeView.dispatch({
      changes: { from: 0, to: activeView.state.doc.length, insert: original },
      effects: setInlineDiffHunksEffect.of(computeInlineDiffHunks(original, proposed))
    })
    expect(acceptAllInlineDiffHunksInView(activeView)).toBe(true)
    expect(activeView.state.doc.toString()).toBe(proposed)

    // RejectAll clears state cleanly
    activeView.dispatch({ effects: setInlineDiffHunksEffect.of(computeInlineDiffHunks(proposed, original)) })
    rejectAllInlineDiffHunksInView(activeView)
    expect(activeView.state.field(inlineDiffStateField).hunks).toHaveLength(0)
  })
})

describe('citation-pill-plugin', () => {
  it('parses [path:line], [path#pN], and rail engineering standard codes while ignoring code fences', () => {
    const doc = [
      '依据 [specs/gb50911.pdf#p12] 与 [data/survey.csv:42-48] 测算，满足 GB 50911-2013、TB 10601 与 CJJ/T 8 要求。',
      '```txt',
      '[ignored.csv:1] GB 50911-2013',
      '```'
    ].join('\n')

    const parsed = parseCitationsInText(doc)
    expect(parsed.map((c) => c.kind)).toEqual(['pdf-page', 'file-line', 'standard', 'standard', 'standard'])
    expect(parsed[0]).toMatchObject({ targetPath: 'specs/gb50911.pdf', page: 12 })
    expect(parsed[1]).toMatchObject({ targetPath: 'data/survey.csv', line: 42, endLine: 48 })
    expect(parsed[2]).toMatchObject({ standardCode: 'GB 50911-2013' })
    expect(parsed[3]).toMatchObject({ standardCode: 'TB 10601' })
    expect(parsed[4]).toMatchObject({ standardCode: 'CJJ/T 8' })
  })

  it('renders interactive pills with SHA-256 drift badge and fires click callback', () => {
    const onClick = vi.fn()
    const doc = '参考 [specs/metro.pdf#p5] 与 GB 50911-2013。'
    activeView = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [buildCitationPillExtension({ onCitationClick: onClick })]
      }),
      parent: container
    })

    activeView.dispatch({
      effects: setCitationSourcesEffect.of({
        'specs/metro.pdf': {
          path: 'specs/metro.pdf',
          sha256: 'abc1234567890',
          drifted: true,
          excerpt: '一级保护区沉降控制值不应大于 10mm'
        }
      })
    })

    const pdfPill = container.querySelector<HTMLButtonElement>('.cm-citation-pill-pdf-page')
    expect(pdfPill).not.toBeNull()
    expect(pdfPill!.textContent).toContain('metro.pdf · P5')
    expect(pdfPill!.textContent).toContain('来源已变更')
    expect(pdfPill!.title).toContain('一级保护区沉降控制值')

    pdfPill!.click()
    expect(onClick).toHaveBeenCalledOnce()
    expect(onClick.mock.calls[0]![0]).toMatchObject({ kind: 'pdf-page', targetPath: 'specs/metro.pdf', page: 5 })
    expect(onClick.mock.calls[0]![1]).toMatchObject({ drifted: true })
  })

  it('parses full legacy/regional standard codes without splitting -99 or (2009) and flags superseded codes inline', () => {
    const doc = '依据 JGJ 120-99、GB 50026—2007、GB 50021-2001(2009)、DG/TJ 08-2001-2016、DB33/T 1139-2017、T/CECS 100-2020 与 GB 99999-2099，内存 16 GB 16 忽略。'
    const parsed = parseCitationsInText(doc)
    expect(parsed.map((c) => c.standardCode)).toEqual([
      'JGJ 120-99',
      'GB 50026-2007',
      'GB 50021-2001(2009)',
      'DG/TJ 08-2001-2016',
      'DB33/T 1139-2017',
      'T/CECS 100-2020',
      'GB 99999-2099'
    ])

    activeView = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [buildCitationPillExtension()]
      }),
      parent: container
    })

    // Built-in zero-latency superseded lookup immediately flags JGJ 120-99 & GB 50026-2007 with red wavy warning & replacement chip
    const supersededPills = Array.from(container.querySelectorAll<HTMLButtonElement>('.cm-citation-pill-superseded'))
    expect(supersededPills.length).toBe(2)
    expect(supersededPills[0]!.textContent).toContain('JGJ 120-99')
    expect(supersededPills[0]!.textContent).toContain('→ JGJ 120-2012')
    expect(supersededPills[1]!.textContent).toContain('GB 50026-2007')
    expect(supersededPills[1]!.textContent).toContain('→ GB 50026-2020')

    // Live audit status updates also flag fabricated codes inline
    activeView.dispatch({
      effects: setStandardAuditEffect.of({
        'GB 99999-2099': { status: 'unverified_fabricated', message: '未收录标准' }
      })
    })
    const unverifiedPill = container.querySelector<HTMLButtonElement>('.cm-citation-pill-unverified')
    expect(unverifiedPill).not.toBeNull()
    expect(unverifiedPill!.textContent).toContain('未核验')
    expect(unverifiedPill!.textContent).toContain('GB 99999-2099')
  })
})

describe('table-grid-editor', () => {
  it('parses, mutates rows/cols, pastes TSV/Excel selection, and serializes clean aligned GFM pipe tables', () => {
    const raw = [
      '| 测点 | 沉降(mm) | 状态 |',
      '| --- | ---: | :---: |',
      '| P1 | -1.2 | 正常 |'
    ].join('\n')

    const parsed = parseGfmTable(raw)!
    expect(parsed.headers).toEqual(['测点', '沉降(mm)', '状态'])
    expect(parsed.alignments).toEqual(['none', 'right', 'center'])

    const withRow = insertTableRow(parsed, 0)
    expect(withRow.rows).toHaveLength(2)

    const withCol = insertTableColumn(withRow, 2)
    expect(withCol.headers).toHaveLength(4)

    const pasted = applyTsvPasteToTable(withCol, 1, 0, 'P2\t-2.4\t预警\t加密\t备注\nP3\t-0.5\t正常')
    expect(pasted.headers).toHaveLength(5)
    expect(pasted.rows).toHaveLength(3)
    expect(pasted.rows[1]).toEqual(['P2', '-2.4', '预警', '加密', '备注'])
    expect(pasted.rows[2]!.slice(0, 3)).toEqual(['P3', '-0.5', '正常'])

    const trimmed = deleteTableRow(deleteTableColumn(pasted, 4), 2)
    const serialized = serializeGfmTable(trimmed)
    const reparsed = parseGfmTable(serialized)!
    expect(reparsed.headers).toHaveLength(4)
    expect(reparsed.rows).toHaveLength(2)
    expect(serialized).toContain('---:')
    expect(serialized).toContain(':---:')
  })

  it('commits edits from TableGridEditorWidget back into CodeMirror document', () => {
    const tableMd = '| 点号 | 数值 |\n| --- | --- |\n| S1 | 1.0 |'
    activeView = new EditorView({
      state: EditorState.create({ doc: tableMd }),
      parent: container
    })
    const parsed = parseGfmTable(tableMd)!
    const widget = new TableGridEditorWidget(parsed, 0, tableMd.length)
    const dom = widget.toDOM(activeView)
    container.appendChild(dom)

    dom.querySelector<HTMLButtonElement>('[data-testid="table-grid-add-row"]')!.click()
    const nextDoc = activeView.state.doc.toString()
    expect(parseGfmTable(nextDoc)?.rows).toHaveLength(2)
  })
})

describe('WriteOutlineRail (live outline, atomic section reorder, promote/demote, metrics HUD)', () => {
  const sampleDoc = [
    '---',
    'title: 地铁保护区监测方案',
    '---',
    '',
    '# 1 工程概况',
    '工程背景正文介绍。',
    '',
    '## 1.1 监测范围',
    '监测范围为线路两侧 50m。',
    '',
    '# 2 测点布设',
    '| 点号 | 数量 |',
    '| --- | --- |',
    '| DB | 20 |',
    '',
    '![平面图](img/plan.png)',
    '',
    '# 3 预警标准',
    '严格遵循 GB 50911-2013。',
    ''
  ].join('\n')

  it('parses H1–H4 headings with exact section ranges via @lezer/markdown', () => {
    const outline = parseMarkdownOutline(sampleDoc)
    expect(outline.map((h) => [h.level, h.text])).toEqual([
      [1, '1 工程概况'],
      [2, '1.1 监测范围'],
      [1, '2 测点布设'],
      [1, '3 预警标准']
    ])
    // Section 0 ("1 工程概况") includes its subsection "1.1 监测范围" up to "# 2 测点布设"
    const sec0 = sampleDoc.slice(outline[0]!.from, outline[0]!.sectionEnd)
    expect(sec0).toContain('1.1 监测范围')
    expect(sec0).not.toContain('2 测点布设')
  })

  it('atomically reorders entire section blocks and rejects dropping into own descendant', () => {
    // Move "# 3 预警标准" (index 3) before "# 2 测点布设" (index 2)
    const reordered = reorderMarkdownSection(sampleDoc, 3, 2, 'before')
    const headings = parseMarkdownOutline(reordered)
    expect(headings.map((h) => h.text)).toEqual([
      '1 工程概况',
      '1.1 监测范围',
      '3 预警标准',
      '2 测点布设'
    ])
    expect(reordered).toContain('严格遵循 GB 50911-2013')
    expect(reordered).toContain('![平面图](img/plan.png)')

    // Moving section 0 into its own child section 1 is a safe no-op
    expect(reorderMarkdownSection(sampleDoc, 0, 1, 'before')).toBe(sampleDoc)
  })

  it('batch promotes and demotes heading levels including nested subsections', () => {
    const demoted = adjustSectionHeadingLevels(sampleDoc, 0, 1)
    expect(parseMarkdownOutline(demoted).slice(0, 2).map((h) => [h.level, h.text])).toEqual([
      [2, '1 工程概况'],
      [3, '1.1 监测范围']
    ])

    const promotedBack = adjustSectionHeadingLevels(demoted, 0, -1)
    expect(parseMarkdownOutline(promotedBack).slice(0, 2).map((h) => [h.level, h.text])).toEqual([
      [1, '1 工程概况'],
      [2, '1.1 监测范围']
    ])
  })

  it('computes accurate word/table/figure metrics and renders interactive rail controls', async () => {
    const metrics = computeDocumentMetrics(sampleDoc)
    expect(metrics.tableCount).toBe(1)
    expect(metrics.figureCount).toBe(1)
    expect(metrics.headingCount).toBe(4)
    expect(metrics.wordCount).toBeGreaterThan(20)
    expect(metrics.estimatedReviewMinutes).toBeGreaterThanOrEqual(1)

    const onJumpToLine = vi.fn()
    const onChangeContent = vi.fn()
    root = createRoot(container)
    await act(async () => {
      root!.render(
        createElement(WriteOutlineRail, {
          content: sampleDoc,
          activeLine: 11,
          onJumpToLine,
          onChangeContent
        })
      )
    })

    expect(container.querySelector('[data-testid="write-outline-rail"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="write-outline-metrics-hud"]')?.textContent).toContain('1 表')
    expect(container.querySelector('[data-testid="write-outline-metrics-hud"]')?.textContent).toContain('1 图')

    // Click heading jumps to its line
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('3 预警标准'))!
    await act(async () => btn.click())
    expect(onJumpToLine).toHaveBeenCalledWith(18)

    // Click demote button on first heading triggers onChangeContent
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="outline-demote-0"]')!.click())
    expect(onChangeContent).toHaveBeenCalledOnce()
    expect(onChangeContent.mock.calls[0]![0]).toContain('## 1 工程概况')
  })
})

describe('comment-highlight-plugin', () => {
  it('highlights comment anchors, auto-remaps across edits, and fires click callback', () => {
    const doc = '前导说明。\n\n本段监测精度为 0.5mm，满足规范。\n'
    const offset = doc.indexOf('0.5mm')
    const anchors = resolveTrackedCommentAnchors(doc, [
      {
        id: 'c-1',
        path: '/tmp/doc.md',
        text: '请核实精度指标',
        anchor: { from: offset, to: offset + 5, text: '0.5mm' },
        status: 'open',
        severity: 'major',
        reviewer: '张总工',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      }
    ])
    expect(anchors).toHaveLength(1)

    const onSelect = vi.fn()
    activeView = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [buildWriteCommentHighlightExtension({ onSelectComment: onSelect })]
      }),
      parent: container
    })
    activeView.dispatch({ effects: setWriteCommentsEffect.of(anchors) })

    const mark = container.querySelector<HTMLElement>('.cm-write-comment-highlight')
    expect(mark).not.toBeNull()
    expect(mark!.dataset.commentId).toBe('c-1')
    mark!.click()
    expect(onSelect).toHaveBeenCalledWith('c-1')

    // Insert text before the comment; anchor remaps automatically
    activeView.dispatch({ changes: { from: 0, to: 0, insert: '新增前缀内容。' } })
    const remapped = activeView.state.field(writeCommentStateField).anchors[0]!
    expect(activeView.state.sliceDoc(remapped.from, remapped.to)).toBe('0.5mm')
  })
})

describe('engineering slash commands (/insert-survey-table, /insert-monitoring-chart)', () => {
  it('registers engineering slash commands and generates SHA-256 provenance markers from workspace artifacts', async () => {
    expect(filterWriteSlashCommands('insert-survey-table').some((c) => c.id === 'insert-survey-table')).toBe(true)
    expect(filterWriteSlashCommands('insert-monitoring-chart').some((c) => c.id === 'insert-monitoring-chart')).toBe(true)

    vi.stubGlobal('window', {
      workwise: {
        listWorkspaceDirectory: vi.fn(async () => ({
          ok: true,
          entries: [
            { name: 'leveling.csv', path: '/tmp/ws/leveling.csv', type: 'file', ext: '.csv' },
            { name: 'settlement-trend.svg', path: '/tmp/ws/settlement-trend.svg', type: 'file', ext: '.svg' }
          ]
        })),
        readWorkspaceFile: vi.fn(async ({ path }: { path: string }) => {
          if (path.endsWith('.csv')) {
            return { ok: true, content: '点号,高程(m),沉降(mm)\nDB-01,12.345,-1.20\nDB-02,12.310,-0.85\n' }
          }
          return { ok: true, content: '<svg></svg>' }
        })
      }
    })

    const tableRes = await resolveWorkspaceEngineeringSlashCommand('insert-survey-table', { workspaceRoot: '/tmp/ws' })
    expect(tableRes?.text).toContain('<!-- railwise:provenance kind="survey-table" source="leveling.csv"')
    expect(tableRes?.text).toMatch(/sha256="[a-f0-9]{64}"/)
    expect(tableRes?.text).toContain('| DB-01 | 12.345 | -1.20 |')

    const chartRes = await resolveWorkspaceEngineeringSlashCommand('insert-monitoring-chart', { workspaceRoot: '/tmp/ws' })
    expect(chartRes?.text).toContain('<!-- railwise:provenance kind="monitoring-chart" source="settlement-trend.svg"')
    expect(chartRes?.text).toMatch(/sha256="[a-f0-9]{64}"/)
    expect(chartRes?.text).toContain('![监测变形时程趋势图（来源：settlement-trend.svg）](settlement-trend.svg)')
  })
})
