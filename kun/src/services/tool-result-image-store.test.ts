import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  extractAndPersistMcpImages,
  hydrateToolResultImageDataUriSync,
  persistToolResultImage
} from './tool-result-image-store.js'

// Valid 1x1 transparent PNG
const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kun-tool-images-'))
  tempDirs.push(dir)
  return dir
}

describe('tool-result-image-store', () => {
  it('persists PNG images deduplicated by sha256, sniffs dimensions, and hydrates data URIs', async () => {
    const dir = makeTempDir()
    const first = await persistToolResultImage({
      dataDir: dir,
      threadId: 'thread/unsafe:id',
      image: { dataBase64: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png', label: 'Calculator window' }
    })
    const second = await persistToolResultImage({
      dataDir: dir,
      threadId: 'thread/unsafe:id',
      image: { dataBase64: `data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}` }
    })
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect(first!.sha256).toBe(second!.sha256)
    expect(first!.path).toBe(second!.path)
    expect(first!.width).toBe(1)
    expect(first!.height).toBe(1)
    expect(first!.label).toBe('Calculator window')
    expect(existsSync(first!.path)).toBe(true)

    const hydrated = hydrateToolResultImageDataUriSync(first!)
    expect(hydrated).toBe(`data:image/png;base64,${ONE_BY_ONE_PNG_BASE64}`)
  })

  it('extracts MCP image content blocks and strips raw base64 from JSON output', async () => {
    const dir = makeTempDir()
    const mcpResult = {
      content: [
        { type: 'text', text: 'Snapshot captured' },
        { type: 'image', data: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' }
      ]
    }
    const { sanitizedResult, images } = await extractAndPersistMcpImages({
      dataDir: dir,
      threadId: 'thr_1',
      result: mcpResult
    })
    expect(images).toHaveLength(1)
    expect(images[0]!.mimeType).toBe('image/png')
    const serialized = JSON.stringify(sanitizedResult)
    expect(serialized).not.toContain(ONE_BY_ONE_PNG_BASE64)
    expect(serialized).toContain('image_ref')
    expect(serialized).toContain('Snapshot captured')
  })

  it('rejects oversized images safely', async () => {
    const dir = makeTempDir()
    const ref = await persistToolResultImage({
      dataDir: dir,
      threadId: 'thr_2',
      image: { dataBase64: ONE_BY_ONE_PNG_BASE64, mimeType: 'image/png' },
      maxImageBytes: 10
    })
    expect(ref).toBeNull()
  })
})
