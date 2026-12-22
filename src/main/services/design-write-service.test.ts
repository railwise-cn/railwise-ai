import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDesignDocument } from '../../shared/design-document'
import { createMonitoringLayoutSchematicDoc } from '../../shared/survey-design-symbols'
import {
  formatDesignFigureManifestSidecarPath,
  parseSurveyPointManifest
} from '../../shared/survey-point-manifest'
import {
  readFigurePointManifestsForDocument,
  sanitizeDesignSvgForWrite,
  saveDesignAssetToWrite
} from './design-write-service'

const tempRoots: string[] = []
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

describe('saveDesignAssetToWrite', () => {
  afterEach(async () => {
    await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  })

  it('saves a validated PNG inside the Write workspace and returns a Markdown path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-design-write-'))
    tempRoots.push(root)
    await mkdir(join(root, 'reports'))
    const currentFilePath = join(root, 'reports', 'weekly.md')
    await writeFile(currentFilePath, '# Weekly\n')

    const result = await saveDesignAssetToWrite({
      workspaceRoot: root,
      currentFilePath,
      fileName: '../unsafe cover.png',
      dataBase64: ONE_PIXEL_PNG.toString('base64')
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.markdownPath).toMatch(/^\.\.\/img\/unsafe-cover-[a-f0-9]{8}\.png$/)
    expect(await readFile(result.path)).toEqual(ONE_PIXEL_PNG)
  })

  it('rejects non-PNG data', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-design-write-'))
    tempRoots.push(root)
    const currentFilePath = join(root, 'report.md')
    await writeFile(currentFilePath, '# Report\n')

    await expect(saveDesignAssetToWrite({
      workspaceRoot: root,
      currentFilePath,
      fileName: 'bad.png',
      dataBase64: Buffer.from('not a png').toString('base64')
    })).resolves.toEqual({
      ok: false,
      message: 'Design output is not a valid PNG image.'
    })
  })

  it('saves a sanitized vector SVG when format=svg or .svg filename is supplied', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-design-write-svg-'))
    tempRoots.push(root)
    await mkdir(join(root, 'plans'))
    const currentFilePath = join(root, 'plans', 'monitoring.md')
    await writeFile(currentFilePath, '# Monitoring Plan\n')

    const dirtySvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" onload="alert(1)">
  <script>alert('xss')</script>
  <rect x="0" y="0" width="200" height="100" fill="#FFFFFF" onclick="evil()"/>
  <a href="javascript:alert(2)"><text x="10" y="30">CP0-01</text></a>
</svg>`

    const result = await saveDesignAssetToWrite({
      workspaceRoot: root,
      currentFilePath,
      fileName: '控制网布设图.svg',
      format: 'svg',
      dataBase64: Buffer.from(dirtySvg, 'utf8').toString('base64')
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.markdownPath).toMatch(/^\.\.\/img\/控制网布设图-[a-f0-9]{8}\.svg$/)
    const written = await readFile(result.path, 'utf8')
    expect(written).toContain('<svg')
    expect(written).toContain('CP0-01')
    expect(written).not.toMatch(/<script/i)
    expect(written).not.toMatch(/\son\w+\s*=/i)
    expect(written).not.toMatch(/javascript:/i)
  })

  it('auto-detects .svg from fileName without requiring format field for strict IPC payloads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-design-write-svg-auto-'))
    tempRoots.push(root)
    const currentFilePath = join(root, 'plan.md')
    await writeFile(currentFilePath, '# Plan\n')

    const cleanSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>'
    const result = await saveDesignAssetToWrite({
      workspaceRoot: root,
      currentFilePath,
      fileName: 'section.svg',
      dataBase64: Buffer.from(cleanSvg, 'utf8').toString('base64')
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.markdownPath).toMatch(/^img\/section-[a-f0-9]{8}\.svg$/)
  })

  it('rejects non-SVG payloads when saving as SVG', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-design-write-svg-bad-'))
    tempRoots.push(root)
    const currentFilePath = join(root, 'plan.md')
    await writeFile(currentFilePath, '# Plan\n')

    await expect(saveDesignAssetToWrite({
      workspaceRoot: root,
      currentFilePath,
      fileName: 'broken.svg',
      format: 'svg',
      dataBase64: Buffer.from('<html><body>not svg</body></html>', 'utf8').toString('base64')
    })).resolves.toEqual({
      ok: false,
      message: 'Design output is not a valid SVG image.'
    })
  })

  it('strips nested script tags and event handlers cleanly in sanitizeDesignSvgForWrite', () => {
    const smuggled = '<svg><scr<script>ipt>alert(1)</script><rect onpointerover="bad()" width="10" height="10"/><foreignObject><div>hi</div></foreignObject></svg>'
    const clean = sanitizeDesignSvgForWrite(smuggled)
    expect(clean).not.toMatch(/<script/i)
    expect(clean).not.toMatch(/onpointerover/i)
    expect(clean).not.toMatch(/foreignObject/i)
    expect(clean).toContain('<rect width="10" height="10"/>')
  })

  it('writes deterministic .points.json sidecar and design-figure marker when designDocument has survey points', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-design-manifest-'))
    tempRoots.push(root)
    await mkdir(join(root, 'schemes'))
    const currentFilePath = join(root, 'schemes', 'dibao.md')
    await writeFile(currentFilePath, '# 监测方案\n')

    const designDoc = createMonitoringLayoutSchematicDoc({ title: '监测布点平面图', scale: 500 })
    const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#FFFFFF"/></svg>'

    const result = await saveDesignAssetToWrite({
      workspaceRoot: root,
      currentFilePath,
      fileName: 'monitoring-layout.svg',
      format: 'svg',
      dataBase64: Buffer.from(svgMarkup, 'utf8').toString('base64'),
      designDocument: designDoc,
      designPageId: designDoc.pages[0]!.id,
      scaleDenominator: 500
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.pointCount).toBe(10)
    expect(result.manifestPath).toBe(formatDesignFigureManifestSidecarPath(result.path))
    expect(result.manifestMarkdownPath).toMatch(/^\.\.\/img\/monitoring-layout-[a-f0-9]{8}\.points\.json$/)
    expect(result.manifestSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(result.figureMarker).toContain('<!-- design-figure:')
    expect(result.figureMarker).toContain(`manifest=${result.manifestMarkdownPath}`)

    const sidecarRaw = JSON.parse(await readFile(result.manifestPath!, 'utf8'))
    const parsed = parseSurveyPointManifest(sidecarRaw)
    expect(parsed).not.toBeNull()
    expect(parsed!.points).toHaveLength(10)
    expect(parsed!.sourceFigurePath).toBe(result.markdownPath)
    expect(parsed!.sha256).toBe(result.manifestSha256)

    // Consume back via readFigurePointManifestsForDocument
    const markdown = [
      '# 监测方案',
      result.figureMarker!,
      `![图：监测布点平面图](${result.markdownPath})`
    ].join('\n')
    const loaded = await readFigurePointManifestsForDocument(currentFilePath, root, markdown)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]).toMatchObject({
      status: 'loaded',
      sha256Mismatch: false,
      manifestPath: result.manifestMarkdownPath
    })
    expect(loaded[0]!.manifest?.points).toHaveLength(10)
  })

  it('auto-loads designDocumentId from .workwise/design and skips sidecar when zero survey points exist', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-design-manifest-id-'))
    tempRoots.push(root)
    const currentFilePath = join(root, 'plan.md')
    await writeFile(currentFilePath, '# Plan\n')

    const designDir = join(root, '.workwise', 'design')
    await mkdir(designDir, { recursive: true })
    const monDoc = createMonitoringLayoutSchematicDoc()
    await writeFile(join(designDir, `${monDoc.id}.json`), JSON.stringify(monDoc))

    const emptyDoc = createDesignDocument({ name: 'Blank' })
    await writeFile(join(designDir, `${emptyDoc.id}.json`), JSON.stringify(emptyDoc))

    const cleanSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100"/></svg>'
    const withPoints = await saveDesignAssetToWrite({
      workspaceRoot: root,
      currentFilePath,
      fileName: 'layout.svg',
      dataBase64: Buffer.from(cleanSvg, 'utf8').toString('base64'),
      designDocumentId: monDoc.id
    })
    expect(withPoints.ok).toBe(true)
    if (!withPoints.ok) return
    expect(withPoints.manifestPath).toBeTruthy()
    expect(withPoints.pointCount).toBe(10)

    const withoutPoints = await saveDesignAssetToWrite({
      workspaceRoot: root,
      currentFilePath,
      fileName: 'blank.svg',
      dataBase64: Buffer.from(cleanSvg, 'utf8').toString('base64'),
      designDocumentId: emptyDoc.id
    })
    expect(withoutPoints.ok).toBe(true)
    if (!withoutPoints.ok) return
    expect(withoutPoints.manifestPath).toBeUndefined()
    expect(withoutPoints.figureMarker).toBeUndefined()
  })

  it('handles legacy markers, missing manifests, sha256 drift, symlinks, and path traversal safely in readFigurePointManifestsForDocument', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workwise-design-manifest-read-'))
    const outside = await mkdtemp(join(tmpdir(), 'workwise-design-outside-'))
    tempRoots.push(root, outside)

    const currentFilePath = join(root, 'scheme.md')
    await writeFile(currentFilePath, '# Scheme\n')
    await mkdir(join(root, 'img'), { recursive: true })

    const outsideSecret = join(outside, 'secret.points.json')
    await writeFile(outsideSecret, '{}')
    await symlink(outsideSecret, join(root, 'img', 'link.points.json'))

    const badJsonPath = join(root, 'img', 'broken.points.json')
    await writeFile(badJsonPath, '{"schemaVersion":999}')

    const markdown = [
      '<!-- railwise-design-ref: docId=legacy_no_sidecar page=p1 -->',
      '![图：旧图无侧车](img/old-only.svg)',
      '<!-- design-figure: docId=d_missing manifest=img/missing.points.json -->',
      '<!-- design-figure: docId=d_escape manifest=../../etc/passwd -->',
      '<!-- design-figure: docId=d_symlink manifest=img/link.points.json -->',
      '<!-- design-figure: docId=d_bad manifest=img/broken.points.json -->'
    ].join('\n')

    const entries = await readFigurePointManifestsForDocument(currentFilePath, root, markdown)
    // Legacy marker without explicit manifest and without sidecar file is silently skipped
    expect(entries.map((e) => [e.marker.docId, e.status])).toEqual([
      ['d_missing', 'missing'],
      ['d_escape', 'unsafe'],
      ['d_symlink', 'unsafe'],
      ['d_bad', 'invalid']
    ])
  })
})
