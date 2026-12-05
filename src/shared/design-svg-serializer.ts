import { formatSvgColor, type DesignDocumentV1, type DesignElement, type DesignPage } from './design-document'

const MAX_SVG_PATH_DATA_CHARS = 100_000
const SAFE_SVG_PATH_DATA = /^[0-9MmLlHhVvCcSsQqTtAaZzEe+.,\s-]+$/
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/
const MAX_IMAGE_DATA_URL_CHARS = 18 * 1024 * 1024
export const DEFAULT_DESIGN_FONT_FAMILY = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif'

/**
 * Estimate the axis-aligned bounding box of an SVG path `d` string so dragged
 * or resized `path` elements can be translated/scaled consistently in both the
 * live canvas and exported SVG.
 */
export function computePathLocalTransform(
  pathData: string | undefined,
  x: number,
  y: number,
  w: number,
  h: number
): string | undefined {
  if (!pathData || !SAFE_SVG_PATH_DATA.test(pathData)) return undefined
  const tokens = pathData.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)
  if (!tokens || tokens.length === 0) return undefined

  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  const include = (px: number, py: number): void => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return
    if (px < minX) minX = px
    if (py < minY) minY = py
    if (px > maxX) maxX = px
    if (py > maxY) maxY = py
  }

  let cmd = ''
  let i = 0
  const nextNum = (): number => Number.parseFloat(tokens[i++] ?? '0')
  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) {
      cmd = tokens[i++]
      if (cmd === 'Z' || cmd === 'z') {
        cx = sx
        cy = sy
        continue
      }
    }
    if (!cmd) break
    switch (cmd) {
      case 'M':
        cx = nextNum(); cy = nextNum(); sx = cx; sy = cy; include(cx, cy); cmd = 'L'; break
      case 'm':
        cx += nextNum(); cy += nextNum(); sx = cx; sy = cy; include(cx, cy); cmd = 'l'; break
      case 'L':
        cx = nextNum(); cy = nextNum(); include(cx, cy); break
      case 'l':
        cx += nextNum(); cy += nextNum(); include(cx, cy); break
      case 'H':
        cx = nextNum(); include(cx, cy); break
      case 'h':
        cx += nextNum(); include(cx, cy); break
      case 'V':
        cy = nextNum(); include(cx, cy); break
      case 'v':
        cy += nextNum(); include(cx, cy); break
      case 'C': {
        const x1 = nextNum(); const y1 = nextNum()
        const x2 = nextNum(); const y2 = nextNum()
        cx = nextNum(); cy = nextNum()
        include(x1, y1); include(x2, y2); include(cx, cy); break
      }
      case 'c': {
        const x1 = cx + nextNum(); const y1 = cy + nextNum()
        const x2 = cx + nextNum(); const y2 = cy + nextNum()
        cx += nextNum(); cy += nextNum()
        include(x1, y1); include(x2, y2); include(cx, cy); break
      }
      case 'S': case 'Q': {
        const x1 = nextNum(); const y1 = nextNum()
        cx = nextNum(); cy = nextNum()
        include(x1, y1); include(cx, cy); break
      }
      case 's': case 'q': {
        const x1 = cx + nextNum(); const y1 = cy + nextNum()
        cx += nextNum(); cy += nextNum()
        include(x1, y1); include(cx, cy); break
      }
      case 'T':
        cx = nextNum(); cy = nextNum(); include(cx, cy); break
      case 't':
        cx += nextNum(); cy += nextNum(); include(cx, cy); break
      case 'A':
        nextNum(); nextNum(); nextNum(); nextNum(); nextNum()
        cx = nextNum(); cy = nextNum(); include(cx, cy); break
      case 'a':
        nextNum(); nextNum(); nextNum(); nextNum(); nextNum()
        cx += nextNum(); cy += nextNum(); include(cx, cy); break
      default:
        i += 1
        break
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return undefined
  const bw = maxX - minX
  const bh = maxY - minY
  const scaleX = bw > 0.001 ? w / bw : 1
  const scaleY = bh > 0.001 ? h / bh : 1
  const samePos = Math.abs(minX - x) < 0.5 && Math.abs(minY - y) < 0.5
  const sameSize = Math.abs(scaleX - 1) < 0.001 && Math.abs(scaleY - 1) < 0.001
  if (samePos && sameSize) return undefined
  const parts = [`translate(${Number(x.toFixed(3))} ${Number(y.toFixed(3))})`]
  if (!sameSize) parts.push(`scale(${Number(scaleX.toFixed(4))} ${Number(scaleY.toFixed(4))})`)
  if (Math.abs(minX) > 0.001 || Math.abs(minY) > 0.001) {
    parts.push(`translate(${Number((-minX).toFixed(3))} ${Number((-minY).toFixed(3))})`)
  }
  return parts.join(' ')
}

export type DesignSvgSerializationOptions = {
  assetDataUrls?: Readonly<Record<string, string>>
}

/**
 * Design 文档 → SVG 字符串序列化。
 *
 * 用于导出 PPTX：每页元素渲染为一个 <svg viewBox="0 0 W H"> 字符串，
 * 传给 PPT Master 的 svg_to_pptx.py 转换。
 *
 * 约束（✅ svg_quality_checker.py 已核实）：
 * - 全 inline 属性，无 class/style
 * - 颜色带 #（formatSvgColor）
 * - 无 rgba（用 opacity 属性）
 * - viewBox 原点 0 0
 * - 整数像素坐标
 */

/**
 * Wrap text paragraphs into visual lines constrained by `maxWidth` so long text
 * boxes wrap automatically into `<tspan>` lines on both live canvas and export.
 */
export function wrapDesignTextLines(
  rawText: string,
  maxWidth: number,
  fontSize: number,
  letterSpacing = 0
): string[] {
  const paragraphs = rawText.split(/\r?\n/)
  const effectiveMaxWidth = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : Number.POSITIVE_INFINITY
  if (!Number.isFinite(effectiveMaxWidth) || fontSize <= 0) {
    return paragraphs
  }
  const spacing = Number.isFinite(letterSpacing) ? letterSpacing : 0
  const charAdvance = (ch: string): number => {
    const code = ch.codePointAt(0) ?? 0
    const base =
      ch === ' ' || ch === '\t'
        ? fontSize * 0.32
        : code > 0x2e7f // CJK, fullwidth punctuation, symbols
          ? fontSize * 1.0
          : /[WMQG@#%&]/.test(ch)
            ? fontSize * 0.8
            : /[ilI1.,;:'"|!()[\]]/.test(ch)
              ? fontSize * 0.34
              : fontSize * 0.58
    return base + spacing
  }
  const measure = (text: string): number => {
    let total = 0
    for (const ch of text) total += charAdvance(ch)
    return total
  }

  const wrapped: string[] = []
  for (const para of paragraphs) {
    if (!para || measure(para) <= effectiveMaxWidth) {
      wrapped.push(para)
      continue
    }
    let current = ''
    let currentWidth = 0
    // Tokenize into Latin words/spaces and individual CJK characters for natural wrapping
    const tokens = para.match(/[A-Za-z0-9_.,;:!?'"-]+|\s+|./gu) ?? [para]
    for (const token of tokens) {
      const tokenWidth = measure(token)
      if (current && currentWidth + tokenWidth > effectiveMaxWidth) {
        if (/^\s+$/.test(token)) {
          wrapped.push(current)
          current = ''
          currentWidth = 0
          continue
        }
        wrapped.push(current.trimEnd())
        current = ''
        currentWidth = 0
      }
      if (!current && tokenWidth > effectiveMaxWidth && token.length > 1) {
        // Hard-break an overlong single token across lines
        for (const ch of token) {
          const w = charAdvance(ch)
          if (current && currentWidth + w > effectiveMaxWidth) {
            wrapped.push(current)
            current = ch
            currentWidth = w
          } else {
            current += ch
            currentWidth += w
          }
        }
      } else {
        if (!current && /^\s+$/.test(token)) continue
        current += token
        currentWidth += tokenWidth
      }
    }
    if (current || paragraphs.length === 0) wrapped.push(current)
  }
  return wrapped
}

/** 单个元素 → SVG 节点字符串（不含外层 <svg>） */
export function elementToSvgString(
  element: DesignElement,
  options?: DesignSvgSerializationOptions
): string {
  if (element.hidden) return ''

  const fill = formatSvgColor(element.fill) ?? 'none'
  const stroke = formatSvgColor(element.stroke)
  const strokeWidth = element.strokeWidth
  const opacity = element.opacity
  const transform = element.rotation !== 0
    ? `rotate(${element.rotation} ${element.x + element.w / 2} ${element.y + element.h / 2})`
    : ''

  const styleParts: string[] = []
  if (stroke !== undefined) styleParts.push(`stroke="${stroke}"`)
  if (strokeWidth !== undefined) styleParts.push(`stroke-width="${strokeWidth}"`)
  if (element.strokeLinecap !== undefined) {
    styleParts.push(`stroke-linecap="${element.strokeLinecap}"`)
  }
  if (element.strokeLinejoin !== undefined) {
    styleParts.push(`stroke-linejoin="${element.strokeLinejoin}"`)
  }
  if (opacity !== undefined) styleParts.push(`opacity="${opacity}"`)
  const styleStr = styleParts.join(' ')

  switch (element.type) {
    case 'rect':
      return `<rect x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}" fill="${fill}" ${styleStr} ${transform ? `transform="${transform}"` : ''} />`

    case 'ellipse':
      return `<ellipse cx="${element.x + element.w / 2}" cy="${element.y + element.h / 2}" rx="${element.w / 2}" ry="${element.h / 2}" fill="${fill}" ${styleStr} ${transform ? `transform="${transform}"` : ''} />`

    case 'line':
      return `<line x1="${element.x}" y1="${element.y}" x2="${element.x + element.w}" y2="${element.y + element.h}" fill="none" ${styleStr} ${transform ? `transform="${transform}"` : ''} />`

    case 'path': {
      const pathD = safePathData(element.pathData, fallbackPathData(element))
      const localTransform = computePathLocalTransform(pathD, element.x, element.y, element.w, element.h)
      const combinedTransform = [transform, localTransform].filter(Boolean).join(' ')
      return `<path d="${escapeXmlAttribute(pathD)}" fill="${fill}" ${styleStr} ${combinedTransform ? `transform="${combinedTransform}"` : ''} />`
    }

    case 'text': {
      const rawText = element.text ?? ''
      const fontSize = element.fontSize ?? 24
      const lines = wrapDesignTextLines(rawText, element.w, fontSize, element.letterSpacing ?? 0)
      const fontFamily = element.fontFamily ?? DEFAULT_DESIGN_FONT_FAMILY
      const fontWeight = element.fontWeight ?? 'normal'
      const lineStep = Math.round(fontSize * (element.lineHeight ?? 1.35))
      const letterSpacingAttr = element.letterSpacing !== undefined ? ` letter-spacing="${element.letterSpacing}"` : ''
      const textAnchor = element.textAlign === 'center' ? 'middle' : element.textAlign === 'right' ? 'end' : 'start'
      const textX = element.textAlign === 'center' ? element.x + element.w / 2 : element.textAlign === 'right' ? element.x + element.w : element.x
      const inner = lines.length <= 1
        ? escapeXml(lines[0] ?? rawText)
        : lines.map((line, index) => `<tspan x="${textX}" dy="${index === 0 ? 0 : lineStep}">${escapeXml(line || ' ')}</tspan>`).join('')
      return `<text x="${textX}" y="${element.y + fontSize}" font-family="${escapeXmlAttribute(fontFamily)}" font-size="${fontSize}" font-weight="${escapeXmlAttribute(fontWeight)}"${letterSpacingAttr} text-anchor="${textAnchor}" fill="${fill}" ${styleStr} ${transform ? `transform="${transform}"` : ''}>${inner}</text>`
    }

    case 'image':
      {
        const dataUrl = element.imageAssetId
          ? options?.assetDataUrls?.[element.imageAssetId]
          : undefined
        if (
          dataUrl &&
          dataUrl.length <= MAX_IMAGE_DATA_URL_CHARS &&
          SAFE_IMAGE_DATA_URL.test(dataUrl)
        ) {
          return `<image href="${escapeXmlAttribute(dataUrl)}" x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}" preserveAspectRatio="xMidYMid meet" ${opacity !== undefined ? `opacity="${opacity}"` : ''} ${transform ? `transform="${transform}"` : ''} />`
        }
      }
      return `<rect x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}" fill="#F3F4F6" stroke="#CBD5E1" stroke-width="1" ${transform ? `transform="${transform}"` : ''} />`

    case 'preset':
      if (
        (element.presetPaths?.length ?? 0) > 0 ||
        (element.pathData && safePathData(element.pathData, '') !== '')
      ) {
        const localTransform = `translate(${element.x} ${element.y}) scale(${element.w / 200} ${element.h / 150})`
        const presetPaths = element.presetPaths?.length
          ? element.presetPaths
          : [{ d: element.pathData ?? '', fill: element.fill }]
        const paths = presetPaths
          .map((presetPath) => {
            const d = safePathData(presetPath.d, '')
            if (!d) return ''
            const pathFill = presetPath.fill === null
              ? 'none'
              : formatSvgColor(presetPath.fill) ?? fill
            const pathStroke = presetPath.stroke === null
              ? 'none'
              : formatSvgColor(presetPath.stroke) ?? stroke
            const attributes = [
              `d="${escapeXmlAttribute(d)}"`,
              `fill="${pathFill}"`,
              ...(pathStroke !== undefined ? [`stroke="${pathStroke}"`] : []),
              ...(presetPath.strokeWidth !== undefined ? [`stroke-width="${presetPath.strokeWidth}"`] : []),
              ...(presetPath.opacity !== undefined ? [`opacity="${presetPath.opacity}"`] : [])
            ]
            return `<path ${attributes.join(' ')} />`
          })
          .filter(Boolean)
          .join('')
        if (paths) {
          const presetGroup = `<g id="${escapeXmlAttribute(element.id)}" data-pptx-authoring="preset" data-pptx-object="shape" data-pptx-prst="${escapeXmlAttribute(element.presetName ?? 'rect')}" data-pptx-frame="${element.x} ${element.y} ${element.w} ${element.h}" transform="${localTransform}">${paths}</g>`
          return transform ? `<g transform="${transform}">${presetGroup}</g>` : presetGroup
        }
      }
      return `<rect x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}" rx="8" ry="8" fill="${fill}" ${styleStr} ${transform ? `transform="${transform}"` : ''} />`

    case 'group':
      // group 导出为透明（子元素单独导出）
      return ''

    default:
      return ''
  }
}

/** 单页 → 完整 SVG 文档字符串 */
export function pageToSvgString(
  page: DesignPage,
  options?: DesignSvgSerializationOptions
): string {
  const bg = formatSvgColor(page.background) ?? '#FFFFFF'
  const sortedElements = [...page.elements]
    .filter((e) => !e.hidden)
    .sort((a, b) => a.zIndex - b.zIndex)

  const body = sortedElements.map((el) => `  ${elementToSvgString(el, options)}`).join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${page.width} ${page.height}">
  <rect width="${page.width}" height="${page.height}" fill="${bg}" />
${body}
</svg>`
}

/** 整个文档 → 每页一个 SVG 字符串（按页面顺序） */
export function documentToSvgStrings(
  doc: DesignDocumentV1,
  options?: DesignSvgSerializationOptions
): string[] {
  return doc.pages.map((page) => pageToSvgString(page, options))
}

/** XML 特殊字符转义 */
function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function escapeXmlAttribute(text: string): string {
  return escapeXml(text.replaceAll('\u0000', ''))
}

function fallbackPathData(element: DesignElement): string {
  return `M${element.x},${element.y} L${element.x + element.w},${element.y} L${element.x + element.w},${element.y + element.h} L${element.x},${element.y + element.h} Z`
}

function safePathData(pathData: string | undefined, fallback: string): string {
  if (
    typeof pathData !== 'string' ||
    pathData.length === 0 ||
    pathData.length > MAX_SVG_PATH_DATA_CHARS ||
    !SAFE_SVG_PATH_DATA.test(pathData)
  ) {
    return fallback
  }
  return pathData
}
