import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { invalidateWriteDocumentIndex, loadWriteDocumentIndex, WRITE_DOCUMENT_INDEX_LIMITS } from './write-document-index'

const roots: string[] = []
async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'railwise-document-index-'))
  roots.push(root)
  return root
}
afterEach(async () => {
  invalidateWriteDocumentIndex()
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('shared local document index', () => {
  it('indexes beyond the previous 160-file ceiling and includes text for AI while marking Markdown', async () => {
    const root = await workspace()
    await Promise.all(Array.from({ length: 180 }, (_, index) => writeFile(join(root, `${String(index).padStart(3, '0')}.md`), `# File ${index}\nComplete source ${index}`)))
    await writeFile(join(root, 'plain.txt'), 'Plain source')
    await writeFile(join(root, 'ignored.jsonl'), 'not a writing document')
    const result = await loadWriteDocumentIndex(root)
    expect(result.workspaceRoot).toBe(await realpath(root))
    expect(result.documents).toHaveLength(181)
    expect(result.documents.find((document) => document.relativePath === '179.md')?.content).toContain('Complete source 179')
    expect(result.documents.find((document) => document.relativePath === 'plain.txt')?.markdown).toBe(false)
    expect(result.truncated).toBe(false)
    expect(result.limits.maxFiles).toBe(20_000)
  })

  it('shares cached content, refreshes external edit/rename/delete, and invalidates internal writes', async () => {
    const root = await workspace()
    const path = join(root, 'draft.md')
    await writeFile(path, 'original')
    const first = await loadWriteDocumentIndex(root)
    const parallel = await Promise.all([loadWriteDocumentIndex(root), loadWriteDocumentIndex(root)])
    expect(parallel[0]).toBe(first)
    expect(parallel[1]).toBe(first)
    await writeFile(path, 'externally edited content')
    const refreshed = await loadWriteDocumentIndex(root, { forceRefresh: true })
    expect(refreshed.documents[0].content).toBe('externally edited content')
    await rename(path, join(root, 'moved.md'))
    const renamed = await loadWriteDocumentIndex(root, { forceRefresh: true })
    expect(renamed.documents.map((document) => document.relativePath)).toEqual(['moved.md'])
    await rm(join(root, 'moved.md'))
    await writeFile(path, 'internal write')
    invalidateWriteDocumentIndex(root)
    expect((await loadWriteDocumentIndex(root)).documents[0].content).toBe('internal write')
    expect(await readFile(path, 'utf8')).toBe('internal write')
  })

  it('does not read symlink files/directories, generated folders or binary documents', async () => {
    const root = await workspace()
    const external = await workspace()
    await writeFile(join(root, 'valid.md'), 'safe')
    await writeFile(join(external, 'secret.md'), 'sensitive')
    await symlink(join(external, 'secret.md'), join(root, 'linked.md'))
    await symlink(external, join(root, 'outside'))
    await mkdir(join(root, 'node_modules'))
    await writeFile(join(root, 'node_modules', 'package.md'), 'generated')
    await writeFile(join(root, 'binary.md'), Buffer.from([65, 0, 66]))
    const result = await loadWriteDocumentIndex(root)
    expect(result.documents.map((document) => document.relativePath)).toEqual(['valid.md'])
    expect(result.skippedFiles).toBeGreaterThanOrEqual(3)
  })

  it('skips oversized documents completely and reports the limit instead of indexing a truncated prefix', async () => {
    const root = await workspace()
    await writeFile(join(root, 'huge.md'), 'x'.repeat(WRITE_DOCUMENT_INDEX_LIMITS.maxFileBytes + 1))
    await writeFile(join(root, 'small.md'), 'complete')
    const result = await loadWriteDocumentIndex(root)
    expect(result.documents.map((document) => document.relativePath)).toEqual(['small.md'])
    expect(result.skippedFiles).toBe(1)
    expect(result.truncated).toBe(true)
  })

  it('indexes parsed PDF/DOCX/CSV/JSON artifacts under .workwise/cache/documents while skipping other .workwise internals', async () => {
    const root = await workspace()
    const external = await workspace()
    await mkdir(join(root, 'standards'), { recursive: true })
    const pdfBytes = Buffer.from('%PDF-1.4 TB 10601-2022 mock content')
    const pdfSha = createHash('sha256').update(pdfBytes).digest('hex')
    await writeFile(join(root, 'standards', 'TB_10601-2022.pdf'), pdfBytes)

    // Real DocumentEngineService cache layout: workwise-result.json pointing into .attempts/<id>/document.md
    const cacheEntryDir = join(root, '.workwise', 'cache', 'documents', 'cache-tb10601')
    const attemptDir = join(cacheEntryDir, '.attempts', 'run-1')
    const staleAttemptDir = join(cacheEntryDir, '.attempts', 'stale-run')
    await mkdir(attemptDir, { recursive: true })
    await mkdir(staleAttemptDir, { recursive: true })
    await writeFile(join(attemptDir, 'document.md'), '# TB 10601-2022\nCPIII 相邻相对点位中误差 M_ΔP 不应大于 1.0mm。', 'utf8')
    await writeFile(join(staleAttemptDir, 'document.md'), 'stale draft should not duplicate', 'utf8')
    await writeFile(
      join(cacheEntryDir, 'workwise-result.json'),
      JSON.stringify({
        revision: 'document-result-v2',
        markdownPath: '.workwise/cache/documents/cache-tb10601/.attempts/run-1/document.md',
        result: {
          id: 'parse-1',
          engine: 'markitdown',
          sourceSha256: pdfSha,
          headings: [{ level: 1, text: 'TB 10601-2022' }]
        }
      }),
      'utf8'
    )

    // Compound-named DOCX cache + CSV table + JSON summary metadata
    const extraCacheDir = join(root, '.workwise', 'cache', 'documents', 'extra')
    await mkdir(extraCacheDir, { recursive: true })
    await writeFile(join(extraCacheDir, 'GB_50911-2013.docx.md'), '基准点不少于3个且间距不大于500m', 'utf8')
    await writeFile(join(extraCacheDir, 'thresholds.xlsx.csv'), 'item,alarm_mm\n结构沉降,10\n', 'utf8')
    await writeFile(
      join(extraCacheDir, 'summary.json'),
      JSON.stringify({
        sourceRelativePath: 'refs/CJJ_T_202-2013.pdf',
        title: 'CJJ/T 202-2013 保护区摘要',
        summary: '地下结构外边线外侧50m内为控制保护区。'
      }),
      'utf8'
    )

    // Internal .workwise directories outside cache/documents MUST remain skipped
    await mkdir(join(root, '.workwise', 'sdd'), { recursive: true })
    await writeFile(join(root, '.workwise', 'sdd', 'internal.md'), 'internal sdd secret', 'utf8')
    await mkdir(join(root, '.workwise', 'history'), { recursive: true })
    await writeFile(join(root, '.workwise', 'history', 'old.md'), 'internal history', 'utf8')

    // Symlink inside cache/documents MUST be rejected
    await writeFile(join(external, 'escape.md'), 'external secret', 'utf8')
    await symlink(join(external, 'escape.md'), join(extraCacheDir, 'linked.md'))

    const result = await loadWriteDocumentIndex(root)
    const cachedDocs = result.documents.filter((d) => d.sourceKind === 'parsed-document-cache')
    expect(cachedDocs.every((d) => d.markdown === false)).toBe(true)

    const tbDoc = cachedDocs.find((d) => d.displayLabel === 'standards/TB_10601-2022.pdf')
    expect(tbDoc).toBeDefined()
    expect(tbDoc?.sourceRelativePath).toBe('standards/TB_10601-2022.pdf')
    expect(tbDoc?.content).toContain('M_ΔP 不应大于 1.0mm')

    // Stale attempt duplicate must not be indexed
    expect(cachedDocs.some((d) => d.content.includes('stale draft should not duplicate'))).toBe(false)
    // Compound DOCX, CSV, JSON summary all mapped cleanly
    expect(cachedDocs.some((d) => d.displayLabel === 'GB_50911-2013.docx')).toBe(true)
    expect(cachedDocs.some((d) => d.displayLabel === 'thresholds.xlsx' && d.content.includes('结构沉降'))).toBe(true)
    expect(cachedDocs.some((d) => d.displayLabel === 'refs/CJJ_T_202-2013.pdf' && d.content.includes('50m内为控制保护区'))).toBe(true)
    // Non-cache .workwise internals and symlinks must be excluded
    expect(result.documents.some((d) => d.relativePath.includes('.workwise/sdd'))).toBe(false)
    expect(result.documents.some((d) => d.relativePath.includes('.workwise/history'))).toBe(false)
    expect(result.documents.some((d) => d.content.includes('external secret'))).toBe(false)
  })
})
