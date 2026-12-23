import { useEffect, useState, type KeyboardEvent, type ClipboardEvent, type ReactElement } from 'react'
import { EditorSelection } from '@codemirror/state'
import { EditorView, WidgetType } from '@codemirror/view'

export type GfmTableAlignment = 'left' | 'center' | 'right' | 'none'

export interface GfmTableModel {
  headers: string[]
  alignments: GfmTableAlignment[]
  rows: string[][]
}

function splitGfmRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let current = ''
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|'
      i += 1
    } else if (ch === '|') {
      cells.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  cells.push(current.trim())
  return cells
}

function parseAlignmentToken(token: string): GfmTableAlignment | null {
  const cleaned = token.trim()
  if (!/^:?-{3,}:?$/.test(cleaned)) return null
  const left = cleaned.startsWith(':')
  const right = cleaned.endsWith(':')
  if (left && right) return 'center'
  if (right) return 'right'
  if (left) return 'left'
  return 'none'
}

export function parseGfmTable(source: string): GfmTableModel | null {
  const lines = source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length < 2) return null
  const headers = splitGfmRow(lines[0]!)
  const rawAlign = splitGfmRow(lines[1]!)
  if (headers.length === 0 || rawAlign.length !== headers.length) return null
  const alignments: GfmTableAlignment[] = []
  for (const token of rawAlign) {
    const parsed = parseAlignmentToken(token)
    if (!parsed) return null
    alignments.push(parsed)
  }
  const rows = lines.slice(2).map((line) => {
    const cells = splitGfmRow(line)
    while (cells.length < headers.length) cells.push('')
    return cells.slice(0, headers.length)
  })
  return { headers, alignments, rows }
}

function escapeCell(value: string): string {
  return value.replace(/\r?\n+/g, ' ').replaceAll('|', '\\|').trim()
}

function visualWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    width += code > 0x2e7f ? 2 : 1
  }
  return width
}

function padCell(text: string, targetWidth: number, alignment: GfmTableAlignment): string {
  const pad = Math.max(0, targetWidth - visualWidth(text))
  if (alignment === 'right') return `${' '.repeat(pad)}${text}`
  if (alignment === 'center') {
    const left = Math.floor(pad / 2)
    return `${' '.repeat(left)}${text}${' '.repeat(pad - left)}`
  }
  return `${text}${' '.repeat(pad)}`
}

function delimiterForColumn(width: number, alignment: GfmTableAlignment): string {
  const safeWidth = Math.max(3, width)
  if (alignment === 'center') return `:${'-'.repeat(Math.max(3, safeWidth - 2))}:`
  if (alignment === 'right') return `${'-'.repeat(Math.max(3, safeWidth - 1))}:`
  if (alignment === 'left') return `:${'-'.repeat(Math.max(3, safeWidth - 1))}`
  return '-'.repeat(safeWidth)
}

/**
 * Serialize a GfmTableModel back to a clean, column-aligned GFM pipe table.
 */
export function serializeGfmTable(model: GfmTableModel): string {
  const colCount = Math.max(1, model.headers.length)
  const headers = Array.from({ length: colCount }, (_, i) => escapeCell(model.headers[i] ?? ''))
  const alignments: GfmTableAlignment[] = Array.from({ length: colCount }, (_, i) => model.alignments[i] ?? 'none')
  const rows = model.rows.map((row) => Array.from({ length: colCount }, (_, i) => escapeCell(row[i] ?? '')))

  const colWidths = Array.from({ length: colCount }, (_, col) => {
    let max = Math.max(3, visualWidth(headers[col]!))
    for (const row of rows) {
      max = Math.max(max, visualWidth(row[col]!))
    }
    return max
  })

  const formatRow = (cells: string[]): string =>
    `| ${cells.map((cell, i) => padCell(cell, colWidths[i]!, alignments[i]!)).join(' | ')} |`

  const delimiterRow = `| ${colWidths.map((w, i) => delimiterForColumn(w, alignments[i]!)).join(' | ')} |`
  return [formatRow(headers), delimiterRow, ...rows.map(formatRow)].join('\n')
}

export function insertTableRow(model: GfmTableModel, afterRowIndex = model.rows.length - 1): GfmTableModel {
  const emptyRow = Array.from({ length: model.headers.length }, () => '')
  const nextRows = [...model.rows.map((r) => [...r])]
  const insertAt = Math.max(0, Math.min(nextRows.length, afterRowIndex + 1))
  nextRows.splice(insertAt, 0, emptyRow)
  return { headers: [...model.headers], alignments: [...model.alignments], rows: nextRows }
}

export function deleteTableRow(model: GfmTableModel, rowIndex: number): GfmTableModel {
  if (model.rows.length <= 1 || rowIndex < 0 || rowIndex >= model.rows.length) return model
  const nextRows = model.rows.filter((_, idx) => idx !== rowIndex).map((r) => [...r])
  return { headers: [...model.headers], alignments: [...model.alignments], rows: nextRows }
}

export function insertTableColumn(model: GfmTableModel, afterColIndex = model.headers.length - 1): GfmTableModel {
  const insertAt = Math.max(0, Math.min(model.headers.length, afterColIndex + 1))
  const nextHeaders = [...model.headers]
  const nextAlignments = [...model.alignments]
  nextHeaders.splice(insertAt, 0, `列 ${nextHeaders.length + 1}`)
  nextAlignments.splice(insertAt, 0, 'none')
  const nextRows = model.rows.map((row) => {
    const copy = [...row]
    copy.splice(insertAt, 0, '')
    return copy
  })
  return { headers: nextHeaders, alignments: nextAlignments, rows: nextRows }
}

export function deleteTableColumn(model: GfmTableModel, colIndex: number): GfmTableModel {
  if (model.headers.length <= 1 || colIndex < 0 || colIndex >= model.headers.length) return model
  return {
    headers: model.headers.filter((_, idx) => idx !== colIndex),
    alignments: model.alignments.filter((_, idx) => idx !== colIndex),
    rows: model.rows.map((row) => row.filter((_, idx) => idx !== colIndex))
  }
}

/**
 * Paste TSV / Excel clipboard text starting at `(startRow, startCol)` where
 * `startRow === -1` targets the header row and `startRow >= 0` targets body rows.
 * Automatically expands rows and columns as needed.
 */
export function applyTsvPasteToTable(
  model: GfmTableModel,
  startRow: number,
  startCol: number,
  tsvText: string
): GfmTableModel {
  const normalized = tsvText.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  if (!normalized) return model
  const matrix = normalized.split('\n').map((line) => line.split('\t'))
  if (matrix.length === 0) return model

  const headers = [...model.headers]
  const alignments = [...model.alignments]
  const rows = model.rows.map((r) => [...r])

  const maxNeededCols = Math.max(headers.length, ...matrix.map((r) => startCol + r.length))
  while (headers.length < maxNeededCols) {
    headers.push(`列 ${headers.length + 1}`)
    alignments.push('none')
    for (const row of rows) row.push('')
  }

  for (let r = 0; r < matrix.length; r += 1) {
    const targetRow = startRow + r
    const cells = matrix[r]!
    if (targetRow === -1) {
      for (let c = 0; c < cells.length; c += 1) {
        headers[startCol + c] = cells[c]!.trim()
      }
    } else if (targetRow >= 0) {
      while (rows.length <= targetRow) {
        rows.push(Array.from({ length: headers.length }, () => ''))
      }
      for (let c = 0; c < cells.length; c += 1) {
        rows[targetRow]![startCol + c] = cells[c]!.trim()
      }
    }
  }

  return { headers, alignments, rows }
}

/**
 * Interactive CodeMirror 6 table grid widget allowing direct cell editing,
 * Tab/Shift+Tab navigation, row/column add & delete, and Excel/TSV paste,
 * serializing every commit back to clean aligned GFM Markdown.
 */
export class TableGridEditorWidget extends WidgetType {
  constructor(
    readonly table: { headers: string[]; rows: string[][]; alignments?: GfmTableAlignment[] },
    readonly from: number,
    readonly to: number
  ) {
    super()
  }

  override eq(other: TableGridEditorWidget): boolean {
    return (
      other.from === this.from &&
      other.to === this.to &&
      JSON.stringify(other.table) === JSON.stringify(this.table)
    )
  }

  private getModel(): GfmTableModel {
    return {
      headers: [...this.table.headers],
      alignments: this.table.alignments
        ? [...this.table.alignments]
        : this.table.headers.map(() => 'none' as const),
      rows: this.table.rows.map((r) => [...r])
    }
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div')
    wrapper.className = 'cm-write-md-table-grid-wrap'
    wrapper.dataset.tableFrom = String(this.from)
    wrapper.dataset.tableTo = String(this.to)

    const readOnly = view.state.readOnly
    let currentModel = this.getModel()
    let activeRow = 0
    let activeCol = 0

    const commitModel = (next: GfmTableModel, nextFocus?: { row: number; col: number }): void => {
      if (readOnly) return
      currentModel = next
      const serialized = serializeGfmTable(next)
      const docLen = view.state.doc.length
      const safeFrom = Math.max(0, Math.min(docLen, this.from))
      const safeTo = Math.max(safeFrom, Math.min(docLen, this.to))
      if (view.state.doc.sliceString(safeFrom, safeTo) === serialized) return
      view.dispatch({
        changes: { from: safeFrom, to: safeTo, insert: serialized }
      })
      if (nextFocus) {
        window.requestAnimationFrame(() => {
          const el = view.dom.querySelector<HTMLElement>(
            `.cm-write-md-table-grid-wrap[data-table-from="${safeFrom}"] [data-grid-row="${nextFocus.row}"][data-grid-col="${nextFocus.col}"]`
          )
          el?.focus()
        })
      }
    }

    const toolbar = document.createElement('div')
    toolbar.className = 'cm-write-table-toolbar'
    const makeAction = (label: string, testId: string, onClick: () => void): HTMLButtonElement => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'cm-write-table-tool-btn'
      btn.dataset.testid = testId
      btn.textContent = label
      btn.disabled = readOnly
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        e.stopPropagation()
      })
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        onClick()
      })
      return btn
    }

    if (!readOnly) {
      toolbar.append(
        makeAction('+ 行', 'table-grid-add-row', () => commitModel(insertTableRow(currentModel, activeRow))),
        makeAction('− 行', 'table-grid-del-row', () => commitModel(deleteTableRow(currentModel, activeRow))),
        makeAction('+ 列', 'table-grid-add-col', () => commitModel(insertTableColumn(currentModel, activeCol))),
        makeAction('− 列', 'table-grid-del-col', () => commitModel(deleteTableColumn(currentModel, activeCol)))
      )
    }
    const sourceBtn = document.createElement('button')
    sourceBtn.type = 'button'
    sourceBtn.className = 'cm-write-table-tool-btn cm-write-table-tool-source'
    sourceBtn.textContent = '源码'
    sourceBtn.title = '查看或编辑表格 Markdown 源码'
    sourceBtn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      view.focus()
      view.dispatch({
        selection: EditorSelection.cursor(Math.max(0, Math.min(view.state.doc.length, this.from))),
        scrollIntoView: true
      })
    })
    toolbar.appendChild(sourceBtn)
    wrapper.appendChild(toolbar)

    const table = document.createElement('table')
    table.className = 'cm-write-md-table cm-write-md-table-grid'

    const focusCell = (rowIdx: number, colIdx: number): void => {
      const target = table.querySelector<HTMLElement>(
        `[data-grid-row="${rowIdx}"][data-grid-col="${colIdx}"]`
      )
      target?.focus()
    }

    const bindCellEvents = (cell: HTMLElement, rowIdx: number, colIdx: number): void => {
      cell.dataset.gridRow = String(rowIdx)
      cell.dataset.gridCol = String(colIdx)
      if (!readOnly) {
        cell.contentEditable = 'true'
        cell.spellcheck = true
      }
      cell.addEventListener('mousedown', (e) => {
        e.stopPropagation()
        activeRow = Math.max(0, rowIdx)
        activeCol = colIdx
      })
      cell.addEventListener('focus', () => {
        activeRow = Math.max(0, rowIdx)
        activeCol = colIdx
      })
      cell.addEventListener('blur', () => {
        if (readOnly) return
        const value = cell.textContent ?? ''
        const prev = rowIdx === -1 ? currentModel.headers[colIdx] : currentModel.rows[rowIdx]?.[colIdx]
        if (value === prev) return
        const next: GfmTableModel = {
          headers: [...currentModel.headers],
          alignments: [...currentModel.alignments],
          rows: currentModel.rows.map((r) => [...r])
        }
        if (rowIdx === -1) next.headers[colIdx] = value
        else if (next.rows[rowIdx]) next.rows[rowIdx]![colIdx] = value
        commitModel(next)
      })
      cell.addEventListener('keydown', (e) => {
        e.stopPropagation()
        if (e.key === 'Tab') {
          e.preventDefault()
          const cols = currentModel.headers.length
          const totalRows = currentModel.rows.length
          let nextRow = rowIdx
          let nextCol = colIdx + (e.shiftKey ? -1 : 1)
          if (nextCol >= cols) {
            nextCol = 0
            nextRow += 1
          } else if (nextCol < 0) {
            nextCol = cols - 1
            nextRow -= 1
          }
          if (nextRow >= totalRows) {
            // Auto-append a row on Tab past last cell
            const next = insertTableRow(currentModel, totalRows - 1)
            commitModel(next, { row: totalRows, col: 0 })
            return
          }
          if (nextRow < -1) return
          focusCell(nextRow, nextCol)
        } else if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          const nextRow = rowIdx + 1
          if (nextRow < currentModel.rows.length) {
            focusCell(nextRow, colIdx)
          } else {
            const next = insertTableRow(currentModel, currentModel.rows.length - 1)
            commitModel(next, { row: currentModel.rows.length, col: colIdx })
          }
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cell.blur()
          view.focus()
        }
      })
      cell.addEventListener('paste', (e) => {
        if (readOnly) return
        const text = e.clipboardData?.getData('text/plain') ?? ''
        if (!text.includes('\t') && !text.includes('\n')) return
        e.preventDefault()
        e.stopPropagation()
        const next = applyTsvPasteToTable(currentModel, rowIdx, colIdx, text)
        commitModel(next, { row: rowIdx, col: colIdx })
      })
    }

    const thead = document.createElement('thead')
    const headerRow = document.createElement('tr')
    currentModel.headers.forEach((header, colIdx) => {
      const th = document.createElement('th')
      th.textContent = header
      bindCellEvents(th, -1, colIdx)
      headerRow.appendChild(th)
    })
    thead.appendChild(headerRow)
    table.appendChild(thead)

    const tbody = document.createElement('tbody')
    currentModel.rows.forEach((row, rowIdx) => {
      const tr = document.createElement('tr')
      row.forEach((cellText, colIdx) => {
        const td = document.createElement('td')
        td.textContent = cellText
        bindCellEvents(td, rowIdx, colIdx)
        tr.appendChild(td)
      })
      tbody.appendChild(tr)
    })
    table.appendChild(tbody)
    wrapper.appendChild(table)
    return wrapper
  }

  override ignoreEvent(event: Event): boolean {
    const target = event.target
    if (target instanceof HTMLElement && target.closest('.cm-write-md-table-grid-wrap')) {
      return true
    }
    return false
  }
}

export type TableGridEditorProps = {
  markdown: string
  readOnly?: boolean
  onChange: (nextMarkdown: string) => void
}

/**
 * Standalone React TableGridEditor component sharing the exact same GFM table model.
 */
export function TableGridEditor({ markdown, readOnly = false, onChange }: TableGridEditorProps): ReactElement | null {
  const [model, setModel] = useState<GfmTableModel | null>(() => parseGfmTable(markdown))
  const [activeCell, setActiveCell] = useState<{ row: number; col: number }>({ row: 0, col: 0 })

  useEffect(() => {
    setModel(parseGfmTable(markdown))
  }, [markdown])

  if (!model) return null

  const update = (next: GfmTableModel): void => {
    setModel(next)
    onChange(serializeGfmTable(next))
  }

  const handleCellKeyDown = (event: KeyboardEvent<HTMLInputElement>, rowIdx: number, colIdx: number): void => {
    if (event.key !== 'Tab') return
    event.preventDefault()
    const cols = model.headers.length
    let nextRow = rowIdx
    let nextCol = colIdx + (event.shiftKey ? -1 : 1)
    if (nextCol >= cols) {
      nextCol = 0
      nextRow += 1
    } else if (nextCol < 0) {
      nextCol = cols - 1
      nextRow -= 1
    }
    if (nextRow >= model.rows.length) {
      update(insertTableRow(model, model.rows.length - 1))
      setActiveCell({ row: model.rows.length, col: 0 })
      return
    }
    if (nextRow >= -1) setActiveCell({ row: nextRow, col: nextCol })
  }

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>, rowIdx: number, colIdx: number): void => {
    const text = event.clipboardData?.getData('text/plain') ?? ''
    if (!text.includes('\t') && !text.includes('\n')) return
    event.preventDefault()
    update(applyTsvPasteToTable(model, rowIdx, colIdx, text))
  }

  return (
    <div className="rounded-xl border border-ds-border bg-ds-card p-2">
      {!readOnly ? (
        <div className="mb-2 flex flex-wrap gap-1 text-[11px]">
          <button type="button" onClick={() => update(insertTableRow(model, activeCell.row))} className="rounded border border-ds-border px-2 py-0.5 hover:bg-ds-hover">+ 行</button>
          <button type="button" onClick={() => update(deleteTableRow(model, activeCell.row))} className="rounded border border-ds-border px-2 py-0.5 hover:bg-ds-hover">− 行</button>
          <button type="button" onClick={() => update(insertTableColumn(model, activeCell.col))} className="rounded border border-ds-border px-2 py-0.5 hover:bg-ds-hover">+ 列</button>
          <button type="button" onClick={() => update(deleteTableColumn(model, activeCell.col))} className="rounded border border-ds-border px-2 py-0.5 hover:bg-ds-hover">− 列</button>
        </div>
      ) : null}
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr>
            {model.headers.map((header, colIdx) => (
              <th key={colIdx} className="border border-ds-border-muted bg-ds-subtle/60 p-1">
                <input
                  type="text"
                  value={header}
                  disabled={readOnly}
                  onFocus={() => setActiveCell({ row: -1, col: colIdx })}
                  onChange={(e) => {
                    const nextHeaders = [...model.headers]
                    nextHeaders[colIdx] = e.target.value
                    update({ ...model, headers: nextHeaders })
                  }}
                  onKeyDown={(e) => handleCellKeyDown(e, -1, colIdx)}
                  onPaste={(e) => handlePaste(e, -1, colIdx)}
                  className="w-full bg-transparent font-semibold text-ds-ink outline-none"
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {model.rows.map((row, rowIdx) => (
            <tr key={rowIdx}>
              {row.map((cell, colIdx) => (
                <td key={colIdx} className="border border-ds-border-muted p-1">
                  <input
                    type="text"
                    value={cell}
                    disabled={readOnly}
                    onFocus={() => setActiveCell({ row: rowIdx, col: colIdx })}
                    onChange={(e) => {
                      const nextRows = model.rows.map((r) => [...r])
                      nextRows[rowIdx]![colIdx] = e.target.value
                      update({ ...model, rows: nextRows })
                    }}
                    onKeyDown={(e) => handleCellKeyDown(e, rowIdx, colIdx)}
                    onPaste={(e) => handlePaste(e, rowIdx, colIdx)}
                    className="w-full bg-transparent text-ds-ink outline-none"
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
