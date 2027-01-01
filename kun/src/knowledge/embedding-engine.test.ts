import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HYBRID_RRF_K,
  computeBuiltinSemanticEmbedding,
  cosineSimilarityNormalized,
  createOpenAiCompatibleEmbeddingProvider,
  fuseReciprocalRank
} from './embedding-engine.js'
import { LocalKnowledgeStore } from './knowledge-store.js'
import { parseOrgPackManifest, sanitizeRwkbEntryPath } from './org-pack.js'
import { sha256Buffer } from './knowledge-indexer.js'

const tempDirs: string[] = []

function makeDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kun-m2-hybrid-'))
  tempDirs.push(dir)
  return join(dir, 'library.sqlite')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Hybrid RRF Embedding Engine & .rwkb Org Pack (Wave A M2)', () => {
  it('aligns engineering domain synonyms semantically offline and ranks fused hits via RRF k=60', () => {
    const q = computeBuiltinSemanticEmbedding('基坑底板顶托失稳安全系数')
    const related = computeBuiltinSemanticEmbedding('承压水突涌验算与抗突涌稳定安全系数不应小于 1.05')
    const unrelated = computeBuiltinSemanticEmbedding('高速铁路 CPIII 精密控制网自由测站导线平差')

    const simRelated = cosineSimilarityNormalized(q, related)
    const simUnrelated = cosineSimilarityNormalized(q, unrelated)
    expect(simRelated).toBeGreaterThan(0.35)
    expect(simRelated).toBeGreaterThan(simUnrelated + 0.25)

    const fused = fuseReciprocalRank(
      [{ id: 'a', rank: 1 }, { id: 'b', rank: 2 }],
      [{ id: 'b', rank: 1 }, { id: 'c', rank: 2 }],
      HYBRID_RRF_K
    )
    expect(HYBRID_RRF_K).toBe(60)
    // 'b' appears in both FTS (#2) and Vector (#1), beating single-source items
    expect(fused[0]!.id).toBe('b')
    expect(fused[0]!.retrievalMode).toBe('hybrid_rrf')
    expect(fused[0]!.rrfScore).toBeCloseTo(1 / 62 + 1 / 61, 5)
    expect(fused.find((f) => f.id === 'c')?.retrievalMode).toBe('vector_only')
  })

  it('recalls semantically related local docs offline even with zero exact keyword overlap', () => {
    const store = new LocalKnowledgeStore(makeDbPath())
    try {
      store.upsertDocument(
        {
          sha256: sha256Buffer(Buffer.from('artesian-doc')),
          layer: 'local_personal',
          title: '深基坑承压水突涌验算规程',
          sourcePath: '/tmp/artesian.md',
          format: 'md',
          authorityTier: 'provincial',
          pageCount: 1,
          fileSize: 512
        },
        [
          {
            chunkIndex: 0,
            headingPath: ['抗突涌验算'],
            content: '承压水含水层存在时应验算抗突涌稳定安全系数，不得低于 1.05。',
            charOffset: 0
          }
        ]
      )
      store.upsertDocument(
        {
          sha256: sha256Buffer(Buffer.from('cp3-doc')),
          layer: 'local_personal',
          title: 'CPIII 精测网外业施测手册',
          sourcePath: '/tmp/cp3.md',
          format: 'md',
          authorityTier: 'national',
          pageCount: 1,
          fileSize: 512
        },
        [
          {
            chunkIndex: 0,
            headingPath: ['平面控制网'],
            content: '高速铁路 CPIII 精密控制网自由测站导线平差及闭合差检核。',
            charOffset: 0
          }
        ]
      )

      // Query uses synonym phrasing ("顶托失稳") not verbatim in text ("承压水突涌")
      const hybridHits = store.search({ query: '顶托失稳', limit: 5 })
      expect(hybridHits.length).toBeGreaterThan(0)
      expect(hybridHits[0]!.docTitle).toContain('承压水突涌')
      expect(hybridHits[0]!.vectorRank).toBe(1)
      expect(hybridHits[0]!.cosineSimilarity).toBeGreaterThan(0.24)

      const status = store.getEmbeddingStatus()
      expect(status.indexedChunks).toBe(2)
      expect(status.totalChunks).toBe(2)
      expect(status.rrfK).toBe(60)
      expect(status.offlineReady).toBe(true)
    } finally {
      store.close()
    }
  })

  it('supports atomic .rwkb org pack hot-swap, enable/disable toggle, and isolated delete without touching personal docs', () => {
    const store = new LocalKnowledgeStore(makeDbPath())
    try {
      // Seed a personal doc first
      const personal = store.upsertDocument(
        {
          sha256: sha256Buffer(Buffer.from('personal-1')),
          layer: 'local_personal',
          title: '个人常用地保监测笔记',
          sourcePath: '/tmp/personal.md',
          format: 'md',
          authorityTier: 'internal',
          pageCount: 1,
          fileSize: 200
        },
        [{ chunkIndex: 0, content: '既有隧道沉降日常巡检记录。', charOffset: 0 }]
      )

      // Install Org Pack v1.0
      const v1 = store.replaceOrgPack(
        {
          packId: 'ningbo-metro-pack',
          name: '宁波轨道交通企业标准包',
          version: '1.0.0',
          organization: '宁波睿威工程技术有限公司',
          defaultAuthorityTier: 'municipal',
          regionTag: '宁波市',
          archiveSha256: sha256Buffer(Buffer.from('pack-v1')),
          sourcePath: '/tmp/ningbo-v1.rwkb'
        },
        [
          {
            doc: {
              sha256: sha256Buffer(Buffer.from('pack-doc-v1')),
              layer: 'org_pack',
              packId: 'ningbo-metro-pack',
              title: '宁波市地铁保护区监测企业实施细则 v1',
              sourcePath: '/tmp/packs/ningbo-metro-pack/v1.md',
              format: 'md',
              authorityTier: 'municipal',
              regionTag: '宁波市',
              pageCount: 1,
              fileSize: 300
            },
            chunks: [{ chunkIndex: 0, content: '宁波市企业规定盾构隧道累计沉降控制值为 10 mm。', charOffset: 0 }]
          }
        ]
      )
      expect(v1.replaced).toBe(false)
      expect(v1.pack.version).toBe('1.0.0')
      expect(v1.docs).toHaveLength(1)

      // Hot-swap Org Pack to v2.0 (same packId)
      const v2 = store.replaceOrgPack(
        {
          packId: 'ningbo-metro-pack',
          name: '宁波轨道交通企业标准包',
          version: '2.0.0',
          organization: '宁波睿威工程技术有限公司',
          defaultAuthorityTier: 'district',
          regionTag: '宁波市鄞州区',
          archiveSha256: sha256Buffer(Buffer.from('pack-v2')),
          sourcePath: '/tmp/ningbo-v2.rwkb'
        },
        [
          {
            doc: {
              sha256: sha256Buffer(Buffer.from('pack-doc-v2')),
              layer: 'org_pack',
              packId: 'ningbo-metro-pack',
              title: '宁波市鄞州区地铁保护区监测细则 v2',
              sourcePath: '/tmp/packs/ningbo-metro-pack/v2.md',
              format: 'md',
              authorityTier: 'district',
              regionTag: '宁波市鄞州区',
              pageCount: 1,
              fileSize: 320
            },
            chunks: [{ chunkIndex: 0, content: '鄞州区升级规定盾构隧道累计沉降控制值为 8 mm。', charOffset: 0 }]
          }
        ]
      )
      expect(v2.replaced).toBe(true)
      expect(v2.pack.version).toBe('2.0.0')
      expect(v2.orphanedSha256s).toHaveLength(1)

      // Search returns v2 (8 mm) and NOT stale v1 (10 mm), while personal doc stays intact
      const hitsEnabled = store.search({ query: '盾构隧道累计沉降' })
      expect(hitsEnabled.some((h) => h.docTitle.includes('v2'))).toBe(true)
      expect(hitsEnabled.some((h) => h.docTitle.includes('v1'))).toBe(false)
      expect(store.getDocument(personal.doc.id)).not.toBeNull()

      // Disable pack -> excluded from search and listDocuments (unless includeDisabledOrgPacks)
      const disabled = store.setOrgPackEnabled('ningbo-metro-pack', false)
      expect(disabled?.enabled).toBe(false)
      const hitsDisabled = store.search({ query: '盾构隧道累计沉降' })
      expect(hitsDisabled.some((h) => h.layer === 'org_pack')).toBe(false)

      // Re-enable -> searchable again
      store.setOrgPackEnabled('ningbo-metro-pack', true)
      const stats = store.getStats()
      expect(stats.orgPackDocs).toBe(1)
      expect(stats.orgPackCount).toBe(1)
      expect(stats.personalDocs).toBe(1)

      // Delete pack -> removes pack docs only, personal doc untouched
      const del = store.deleteOrgPack('ningbo-metro-pack')
      expect(del.deleted).toBe(true)
      expect(store.listOrgPacks()).toHaveLength(0)
      expect(store.getDocument(personal.doc.id)).not.toBeNull()
    } finally {
      store.close()
    }
  })

  it('validates .rwkb manifests and blocks path traversal or unsupported formats', () => {
    expect(sanitizeRwkbEntryPath('docs/rules/yinzhou.md')).toBe('docs/rules/yinzhou.md')
    expect(() => sanitizeRwkbEntryPath('../etc/passwd')).toThrow(/traversal/i)
    expect(() => sanitizeRwkbEntryPath('/abs/file.pdf')).toThrow(/Absolute/i)

    const valid = parseOrgPackManifest(
      JSON.stringify({
        schemaVersion: 1,
        packId: 'rw-org-2026',
        name: '企业监测标准包',
        version: '2026.1',
        documents: [{ path: 'docs/a.md', authorityTier: 'municipal' }]
      })
    )
    expect(valid.documents[0]!.path).toBe('docs/a.md')

    expect(() =>
      parseOrgPackManifest(
        JSON.stringify({
          schemaVersion: 1,
          packId: 'bad-pack',
          name: 'Bad',
          version: '1.0',
          documents: [{ path: 'bin/evil.exe' }]
        })
      )
    ).toThrow(/Unsupported document format/)
  })

  it('supports OpenAI-compatible embedding provider batching and L2 normalization', async () => {
    const provider = createOpenAiCompatibleEmbeddingProvider({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'bge-m3',
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { index: 1, embedding: [0, 3, 4] },
            { index: 0, embedding: [3, 4, 0] }
          ]
        })
      })) as unknown as typeof fetch
    })
    const vectors = await provider.embedBatch(['first', 'second'])
    expect(vectors).toHaveLength(2)
    expect(vectors[0]![0]).toBeCloseTo(0.6, 5)
    expect(vectors[0]![1]).toBeCloseTo(0.8, 5)
    expect(vectors[1]![1]).toBeCloseTo(0.6, 5)
    expect(vectors[1]![2]).toBeCloseTo(0.8, 5)
  })
})
