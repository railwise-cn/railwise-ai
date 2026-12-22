import {
  computeConnectorRoute,
  formatSvgColor,
  resolveStrokeDasharray,
  type DesignDocumentV1,
  type DesignElement,
  type DesignLineMarker,
  type DesignPage
} from '@shared/design-document'
import {
  computePathLocalTransform,
  DEFAULT_DESIGN_FONT_FAMILY,
  wrapDesignTextLines
} from '@shared/design-svg-serializer'

const MAX_SVG_PATH_DATA_CHARS = 100_000
const SAFE_SVG_PATH_DATA = /^[0-9MmLlHhVvCcSsQqTtAaZzEe+.,\s-]+$/
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/
const MAX_IMAGE_DATA_URL_CHARS = 18 * 1024 * 1024

export type DesignSvgV2Options = {
  assetDataUrls?: Readonly<Record<string, string>>
  /** Optional prefix for defs IDs so multiple inline SVGs (e.g. page thumbnails) never collide. */
  idPrefix?: string
}

export function sanitizeSvgDefId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, '_')
}

export function gradientDefId(elementId: string, prefix = ''): string {
  return `${prefix}grad_${sanitizeSvgDefId(elementId)}`
}

export function shadowDefId(elementId: string, prefix = ''): string {
  return `${prefix}shadow_${sanitizeSvgDefId(elementId)}`
}

export function markerDefId(elementId: string, end: 'start' | 'end', prefix = ''): string {
  return `${prefix}marker_${sanitizeSvgDefId(elementId)}_${end}`
}

export function linearGradientCoordinates(angleDeg: number): {
  x1: string
  y1: string
  x2: string
  y2: string
} {
  const rad = ((angleDeg % 360) * Math.PI) / 180
  const dx = Math.cos(rad)
  const dy = Math.sin(rad)
  const pct = (v: number): string => `${Math.round(v * 100)}%`
  return {
    x1: pct(0.5 - dx * 0.5),
    y1: pct(0.5 - dy * 0.5),
    x2: pct(0.5 + dx * 0.5),
    y2: pct(0.5 + dy * 0.5)
  }
}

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

function buildMarkerXml(
  id: string,
  kind: DesignLineMarker,
  color: string
): string {
  switch (kind) {
    case 'arrow':
      return `<marker id="${id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="${color}" /></marker>`
    case 'open-arrow':
      return `<marker id="${id}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 1 1 L 9 5 L 1 9" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></marker>`
    case 'dot':
      return `<marker id="${id}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto"><circle cx="5" cy="5" r="3.5" fill="${color}" /></marker>`
    case 'dimension-tick':
      return `<marker id="${id}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M 2 8 L 8 2" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" /></marker>`
    case 'none':
    default:
      return ''
  }
}

/** 为页面中含渐变、阴影、线端符的元素生成 <defs> 节点字符串 */
export function buildPageSvgDefsString(
  elements: ReadonlyArray<DesignElement>,
  prefix = ''
): string {
  const defs: string[] = []
  for (const el of elements) {
    if (el.hidden) continue
    if (el.gradient && el.gradient.stops.length >= 2) {
      const coords = linearGradientCoordinates(el.gradient.angle)
      const gid = gradientDefId(el.id, prefix)
      const stopsXml = el.gradient.stops
        .map((stop) => {
          const stopColor = formatSvgColor(stop.color) ?? '#000000'
          const stopOp = stop.opacity !== undefined ? ` stop-opacity="${stop.opacity}"` : ''
          return `<stop offset="${stop.offset}%" stop-color="${stopColor}"${stopOp} />`
        })
        .join('')
      defs.push(
        `<linearGradient id="${gid}" x1="${coords.x1}" y1="${coords.y1}" x2="${coords.x2}" y2="${coords.y2}">${stopsXml}</linearGradient>`
      )
    }
    if (el.shadow) {
      const sid = shadowDefId(el.id, prefix)
      const floodColor = formatSvgColor(el.shadow.color) ?? '#0F172A'
      const stdDev = Number((el.shadow.blur / 2).toFixed(2))
      defs.push(
        `<filter id="${sid}" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="${el.shadow.offsetX}" dy="${el.shadow.offsetY}" stdDeviation="${stdDev}" flood-color="${floodColor}" flood-opacity="${el.shadow.opacity}" /></filter>`
      )
    }
    const markerColor = formatSvgColor(el.stroke) ?? '#1E3A5F'
    if (el.markerStart && el.markerStart !== 'none') {
      const xml = buildMarkerXml(markerDefId(el.id, 'start', prefix), el.markerStart, markerColor)
      if (xml) defs.push(xml)
    }
    if (el.markerEnd && el.markerEnd !== 'none') {
      const xml = buildMarkerXml(markerDefId(el.id, 'end', prefix), el.markerEnd, markerColor)
      if (xml) defs.push(xml)
    }
  }
  if (defs.length === 0) return ''
  return `  <defs>\n    ${defs.join('\n    ')}\n  </defs>`
}

/** 构造页面分组父子关系索引，供真嵌套 <g> 渲染使用 */
export function buildGroupTreeIndex(elements: ReadonlyArray<DesignElement>): {
  byId: Map<string, DesignElement>
  childToGroupId: Map<string, string>
  rootElements: DesignElement[]
} {
  const byId = new Map<string, DesignElement>()
  for (const el of elements) byId.set(el.id, el)

  const childToGroupId = new Map<string, string>()
  for (const el of elements) {
    if (el.type !== 'group' || !el.childIds?.length) continue
    for (const childId of el.childIds) {
      if (childId !== el.id && byId.has(childId) && !childToGroupId.has(childId)) {
        childToGroupId.set(childId, el.id)
      }
    }
  }

  const rootElements = elements
    .filter((el) => !childToGroupId.has(el.id))
    .sort((a, b) => a.zIndex - b.zIndex)

  return { byId, childToGroupId, rootElements }
}

/** 单个元素（含真嵌套 group 与 V2 矢量图元）→ SVG 节点字符串 */
export function elementToSvgStringV2(
  element: DesignElement,
  allElements: ReadonlyArray<DesignElement> = [],
  options?: DesignSvgV2Options,
  visitedGroups?: Set<string>
): string {
  if (element.hidden) return ''
  const prefix = options?.idPrefix ?? ''

  const fill = element.gradient && element.gradient.stops.length >= 2
    ? `url(#${gradientDefId(element.id, prefix)})`
    : (formatSvgColor(element.fill) ?? 'none')
  const stroke = formatSvgColor(element.stroke)
  const strokeWidth = element.strokeWidth
  const strokeDasharray = resolveStrokeDasharray(element.strokeDasharray)
  const opacity = element.opacity
  const filterAttr = element.shadow ? `filter="url(#${shadowDefId(element.id, prefix)})"` : ''
  const markerStartAttr =
    element.markerStart && element.markerStart !== 'none'
      ? `marker-start="url(#${markerDefId(element.id, 'start', prefix)})"`
      : ''
  const markerEndAttr =
    element.markerEnd && element.markerEnd !== 'none'
      ? `marker-end="url(#${markerDefId(element.id, 'end', prefix)})"`
      : ''

  const transform = element.rotation !== 0
    ? `rotate(${element.rotation} ${element.x + element.w / 2} ${element.y + element.h / 2})`
    : ''

  const styleParts: string[] = []
  if (stroke !== undefined) styleParts.push(`stroke="${stroke}"`)
  if (strokeWidth !== undefined) styleParts.push(`stroke-width="${strokeWidth}"`)
  if (strokeDasharray) styleParts.push(`stroke-dasharray="${strokeDasharray}"`)
  if (element.strokeLinecap !== undefined) styleParts.push(`stroke-linecap="${element.strokeLinecap}"`)
  if (element.strokeLinejoin !== undefined) styleParts.push(`stroke-linejoin="${element.strokeLinejoin}"`)
  if (opacity !== undefined) styleParts.push(`opacity="${opacity}"`)
  if (filterAttr) styleParts.push(filterAttr)
  const styleStr = styleParts.join(' ')

  switch (element.type) {
    case 'rect': {
      const rxAttr = element.rx !== undefined && element.rx > 0 ? ` rx="${element.rx}"` : ''
      const ryValue = element.ry !== undefined && element.ry > 0 ? element.ry : element.rx
      const ryAttr = ryValue !== undefined && ryValue > 0 ? ` ry="${ryValue}"` : ''
      return `<rect x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}"${rxAttr}${ryAttr} fill="${fill}" ${styleStr} ${transform ? `transform="${transform}"` : ''} />`
    }

    case 'ellipse':
      return `<ellipse cx="${element.x + element.w / 2}" cy="${element.y + element.h / 2}" rx="${element.w / 2}" ry="${element.h / 2}" fill="${fill}" ${styleStr} ${transform ? `transform="${transform}"` : ''} />`

    case 'line': {
      const markerAttrs = [markerStartAttr, markerEndAttr].filter(Boolean).join(' ')
      return `<line x1="${element.x}" y1="${element.y}" x2="${element.x + element.w}" y2="${element.y + element.h}" fill="none" ${styleStr} ${markerAttrs} ${transform ? `transform="${transform}"` : ''} />`
    }

    case 'connector': {
      const route = computeConnectorRoute(element, allElements)
      const markerAttrs = [markerStartAttr, markerEndAttr].filter(Boolean).join(' ')
      return `<path d="${escapeXmlAttribute(route.pathData)}" fill="none" ${styleStr} ${markerAttrs} />`
    }

    case 'path': {
      const fallback = `M${element.x},${element.y} L${element.x + element.w},${element.y} L${element.x + element.w},${element.y + element.h} L${element.x},${element.y + element.h} Z`
      const pathD = safePathData(element.pathData, fallback)
      const localTransform = computePathLocalTransform(pathD, element.x, element.y, element.w, element.h)
      const combinedTransform = [transform, localTransform].filter(Boolean).join(' ')
      const markerAttrs = [markerStartAttr, markerEndAttr].filter(Boolean).join(' ')
      return `<path d="${escapeXmlAttribute(pathD)}" fill="${fill}" ${styleStr} ${markerAttrs} ${combinedTransform ? `transform="${combinedTransform}"` : ''} />`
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

    case 'image': {
      const dataUrl = element.imageAssetId ? options?.assetDataUrls?.[element.imageAssetId] : undefined
      if (dataUrl && dataUrl.length <= MAX_IMAGE_DATA_URL_CHARS && SAFE_IMAGE_DATA_URL.test(dataUrl)) {
        return `<image href="${escapeXmlAttribute(dataUrl)}" x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}" preserveAspectRatio="xMidYMid meet" ${opacity !== undefined ? `opacity="${opacity}"` : ''} ${filterAttr} ${transform ? `transform="${transform}"` : ''} />`
      }
      return `<rect x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}" fill="#F3F4F6" stroke="#CBD5E1" stroke-width="1" ${transform ? `transform="${transform}"` : ''} />`
    }

    case 'preset': {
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
            const pathFill = presetPath.fill === null ? 'none' : formatSvgColor(presetPath.fill) ?? fill
            const pathStroke = presetPath.stroke === null ? 'none' : formatSvgColor(presetPath.stroke) ?? stroke
            const attributes = [
              `d="${escapeXmlAttribute(d)}"`,
              `fill="${pathFill}"`,
              ...(pathStroke !== undefined ? [`stroke="${pathStroke}"`] : []),
              ...(presetPath.strokeWidth !== undefined ? [`stroke-width="${presetPath.strokeWidth}"`] : []),
              ...(strokeDasharray ? [`stroke-dasharray="${strokeDasharray}"`] : []),
              ...(presetPath.opacity !== undefined ? [`opacity="${presetPath.opacity}"`] : [])
            ]
            return `<path ${attributes.join(' ')} />`
          })
          .filter(Boolean)
          .join('')
        if (paths) {
          const groupAttrs = [
            `id="${escapeXmlAttribute(element.id)}"`,
            `data-pptx-authoring="preset"`,
            `data-pptx-object="shape"`,
            `data-pptx-prst="${escapeXmlAttribute(element.presetName ?? 'rect')}"`,
            `data-pptx-frame="${element.x} ${element.y} ${element.w} ${element.h}"`,
            `transform="${localTransform}"`,
            ...(opacity !== undefined ? [`opacity="${opacity}"`] : []),
            ...(filterAttr ? [filterAttr] : [])
          ]
          const presetGroup = `<g ${groupAttrs.join(' ')}>${paths}</g>`
          return transform ? `<g transform="${transform}">${presetGroup}</g>` : presetGroup
        }
      }
      return `<rect x="${element.x}" y="${element.y}" width="${element.w}" height="${element.h}" rx="8" ry="8" fill="${fill}" ${styleStr} ${transform ? `transform="${transform}"` : ''} />`
    }

    case 'group': {
      // 真嵌套 <g> 分组渲染（保留组透明度与组变换，避免子元素平铺丢失层级属性）
      const seen = visitedGroups ?? new Set<string>()
      if (seen.has(element.id)) return ''
      const nextSeen = new Set(seen)
      nextSeen.add(element.id)
      const byId = new Map(allElements.map((item) => [item.id, item]))
      const children = (element.childIds ?? [])
        .map((id) => byId.get(id))
        .filter((item): item is DesignElement => Boolean(item && !item.hidden))
        .sort((a, b) => a.zIndex - b.zIndex)
      if (children.length === 0) return ''
      const inner = children
        .map((child) => elementToSvgStringV2(child, allElements, options, nextSeen))
        .filter(Boolean)
        .join('\n    ')
      const attrs = [
        `id="${escapeXmlAttribute(element.id)}"`,
        `data-design-group="true"`,
        ...(opacity !== undefined ? [`opacity="${opacity}"`] : []),
        ...(filterAttr ? [filterAttr] : [])
      ]
      return `<g ${attrs.join(' ')}>\n    ${inner}\n  </g>`
    }

    default:
      return ''
  }
}

/** 单页 → 完整 V2 SVG 文档字符串（含 <defs> 渐变/阴影/端符 与真嵌套 <g> 分组） */
export function pageToSvgStringV2(
  page: DesignPage,
  options?: DesignSvgV2Options
): string {
  const bg = formatSvgColor(page.background) ?? '#FFFFFF'
  const defs = buildPageSvgDefsString(page.elements, options?.idPrefix ?? '')
  const { rootElements } = buildGroupTreeIndex(page.elements)
  const body = rootElements
    .filter((el) => !el.hidden)
    .map((el) => elementToSvgStringV2(el, page.elements, options))
    .filter(Boolean)
    .map((chunk) => `  ${chunk}`)
    .join('\n')

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${page.width} ${page.height}">`,
    ...(defs ? [defs] : []),
    `  <rect width="${page.width}" height="${page.height}" fill="${bg}" />`,
    ...(body ? [body] : []),
    '</svg>'
  ].join('\n')
}

export function documentToSvgStringsV2(
  doc: DesignDocumentV1,
  options?: DesignSvgV2Options
): string[] {
  return doc.pages.map((page) => pageToSvgStringV2(page, options))
}
