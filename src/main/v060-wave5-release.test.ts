import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newWorkbookContent } from '../shared/workspace-sheet'
import { runtimeRequestPayloadSchema } from './ipc/app-ipc-schemas'
import { readWorkspaceFile, writeWorkspaceFile } from './services/workspace-files'
import { openSpreadsheet, saveSpreadsheetFile } from './services/workspace-sheet-service'

vi.mock('./services/write-document-index', () => ({ invalidateWriteDocumentIndex: vi.fn() }))

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('v0.6.0 Wave 5 updater semver and unsigned-gate hardening', () => {
  it('compares SemVer 2.0.0 prerelease precedence accurately', async () => {
    vi.resetModules()
    vi.doMock('electron', () => ({
      app: {
        isPackaged: true,
        getAppPath: () => '/tmp/workwise-v060-test',
        getPath: () => '/tmp/workwise-v060-data',
        getVersion: () => '0.6.0-rc.1',
        quit: vi.fn()
      },
      autoUpdater: { on: vi.fn(), off: vi.fn(), listeners: () => [] },
      BrowserWindow: class {}
    }))
    vi.doMock('electron-updater', () => ({
      default: { autoUpdater: { on: vi.fn() }, NsisUpdater: class {} },
      autoUpdater: { on: vi.fn() },
      NsisUpdater: class {}
    }))
    vi.doMock('./windows-gui-update', () => ({
      WindowsUpdateCacheError: class extends Error {},
      WindowsGuiUpdater: class {}
    }))
    try {
      const mod = await import('./gui-updater')
      const gt = mod._internals.isVersionGreater
      expect(gt('0.6.0', '0.6.0-rc.1')).toBe(true)
      expect(gt('0.6.0-rc.2', '0.6.0-rc.1')).toBe(true)
      expect(gt('0.6.0-rc.10', '0.6.0-rc.2')).toBe(true)
      expect(gt('0.6.0-beta.1', '0.6.0-alpha.9')).toBe(true)
      expect(gt('0.6.0-rc.1', '0.6.0')).toBe(false)
      expect(gt('0.6.0', '0.6.0')).toBe(false)
      expect(gt('0.6.0', '0.5.12')).toBe(true)
    } finally {
      vi.doUnmock('electron')
      vi.doUnmock('electron-updater')
      vi.doUnmock('./windows-gui-update')
      vi.resetModules()
    }
  })

  it('rejects unsigned macOS auto-update bypass env vars outside NODE_ENV=test', async () => {
    const prevPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const prevNodeEnv = process.env.NODE_ENV
    const prevAllow = process.env.WORKWISE_ALLOW_UNSIGNED_UPDATES
    const prevLegacy = process.env.CODEX_ALLOW_UNSIGNED_UPDATES
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    process.env.NODE_ENV = 'production'
    process.env.WORKWISE_ALLOW_UNSIGNED_UPDATES = '1'
    process.env.CODEX_ALLOW_UNSIGNED_UPDATES = '1'
    vi.resetModules()
    vi.doMock('electron', () => ({
      app: {
        isPackaged: true,
        getAppPath: () => '/nonexistent-test-app-path',
        getPath: () => '/tmp/workwise-v060-data',
        getVersion: () => '0.6.0',
        quit: vi.fn()
      },
      autoUpdater: { on: vi.fn(), off: vi.fn(), listeners: () => [] },
      BrowserWindow: class {}
    }))
    vi.doMock('electron-updater', () => ({
      default: { autoUpdater: { on: vi.fn() }, NsisUpdater: class {} },
      autoUpdater: { on: vi.fn() },
      NsisUpdater: class {}
    }))
    vi.doMock('./windows-gui-update', () => ({
      WindowsUpdateCacheError: class extends Error {},
      WindowsGuiUpdater: class {}
    }))
    try {
      const mod = await import('./gui-updater')
      expect(mod._internals.macAutoUpdateAllowed()).toBe(false)
    } finally {
      Object.defineProperty(process, 'platform', prevPlatform)
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = prevNodeEnv
      if (prevAllow === undefined) delete process.env.WORKWISE_ALLOW_UNSIGNED_UPDATES
      else process.env.WORKWISE_ALLOW_UNSIGNED_UPDATES = prevAllow
      if (prevLegacy === undefined) delete process.env.CODEX_ALLOW_UNSIGNED_UPDATES
      else process.env.CODEX_ALLOW_UNSIGNED_UPDATES = prevLegacy
      vi.doUnmock('electron')
      vi.doUnmock('electron-updater')
      vi.doUnmock('./windows-gui-update')
      vi.resetModules()
    }
  })
})

describe('v0.6.0 Wave 5 spreadsheet, preview & optimistic-lock hardening', () => {
  it('enforces expectedSha256 optimistic concurrency on writeWorkspaceFile', async () => {
    const root = await makeTempDir('ww-v060-lock-')
    const filePath = join(root, 'config.json')
    await writeFile(filePath, '{"v":1}\n', 'utf8')

    const initial = await readWorkspaceFile({ workspaceRoot: root, path: 'config.json' })
    expect(initial.ok).toBe(true)
    if (!initial.ok) return
    expect(initial.sha256).toMatch(/^[a-f0-9]{64}$/)

    // Concurrent external modification
    await writeFile(filePath, '{"v":2}\n', 'utf8')

    const staleWrite = await writeWorkspaceFile({
      workspaceRoot: root,
      path: 'config.json',
      content: '{"v":3}\n',
      expectedSha256: initial.sha256
    })
    expect(staleWrite.ok).toBe(false)
    if (staleWrite.ok) return
    expect(staleWrite.conflict).toBe(true)
    expect(await readFile(filePath, 'utf8')).toBe('{"v":2}\n')

    const freshRead = await readWorkspaceFile({ workspaceRoot: root, path: 'config.json' })
    expect(freshRead.ok).toBe(true)
    if (!freshRead.ok) return
    const cleanWrite = await writeWorkspaceFile({
      workspaceRoot: root,
      path: 'config.json',
      content: '{"v":3}\n',
      expectedSha256: freshRead.sha256
    })
    expect(cleanWrite.ok).toBe(true)
    if (!cleanWrite.ok) return
    expect(cleanWrite.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(cleanWrite.sha256).not.toBe(freshRead.sha256)
  })

  it('preserves leading-zero codes and unsafe 64-bit integer IDs when opening CSV spreadsheets', async () => {
    const root = await makeTempDir('ww-v060-csv-')
    await writeFile(
      join(root, 'points.csv'),
      'code,bigId,value,negative\n00123,900719925474099312,42.5,-3.14\n0000,12345678901234567890,0,100\n',
      'utf8'
    )
    const opened = await openSpreadsheet({ workspaceRoot: root, path: 'points.csv' }, vi.fn())
    expect(opened.kind).toBe('csv')
    if (opened.kind !== 'csv') return
    const cells = opened.preview.sheets[0]!.cells
    const at = (row: number, column: number) => cells.find((c) => c.row === row && c.column === column)?.value
    expect(at(1, 0)).toBe('00123')
    expect(at(1, 1)).toBe('900719925474099312')
    expect(at(1, 2)).toBe(42.5)
    expect(at(1, 3)).toBe(-3.14)
    expect(at(2, 0)).toBe('0000')
    expect(at(2, 1)).toBe('12345678901234567890')
    expect(at(2, 2)).toBe(0)
  })

  it('preserves styled empty cells and merged-range cells when patching an XLSX workbook', async () => {
    const root = await makeTempDir('ww-v060-xlsx-')
    const zip = new JSZip()
    zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`)
    zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`)
    zip.file('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`)
    zip.file('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`)
    zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" s="5" t="inlineStr"><is><t>Header</t></is></c>
      <c r="B1" s="5"/>
    </row>
    <row r="2">
      <c r="A2" s="3"><v>10</v></c>
      <c r="B2" s="3"/>
    </row>
  </sheetData>
  <mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>
</worksheet>`)
    const xlsxPath = join(root, 'styled.xlsx')
    await writeFile(xlsxPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const opened = await openSpreadsheet({ workspaceRoot: root, path: 'styled.xlsx' }, vi.fn())
    expect(opened.kind).toBe('xlsx')
    if (opened.kind !== 'xlsx' || !opened.sha256) return

    const saved = await saveSpreadsheetFile({
      workspaceRoot: root,
      path: 'styled.xlsx',
      expectedSha256: opened.sha256,
      sheets: [{
        name: 'Sheet1',
        cells: [
          { row: 0, column: 0, value: 'Updated Header' },
          { row: 1, column: 0, value: 25 }
        ]
      }]
    })
    expect(saved.ok).toBe(true)

    const updatedZip = await JSZip.loadAsync(await readFile(xlsxPath))
    const sheetXml = await updatedZip.file('xl/worksheets/sheet1.xml')!.async('string')
    // Styled empty cells B1 (also in merge range) and B2 must remain intact with their style attribute!
    expect(sheetXml).toContain('r="B1"')
    expect(sheetXml).toContain('s="5"')
    expect(sheetXml).toContain('r="B2"')
    expect(sheetXml).toContain('s="3"')
    expect(sheetXml).toContain('ref="A1:B1"')
    expect(sheetXml).toContain('Updated Header')
  })

  it('opens .rwsheet task artifacts without rejecting the extension', async () => {
    const root = await makeTempDir('ww-v060-rwsheet-')
    const content = newWorkbookContent('Task Sheet')
    const absolutePath = join(root, 'summary.rwsheet')
    const bytes = Buffer.from(content, 'utf8')
    await writeFile(absolutePath, bytes)
    const target = { taskId: 't1', artifactId: 'a1' }
    const reader = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      body: JSON.stringify({
        ...target,
        absolutePath,
        authorizedRoot: root,
        executionGrantId: 'grant',
        turnId: 'turn',
        operationId: 'operation',
        sha256: createHash('sha256').update(bytes).digest('hex')
      })
    })
    const opened = await openSpreadsheet(target, reader)
    expect(opened.kind).toBe('workbook')
    if (opened.kind !== 'workbook') return
    expect(opened.content).toBe(content)
  })

  it('admits multi-epoch monitoring merge and dataset series endpoints in IPC allow-list', () => {
    expect(runtimeRequestPayloadSchema.safeParse({ path: '/v1/engineering/datasets/merge', method: 'POST' }).success).toBe(true)
    expect(runtimeRequestPayloadSchema.safeParse({ path: '/v1/engineering/datasets/dataset_abc/series', method: 'GET' }).success).toBe(true)
  })
})
