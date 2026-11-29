import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readWorkspacePptx, saveWorkspacePptx } from './workspace-files'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  clipboard: { readImage: () => ({ isEmpty: () => true }) }
}))
vi.mock('./write-document-index', () => ({ invalidateWriteDocumentIndex: vi.fn() }))

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'railwise-pptx-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function makeMinimalPptx(slideText: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>'
  )
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>')
  zip.file('ppt/slides/slide1.xml', `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:t>${slideText}</p:t></p:sld>`)
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('workspace PPTX IPC helpers', () => {
  it('reads, updates, and conflict-checks valid workspace .pptx archives', async () => {
    const initial = await makeMinimalPptx('Slide One')
    const filePath = join(root, 'deck.pptx')
    await writeFile(filePath, initial)

    const loaded = await readWorkspacePptx({ workspaceRoot: root, path: 'deck.pptx' })
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) throw new Error(loaded.message)
    expect(loaded.byteSize).toBe(initial.byteLength)

    const updated = await makeMinimalPptx('Slide One Edited')
    const saved = await saveWorkspacePptx({
      workspaceRoot: root,
      path: 'deck.pptx',
      expectedSha256: loaded.sha256,
      bytes: new Uint8Array(updated)
    })
    expect(saved.ok).toBe(true)
    if (!saved.ok) throw new Error(saved.message)
    expect(saved.sha256).not.toBe(loaded.sha256)
    expect(await readFile(filePath)).toEqual(updated)

    const stale = await saveWorkspacePptx({
      workspaceRoot: root,
      path: 'deck.pptx',
      expectedSha256: loaded.sha256,
      bytes: new Uint8Array(initial)
    })
    expect(stale).toMatchObject({ ok: false, conflict: true })
  })

  it('rejects non-pptx files, corrupted archives, and path traversal', async () => {
    await writeFile(join(root, 'fake.pptx'), 'not a zip archive', 'utf8')
    expect(await readWorkspacePptx({ workspaceRoot: root, path: 'fake.pptx' })).toMatchObject({ ok: false })

    await writeFile(join(root, 'notes.txt'), 'hello', 'utf8')
    expect(await readWorkspacePptx({ workspaceRoot: root, path: 'notes.txt' })).toMatchObject({ ok: false })

    expect(await readWorkspacePptx({ workspaceRoot: root, path: '../escape.pptx' })).toMatchObject({ ok: false })
  })
})
