import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CapabilityRegistry } from './capability-registry.js'
import { LocalToolHost } from './local-tool-host.js'
import {
  PPTX_APPLY_DECK_STYLE_TOOL_NAME,
  PPTX_AUDIT_DECK_CONSISTENCY_TOOL_NAME,
  PPTX_INSERT_IMAGE_TOOL_NAME,
  PPTX_PROPOSE_OPERATIONS_TOOL_NAME,
  buildPptxToolProviders,
  parsePptxBufferToDeckSlides
} from './pptx-tool-provider.js'
import type { ToolHostContext } from '../../ports/tool-host.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

describe('pptx-tool-provider', () => {
  let workspace = ''

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'kun-pptx-tool-'))
  })

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true })
  })

  function buildContext(withGuiPptx: boolean): ToolHostContext {
    return {
      threadId: 'thread_pptx',
      turnId: 'turn_pptx',
      workspace,
      approvalPolicy: 'auto',
      sandboxMode: 'workspace-write',
      abortSignal: new AbortController().signal,
      awaitApproval: async () => 'allow',
      ...(withGuiPptx
        ? {
            guiPptx: {
              workspaceRoot: workspace,
              documentId: 'doc_1',
              slideId: 'slide_1',
              slideIndex: 0,
              revision: 3
            }
          }
        : {})
    }
  }

  it('advertises structured PPTX proposal tools only when guiPptx context is present', async () => {
    const built = buildPptxToolProviders()
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    expect(await host.listTools(buildContext(false))).toEqual([])
    const names = (await host.listTools(buildContext(true))).map((tool) => tool.name)
    expect(names).toEqual([
      PPTX_PROPOSE_OPERATIONS_TOOL_NAME,
      PPTX_INSERT_IMAGE_TOOL_NAME,
      PPTX_AUDIT_DECK_CONSISTENCY_TOOL_NAME,
      PPTX_APPLY_DECK_STYLE_TOOL_NAME
    ])
  })

  it('validates and returns a structured pptxProposal from pptx_propose_operations', async () => {
    const built = buildPptxToolProviders()
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    const result = await host.execute(
      {
        callId: 'call_pptx_1',
        toolName: PPTX_PROPOSE_OPERATIONS_TOOL_NAME,
        arguments: {
          summary: 'Update heading color and add a subtitle',
          updates: [{ element_id: 'el_title', patch: { text: 'New Title', textStyle: { color: '#1E3A5F' } } }],
          additions: [{ type: 'text', x: 80, y: 180, width: 600, height: 60, text: 'Subtitle' }],
          slide_ops: [{ kind: 'add', after_index: 0 }]
        }
      },
      buildContext(true)
    )
    expect(result.item.kind).toBe('tool_result')
    if (result.item.kind !== 'tool_result') throw new Error('expected tool_result')
    expect(result.item.isError).not.toBe(true)
    expect(result.item.output).toMatchObject({
      ok: true,
      status: 'pending_pptx_proposal',
      pptxProposal: {
        schema: 'workwise.pptx.proposal',
        version: 1,
        documentId: 'doc_1',
        slideId: 'slide_1',
        slideIndex: 0,
        revision: 3,
        summary: 'Update heading color and add a subtitle',
        updates: [{ elementId: 'el_title', patch: { text: 'New Title', textStyle: { color: '#1E3A5F' } } }],
        additions: [{ type: 'text', x: 80, y: 180, width: 600, height: 60, text: 'Subtitle' }],
        deletions: [],
        slideOps: [{ kind: 'add', afterIndex: 0 }]
      }
    })
  })

  it('encodes a safe workspace PNG via pptx_insert_image into an image addition proposal', async () => {
    await writeFile(join(workspace, 'diagram.png'), TINY_PNG)
    const built = buildPptxToolProviders()
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })
    const result = await host.execute(
      {
        callId: 'call_pptx_img',
        toolName: PPTX_INSERT_IMAGE_TOOL_NAME,
        arguments: {
          image_path: 'diagram.png',
          x: 100,
          y: 120,
          width: 400,
          height: 240
        }
      },
      buildContext(true)
    )
    expect(result.item.kind).toBe('tool_result')
    if (result.item.kind !== 'tool_result') throw new Error('expected tool_result')
    expect(result.item.isError).not.toBe(true)
    expect(result.item.output).toMatchObject({
      ok: true,
      pptxProposal: {
        additions: [
          {
            type: 'image',
            name: 'diagram.png',
            x: 100,
            y: 120,
            width: 400,
            height: 240,
            src: expect.stringMatching(/^data:image\/png;base64,/)
          }
        ]
      }
    })
  })

  it('audits all slides for font sprawl, title drift, overflow risks, missing titles/numbers, and WCAG contrast', async () => {
    const built = buildPptxToolProviders()
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })

    const slides = [
      {
        slideId: 'slide_1',
        slideIndex: 0,
        width: 1280,
        height: 720,
        backgroundColor: '#FFFFFF',
        elements: [
          { id: 't0', type: 'text', placeholderType: 'ctrTitle', x: 100, y: 200, width: 1000, height: 80, text: '封面标题', fontFamily: 'Microsoft YaHei', fontSize: 40, color: '#0F172A' }
        ]
      },
      {
        slideId: 'slide_2',
        slideIndex: 1,
        width: 1280,
        height: 720,
        backgroundColor: '#FFFFFF',
        elements: [
          { id: 't1', type: 'text', placeholderType: 'title', x: 60, y: 40, width: 900, height: 60, text: '监测方案概况', fontFamily: 'Microsoft YaHei', fontSize: 28, color: '#0F172A' },
          { id: 'b1', type: 'text', x: 60, y: 140, width: 600, height: 40, text: '这是一段非常长非常长非常长非常长非常长非常长非常长非常长非常长非常长的监测技术说明文本必然导致文本框高度溢出', fontFamily: 'SimSun', fontSize: 22, color: '#CBD5E1' },
          { id: 'n1', type: 'text', x: 1200, y: 670, width: 50, height: 24, text: '2', hasSlideNumberField: true }
        ]
      },
      {
        slideId: 'slide_3',
        slideIndex: 2,
        width: 1280,
        height: 720,
        backgroundColor: '#FFFFFF',
        elements: [
          { id: 't2', type: 'text', placeholderType: 'title', x: 60, y: 40, width: 900, height: 60, text: '控制网布设', fontFamily: 'Arial', fontSize: 28, color: '#0F172A' },
          { id: 'b2', type: 'text', x: 10, y: 140, width: 1290, height: 200, text: '超界文本框', fontFamily: 'Calibri', fontSize: 16, color: '#1E293B' }
        ]
      },
      {
        slideId: 'slide_4',
        slideIndex: 3,
        width: 1280,
        height: 720,
        backgroundColor: '#FFFFFF',
        elements: [
          { id: 't3', type: 'text', placeholderType: 'title', x: 120, y: 90, width: 900, height: 60, text: '精度分析', fontFamily: 'Microsoft YaHei', fontSize: 20, color: '#0F172A' }
        ]
      },
      {
        slideId: 'slide_5',
        slideIndex: 4,
        width: 1280,
        height: 720,
        backgroundColor: '#FFFFFF',
        elements: [
          { id: 'b4', type: 'text', x: 80, y: 300, width: 600, height: 100, text: '仅正文无标题无页码', fontFamily: 'Microsoft YaHei', fontSize: 16, color: '#1E293B' }
        ]
      }
    ]

    const result = await host.execute(
      {
        callId: 'call_audit_1',
        toolName: PPTX_AUDIT_DECK_CONSISTENCY_TOOL_NAME,
        arguments: { slides, max_font_families: 2 }
      },
      buildContext(true)
    )
    expect(result.item.kind).toBe('tool_result')
    if (result.item.kind !== 'tool_result') throw new Error('expected tool_result')
    expect(result.item.isError).not.toBe(true)

    const out = result.item.output as {
      ok: boolean
      slideCount: number
      metrics: { distinctFontFamilies: string[]; score: number; issueCountsByCategory: Record<string, number> }
      issues: Array<{ category: string; slideIndex: number }>
      fixPlan: { steps: Array<{ toolCallHint: string }> }
    }
    expect(out.ok).toBe(true)
    expect(out.slideCount).toBe(5)
    expect(out.metrics.distinctFontFamilies.length).toBe(4)
    expect(out.metrics.issueCountsByCategory['font-family-sprawl']).toBeGreaterThan(0)
    expect(out.metrics.issueCountsByCategory['title-size-drift']).toBeGreaterThan(0)
    expect(out.metrics.issueCountsByCategory['title-position-drift']).toBeGreaterThan(0)
    expect(out.metrics.issueCountsByCategory['bounds-overflow-risk']).toBeGreaterThan(0)
    expect(out.metrics.issueCountsByCategory['text-overflow-risk']).toBeGreaterThan(0)
    expect(out.metrics.issueCountsByCategory['low-contrast']).toBeGreaterThan(0)
    expect(out.metrics.issueCountsByCategory['missing-title']).toBe(1)
    expect(out.metrics.issueCountsByCategory['missing-slide-number']).toBeGreaterThan(0)
    expect(out.metrics.score).toBeLessThan(80)
    expect(out.fixPlan.steps.some((step) => step.toolCallHint === PPTX_APPLY_DECK_STYLE_TOOL_NAME)).toBe(true)
  })

  it('harmonizes title/body typography, accent color, and margins across slides while skipping protected elements', async () => {
    const built = buildPptxToolProviders()
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })

    const slides = [
      {
        slideId: 'slide_1',
        slideIndex: 0,
        width: 1280,
        height: 720,
        elements: [
          { id: 't0', type: 'text', placeholderType: 'title', x: 10, y: 12, width: 900, height: 60, text: '封面', fontFamily: 'SimSun', fontSize: 22, color: '#888888' },
          { id: 'bar0', type: 'shape', name: 'accent-bar', x: 0, y: 80, width: 1280, height: 6, fillColor: '#999999' },
          { id: 'locked0', type: 'text', x: 60, y: 200, width: 400, height: 60, text: 'Protected', protected: true }
        ]
      },
      {
        slideId: 'slide_2',
        slideIndex: 1,
        width: 1280,
        height: 720,
        elements: [
          { id: 't1', type: 'text', placeholderType: 'title', x: 120, y: 85, width: 800, height: 60, text: '第二页', fontFamily: 'Arial', fontSize: 18, color: '#777777' },
          { id: 'b1', type: 'text', x: 10, y: 200, width: 1260, height: 300, text: '正文内容', fontFamily: 'Calibri', fontSize: 13, color: '#999999' }
        ]
      }
    ]

    const result = await host.execute(
      {
        callId: 'call_style_1',
        toolName: PPTX_APPLY_DECK_STYLE_TOOL_NAME,
        arguments: {
          slides,
          title_font: 'Microsoft YaHei',
          title_size: 28,
          title_color: '#0F172A',
          body_font: 'Microsoft YaHei',
          body_size: 16,
          body_color: '#1E293B',
          accent_color: '#1E3A5F',
          margins: { left: 48, right: 48, top: 36, bottom: 36 },
          align_titles: true
        }
      },
      buildContext(true)
    )
    expect(result.item.kind).toBe('tool_result')
    if (result.item.kind !== 'tool_result') throw new Error('expected tool_result')
    expect(result.item.isError).not.toBe(true)

    const out = result.item.output as {
      ok: boolean
      deckStyleOperation: {
        affectedSlides: number
        affectedElementCount: number
        updatesBySlide: Array<{ slideIndex: number; updates: Array<{ elementId: string; patch: Record<string, unknown> }> }>
      }
      pptxProposal?: { updates: Array<{ elementId: string; patch: Record<string, unknown> }> }
    }
    expect(out.ok).toBe(true)
    expect(out.deckStyleOperation.affectedSlides).toBe(2)
    expect(out.deckStyleOperation.affectedElementCount).toBe(4) // locked0 skipped!
    // Active slide (slide_1) also exposes pptxProposal updates for NativePptxAssistant
    expect(out.pptxProposal?.updates.map((u) => u.elementId)).toEqual(['t0', 'bar0'])
    expect(out.pptxProposal?.updates[0]?.patch).toMatchObject({
      textStyle: { fontFamily: 'Microsoft YaHei', fontSize: 28, color: '#0F172A' },
      x: 48,
      y: 36
    })
    expect(out.pptxProposal?.updates[1]?.patch).toMatchObject({
      shapeStyle: { fillColor: '#1E3A5F' }
    })
    // Slide 2 body clamped inside 48px horizontal margins (1280 - 96 = 1184)
    const slide2Body = out.deckStyleOperation.updatesBySlide[1]?.updates.find((u) => u.elementId === 'b1')
    expect(slide2Body?.patch).toMatchObject({
      textStyle: { fontFamily: 'Microsoft YaHei', fontSize: 16, color: '#1E293B' },
      x: 48,
      width: 1184
    })
  })

  it('audits and atomically harmonizes a real on-disk .pptx OOXML package', async () => {
    const zip = new JSZip()
    zip.file(
      'ppt/presentation.xml',
      '<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>'
    )
    zip.file(
      'ppt/_rels/presentation.xml.rels',
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>'
    )
    const makeSlideXml = (titleText: string, font: string, szHundredths: number, colorHex: string, bodyColor: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="95250" y="95250"/><a:ext cx="8572500" cy="571500"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="zh-CN" sz="${szHundredths}"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill><a:latin typeface="${font}"/></a:rPr><a:t>${titleText}</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="1333500"/><a:ext cx="8572500" cy="2857500"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="zh-CN" sz="1400"><a:solidFill><a:srgbClr val="${bodyColor}"/></a:solidFill><a:latin typeface="SimSun"/></a:rPr><a:t>Body text</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`

    zip.file('ppt/slides/slide1.xml', makeSlideXml('Slide One', 'Arial', 2800, '0F172A', 'CCCCCC'))
    zip.file('ppt/slides/slide2.xml', makeSlideXml('Slide Two', 'Georgia', 1800, 'BBBBBB', 'CCCCCC'))
    const pptxBytes = await zip.generateAsync({ type: 'nodebuffer' })
    await writeFile(join(workspace, 'deck.pptx'), pptxBytes)

    const built = buildPptxToolProviders()
    const host = new LocalToolHost({ registry: new CapabilityRegistry(built.providers) })

    const beforeAudit = await host.execute(
      {
        callId: 'call_file_audit_before',
        toolName: PPTX_AUDIT_DECK_CONSISTENCY_TOOL_NAME,
        arguments: { pptx_path: 'deck.pptx' }
      },
      buildContext(true)
    )
    if (beforeAudit.item.kind !== 'tool_result') throw new Error('expected tool_result')
    const beforeOut = beforeAudit.item.output as { metrics: { score: number; distinctFontFamilies: string[] } }
    expect(beforeOut.metrics.distinctFontFamilies).toHaveLength(3)

    const styled = await host.execute(
      {
        callId: 'call_file_style',
        toolName: PPTX_APPLY_DECK_STYLE_TOOL_NAME,
        arguments: {
          pptx_path: 'deck.pptx',
          output_path: 'deck-harmonized.pptx',
          title_font: 'Microsoft YaHei',
          title_size: 28,
          title_color: '#0F172A',
          body_font: 'Microsoft YaHei',
          body_size: 16,
          body_color: '#1E293B',
          margins: 48,
          align_titles: true
        }
      },
      buildContext(true)
    )
    if (styled.item.kind !== 'tool_result') throw new Error('expected tool_result')
    expect(styled.item.isError).not.toBe(true)

    const updatedBytes = await readFile(join(workspace, 'deck-harmonized.pptx'))
    const parsed = await parsePptxBufferToDeckSlides(updatedBytes)
    expect(parsed.slides).toHaveLength(2)
    expect(parsed.slides[0]?.elements[0]).toMatchObject({
      fontFamily: 'Microsoft YaHei',
      fontSize: 28,
      color: '0F172A',
      x: 48,
      y: 48
    })
    expect(parsed.slides[1]?.elements[0]).toMatchObject({
      fontFamily: 'Microsoft YaHei',
      fontSize: 28,
      color: '0F172A',
      x: 48,
      y: 48
    })
    expect(parsed.slides[1]?.elements[1]).toMatchObject({
      fontFamily: 'Microsoft YaHei',
      fontSize: 16,
      color: '1E293B'
    })

    const afterAudit = await host.execute(
      {
        callId: 'call_file_audit_after',
        toolName: PPTX_AUDIT_DECK_CONSISTENCY_TOOL_NAME,
        arguments: { pptx_path: 'deck-harmonized.pptx' }
      },
      buildContext(true)
    )
    if (afterAudit.item.kind !== 'tool_result') throw new Error('expected tool_result')
    const afterOut = afterAudit.item.output as { metrics: { score: number; distinctFontFamilies: string[] } }
    expect(afterOut.metrics.distinctFontFamilies).toEqual(['Microsoft YaHei'])
    expect(afterOut.metrics.score).toBeGreaterThan(beforeOut.metrics.score)
  })
})
