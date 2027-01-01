import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LocalKnowledgeStore,
  buildFtsMatchQuery,
  tokenizeForCjkFts
} from './knowledge-store.js'
import {
  chunkMarkdownDocument,
  chunkPdfPages,
  indexLocalDocumentIntoStore,
  sha256Buffer
} from './knowledge-indexer.js'

const tempDirs: string[] = []

function makeStore(): LocalKnowledgeStore {
  const dir = mkdtempSync(join(tmpdir(), 'railwise-kb-test-'))
  tempDirs.push(dir)
  return new LocalKnowledgeStore(join(dir, 'library.sqlite'))
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('LocalKnowledgeStore & KnowledgeIndexer', () => {
  it('tokenizes Chinese bigrams and ASCII standard codes for FTS5', () => {
    const tokens = tokenizeForCjkFts('DB33/T 1139-2017 基坑抗隆起稳定')
    expect(tokens).toContain('db33t')
    expect(tokens).toContain('11392017')
    expect(tokens).toContain('基坑')
    expect(tokens).toContain('抗隆')
    expect(tokens).toContain('隆起')
    expect(buildFtsMatchQuery('抗隆起')).toBe('"抗隆" AND "隆起"')
  })

  it('indexes PDF pages with page numbers, deduplicates by sha256+layer+project, and isolates project docs', () => {
    const store = makeStore()
    try {
      const pdfSha = sha256Buffer('pdf-content-v1')
      const first = indexLocalDocumentIntoStore(store, {
        sourcePath: '/docs/DB33_T_1139-2017.pdf',
        fileSize: 204800,
        sha256: pdfSha,
        format: 'pdf',
        layer: 'local_personal',
        pdfPages: [
          { page: 1, text: 'DB33/T 1139-2017 浙江省城市轨道交通结构安全保护监测技术规程 封面与前言。' },
          { page: 18, text: '第 6.2.3 条 盾构下穿既有地铁隧道时，道床竖向位移累计控制值不宜大于 10 mm，日变化速率不应超过 2 mm/d。' },
          { page: 19, text: '' }
        ]
      })

      expect(first.deduplicated).toBe(false)
      expect(first.doc.authorityTier).toBe('provincial')
      expect(first.doc.standardCode).toBe('DB33/T 1139-2017')
      expect(first.doc.regionTag).toBe('浙江')
      expect(first.doc.pageCount).toBe(3)
      expect(first.doc.chunkCount).toBe(3)

      // Re-indexing exact same PDF into personal layer deduplicates instead of duplicating
      const again = indexLocalDocumentIntoStore(store, {
        sourcePath: '/docs/DB33_T_1139-2017.pdf',
        fileSize: 204800,
        sha256: pdfSha,
        format: 'pdf',
        layer: 'local_personal',
        pdfPages: [
          { page: 1, text: 'DB33/T 1139-2017 浙江省城市轨道交通结构安全保护监测技术规程 封面与前言。' },
          { page: 18, text: '第 6.2.3 条 盾构下穿既有地铁隧道时，道床竖向位移累计控制值不宜大于 10 mm，日变化速率不应超过 2 mm/d。' }
        ]
      })
      expect(again.deduplicated).toBe(true)
      expect(again.doc.id).toBe(first.doc.id)

      // Index project-specific geotechnical report into project A
      const projA = indexLocalDocumentIntoStore(store, {
        sourcePath: '/workspace-a/详勘报告.md',
        fileSize: 4096,
        sha256: sha256Buffer('project-a-geotech'),
        format: 'md',
        layer: 'local_project',
        projectId: '/workspace-a',
        textContent: '# 杭州软土深基坑岩土工程详勘报告\n\n## 4.2 承压水突涌验算\n第 ⑦ 层粉细砂承压水头埋深 3.2 m，开挖至 -18.5 m 时抗突涌安全系数仅 1.04，需前置减压降水。'
      })
      expect(projA.doc.layer).toBe('local_project')
      expect(projA.doc.title).toBe('杭州软土深基坑岩土工程详勘报告')

      // Search from project A sees both personal + project A
      const hitsA = store.search({ query: '承压水突涌', projectId: '/workspace-a' })
      expect(hitsA).toHaveLength(1)
      expect(hitsA[0].docId).toBe(projA.doc.id)
      expect(hitsA[0].headingPath).toEqual(['杭州软土深基坑岩土工程详勘报告', '4.2 承压水突涌验算'])
      expect(hitsA[0].pageImageAvailable).toBe(false)

      // Search from project B MUST NOT leak project A's private report
      const hitsB = store.search({ query: '承压水突涌', projectId: '/workspace-b' })
      expect(hitsB).toHaveLength(0)

      // Searching PDF text returns exact pageNumber and pageImageAvailable=true
      const pdfHits = store.search({ query: '道床竖向位移 10 mm', projectId: '/workspace-b' })
      expect(pdfHits.length).toBeGreaterThanOrEqual(1)
      expect(pdfHits[0].docId).toBe(first.doc.id)
      expect(pdfHits[0].pageNumber).toBe(18)
      expect(pdfHits[0].pageImageAvailable).toBe(true)

      // Page cache round-trip and delete cascade
      store.setPageCache({
        docSha256: pdfSha,
        pageNumber: 18,
        imagePath: '/tmp/p18.png',
        width: 1200,
        height: 1600,
        scale: 1.6,
        createdAt: '2027-01-01T00:00:00.000Z'
      })
      expect(store.getPageCache(pdfSha, 18)?.imagePath).toBe('/tmp/p18.png')

      const updated = store.updateDocumentMeta(first.doc.id, {
        authorityTier: 'district',
        regionTag: '滨江区'
      })
      expect(updated?.authorityTier).toBe('district')
      expect(updated?.regionTag).toBe('滨江区')

      const stats = store.getStats('/workspace-a')
      expect(stats.personalDocs).toBe(1)
      expect(stats.projectDocs).toBe(1)
      expect(stats.totalDocs).toBe(2)

      const del = store.deleteDocument(first.doc.id)
      expect(del.deleted).toBe(true)
      expect(del.remainingRefsForSha256).toBe(0)
      expect(store.getPageCache(pdfSha, 18)).toBeNull()
      expect(store.search({ query: '道床竖向位移' })).toHaveLength(0)
    } finally {
      store.close()
    }
  })

  it('splits long PDF pages and Markdown sections with overlap while preserving headings and page numbers', () => {
    const longParagraph = '基坑围护结构水平位移监测应沿基坑周边布置测斜管，测斜管底端应深入稳定土层不小于2米。'.repeat(25)
    const pdfChunks = chunkPdfPages([{ page: 7, text: longParagraph }], { maxChars: 300, overlapChars: 50 })
    expect(pdfChunks.length).toBeGreaterThan(2)
    expect(pdfChunks.every((c) => c.pageNumber === 7)).toBe(true)

    const mdChunks = chunkMarkdownDocument('# 总则\n前言\n## 2.1 基坑监测\n正文A\n### 2.1.1 测斜\n正文B')
    expect(mdChunks.map((c) => c.headingPath)).toEqual([
      ['总则'],
      ['总则', '2.1 基坑监测'],
      ['总则', '2.1 基坑监测', '2.1.1 测斜']
    ])
  })
})
