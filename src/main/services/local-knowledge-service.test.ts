import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalKnowledgeService } from './local-knowledge-service'

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'railwise-local-kb-svc-'))
  tempDirs.push(dir)
  return dir
}

async function createSamplePdf(targetPath: string): Promise<void> {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)

  const page1 = pdf.addPage([595, 842])
  page1.drawText('DG/TJ 08-61-2018 Foundation Pit Protection Technical Code', {
    x: 50,
    y: 760,
    size: 16,
    font
  })
  page1.drawText('Metro tunnel vertical settlement alarm threshold: 10 mm.', {
    x: 50,
    y: 720,
    size: 12,
    font
  })

  const page2 = pdf.addPage([595, 842])
  page2.drawText('Page 2: Horizontal displacement rate limit 2.0 mm/d.', {
    x: 50,
    y: 760,
    size: 12,
    font
  })

  const bytes = await pdf.save()
  await writeFile(targetPath, Buffer.from(bytes))
}

async function createSampleDocx(targetPath: string, paragraphs: string[]): Promise<void> {
  const zip = new JSZip()
  const body = paragraphs
    .map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`)
    .join('')
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
  )
  const buf = await zip.generateAsync({ type: 'nodebuffer' })
  await writeFile(targetPath, buf)
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('LocalKnowledgeService (v0.7.4)', () => {
  it('imports real PDF, Markdown, and DOCX files, deduplicates by sha256, and searches with authority resolution', async () => {
    const root = await createTempDir()
    const docsDir = join(root, 'inputs')
    const kbRoot = join(root, 'knowledge')
    await mkdtemp(join(root, 'pad-')).catch(() => undefined)

    const pdfPath = join(root, 'DG_TJ_08_61_2018_Shanghai_Metro.pdf')
    const mdPath = join(root, '宁波市鄞州区基坑监测细则.md')
    const docxPath = join(root, '轨道交通监测作业指导书.docx')

    await createSamplePdf(pdfPath)
    await writeFile(
      mdPath,
      '# 鄞州区地铁保护区实施细则\n\n## 沉降控制指标\n\n宁波市鄞州区规定地铁盾构区间累计沉降控制值为 8 mm，日变化速率不大于 1.5 mm/d。\n',
      'utf8'
    )
    await createSampleDocx(docxPath, [
      '轨道交通监测内业复核作业指导书',
      '基坑周边管线沉降限值执行最新现行标准，遇到多级标准以更严的区县级细则为准。'
    ])

    const service = new LocalKnowledgeService({ knowledgeRoot: kbRoot })
    try {
      const importRes = await service.importFiles({
        paths: [pdfPath, mdPath, docxPath],
        layer: 'local_personal'
      })
      expect(importRes.errors).toEqual([])
      expect(importRes.imported).toHaveLength(3)
      expect(importRes.deduplicated).toHaveLength(0)
      expect(importRes.stats.totalDocs).toBe(3)
      expect(importRes.stats.personalDocs).toBe(3)

      const pdfDoc = importRes.imported.find((d) => d.format === 'pdf')!
      expect(pdfDoc.pageCount).toBe(2)
      expect(pdfDoc.standardCode).toMatch(/DG\/TJ/i)
      // DG/TJ 08 is Shanghai municipal technical code -> municipal tier
      expect(pdfDoc.authorityTier).toBe('municipal')

      const mdDoc = importRes.imported.find((d) => d.format === 'md')!
      expect(mdDoc.authorityTier).toBe('district')
      expect(mdDoc.regionTag).toContain('鄞州区')

      // Re-importing the exact same PDF into the same layer deduplicates cleanly
      const dedupRes = await service.importFiles({
        paths: [pdfPath],
        layer: 'local_personal'
      })
      expect(dedupRes.imported).toHaveLength(0)
      expect(dedupRes.deduplicated).toHaveLength(1)
      expect(dedupRes.deduplicated[0]!.id).toBe(pdfDoc.id)

      // Search English PDF content
      const pdfSearch = service.search({ query: 'Horizontal displacement rate limit' })
      expect(pdfSearch.hits.length).toBeGreaterThan(0)
      expect(pdfSearch.hits[0]!.docId).toBe(pdfDoc.id)
      expect(pdfSearch.hits[0]!.pageNumber).toBe(2)
      expect(pdfSearch.hits[0]!.pageImageAvailable).toBe(true)

      // Search Chinese CJK content across MD & DOCX with authority resolution
      const zhSearch = service.search({ query: '沉降', projectRegion: '宁波市鄞州区' })
      expect(zhSearch.hits.length).toBeGreaterThanOrEqual(2)
      expect(zhSearch.authorityResolution?.winning?.authorityTier).toBe('district')

      // Render PDF page 2 to PNG and verify disk cache hit on second call
      const firstRender = await service.getPageImage({
        docId: pdfDoc.id,
        pageNumber: 2,
        scale: 1.5
      })
      expect(firstRender.ok).toBe(true)
      expect(firstRender.cached).toBe(false)
      expect(firstRender.pageNumber).toBe(2)
      expect(firstRender.pageCount).toBe(2)
      expect(firstRender.dataUrl?.startsWith('data:image/png;base64,')).toBe(true)

      const cachedPngPath = join(kbRoot, 'page-cache', pdfDoc.sha256, 'p2.png')
      expect(existsSync(cachedPngPath)).toBe(true)

      const secondRender = await service.getPageImage({
        docId: pdfDoc.id,
        pageNumber: 2,
        scale: 1.5
      })
      expect(secondRender.ok).toBe(true)
      expect(secondRender.cached).toBe(true)
      expect(secondRender.dataUrl).toBe(firstRender.dataUrl)

      // Update metadata
      const updated = service.updateDocMeta({
        docId: pdfDoc.id,
        authorityTier: 'district',
        regionTag: '上海市浦东新区'
      })
      expect(updated?.authorityTier).toBe('district')
      expect(updated?.regionTag).toBe('上海市浦东新区')

      // Get chunks for page 2
      const chunkRes = service.getDocChunks({ docId: pdfDoc.id, pageNumber: 2 })
      expect(chunkRes.doc?.id).toBe(pdfDoc.id)
      expect(chunkRes.chunks.length).toBeGreaterThan(0)
      expect(chunkRes.chunks[0]!.content).toContain('Horizontal displacement')

      // Delete doc removes cached PNG folder when no refs remain
      const deleted = await service.deleteDoc(pdfDoc.id)
      expect(deleted.deleted).toBe(true)
      expect(deleted.stats.totalDocs).toBe(2)
      expect(existsSync(join(kbRoot, 'page-cache', pdfDoc.sha256))).toBe(false)

      // Verify non-PDF page image gracefully explains text-slice fallback
      const mdImage = await service.getPageImage({ docId: mdDoc.id, pageNumber: 1 })
      expect(mdImage.ok).toBe(false)
      expect(mdImage.error).toContain('仅 PDF')
    } finally {
      service.close()
    }
    void docsDir
  })

  it('supports pickAndImport via injected showOpenDialog and handles cancellation cleanly', async () => {
    const root = await createTempDir()
    const kbRoot = join(root, 'knowledge')
    const txtPath = join(root, 'GB50911-2013_摘录.txt')
    await writeFile(txtPath, 'GB 50911-2013 城市轨道交通工程监测技术规范：区间隧道结构沉降控制值。', 'utf8')

    const service = new LocalKnowledgeService({ knowledgeRoot: kbRoot })
    try {
      const canceled = await service.pickAndImport({
        layer: 'local_project',
        projectId: 'proj-alpha',
        showOpenDialog: async () => ({ canceled: true, filePaths: [] })
      })
      expect(canceled.cancelled).toBe(true)
      expect(canceled.imported).toEqual([])

      const imported = await service.pickAndImport({
        layer: 'local_project',
        projectId: 'proj-alpha',
        showOpenDialog: async () => ({ canceled: false, filePaths: [txtPath] })
      })
      expect(imported.cancelled).toBeUndefined()
      expect(imported.imported).toHaveLength(1)
      expect(imported.imported[0]!.layer).toBe('local_project')
      expect(imported.imported[0]!.projectId).toBe('proj-alpha')

      const projectList = service.listDocs({ layer: 'local_project', projectId: 'proj-alpha' })
      expect(projectList.docs).toHaveLength(1)
      const otherProjectList = service.listDocs({ layer: 'local_project', projectId: 'proj-beta' })
      expect(otherProjectList.docs).toHaveLength(0)
    } finally {
      service.close()
    }
  })
})
