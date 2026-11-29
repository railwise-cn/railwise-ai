import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { extname, posix } from 'node:path'
import { DOMParser, type Document, type Element } from '@xmldom/xmldom'
import JSZip from 'jszip'
import { z } from 'zod'
import {
  MAX_WORKBOOK_BYTES,
  MAX_WORKBOOK_CELLS,
  MAX_WORKBOOK_COLUMNS,
  MAX_WORKBOOK_ROWS,
  MAX_WORKBOOK_SHEETS,
  WORKBOOK_SUFFIX,
  type OpenSpreadsheetResult,
  type SaveSpreadsheetFileRequest,
  type SaveWorkbookRequest,
  type SaveWorkbookResult,
  type SheetFileTarget,
  type SpreadsheetCellValue,
  type SpreadsheetPreview
} from '../../shared/workspace-sheet'
import { recheckContainedParent, resolveContainedPath } from './canonical-containment'
import { atomicWriteFile } from './durable-file'
import { inspectOfficeArchive } from './office-archive-security'
import { readVerifiedTaskArtifact, type TaskArtifactReader } from './task-artifact-open'
import { invalidateWriteDocumentIndex } from './write-document-index'

const sheetId = z.string().regex(/^[a-z0-9_-]{1,128}$/i)
  .refine(key => !['__proto__', 'prototype', 'constructor'].includes(key))
const coordinate = z.string().regex(/^(0|[1-9]\d{0,4})$/)
const workbookFileSchema = z.object({
  version: z.literal(1),
  workbook: z.object({
    name: z.string().min(1).max(255),
    id: sheetId.optional(),
    sheetOrder: z.array(sheetId).max(MAX_WORKBOOK_SHEETS).optional(),
    sheets: z.record(sheetId, z.object({
      id: sheetId,
      name: z.string().min(1).max(255),
      rowCount: z.number().int().positive().max(MAX_WORKBOOK_ROWS).optional(),
      columnCount: z.number().int().positive().max(MAX_WORKBOOK_COLUMNS).optional(),
      cellData: z.record(coordinate, z.record(coordinate, z.object({
        v: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
        f: z.string().nullable().optional()
      }).passthrough())).optional()
    }).passthrough()).optional()
  }).passthrough()
}).strict()

function validateWorkbook(content: string): void {
  if (Buffer.byteLength(content) > MAX_WORKBOOK_BYTES) throw new Error('工作簿超过内置编辑大小上限。')
  const { workbook } = workbookFileSchema.parse(JSON.parse(content))
  const sheetKeys = Object.keys(workbook.sheets ?? {})
  const order = workbook.sheetOrder ?? []
  if (sheetKeys.length !== order.length || new Set(order).size !== sheetKeys.length ||
    order.some(id => !Object.hasOwn(workbook.sheets ?? {}, id) || workbook.sheets?.[id]?.id !== id)) {
    throw new Error('工作簿的工作表索引无效。')
  }
  let cellCount = 0
  for (const sheet of Object.values(workbook.sheets ?? {})) {
    for (const [rowIndex, cells] of Object.entries(sheet.cellData ?? {})) {
      const columns = Object.keys(cells)
      cellCount += columns.length
      if (cellCount > MAX_WORKBOOK_CELLS || Number(rowIndex) >= MAX_WORKBOOK_ROWS ||
        columns.some(columnIndex => Number(columnIndex) >= MAX_WORKBOOK_COLUMNS)) {
        throw new Error('工作表的行列或单元格数量超过内置表格范围。')
      }
    }
  }
}

async function readBounded(path: string): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size > MAX_WORKBOOK_BYTES) throw new Error('文件超过内置表格读取上限。')
    const buffer = Buffer.alloc(before.size + 1)
    let size = 0
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size)
      if (bytesRead === 0) break
      size += bytesRead
    }
    const after = await handle.stat()
    if (size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs) throw new Error('文件读取时发生了变化。')
    return buffer.subarray(0, size)
  } finally { await handle.close() }
}

function sha(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function spreadsheetPart(zip: JSZip, path: string): Promise<Document> {
  const entry = zip.file(path)
  if (!entry) throw new Error('Excel 文件缺少工作簿内容。')
  const xml = await entry.async('text')
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('Excel 文件包含不受支持的 XML 声明。')
  const document = new DOMParser({ onError: (_level, message) => { throw new Error(message) } })
    .parseFromString(xml, 'application/xml')
  if (!document.documentElement) throw new Error('Excel 文件格式无效。')
  return document
}

function descendants(node: Document | Element, name: string): Element[] {
  return Array.from(node.getElementsByTagNameNS('*', name))
}

function textOf(node: Document | Element): string {
  return descendants(node, 't').map(element => element.textContent ?? '').join('')
}

function position(ref: string): { row: number; column: number } {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref)
  if (!match) throw new Error('Excel 文件包含无效的单元格位置。')
  const column = [...match[1]].reduce((value, character) => value * 26 + character.charCodeAt(0) - 64, 0) - 1
  const row = Number(match[2]) - 1
  if (row >= MAX_WORKBOOK_ROWS || column >= MAX_WORKBOOK_COLUMNS) throw new Error('Excel 工作表的行列超出内置预览范围。')
  return { row, column }
}

function cellValue(cell: Element, strings: string[]): SpreadsheetCellValue | undefined {
  const type = cell.getAttribute('t')
  const text = descendants(cell, 'v')[0]?.textContent ?? ''
  if (type === 'inlineStr') return textOf(cell)
  if (!text) return descendants(cell, 'f').length ? '…' : undefined
  if (type === 's') {
    if (!/^\d+$/.test(text) || strings[Number(text)] === undefined) throw new Error('Excel 文件的共享字符串无效。')
    return strings[Number(text)]
  }
  if (type === 'b') return text === '1'
  if (!type || type === 'n') {
    const value = Number(text)
    if (Number.isFinite(value)) return value
  }
  return text
}

export async function parseSpreadsheetPreview(bytes: Buffer): Promise<SpreadsheetPreview> {
  if (inspectOfficeArchive(bytes).uncompressedBytes > 24 * 1024 * 1024) {
    throw new Error('Excel 工作簿内容超过内置预览上限。')
  }
  const zip = await JSZip.loadAsync(bytes)
  const [workbook, relations, sharedStrings] = await Promise.all([
    spreadsheetPart(zip, 'xl/workbook.xml'),
    spreadsheetPart(zip, 'xl/_rels/workbook.xml.rels'),
    zip.file('xl/sharedStrings.xml') ? spreadsheetPart(zip, 'xl/sharedStrings.xml') : null
  ])
  const worksheets = descendants(workbook, 'sheet').filter(sheet => {
    const state = sheet.getAttribute('state')
    return !state || state === 'visible'
  })
  if (!worksheets.length || worksheets.length > MAX_WORKBOOK_SHEETS) throw new Error('此 Excel 文件的工作表无法在内置网格中显示。')
  const relationships = new Map(descendants(relations, 'Relationship').map(relation =>
    [relation.getAttribute('Id'), relation] as const))
  const strings = sharedStrings ? descendants(sharedStrings, 'si').map(textOf) : []
  const result: SpreadsheetPreview = {
    sheets: [],
    simplified: Object.keys(zip.files).some(name => /^xl\/(?:drawings|externalLinks|pivot|charts)\b/i.test(name))
  }
  let cellCount = 0
  let textLength = 0
  for (const item of worksheets) {
    const id = item.getAttribute('r:id') || item.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')
    const relationship = relationships.get(id)
    const target = relationship?.getAttribute('Target') ?? ''
    const path = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join('xl', target))
    if (!relationship?.getAttribute('Type')?.endsWith('/worksheet') ||
      relationship.getAttribute('TargetMode') === 'External' || !/^xl\/worksheets\/[\w.-]+\.xml$/i.test(path)) {
      throw new Error('此 Excel 文件的工作表类型需要在系统应用中查看。')
    }
    const worksheet = await spreadsheetPart(zip, path)
    const cells: SpreadsheetPreview['sheets'][number]['cells'] = []
    for (const cell of descendants(worksheet, 'c')) {
      const value = cellValue(cell, strings)
      if (cell.hasAttribute('s') || descendants(cell, 'f').length) result.simplified = true
      if (value === undefined) continue
      if (typeof value === 'string') textLength += value.length
      if (++cellCount > MAX_WORKBOOK_CELLS || textLength > MAX_WORKBOOK_BYTES) {
        throw new Error('Excel 工作簿的单元格超过内置预览上限。')
      }
      cells.push({ ...position(cell.getAttribute('r') ?? ''), value })
    }
    result.sheets.push({ name: item.getAttribute('name') || `Sheet ${result.sheets.length + 1}`, cells })
  }
  return result
}

function parseCsvTextToPreview(name: string, text: string): SpreadsheetPreview {
  const clean = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += ch
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  const cells: SpreadsheetPreview['sheets'][number]['cells'] = []
  let cellCount = 0
  for (let r = 0; r < rows.length && r < MAX_WORKBOOK_ROWS; r += 1) {
    const line = rows[r]!
    for (let c = 0; c < line.length && c < MAX_WORKBOOK_COLUMNS; c += 1) {
      const raw = line[c] ?? ''
      if (raw === '') continue
      if (++cellCount > MAX_WORKBOOK_CELLS) throw new Error('CSV 单元格数量超出内置预览上限。')
      const num = /^-?\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN
      cells.push({ row: r, column: c, value: Number.isFinite(num) ? num : raw })
    }
  }
  return { sheets: [{ name: name || 'Sheet1', cells }], simplified: false }
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function columnLetters(columnIndex: number): string {
  let n = columnIndex + 1
  let result = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    result = String.fromCharCode(65 + rem) + result
    n = Math.floor((n - 1) / 26)
  }
  return result
}

async function buildXlsxBuffer(sheets: SpreadsheetPreview['sheets']): Promise<Buffer> {
  if (!sheets.length || sheets.length > MAX_WORKBOOK_SHEETS) {
    throw new Error('工作表数量超出内置表格保存范围。')
  }
  const zip = new JSZip()
  const safeSheets = sheets.map((sheet, index) => {
    const cleaned = (sheet.name || `Sheet${index + 1}`).replace(/[\\/?*:[\]]/g, '_').slice(0, 31) || `Sheet${index + 1}`
    return { name: cleaned, cells: sheet.cells }
  })
  const contentTypeOverrides = safeSheets
    .map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('')
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${contentTypeOverrides}</Types>`
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  )
  const sheetNodes = safeSheets
    .map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
    .join('')
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetNodes}</sheets></workbook>`
  )
  const relNodes = [
    ...safeSheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`),
    `<Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
  ].join('')
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relNodes}</Relationships>`
  )
  zip.file(
    'xl/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>`
  )
  let totalCells = 0
  for (let sheetIndex = 0; sheetIndex < safeSheets.length; sheetIndex += 1) {
    const sheet = safeSheets[sheetIndex]!
    const rowsMap = new Map<number, Array<{ column: number; value: SpreadsheetCellValue }>>()
    for (const entry of sheet.cells) {
      if (entry.row < 0 || entry.row >= MAX_WORKBOOK_ROWS || entry.column < 0 || entry.column >= MAX_WORKBOOK_COLUMNS) {
        throw new Error('单元格位置超出工作表有效范围。')
      }
      if (++totalCells > MAX_WORKBOOK_CELLS) throw new Error('单元格数量超出内置表格保存范围。')
      const list = rowsMap.get(entry.row) ?? []
      list.push({ column: entry.column, value: entry.value })
      rowsMap.set(entry.row, list)
    }
    const sortedRows = [...rowsMap.entries()].sort((a, b) => a[0] - b[0])
    const rowsXml = sortedRows.map(([rowIndex, cells]) => {
      cells.sort((a, b) => a.column - b.column)
      const cellsXml = cells.map(({ column, value }) => {
        const ref = `${columnLetters(column)}${rowIndex + 1}`
        if (typeof value === 'number' && Number.isFinite(value)) {
          return `<c r="${ref}"><v>${value}</v></c>`
        }
        if (typeof value === 'boolean') {
          return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`
        }
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`
      }).join('')
      return `<row r="${rowIndex + 1}">${cellsXml}</row>`
    }).join('')
    zip.file(
      `xl/worksheets/sheet${sheetIndex + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`
    )
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

function serializeCsvSheets(sheets: SpreadsheetPreview['sheets']): string {
  const first = sheets[0]
  if (!first) return ''
  let maxRow = -1
  let maxCol = -1
  const grid = new Map<string, SpreadsheetCellValue>()
  for (const cell of first.cells) {
    maxRow = Math.max(maxRow, cell.row)
    maxCol = Math.max(maxCol, cell.column)
    grid.set(`${cell.row}:${cell.column}`, cell.value)
  }
  if (maxRow < 0 || maxCol < 0) return ''
  const lines: string[] = []
  for (let r = 0; r <= maxRow; r += 1) {
    const cols: string[] = []
    for (let c = 0; c <= maxCol; c += 1) {
      const value = grid.get(`${r}:${c}`)
      const text = value === undefined ? '' : String(value)
      cols.push(/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text)
    }
    lines.push(cols.join(','))
  }
  return `${lines.join('\n')}\n`
}

export async function openSpreadsheet(target: SheetFileTarget, artifactReader: TaskArtifactReader): Promise<OpenSpreadsheetResult> {
  try {
    if ('taskId' in target) {
      const { proof, bytes } = await readVerifiedTaskArtifact(target, artifactReader, MAX_WORKBOOK_BYTES)
      const ext = extname(proof.absolutePath).toLowerCase()
      if (ext === '.csv') return { kind: 'csv', preview: parseCsvTextToPreview(proof.absolutePath.split(/[/\\]/).pop()?.replace(/\.csv$/i, '') || 'CSV', bytes.toString('utf8')) }
      if (ext !== '.xlsx') throw new Error('此成果没有可用的表格预览。')
      return { kind: 'xlsx', preview: await parseSpreadsheetPreview(bytes) }
    }
    const path = await resolveContainedPath({ root: target.workspaceRoot, target: target.path, mustExist: true, rejectFinalLink: true, expect: 'file' })
    const extension = extname(path).toLowerCase()
    if (extension !== WORKBOOK_SUFFIX && extension !== '.xlsx' && extension !== '.csv') throw new Error('此文件没有可用的表格预览。')
    const bytes = await readBounded(path)
    const digest = sha(bytes)
    if (extension === '.xlsx') return { kind: 'xlsx', preview: await parseSpreadsheetPreview(bytes), sha256: digest }
    if (extension === '.csv') return { kind: 'csv', preview: parseCsvTextToPreview(target.path.split(/[/\\]/).pop()?.replace(/\.csv$/i, '') || 'CSV', bytes.toString('utf8')), sha256: digest }
    const content = bytes.toString('utf8')
    validateWorkbook(content)
    return { kind: 'workbook', content, sha256: digest }
  } catch (error) {
    return { kind: 'error', message: error instanceof z.ZodError ? '本地工作簿格式无效。' : error instanceof Error ? error.message : String(error) }
  }
}

export async function saveSpreadsheetFile(request: SaveSpreadsheetFileRequest): Promise<SaveWorkbookResult> {
  try {
    const extension = extname(request.path).toLowerCase()
    if (extension !== '.xlsx' && extension !== '.csv') {
      throw new Error('仅支持写回 .xlsx 或 .csv 表格文件。')
    }
    const path = await resolveContainedPath({
      root: request.workspaceRoot,
      target: request.path,
      rejectFinalLink: true,
      expect: 'file'
    })
    const payload: Buffer | string = extension === '.xlsx'
      ? await buildXlsxBuffer(request.sheets)
      : serializeCsvSheets(request.sheets)
    const byteLength = typeof payload === 'string' ? Buffer.byteLength(payload) : payload.byteLength
    if (byteLength > MAX_WORKBOOK_BYTES) {
      throw new Error('表格超出内置保存大小上限。')
    }
    await atomicWriteFile(path, payload, {
      async beforeReplace() {
        await recheckContainedParent(request.workspaceRoot, path)
        const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        const matching = request.expectedSha256 === null ? !existing
          : existing?.isFile() && existing.size <= MAX_WORKBOOK_BYTES && sha(await readBounded(path)) === request.expectedSha256
        if (!matching) throw new WorkbookConflict('文件已被外部修改，请重新打开后再保存。')
      }
    })
    invalidateWriteDocumentIndex(request.workspaceRoot)
    return { ok: true, path, sha256: sha(payload) }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof WorkbookConflict ? { conflict: true } : {})
    }
  }
}

class WorkbookConflict extends Error {}

export async function saveWorkbook(request: SaveWorkbookRequest): Promise<SaveWorkbookResult> {
  try {
    validateWorkbook(request.content)
    if (extname(request.path).toLowerCase() !== WORKBOOK_SUFFIX) throw new Error('请选择 .rwsheet 表格文件。')
    const path = await resolveContainedPath({
      root: request.workspaceRoot, target: request.path, rejectFinalLink: true, expect: 'file'
    })
    await atomicWriteFile(path, request.content, {
      async beforeReplace() {
        await recheckContainedParent(request.workspaceRoot, path)
        const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        const matching = request.expectedSha256 === null ? !existing
          : existing?.isFile() && existing.size <= MAX_WORKBOOK_BYTES && sha(await readBounded(path)) === request.expectedSha256
        if (!matching) throw new WorkbookConflict('文件已存在或已被修改，请另存为新的工作簿。')
      }
    })
    invalidateWriteDocumentIndex(request.workspaceRoot)
    return { ok: true, path, sha256: sha(request.content) }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof z.ZodError ? '本地工作簿格式无效。' : error instanceof Error ? error.message : String(error),
      ...(error instanceof WorkbookConflict ? { conflict: true } : {})
    }
  }
}
