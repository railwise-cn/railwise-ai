import { posix } from 'node:path'
import {
  OrgKnowledgePackManifestV1,
  type OrgKnowledgePackDocEntryV1,
  type OrgKnowledgePackManifestV1 as OrgKnowledgePackManifest
} from '../contracts/knowledge-library.js'
import { detectLocalKnowledgeFormat } from './knowledge-indexer.js'

export const RWKB_MANIFEST_FILENAME = 'manifest.json'
export const RWKB_MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
export const RWKB_MAX_ENTRY_BYTES = 64 * 1024 * 1024

/**
 * Normalizes and validates a relative path inside a `.rwkb` ZIP archive,
 * rejecting absolute paths, drive prefixes, NUL bytes, and `..` traversal.
 */
export function sanitizeRwkbEntryPath(rawPath: string): string {
  const normalized = rawPath.replaceAll('\\', '/').trim()
  if (!normalized || normalized.includes('\0')) {
    throw new Error(`Invalid .rwkb entry path: ${rawPath}`)
  }
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized)) {
    throw new Error(`Absolute paths are not allowed inside .rwkb archives: ${rawPath}`)
  }
  const clean = posix.normalize(normalized).replace(/^\.\//, '')
  if (!clean || clean === '.' || clean === '..' || clean.startsWith('../') || clean.includes('/../')) {
    throw new Error(`Path traversal is not allowed inside .rwkb archives: ${rawPath}`)
  }
  return clean
}

export function parseOrgPackManifest(rawJson: string): OrgKnowledgePackManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (error) {
    throw new Error(
      `Invalid .rwkb manifest.json: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  const manifest = OrgKnowledgePackManifestV1.parse(parsed)
  const seenPaths = new Set<string>()
  const sanitizedDocs: OrgKnowledgePackDocEntryV1[] = manifest.documents.map((entry) => {
    const safePath = sanitizeRwkbEntryPath(entry.path)
    if (!detectLocalKnowledgeFormat(safePath)) {
      throw new Error(`Unsupported document format in .rwkb manifest: ${safePath}`)
    }
    if (seenPaths.has(safePath)) {
      throw new Error(`Duplicate document path in .rwkb manifest: ${safePath}`)
    }
    seenPaths.add(safePath)
    return {
      ...entry,
      path: safePath
    }
  })

  return {
    ...manifest,
    documents: sanitizedDocs
  }
}

export function buildOrgPackManifest(input: {
  packId: string
  name: string
  version: string
  organization?: string
  description?: string
  defaultAuthorityTier?: OrgKnowledgePackManifest['defaultAuthorityTier']
  regionTag?: string
  documents: OrgKnowledgePackDocEntryV1[]
}): OrgKnowledgePackManifest {
  return OrgKnowledgePackManifestV1.parse({
    schemaVersion: 1,
    packId: input.packId,
    name: input.name,
    version: input.version,
    organization: input.organization ?? '',
    description: input.description ?? '',
    defaultAuthorityTier: input.defaultAuthorityTier ?? 'internal',
    ...(input.regionTag?.trim() ? { regionTag: input.regionTag.trim() } : {}),
    createdAt: new Date().toISOString(),
    documents: input.documents.map((doc) => ({
      ...doc,
      path: sanitizeRwkbEntryPath(doc.path)
    }))
  })
}
