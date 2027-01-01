import { describe, expect, it } from 'vitest'
import {
  localKnowledgeDeletePayloadSchema,
  localKnowledgeDocChunksPayloadSchema,
  localKnowledgeImportFilesPayloadSchema,
  localKnowledgeListPayloadSchema,
  localKnowledgePageImagePayloadSchema,
  localKnowledgePickImportPayloadSchema,
  localKnowledgeSearchPayloadSchema,
  localKnowledgeUpdateMetaPayloadSchema
} from './app-ipc-schemas'

describe('v0.7.4 local knowledge IPC schemas', () => {
  it('accepts valid local knowledge payloads', () => {
    expect(localKnowledgeListPayloadSchema.parse({})).toEqual({})
    expect(
      localKnowledgeListPayloadSchema.parse({
        layer: 'local_project',
        projectId: 'proj-1',
        authorityTier: 'district'
      })
    ).toEqual({
      layer: 'local_project',
      projectId: 'proj-1',
      authorityTier: 'district'
    })

    expect(
      localKnowledgePickImportPayloadSchema.parse({
        layer: 'local_personal',
        allowFolders: true,
        authorityTier: 'municipal',
        regionTag: '宁波市'
      })
    ).toMatchObject({ layer: 'local_personal', allowFolders: true })

    expect(
      localKnowledgeImportFilesPayloadSchema.parse({
        paths: ['/tmp/spec.pdf'],
        layer: 'local_project',
        projectId: 'proj-1'
      })
    ).toMatchObject({ paths: ['/tmp/spec.pdf'] })

    expect(
      localKnowledgeUpdateMetaPayloadSchema.parse({
        docId: 'lk_123',
        authorityTier: 'district',
        regionTag: '宁波市鄞州区',
        standardCode: null
      })
    ).toMatchObject({ docId: 'lk_123', standardCode: null })

    expect(localKnowledgeDeletePayloadSchema.parse({ docId: 'lk_123' })).toEqual({ docId: 'lk_123' })

    expect(
      localKnowledgeSearchPayloadSchema.parse({
        query: '基坑隆起',
        projectRegion: '上海市',
        limit: 12
      })
    ).toMatchObject({ query: '基坑隆起', limit: 12 })

    expect(
      localKnowledgeDocChunksPayloadSchema.parse({
        docId: 'lk_123',
        pageNumber: 3,
        limit: 20,
        offset: 0
      })
    ).toMatchObject({ docId: 'lk_123', pageNumber: 3 })

    expect(
      localKnowledgePageImagePayloadSchema.parse({
        docId: 'lk_123',
        pageNumber: 2,
        scale: 1.5
      })
    ).toMatchObject({ docId: 'lk_123', pageNumber: 2, scale: 1.5 })
  })

  it('rejects out-of-range scales, empty queries, and unknown fields', () => {
    expect(() =>
      localKnowledgePageImagePayloadSchema.parse({ docId: 'lk_123', pageNumber: 0 })
    ).toThrow()
    expect(() =>
      localKnowledgePageImagePayloadSchema.parse({ docId: 'lk_123', pageNumber: 1, scale: 5 })
    ).toThrow()
    expect(() =>
      localKnowledgeSearchPayloadSchema.parse({ query: '   ' })
    ).toThrow()
    expect(() =>
      localKnowledgeImportFilesPayloadSchema.parse({ paths: [], layer: 'local_personal' })
    ).toThrow()
    expect(() =>
      localKnowledgeListPayloadSchema.parse({ layer: 'local_personal', extra: true })
    ).toThrow()
  })
})
