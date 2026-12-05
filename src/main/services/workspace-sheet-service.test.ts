import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newWorkbookContent } from '../../shared/workspace-sheet'
import { openSpreadsheet, saveSpreadsheetFile, saveWorkbook } from './workspace-sheet-service'

vi.mock('./write-document-index', () => ({ invalidateWriteDocumentIndex: vi.fn() }))

let root: string
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'railwise-sheet-'))) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function makeWorkbook(): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="监测点" r:id="s1"/><sheet name="记录" r:id="s2"/></sheets></workbook>')
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="s1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="s2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>')
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="4"><c r="B4" t="s"><v>0</v></c><c r="D4"><f>3*4</f><v>12</v></c></row></sheetData></worksheet>')
  zip.file('xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>地铁</t></is></c></row></sheetData></worksheet>')
  zip.file('xl/sharedStrings.xml', '<sst><si><r><t>点位</t></r><r><t>001</t></r></si></sst>')
  return zip.generateAsync({type:'nodebuffer'})
}

describe('built-in spreadsheets', () => {
  it('creates and reopens a workbook, then rejects a conflicting save without changing the original', async () => {
    const target = { workspaceRoot: root, path: '测绘.rwsheet' }
    const original = newWorkbookContent('测绘')
    const created = await saveWorkbook({ ...target, content: original, expectedSha256: null })
    expect(created.ok).toBe(true)
    if (!created.ok) throw new Error(created.message)
    expect(await openSpreadsheet(target, vi.fn())).toEqual({ kind: 'workbook', content: original, sha256: created.sha256 })
    const changed = newWorkbookContent('外部修改')
    await writeFile(join(root, target.path), changed)
    const save = await saveWorkbook({ ...target, content: newWorkbookContent('我的编辑'), expectedSha256: created.sha256 })
    expect(save).toMatchObject({ ok: false, conflict: true })
    expect(await readFile(join(root, target.path), 'utf8')).toBe(changed)
    expect(await saveWorkbook({ ...target, path: '../outside.rwsheet', content: original, expectedSha256: null })).toMatchObject({ ok: false })
  })

  it('keeps sparse coordinates and cached formula values without writing a task artifact', async () => {
    const absolutePath = join(root, '监测.xlsx')
    const bytes = await makeWorkbook()
    await writeFile(absolutePath, bytes)
    const target = { taskId: 'task', artifactId: 'artifact' }
    const reader = vi.fn().mockResolvedValue({
      ok: true, status: 200, body: JSON.stringify({
        ...target, absolutePath, authorizedRoot: root,
        executionGrantId: 'grant', turnId: 'turn', operationId: 'operation',
        sha256: createHash('sha256').update(bytes).digest('hex')
      })
    })
    const opened = await openSpreadsheet(target, reader)
    expect(opened).toEqual({
      kind: 'xlsx', preview: { simplified: true, sheets: [
        { name: '监测点', cells: [{ row: 3, column: 1, value: '点位001' }, { row: 3, column: 3, value: 12 }] },
        { name: '记录', cells: [{ row: 1, column: 0, value: '地铁' }] }
      ] }
    })
    expect(await readFile(absolutePath)).toEqual(bytes)
    await writeFile(absolutePath, Buffer.concat([bytes, Buffer.from('changed')]))
    expect(await openSpreadsheet(target, reader)).toMatchObject({ kind: 'error' })
  })

  it('opens and writes back workspace .xlsx and .csv files with conflict checks', async () => {
    const xlsxTarget = { workspaceRoot: root, path: '报表.xlsx' }
    await writeFile(join(root, xlsxTarget.path), await makeWorkbook())
    const openedXlsx = await openSpreadsheet(xlsxTarget, vi.fn())
    expect(openedXlsx.kind).toBe('xlsx')
    if (openedXlsx.kind !== 'xlsx' || !openedXlsx.sha256) throw new Error('Expected editable xlsx')

    const savedXlsx = await saveSpreadsheetFile({
      workspaceRoot: root,
      path: xlsxTarget.path,
      expectedSha256: openedXlsx.sha256,
      sheets: [
        {
          name: '监测点',
          cells: [
            { row: 0, column: 0, value: '站点' },
            { row: 0, column: 1, value: 42 }
          ]
        }
      ]
    })
    expect(savedXlsx.ok).toBe(true)
    if (!savedXlsx.ok) throw new Error(savedXlsx.message)

    const reopenedXlsx = await openSpreadsheet(xlsxTarget, vi.fn())
    expect(reopenedXlsx).toMatchObject({
      kind: 'xlsx',
      sha256: savedXlsx.sha256,
      preview: {
        sheets: [{ name: '监测点', cells: [{ row: 0, column: 0, value: '站点' }, { row: 0, column: 1, value: 42 }] }]
      }
    })
    const staleXlsx = await saveSpreadsheetFile({
      workspaceRoot: root,
      path: xlsxTarget.path,
      expectedSha256: openedXlsx.sha256,
      sheets: [{ name: '监测点', cells: [] }]
    })
    expect(staleXlsx).toMatchObject({ ok: false, conflict: true })

    const csvTarget = { workspaceRoot: root, path: '台账.csv' }
    await writeFile(join(root, csvTarget.path), '名称,数值,备注\n"A,1",12.5,正常\n', 'utf8')
    const openedCsv = await openSpreadsheet(csvTarget, vi.fn())
    expect(openedCsv).toMatchObject({
      kind: 'csv',
      preview: {
        sheets: [
          {
            name: '台账',
            cells: [
              { row: 0, column: 0, value: '名称' },
              { row: 0, column: 1, value: '数值' },
              { row: 0, column: 2, value: '备注' },
              { row: 1, column: 0, value: 'A,1' },
              { row: 1, column: 1, value: 12.5 },
              { row: 1, column: 2, value: '正常' }
            ]
          }
        ]
      }
    })
    if (openedCsv.kind !== 'csv' || !openedCsv.sha256) throw new Error('Expected editable csv')
    const savedCsv = await saveSpreadsheetFile({
      workspaceRoot: root,
      path: csvTarget.path,
      expectedSha256: openedCsv.sha256,
      sheets: [
        {
          name: '台账',
          cells: [
            { row: 0, column: 0, value: '名称' },
            { row: 0, column: 1, value: '数值' },
            { row: 1, column: 0, value: 'B,2' },
            { row: 1, column: 1, value: 99 }
          ]
        }
      ]
    })
    expect(savedCsv.ok).toBe(true)
    expect(await readFile(join(root, csvTarget.path), 'utf8')).toBe('名称,数值\n"B,2",99\n')
  })

  it('preserves styles, merged cells, hidden sheets, and untouched formulas when patching an existing .xlsx', async () => {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>')
    zip.file('xl/workbook.xml', '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="监测点" sheetId="1" r:id="s1"/><sheet name="参数隐藏表" sheetId="2" state="hidden" r:id="s2"/></sheets></workbook>')
    zip.file('xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="s2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="s3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')
    zip.file('xl/styles.xml', '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><b/><name val="SimSun"/></font></fonts></styleSheet>')
    zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="4" ht="24" customHeight="1"><c r="B4" s="7" t="s"><v>0</v></c><c r="D4" s="9"><f>3*4</f><v>12</v></c></row></sheetData><mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells></worksheet>')
    zip.file('xl/worksheets/sheet2.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>内部系数</t></is></c></row></sheetData></worksheet>')
    zip.file('xl/sharedStrings.xml', '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>点位001</t></si></sst>')

    const xlsxPath = join(root, '原表保留.xlsx')
    await writeFile(xlsxPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const opened = await openSpreadsheet({ workspaceRoot: root, path: '原表保留.xlsx' }, vi.fn())
    expect(opened.kind).toBe('xlsx')
    if (opened.kind !== 'xlsx' || !opened.sha256) throw new Error('Expected xlsx')

    // Edit B4 while leaving D4 (formula 3*4 -> 12) untouched, and add E4 with a new formula.
    const saved = await saveSpreadsheetFile({
      workspaceRoot: root,
      path: '原表保留.xlsx',
      expectedSha256: opened.sha256,
      sheets: [{
        name: '监测点',
        cells: [
          { row: 3, column: 1, value: '点位002' },
          { row: 3, column: 3, value: 12 },
          { row: 3, column: 4, value: '=D4*2' }
        ]
      }]
    })
    expect(saved.ok).toBe(true)

    const patchedZip = await JSZip.loadAsync(await readFile(xlsxPath))
    const stylesXml = await patchedZip.file('xl/styles.xml')?.async('text')
    const workbookXml = await patchedZip.file('xl/workbook.xml')?.async('text')
    const sheet1Xml = await patchedZip.file('xl/worksheets/sheet1.xml')?.async('text')
    const hiddenSheetXml = await patchedZip.file('xl/worksheets/sheet2.xml')?.async('text')

    expect(stylesXml).toContain('SimSun')
    expect(workbookXml).toContain('参数隐藏表')
    expect(hiddenSheetXml).toContain('内部系数')
    expect(sheet1Xml).toContain('mergeCell ref="A1:C1"')
    expect(sheet1Xml).toContain('ht="24"')
    // Edited cell B4 keeps style s="7" and gets new value
    expect(sheet1Xml).toMatch(/<c r="B4" s="7" t="inlineStr"><is><t[^>]*>点位002<\/t><\/is><\/c>/)
    // Untouched formula cell D4 keeps both s="9" and <f>3*4</f> verbatim!
    expect(sheet1Xml).toContain('<c r="D4" s="9"><f>3*4</f><v>12</v></c>')
    // Newly written formula E4 is stored as <f>D4*2</f>
    expect(sheet1Xml).toContain('<c r="E4"><f>D4*2</f></c>')
  })
})
