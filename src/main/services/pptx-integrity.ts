import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { DOMParser, XMLSerializer, type Element, type Node } from '@xmldom/xmldom'
import JSZip from 'jszip'
import type { PptxImportReport, PptxSourceObject } from '../../shared/pptx-document'

const MAX_BYTES = 200 * 1024 * 1024
const MAX_XML_BYTES = 64 * 1024 * 1024
const MAX_INFLATED_BYTES = 512 * 1024 * 1024
/** ±2px EMU rounding tolerance (1px @ 96dpi = 9525 EMU) for serializer float->EMU conversion. */
const EMU_ROUNDING_TOLERANCE = 19_050
const OBJECT_TAGS = new Set(['sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp', 'contentPart', 'AlternateContent'])
const PROTECTED_PARTS = /^ppt\/(?:diagrams|activeX|slideMasters|slideLayouts|theme)\/|^ppt\/vbaProject\./
const EMU_COORD_ELEMENTS = new Set(['off', 'ext', 'chOff', 'chExt'])
const EMU_COORD_ATTRS = new Set(['x', 'y', 'cx', 'cy'])
const MAX_SOURCE_INSPECTION_CACHE = 16
const sourceInspectionCache = new Map<string, PptxPackageInspection>()

type Relationship = { id: string; type: string; target: string; external: boolean }
type XmlDocument = ReturnType<DOMParser['parseFromString']>
export type PptxPackageInspection = {
  report: PptxImportReport
  slideParts: string[]
  /** Object XML and unsupported package parts are fingerprinted, never flattened. */
  protectedFingerprints: Record<string, string>
  slideText: string[]
  mediaDigests: Record<string, string>
}

function hash(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

function children(node: Node): Element[] {
  return Array.from(node.childNodes).filter((item): item is Element => item.nodeType === 1)
}

function descendants(node: Node, localName?: string): Element[] {
  const result: Element[] = []
  const pending = children(node).reverse()
  while (pending.length) {
    const current = pending.pop()!
    if (!localName || current.localName === localName) result.push(current)
    pending.push(...children(current).reverse())
  }
  return result
}

function parseXml(xml: string, path: string): XmlDocument {
  if (Buffer.byteLength(xml) > MAX_XML_BYTES || /<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new Error(`Unsafe or oversized XML part: ${path}.`)
  }
  const document = new DOMParser({ onError: (level, message) => {
    if (level !== 'warning') throw new Error(`${path}: ${message}`)
  } }).parseFromString(xml, 'application/xml')
  if (!document.documentElement) throw new Error(`Empty XML part: ${path}.`)
  return document
}

/** Namespace-prefix and attribute-order independent fingerprint with ±2px EMU rounding tolerance. */
function canonical(node: Node): string {
  if (node.nodeType === 3 || node.nodeType === 4) return JSON.stringify(node.nodeValue)
  if (node.nodeType !== 1) return ''
  const element = node as Element
  const isEmuCoord = EMU_COORD_ELEMENTS.has(element.localName ?? '')
  const attrs = Array.from(element.attributes)
    .filter((attribute) => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/' && attribute.name !== 'xmlns')
    .map((attribute) => {
      let value = attribute.value
      if (isEmuCoord && EMU_COORD_ATTRS.has(attribute.localName ?? '')) {
        const numeric = Number(value)
        if (Number.isFinite(numeric)) {
          value = String(Math.round(numeric / EMU_ROUNDING_TOLERANCE) * EMU_ROUNDING_TOLERANCE)
        }
      }
      return [`${attribute.namespaceURI ?? ''}:${attribute.localName}`, value]
    })
    .sort((a, b) => a[0].localeCompare(b[0]))
  const content = Array.from(element.childNodes).filter((item) =>
    item.nodeType !== 3 || Boolean(item.nodeValue?.trim())
  ).map(canonical)
  return JSON.stringify([element.namespaceURI ?? '', element.localName, attrs, content])
}

function targetPart(owner: string, target: string): string {
  if (!target || target.includes('\\') || target.includes('\0') || /^[a-z]+:/i.test(target)) {
    throw new Error(`Unsafe OOXML relationship target: ${target}.`)
  }
  const path = target.startsWith('/')
    ? posix.normalize(target.slice(1))
    : posix.normalize(posix.join(posix.dirname(owner), target))
  if (path.startsWith('../') || path === '..') throw new Error('OOXML relationship escapes its package.')
  return path
}

function relations(document: XmlDocument): Relationship[] {
  return descendants(document, 'Relationship').map((element) => ({
    id: element.getAttribute('Id') ?? '',
    type: element.getAttribute('Type') ?? '',
    target: element.getAttribute('Target') ?? '',
    external: element.getAttribute('TargetMode') === 'External'
  }))
}

function relationshipPath(owner: string): string {
  return `${posix.dirname(owner)}/_rels/${posix.basename(owner)}.rels`
}

function objectType(element: Element): { type: string; reason?: string } {
  if (element.localName === 'grpSp') return { type: 'group' }
  if (descendants(element).some((item) => ['videoFile', 'audioFile', 'wavAudioFile', 'model3d', 'scene3d', 'sp3d'].includes(item.localName ?? ''))) {
    return { type: 'advanced-media', reason: 'Media and 3D effects retain their original OOXML and cannot be directly edited.' }
  }
  // Dynamic fields (<a:fld>, e.g. slide numbers, dates, footers) are normal editable text
  // shapes in modern decks and must not block editing, reordering, or deleting slides.
  if (element.localName === 'pic') return { type: 'image' }
  if (element.localName === 'cxnSp') return { type: 'connector' }
  if (element.localName === 'AlternateContent') return { type: 'alternate-content', reason: 'AlternateContent requires original OOXML preservation.' }
  if (element.localName === 'contentPart') return { type: 'content-part', reason: 'External content part is not directly editable.' }
  if (descendants(element, 'oleObj').length) return { type: 'embedded-object', reason: 'Embedded Office objects are protected.' }
  if (descendants(element, 'relIds').length) return { type: 'smart-art', reason: 'SmartArt must retain its original diagram data and drawing.' }
  if (descendants(element, 'tbl').length) return { type: 'table' }
  if (descendants(element, 'chart').length) return { type: 'chart' }
  if (element.localName === 'graphicFrame') return { type: 'graphic-frame', reason: 'Unknown graphic frame payload is protected.' }
  if (descendants(element, 't').length || descendants(element, 'fld').length) return { type: 'text' }
  return { type: 'shape' }
}

type ParsedPptxContext = {
  zip: JSZip
  xmlCache: Map<string, XmlDocument>
  inspection: PptxPackageInspection
}

async function inspectPptxZipInternal(
  zip: JSZip,
  bytes: Buffer
): Promise<ParsedPptxContext> {
  const names = Object.keys(zip.files).filter((name) => !zip.files[name].dir)
  if (names.length > 20_000) throw new Error('PPTX contains too many parts.')
  let inflatedBytes = 0
  for (const file of Object.values(zip.files)) {
    const size = (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0
    inflatedBytes += size
    if (size > MAX_INFLATED_BYTES || inflatedBytes > MAX_INFLATED_BYTES) throw new Error('PPTX exceeds the expanded size limit.')
  }
  const xmlCache = new Map<string, XmlDocument>()
  const readXml = async (path: string): Promise<XmlDocument> => {
    const cached = xmlCache.get(path)
    if (cached) return cached
    const file = zip.file(path)
    if (!file) throw new Error(`Missing OOXML part: ${path}.`)
    const parsed = parseXml(await file.async('string'), path)
    xmlCache.set(path, parsed)
    return parsed
  }
  const presentation = await readXml('ppt/presentation.xml')
  const presentationRelationships = relations(await readXml('ppt/_rels/presentation.xml.rels'))
  const slideIds = descendants(presentation, 'sldId')
  const slideParts = slideIds.map((slide) => {
    const id = slide.getAttribute('r:id') ?? Array.from(slide.attributes).find((a) => a.localName === 'id' && a.prefix)?.value
    const relationship = presentationRelationships.find((item) => item.id === id)
    if (!relationship || relationship.external || !relationship.type.endsWith('/slide')) throw new Error('Invalid slide relationship in presentation.')
    return targetPart('ppt/presentation.xml', relationship.target)
  })
  if (!slideParts.length || slideParts.length > 500 || new Set(slideParts).size !== slideParts.length) {
    throw new Error('PPTX contains no slides, duplicate slides, or more than 500 slides.')
  }
  const size = descendants(presentation, 'sldSz')[0]
  const width = size ? Number(size.getAttribute('cx')) / 9525 : 1280
  const height = size ? Number(size.getAttribute('cy')) / 9525 : 720
  const report: PptxImportReport = {
    sourceSha256: hash(bytes), sourceBytes: bytes.length,
    sourceSlideCount: slideParts.length, importedSlideCount: slideParts.length,
    backend: 'pptx-vanilla-viewer', backendVersion: '3.80.0', status: 'complete',
    pages: [], objects: [], warnings: [], errors: [], generatedAt: Date.now()
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    report.errors.push('Invalid slide canvas geometry.')
  }
  const protectedFingerprints: Record<string, string> = {}
  const mediaDigests: Record<string, string> = {}
  for (const path of names.filter((name) => name.startsWith('ppt/media/'))) {
    mediaDigests[path] = hash(await zip.file(path)!.async('uint8array'))
  }
  // Parse every XML payload, not just the presentation shell: malformed chart,
  // table-style or notes XML must not be committed as a valid native export.
  for (const path of names.filter((name) => /\.xml$|\.rels$/i.test(name))) {
    const xml = await readXml(path)
    if (!path.endsWith('.rels')) continue
    const owner = path === '_rels/.rels' ? '' : path.replace(/(^|\/)_rels\//, '$1').slice(0, -'.rels'.length)
    const ids = new Set<string>()
    for (const relationship of relations(xml)) {
      if (!relationship.id || ids.has(relationship.id) || !relationship.target) {
        report.errors.push(`Malformed or duplicate relationship in ${path}.`)
      }
      ids.add(relationship.id)
      if (!relationship.external && !zip.file(targetPart(owner, relationship.target))) {
        report.errors.push(`Missing resource from ${path}: ${relationship.target}.`)
      }
    }
  }
  const slideText: string[] = []
  for (const [pageIndex, part] of slideParts.entries()) {
    const document = await readXml(part)
    const root = document.documentElement!
    const warnings: string[] = []
    const relPath = relationshipPath(part)
    const relationships = zip.file(relPath) ? relations(await readXml(relPath)) : []
    for (const relationship of relationships) {
      if (!relationship.external && !zip.file(targetPart(part, relationship.target))) {
        report.errors.push(`Slide ${pageIndex + 1}: missing resource ${relationship.target}.`)
      }
      if (relationship.external && /\/(image|audio|video|media)$/.test(relationship.type)) {
        warnings.push(`External media blocked: ${relationship.target}.`)
      }
    }
    slideText.push(descendants(root, 't').map((item) => item.textContent ?? '').join('\n'))
    const spTree = descendants(root, 'spTree')[0]
    const objects = spTree ? descendants(spTree).filter((element) => {
      if (!OBJECT_TAGS.has(element.localName ?? '')) return false
      let parent = element.parentNode
      while (parent && parent !== spTree) {
        if (parent.nodeType === 1 && (parent as Element).localName === 'AlternateContent') return false
        parent = parent.parentNode
      }
      return true
    }) : []
    const ids = new Set<string>()
    const pageObjects: PptxSourceObject[] = []
    for (const [objectIndex, element] of objects.entries()) {
      const nv = descendants(element, 'cNvPr')[0]
      const sourceId = nv?.getAttribute('id') || `anonymous-${objectIndex}`
      if (ids.has(sourceId)) report.errors.push(`Slide ${pageIndex + 1}: duplicate object ID ${sourceId}.`)
      ids.add(sourceId)
      const type = objectType(element)
      const object: PptxSourceObject = {
        id: sourceId, pageIndex, sourcePart: part, name: nv?.getAttribute('name') ?? undefined,
        type: type.type, support: type.reason ? 'protected' : 'editable',
        ...(type.reason ? { reason: type.reason } : {}),
        text: descendants(element, 't').map((item) => item.textContent ?? '').join('\n'),
        fonts: [...new Set(descendants(element).filter((item) => ['latin', 'ea', 'cs'].includes(item.localName ?? '')).map((item) => item.getAttribute('typeface') || '').filter(Boolean))],
        textRunCount: descendants(element, 'r').length,
        ...(type.type === 'table' ? { table: {
          rows: descendants(element, 'tr').length,
          columns: descendants(element, 'gridCol').length,
          mergedCells: descendants(element, 'tc').filter((cell) => ['gridSpan', 'rowSpan', 'hMerge', 'vMerge'].some((attr) => cell.hasAttribute(attr))).length
        } } : {})
      }
      const xfrm = descendants(element, 'xfrm')[0]
      if (xfrm) {
        const off = children(xfrm).find((item) => item.localName === 'off')
        const ext = children(xfrm).find((item) => item.localName === 'ext')
        if (off && ext) {
          object.geometry = { x: Number(off.getAttribute('x')) / 9525, y: Number(off.getAttribute('y')) / 9525,
            width: Number(ext.getAttribute('cx')) / 9525, height: Number(ext.getAttribute('cy')) / 9525,
            rotation: Number(xfrm.getAttribute('rot') || 0) / 60000 }
          if (Object.values(object.geometry).some((number) => !Number.isFinite(number))) {
            object.support = 'failed'; object.reason = 'Invalid object geometry.'
            report.errors.push(`Slide ${pageIndex + 1}, object ${sourceId}: invalid geometry.`)
          } else if (object.geometry.x > width || object.geometry.y > height || object.geometry.x + object.geometry.width < 0 || object.geometry.y + object.geometry.height < 0) {
            warnings.push(`Object ${sourceId} is outside the canvas (group-local coordinates may differ).`)
          }
        }
      }
      if (type.reason) protectedFingerprints[`object:${part}#${sourceId}`] = hash(canonical(element))
      for (const node of [element, ...descendants(element)]) {
        for (const attribute of Array.from(node.attributes)) {
          if (attribute.namespaceURI?.endsWith('/relationships') || attribute.prefix === 'r') {
            const relationship = relationships.find((item) => item.id === attribute.value)
            if (!relationship) {
              report.errors.push(`Slide ${pageIndex + 1}, object ${sourceId}: missing relationship ${attribute.value}.`)
            } else if (type.reason && !relationship.external) {
              const path = targetPart(part, relationship.target)
              const content = await zip.file(path)?.async('uint8array')
              if (content) protectedFingerprints[`part:${path}`] = /\.xml$/i.test(path)
                ? hash(canonical(parseXml(Buffer.from(content).toString('utf8'), path).documentElement!)) : hash(content)
            }
          }
        }
      }
      pageObjects.push(object)
      if (report.objects.length + pageObjects.length > 30_000) throw new Error('PPTX exceeds the 30,000 object limit.')
    }
      if (descendants(root, 'timing').length > 0) {
        warnings.push('Animations are present on this slide.')
      }
    report.objects.push(...pageObjects)
    report.pages.push({ pageIndex, sourceName: part, width, height, objectCount: pageObjects.length,
      editableObjectCount: pageObjects.filter((item) => item.support === 'editable').length,
      protectedObjectCount: pageObjects.filter((item) => item.support === 'protected').length,
      failedObjectCount: pageObjects.filter((item) => item.support === 'failed').length, warnings })
    report.warnings.push(...warnings.map((warning) => `Slide ${pageIndex + 1}: ${warning}`))
  }
  for (const path of names.filter((name) => PROTECTED_PARTS.test(name))) {
    const content = await zip.file(path)!.async('uint8array')
    if (/\.xml$|\.rels$/i.test(path)) {
      const parsed = xmlCache.get(path) ?? parseXml(Buffer.from(content).toString('utf8'), path)
      protectedFingerprints[`part:${path}`] = hash(canonical(parsed.documentElement!))
    } else {
      protectedFingerprints[`part:${path}`] = hash(content)
    }
  }
  report.status = report.errors.length ? 'blocked'
    : report.warnings.length || report.objects.some((object) => object.support === 'protected') ? 'partial' : 'complete'
  return { zip, xmlCache, inspection: { report, slideParts, protectedFingerprints, slideText, mediaDigests } }
}

export async function inspectPptxPackage(input: Uint8Array): Promise<PptxPackageInspection> {
  const bytes = Buffer.from(input)
  if (!bytes.length || bytes.length > MAX_BYTES) throw new Error('PPTX exceeds the 200 MiB size limit.')
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: false, createFolders: false })
  return (await inspectPptxZipInternal(zip, bytes)).inspection
}

async function inspectSourceCached(sourceBytes: Buffer): Promise<{ zip: JSZip; xmlCache: Map<string, XmlDocument>; inspection: PptxPackageInspection }> {
  const digest = hash(sourceBytes)
  const cached = sourceInspectionCache.get(digest)
  const zip = await JSZip.loadAsync(sourceBytes, { checkCRC32: false, createFolders: false })
  if (cached) {
    sourceInspectionCache.delete(digest)
    sourceInspectionCache.set(digest, cached)
    return { zip, xmlCache: new Map(), inspection: cached }
  }
  const ctx = await inspectPptxZipInternal(zip, sourceBytes)
  sourceInspectionCache.set(digest, ctx.inspection)
  while (sourceInspectionCache.size > MAX_SOURCE_INSPECTION_CACHE) {
    const oldest = sourceInspectionCache.keys().next().value
    if (oldest === undefined) break
    sourceInspectionCache.delete(oldest)
  }
  return ctx
}

function assertProtectedFingerprintsMatch(
  source: PptxPackageInspection,
  candidate: PptxPackageInspection
): void {
  if (candidate.report.errors.length) {
    throw new Error(`PPTX semantic validation failed: ${candidate.report.errors.join(' ')}`)
  }
  const candidateObjectDigests = new Set(
    Object.entries(candidate.protectedFingerprints)
      .filter(([k]) => k.startsWith('object:'))
      .map(([, v]) => v)
  )
  for (const [key, digest] of Object.entries(source.protectedFingerprints)) {
    if (candidate.protectedFingerprints[key] === digest) continue
    // Allow reordered/renumbered slides where a protected object keeps its exact canonical XML digest on another slide part.
    if (key.startsWith('object:') && candidateObjectDigests.has(digest)) continue
    throw new Error(`PPTX protected content changed or disappeared: ${key}. The original and previous revision were preserved.`)
  }
}

/** Reparse actual exported bytes; protected payloads must survive unchanged. */
export async function validatePptxRoundTrip(sourceBytes: Uint8Array, candidateBytes: Uint8Array): Promise<PptxPackageInspection> {
  const [source, candidate] = await Promise.all([inspectPptxPackage(sourceBytes), inspectPptxPackage(candidateBytes)])
  assertProtectedFingerprintsMatch(source, candidate)
  return candidate
}

/**
 * Single-pass preserve + validate for save/export hot paths.
 * Avoids 7x ZIP / 4x XML reparses by reusing already-loaded ZIP & XML caches.
 */
export async function preserveAndValidatePptxBytes(
  sourceBytes: Uint8Array,
  candidateBytes: Uint8Array,
  options?: { expectedSlideCount?: number }
): Promise<{ bytes: Buffer; inspection: PptxPackageInspection }> {
  const srcBuf = Buffer.from(sourceBytes)
  const candBuf = Buffer.from(candidateBytes)
  if (!candBuf.length || candBuf.length > MAX_BYTES) {
    throw new Error('PPTX exceeds the 200 MiB size limit.')
  }
  const [srcCtx, candZip] = await Promise.all([
    inspectSourceCached(srcBuf),
    JSZip.loadAsync(candBuf, { checkCRC32: true, createFolders: false })
  ])
  const candCtx = await inspectPptxZipInternal(candZip, candBuf)
  const source = srcCtx.inspection
  const original = srcCtx.zip
  const candidate = candCtx.zip
  const getOrigXml = async (path: string): Promise<XmlDocument> => {
    const existing = srcCtx.xmlCache.get(path)
    if (existing) return existing
    const parsed = parseXml(await original.file(path)!.async('string'), path)
    srcCtx.xmlCache.set(path, parsed)
    return parsed
  }
  const getCandXml = async (path: string): Promise<XmlDocument> => {
    const existing = candCtx.xmlCache.get(path)
    if (existing) return existing
    const parsed = parseXml(await candidate.file(path)!.async('string'), path)
    candCtx.xmlCache.set(path, parsed)
    return parsed
  }

  let changed = false
  for (const key of Object.keys(source.protectedFingerprints).filter((key) => key.startsWith('part:'))) {
    const path = key.slice('part:'.length)
    const origBytes = await original.file(path)!.async('uint8array')
    const existing = await candidate.file(path)?.async('uint8array')
    if (!existing || !Buffer.from(existing).equals(Buffer.from(origBytes))) {
      candidate.file(path, origBytes)
      candCtx.xmlCache.delete(path)
      changed = true
    }
  }
  const serializer = new XMLSerializer()
  const originalTypes = await getOrigXml('[Content_Types].xml')
  if (!candidate.file('[Content_Types].xml')) throw new Error('Native export is missing content types.')
  const candidateTypes = await getCandXml('[Content_Types].xml')
  const protectedPaths = new Set(Object.keys(source.protectedFingerprints).filter((key) => key.startsWith('part:')).map((key) => key.slice('part:'.length)))
  for (const definition of children(originalTypes.documentElement!)) {
    const partName = definition.getAttribute('PartName')
    const extension = definition.getAttribute('Extension')
    if (partName && !protectedPaths.has(partName.replace(/^\//, ''))) continue
    if (!partName && !extension) continue
    const current = children(candidateTypes.documentElement!).find((node) =>
      partName ? node.getAttribute('PartName') === partName : node.getAttribute('Extension') === extension)
    if (!current) { candidateTypes.documentElement!.appendChild(candidateTypes.importNode(definition, true)); changed = true }
    else if (partName && current.getAttribute('ContentType') !== definition.getAttribute('ContentType')) {
      throw new Error(`Protected OOXML content type changed: ${partName}.`)
    }
  }
  const candidateSlideDocs = new Map<string, XmlDocument>()
  for (const candPart of Object.keys(candidate.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))) {
    candidateSlideDocs.set(candPart, await getCandXml(candPart))
  }
  for (const part of source.slideParts) {
    const objects = source.report.objects.filter((object) => object.sourcePart === part && object.support === 'protected')
    if (!objects.length) continue
    const originalDoc = await getOrigXml(part)
    let targetPartName = part
    let candidateFile = candidate.file(targetPartName)
    if (!candidateFile) {
      // Support slide reorder/renumbering: locate the candidate slide that still hosts these protected object IDs.
      const matched = [...candidateSlideDocs.entries()].find(([, doc]) => {
        const tree = descendants(doc, 'spTree')[0]
        if (!tree) return false
        return objects.every((obj) =>
          descendants(tree).some((node) => OBJECT_TAGS.has(node.localName ?? '') && descendants(node, 'cNvPr')[0]?.getAttribute('id') === obj.id)
        )
      })
      if (matched) {
        targetPartName = matched[0]
        candidateFile = candidate.file(targetPartName)
      }
    }
    if (!candidateFile) throw new Error(`Protected slide ${part} was removed; explicit protected-page replacement is required.`)
    const candidateDoc = await getCandXml(targetPartName)
    const originalTree = descendants(originalDoc, 'spTree')[0]
    const candidateTree = descendants(candidateDoc, 'spTree')[0]
    if (!originalTree || !candidateTree) throw new Error(`Missing object tree in protected slide ${targetPartName}.`)
    const relPath = relationshipPath(part)
    const targetRelPath = relationshipPath(targetPartName)
    const originalRels = original.file(relPath) ? await getOrigXml(relPath) : undefined
    let candidateRels = candidate.file(targetRelPath) ? await getCandXml(targetRelPath) : undefined
    let slideChanged = false
    for (const object of objects) {
      const sourceNode = descendants(originalTree).find((node) => OBJECT_TAGS.has(node.localName ?? '') && descendants(node, 'cNvPr')[0]?.getAttribute('id') === object.id)
      if (!sourceNode) throw new Error(`Protected source object ${part}#${object.id} is unavailable.`)
      const existing = descendants(candidateTree).find((node) => OBJECT_TAGS.has(node.localName ?? '') && descendants(node, 'cNvPr')[0]?.getAttribute('id') === object.id)
      const originalParent = sourceNode.parentNode as Element
      let destinationParent: Element = candidateTree
      if (originalParent.localName === 'grpSp') {
        const parentId = descendants(originalParent, 'cNvPr')[0]?.getAttribute('id')
        const parent = descendants(candidateTree, 'grpSp').find((node) => descendants(node, 'cNvPr')[0]?.getAttribute('id') === parentId)
        if (!parent) throw new Error(`Protected object parent ${parentId} was removed.`)
        destinationParent = parent
      }
      if (existing && objectType(existing).type !== object.type) {
        throw new Error(`Protected object ${part}#${object.id} was replaced with another object type.`)
      }
      if (!existing || canonical(existing) !== canonical(sourceNode)) {
        const restored = candidateDoc.importNode(sourceNode, true)
        if (existing) existing.parentNode!.replaceChild(restored, existing)
        else {
          const nextSiblingIds = children(originalParent).slice(children(originalParent).indexOf(sourceNode) + 1)
            .map((node) => descendants(node, 'cNvPr')[0]?.getAttribute('id')).filter(Boolean)
          const next = children(destinationParent).find((node) => nextSiblingIds.includes(descendants(node, 'cNvPr')[0]?.getAttribute('id')))
          destinationParent.insertBefore(restored, next ?? null)
        }
        changed = true
        slideChanged = true
      }
      for (const node of [sourceNode, ...descendants(sourceNode)]) {
        for (const attribute of Array.from(node.attributes).filter((attr) => attr.namespaceURI?.endsWith('/relationships') || attr.prefix === 'r')) {
          const sourceRel = originalRels && descendants(originalRels, 'Relationship').find((rel) => rel.getAttribute('Id') === attribute.value)
          if (!sourceRel) continue
          if (!candidateRels) candidateRels = parseXml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>', targetRelPath)
          const currentRel = descendants(candidateRels, 'Relationship').find((rel) => rel.getAttribute('Id') === attribute.value)
          if (currentRel && canonical(currentRel) !== canonical(sourceRel)) throw new Error(`Protected relationship ${targetPartName}#${attribute.value} conflicts with an edited object.`)
          if (!currentRel) { candidateRels.documentElement!.appendChild(candidateRels.importNode(sourceRel, true)); changed = true; slideChanged = true }
        }
      }
    }
    if (slideChanged) {
      candidate.file(targetPartName, serializer.serializeToString(candidateDoc))
      if (candidateRels) candidate.file(targetRelPath, serializer.serializeToString(candidateRels))
    }
  }

  let finalBytes: Buffer
  let finalInspection: PptxPackageInspection
  if (changed) {
    candidate.file('[Content_Types].xml', serializer.serializeToString(candidateTypes))
    finalBytes = await candidate.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    const recheckedZip = await JSZip.loadAsync(finalBytes, { checkCRC32: false, createFolders: false })
    finalInspection = (await inspectPptxZipInternal(recheckedZip, finalBytes)).inspection
  } else {
    finalBytes = candBuf
    finalInspection = candCtx.inspection
  }
  assertProtectedFingerprintsMatch(source, finalInspection)
  if (
    options?.expectedSlideCount !== undefined &&
    finalInspection.slideParts.length !== options.expectedSlideCount
  ) {
    throw new Error(
      `PowerPoint slide count mismatch: expected ${options.expectedSlideCount}, found ${finalInspection.slideParts.length}.`
    )
  }
  return { bytes: finalBytes, inspection: finalInspection }
}

/**
 * The editor owns ordinary shapes; immutable source objects and supporting
 * parts remain owned by OOXML. Restore those parts before validating the
 * native output, because general-purpose serializers can clear cached fields
 * in masters or omit opaque SmartArt while editing an unrelated title.
 * A removed page/parent is rejected rather than silently re-created.
 */
export async function preserveProtectedPptxContent(sourceBytes: Uint8Array, candidateBytes: Uint8Array): Promise<Buffer> {
  const { bytes } = await preserveAndValidatePptxBytes(sourceBytes, candidateBytes)
  return bytes
}
