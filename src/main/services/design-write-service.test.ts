import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sanitizeDesignSvgForWrite, saveDesignAssetToWrite } from './design-write-service'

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
})
