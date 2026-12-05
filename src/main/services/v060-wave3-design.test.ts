import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import { createBlankPptxBytes } from './blank-pptx-builder'
import {
  createNativePptxDesignDocument,
  deleteDesignDocument,
  duplicateDesignDocument,
  findOrSyncBoundWorkspacePptxDocument,
  listDesignDocuments,
  renameDesignDocument,
  saveDesignPptxRevision
} from './design-document-service'
import { inspectPptxPackage, preserveAndValidatePptxBytes } from './pptx-integrity'
import { verifyPptMasterDeliverable } from './ppt-master-deliverable-verify'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('v0.6.0 Wave 3 Design & PPTX backend hardening', () => {
  it('builds a valid minimal OOXML blank .pptx in both 16:9 and 4:3 formats', async () => {
    const bytes169 = await createBlankPptxBytes({ format: 'ppt169', title: '轨交监控汇报' })
    const zip169 = await JSZip.loadAsync(bytes169)
    expect(zip169.file('[Content_Types].xml')).toBeTruthy()
    expect(zip169.file('ppt/presentation.xml')).toBeTruthy()
    const slideXml = await zip169.file('ppt/slides/slide1.xml')?.async('string')
    expect(slideXml).toContain('轨交监控汇报')
    const presXml = await zip169.file('ppt/presentation.xml')?.async('string')
    expect(presXml).toContain('cx="12192000"')

    const bytes43 = await createBlankPptxBytes({ format: 'ppt43', title: '4:3 Deck' })
    const zip43 = await JSZip.loadAsync(bytes43)
    const pres43 = await zip43.file('ppt/presentation.xml')?.async('string')
    expect(pres43).toContain('cx="9753600"')
  })

  it('creates native PPTX documents, binds workspace .pptx files without cloning duplicates, writes back atomically, and prunes rolling backups to 10', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'ww-wave3-design-'))
    tempDirs.push(workspace)

    // 1. Create a real new presentation (.pptx) directly in Design
    const created = await createNativePptxDesignDocument({
      workspaceRoot: workspace,
      name: '工程周报',
      format: 'ppt169'
    })
    expect(created.ok).toBe(true)
    const doc = created.document!
    expect(doc.documentKind).toBe('pptx')
    const source = doc.pptx!.source!
    expect(source.path).toBe('工程周报.pptx')
    const boundAbsPath = join(workspace, source.path!)
    const initialDiskBytes = await readFile(boundAbsPath)
    expect(initialDiskBytes.byteLength).toBeGreaterThan(1000)

    // 2. Re-opening the same bound workspace .pptx reuses the existing doc instead of cloning a new doc_<uuid>
    const reopened = await findOrSyncBoundWorkspacePptxDocument(
      workspace,
      source.path!,
      initialDiskBytes
    )
    expect(reopened).toBeTruthy()
    expect(reopened!.document.id).toBe(doc.id)

    // 3. Save 13 revisions -> bound workspace .pptx updates atomically & revisions folder prunes to 10 backups
    let expectedSha = source.sha256!
    let lastBytes: Uint8Array = initialDiskBytes
    for (let i = 1; i <= 13; i += 1) {
      const nextBytes = await createBlankPptxBytes({ format: 'ppt169', title: `Revision ${i}` })
      const saved = await saveDesignPptxRevision({
        workspaceRoot: workspace,
        documentId: doc.id,
        bytes: nextBytes,
        expectedSha256: expectedSha
      })
      expect(saved.ok).toBe(true)
      expectedSha = saved.revision!.sha256
      lastBytes = nextBytes
    }
    const finalDiskBytes = await readFile(boundAbsPath)
    expect(Buffer.compare(finalDiskBytes, lastBytes)).toBe(0)
    const revDir = join(workspace, '.workwise', 'design', 'assets', doc.id, 'revisions')
    const revFiles = (await readdir(revDir)).filter((name) => name.endsWith('.pptx'))
    expect(revFiles.length).toBeLessThanOrEqual(10)

    // 4. Rename, Duplicate, and Delete lifecycle
    const renamed = await renameDesignDocument({ workspaceRoot: workspace, documentId: doc.id, name: '工程周报-定稿' })
    expect(renamed.ok).toBe(true)
    expect(renamed.document?.name).toBe('工程周报-定稿')
    const duplicated = await duplicateDesignDocument({ workspaceRoot: workspace, documentId: doc.id })
    expect(duplicated.ok).toBe(true)
    expect(duplicated.document?.id).not.toBe(doc.id)
    const listedBeforeDelete = await listDesignDocuments(workspace)
    expect(listedBeforeDelete.documents).toHaveLength(2)
    const deleted = await deleteDesignDocument({ workspaceRoot: workspace, documentId: duplicated.document!.id })
    expect(deleted.ok).toBe(true)
    const listedAfterDelete = await listDesignDocuments(workspace)
    expect(listedAfterDelete.documents).toHaveLength(1)
  })

  it('does not lock slides containing <a:fld> slide numbers/footers or slide transitions, and passes single-pass validation with ±2px EMU rounding', async () => {
    const baseBytes = await createBlankPptxBytes({ format: 'ppt169', title: 'Footer Slide' })
    const zip = await JSZip.loadAsync(baseBytes)
    const slideXml = (await zip.file('ppt/slides/slide1.xml')!.async('string'))
      .replace(
        '</p:spTree>',
        '<p:sp><p:nvSpPr><p:cNvPr id="99" name="Slide Number"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="1000000" y="6000000"/><a:ext cx="800000" cy="300000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{1}" type="slidenum"><a:t>1</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree>'
      )
      .replace('</p:sld>', '<p:transition spd="med"><p:fade/></p:transition></p:sld>')
    zip.file('ppt/slides/slide1.xml', slideXml)
    const sourceBytes = await zip.generateAsync({ type: 'nodebuffer' })

    const inspection = await inspectPptxPackage(sourceBytes)
    expect(inspection.report.pages[0]?.protectedObjectCount).toBe(0)
    expect(inspection.report.status).toBe('complete')

    // Simulate a 1px (9525 EMU) rounding drift on an element coordinate
    const editedZip = await JSZip.loadAsync(sourceBytes)
    const editedXml = (await editedZip.file('ppt/slides/slide1.xml')!.async('string'))
      .replace('x="1000000"', 'x="1009525"')
    editedZip.file('ppt/slides/slide1.xml', editedXml)
    const editedBytes = await editedZip.generateAsync({ type: 'nodebuffer' })

    const validated = await preserveAndValidatePptxBytes(sourceBytes, editedBytes)
    expect(validated.bytes.byteLength).toBeGreaterThan(0)
    expect(validated.inspection.slideParts).toHaveLength(1)
  })

  it('verifyPptMasterDeliverable allows single-turn direct deliveries without confirm_ui/recommendations.json while flagging unconfirmed interactive stages', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'ww-wave3-verify-'))
    tempDirs.push(workspace)
    const projectDir = join(workspace, 'projects', 'direct-deck')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(projectDir, 'svg_output'), { recursive: true })
    await mkdir(join(projectDir, 'notes'), { recursive: true })
    await writeFile(join(projectDir, 'design_spec.md'), '# spec', 'utf8')
    await writeFile(join(projectDir, 'spec_lock.md'), '# lock', 'utf8')
    await writeFile(join(projectDir, 'svg_output', 'slide_01.svg'), '<svg/>', 'utf8')
    await writeFile(join(projectDir, 'notes', 'slide_01.md'), '# note', 'utf8')
    const zip = new JSZip()
    zip.file('ppt/slides/slide1.xml', '<p:sld/>')
    zip.file('ppt/notesSlides/notesSlide1.xml', '<p:notes/>')
    await writeFile(join(projectDir, 'deck.pptx'), await zip.generateAsync({ type: 'nodebuffer' }))

    // Single-turn direct delivery without confirm_ui -> passes
    const directRes = await verifyPptMasterDeliverable({ workspaceRoot: workspace, projectDir })
    expect(directRes.ok).toBe(true)

    // Interactive confirmation started (recommendations.json exists) but result.json missing -> flags issue
    await mkdir(join(projectDir, 'confirm_ui'), { recursive: true })
    await writeFile(join(projectDir, 'confirm_ui', 'recommendations.json'), '{}', 'utf8')
    const pendingRes = await verifyPptMasterDeliverable({ workspaceRoot: workspace, projectDir })
    expect(pendingRes.ok).toBe(false)
    expect(pendingRes.issues.join(' ')).toContain('result.json')
  })
})
