import { describe, expect, it, vi } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'

vi.mock('electron', () => ({
  app: { getAppPath: () => '/tmp/workwise-test-app', isPackaged: false },
  BrowserWindow: class BrowserWindow {},
  clipboard: { write: vi.fn() },
  dialog: { showSaveDialog: vi.fn() }
}))

vi.mock('./write-advanced-renderer', async (importOriginal) => ({
  ...await importOriginal<typeof import('./write-advanced-renderer')>(),
  renderWriteMermaidDiagrams: vi.fn(async (sources: string[]) => new Map(
    sources.map((src) => [src, {
      svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>Price $100 $&amp; $1</text></svg>',
      png: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lJYfWQAAAABJRU5ErkJggg==', 'base64'),
      width: 100,
      height: 40
    }])
  ))
}))

import { buildDocxFromMarkdown } from './write-docx-service'
import { buildWriteClipboardHtmlFragment, inlineRichTextStyles } from './write-export-service'
import { buildAgnesImageRequest } from './write-agnes-image-service'
import { BUILTIN_EXPORT_TEMPLATES, cloneExportTemplate } from '../../shared/write-export-templates'
import {
  defaultClawSettings,
  defaultKeyboardShortcuts,
  defaultManagedRuntimeSettings,
  defaultModelProviderSettings,
  defaultScheduleSettings,
  defaultWriteSettings,
  type AppSettingsV1
} from '../../shared/app-settings'

describe('v0.6.0 Wave 2 export and image hardening', () => {
  it('assigns independent numbering references to separate ordered lists and sets tableHeader + pads uneven rows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'v060-wave2-docx-'))
    const md = [
      '1. First A',
      '2. First B',
      '',
      'Paragraph break',
      '',
      '1. Second A',
      '2. Second B',
      '',
      '| H1 | H2 | H3 |',
      '| --- | --- | --- |',
      '| only one |'
    ].join('\n')

    const buf = await buildDocxFromMarkdown({
      sourcePath: join(root, 'lists.md'),
      content: md
    })
    const zip = await JSZip.loadAsync(buf)
    const numberingXml = await zip.file('word/numbering.xml')!.async('string')
    const documentXml = await zip.file('word/document.xml')!.async('string')

    // Two distinct ordered list abstractNum definitions
    const numIds = [...documentXml.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((m) => m[1])
    expect(new Set(numIds).size).toBeGreaterThanOrEqual(2)
    // Levels 0..8 present in numbering.xml
    expect(numberingXml).toContain('w:ilvl="8"')
    // Header row repeats across pages and uneven data row is padded to 3 cells
    expect(documentXml).toContain('<w:tblHeader/>')
    const rows = documentXml.match(/<w:tr>[\s\S]*?<\/w:tr>/g) ?? []
    expect(rows).toHaveLength(2)
    expect((rows[1]!.match(/<w:tc>/g) ?? []).length).toBe(3)
  })

  it('preserves template bold/italics on normal inline runs and supports plainText mode without markdown mangling', async () => {
    const root = await mkdtemp(join(tmpdir(), 'v060-wave2-docx-style-'))
    const template = cloneExportTemplate(BUILTIN_EXPORT_TEMPLATES[0])
    template.styles.p.bold = true
    template.styles.p.italic = true

    const styledBuf = await buildDocxFromMarkdown({
      sourcePath: join(root, 'styled.md'),
      content: 'Template styled paragraph',
      template
    })
    const styledXml = await (await JSZip.loadAsync(styledBuf)).file('word/document.xml')!.async('string')
    expect(styledXml).toContain('<w:b/>')
    expect(styledXml).toContain('<w:i/>')

    const plainBuf = await buildDocxFromMarkdown({
      sourcePath: join(root, 'notes.txt'),
      content: '# Not a heading\n**Literal stars**',
      plainText: true
    })
    const plainXml = await (await JSZip.loadAsync(plainBuf)).file('word/document.xml')!.async('string')
    expect(plainXml).toContain('# Not a heading')
    expect(plainXml).toContain('**Literal stars**')
  })

  it('preserves raster data-URI images, avoids Mermaid $ replacement corruption, and inlines rich-text styles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'v060-wave2-export-'))
    const pngUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lJYfWQAAAABJRU5ErkJggg=='
    const html = await buildWriteClipboardHtmlFragment({
      sourcePath: join(root, 'rich.md'),
      content: `# 标题\n\n> 引用\n\n![Inline](${pngUri})\n\n\`\`\`mermaid\ngraph LR\nA-->B\n\`\`\`\n\n\`\`\`ts\nconst x = 1\n\`\`\``,
      inlineStyles: true
    })

    expect(html).toContain('<article class="markdown-body">')
    expect(html).toContain(`src="${pngUri}"`)
    expect(html).toContain('Price $100 $&amp; $1')
    expect(html).toContain('border-left:4px solid #3b82f6')
    expect(inlineRichTextStyles('<h1>Hi</h1><p>Body</p>')).toContain('font-weight:700')
  })

  it('falls back to unified kun.imageGeneration settings when Agnes API key is unset', () => {
    const provider = defaultModelProviderSettings()
    const kun = defaultManagedRuntimeSettings()
    kun.imageGeneration = {
      ...kun.imageGeneration,
      enabled: true,
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-unified-img',
      model: 'gpt-image-1'
    }
    const settings: AppSettingsV1 = {
      version: 1,
      locale: 'zh',
      theme: 'system',
      uiFontScale: 'small',
      provider,
      agents: { kun },
      workspaceRoot: '/tmp/ws',
      log: { enabled: false, retentionDays: 7 },
      notifications: { turnComplete: true },
      appBehavior: { openAtLogin: false, startMinimized: false, closeToTray: false },
      keyboardShortcuts: defaultKeyboardShortcuts(),
      write: defaultWriteSettings(),
      claw: defaultClawSettings(),
      schedule: defaultScheduleSettings(),
      guiUpdate: { channel: 'stable' },
      codePromptPrefix: ''
    }

    const req = buildAgnesImageRequest(settings, {
      workspaceRoot: '/tmp/ws',
      currentFilePath: '/tmp/ws/doc.md',
      prompt: '工程汇报插图'
    })
    expect(req.url).toBe('https://api.example.com/v1/images/generations')
    expect(req.apiKey).toBe('sk-unified-img')
    expect(req.model).toBe('gpt-image-1')
  })
})
