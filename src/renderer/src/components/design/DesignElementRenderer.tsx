import type { ReactElement, ReactNode } from 'react'
import {
  computeConnectorRoute,
  formatSvgColor,
  resolveStrokeDasharray,
  type DesignElement,
  type DesignLineMarker
} from '@shared/design-document'
import {
  computePathLocalTransform,
  DEFAULT_DESIGN_FONT_FAMILY,
  wrapDesignTextLines
} from '@shared/design-svg-serializer'
import {
  gradientDefId,
  linearGradientCoordinates,
  markerDefId,
  shadowDefId
} from '../../design/design-svg'

/**
 * 为当前页面内的渐变、投影与线端符输出 <defs> 节点。
 * 仅在存在任意 V2 效果时渲染，避免空 <defs> 污染极简 SVG 结构。
 */
export function DesignSvgDefs({
  elements,
  idPrefix = ''
}: {
  elements: ReadonlyArray<DesignElement>
  idPrefix?: string
}): ReactElement | null {
  const nodes: ReactElement[] = []

  for (const el of elements) {
    if (el.hidden) continue
    if (el.gradient && el.gradient.stops.length >= 2) {
      const coords = linearGradientCoordinates(el.gradient.angle)
      const gid = gradientDefId(el.id, idPrefix)
      nodes.push(
        <linearGradient
          key={gid}
          id={gid}
          x1={coords.x1}
          y1={coords.y1}
          x2={coords.x2}
          y2={coords.y2}
        >
          {el.gradient.stops.map((stop, idx) => (
            <stop
              key={`${gid}-s-${idx}`}
              offset={`${stop.offset}%`}
              stopColor={formatSvgColor(stop.color) ?? '#000000'}
              {...(stop.opacity !== undefined ? { stopOpacity: stop.opacity } : {})}
            />
          ))}
        </linearGradient>
      )
    }
    if (el.shadow) {
      const sid = shadowDefId(el.id, idPrefix)
      nodes.push(
        <filter key={sid} id={sid} x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow
            dx={el.shadow.offsetX}
            dy={el.shadow.offsetY}
            stdDeviation={Number((el.shadow.blur / 2).toFixed(2))}
            floodColor={formatSvgColor(el.shadow.color) ?? '#0F172A'}
            floodOpacity={el.shadow.opacity}
          />
        </filter>
      )
    }
    const markerColor = formatSvgColor(el.stroke) ?? '#1E3A5F'
    if (el.markerStart && el.markerStart !== 'none') {
      const mid = markerDefId(el.id, 'start', idPrefix)
      const markerNode = renderMarkerDef(mid, el.markerStart, markerColor)
      if (markerNode) nodes.push(markerNode)
    }
    if (el.markerEnd && el.markerEnd !== 'none') {
      const mid = markerDefId(el.id, 'end', idPrefix)
      const markerNode = renderMarkerDef(mid, el.markerEnd, markerColor)
      if (markerNode) nodes.push(markerNode)
    }
  }

  if (nodes.length === 0) return null
  return <defs>{nodes}</defs>
}

function renderMarkerDef(
  id: string,
  kind: DesignLineMarker,
  color: string
): ReactElement | null {
  switch (kind) {
    case 'arrow':
      return (
        <marker
          key={id}
          id={id}
          viewBox="0 0 10 10"
          refX={8}
          refY={5}
          markerWidth={7}
          markerHeight={7}
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill={color} />
        </marker>
      )
    case 'open-arrow':
      return (
        <marker
          key={id}
          id={id}
          viewBox="0 0 10 10"
          refX={8}
          refY={5}
          markerWidth={7}
          markerHeight={7}
          orient="auto-start-reverse"
        >
          <path
            d="M 1 1 L 9 5 L 1 9"
            fill="none"
            stroke={color}
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </marker>
      )
    case 'dot':
      return (
        <marker
          key={id}
          id={id}
          viewBox="0 0 10 10"
          refX={5}
          refY={5}
          markerWidth={6}
          markerHeight={6}
          orient="auto"
        >
          <circle cx={5} cy={5} r={3.5} fill={color} />
        </marker>
      )
    case 'dimension-tick':
      return (
        <marker
          key={id}
          id={id}
          viewBox="0 0 10 10"
          refX={5}
          refY={5}
          markerWidth={8}
          markerHeight={8}
          orient="auto"
        >
          <path d="M 2 8 L 8 2" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        </marker>
      )
    case 'none':
    default:
      return null
  }
}

/**
 * 把单个 DesignElement 渲染为对应的 SVG 子节点。
 * 支持 V2 矢量图元（圆角 rx/ry、虚线、端符、线性渐变、柔和投影、connector 智能连线、真嵌套 <g> 分组）。
 */
export function DesignElementRenderer({
  element,
  assetDataUrl,
  assetDataUrls,
  allElements,
  defsPrefix = '',
  visitedGroupIds
}: {
  element: DesignElement
  assetDataUrl?: string
  assetDataUrls?: Readonly<Record<string, string>>
  allElements?: ReadonlyArray<DesignElement>
  defsPrefix?: string
  visitedGroupIds?: ReadonlySet<string>
}): ReactNode {
  if (element.hidden) return null

  const fill = element.gradient && element.gradient.stops.length >= 2
    ? `url(#${gradientDefId(element.id, defsPrefix)})`
    : formatSvgColor(element.fill)
  const stroke = formatSvgColor(element.stroke)
  const strokeWidth = element.strokeWidth
  const strokeLinecap = element.strokeLinecap
  const strokeLinejoin = element.strokeLinejoin
  const strokeDasharray = resolveStrokeDasharray(element.strokeDasharray)
  const opacity = element.opacity
  const filter = element.shadow ? `url(#${shadowDefId(element.id, defsPrefix)})` : undefined
  const markerStart =
    element.markerStart && element.markerStart !== 'none'
      ? `url(#${markerDefId(element.id, 'start', defsPrefix)})`
      : undefined
  const markerEnd =
    element.markerEnd && element.markerEnd !== 'none'
      ? `url(#${markerDefId(element.id, 'end', defsPrefix)})`
      : undefined

  const styleProps = {
    ...(fill !== undefined ? { fill } : { fill: 'none' }),
    ...(stroke !== undefined ? { stroke } : {}),
    ...(strokeWidth !== undefined ? { strokeWidth } : {}),
    ...(strokeDasharray ? { strokeDasharray } : {}),
    ...(strokeLinecap !== undefined ? { strokeLinecap } : {}),
    ...(strokeLinejoin !== undefined ? { strokeLinejoin } : {}),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(filter ? { filter } : {})
  }

  const transform = element.rotation !== 0
    ? `rotate(${element.rotation} ${element.x + element.w / 2} ${element.y + element.h / 2})`
    : undefined

  switch (element.type) {
    case 'rect': {
      const rx = element.rx && element.rx > 0 ? element.rx : undefined
      const ry = element.ry && element.ry > 0 ? element.ry : rx
      return (
        <rect
          x={element.x}
          y={element.y}
          width={element.w}
          height={element.h}
          {...(rx !== undefined ? { rx } : {})}
          {...(ry !== undefined ? { ry } : {})}
          {...styleProps}
          {...(transform ? { transform } : {})}
        />
      )
    }

    case 'ellipse':
      return (
        <ellipse
          cx={element.x + element.w / 2}
          cy={element.y + element.h / 2}
          rx={element.w / 2}
          ry={element.h / 2}
          {...styleProps}
          {...(transform ? { transform } : {})}
        />
      )

    case 'line':
      return (
        <line
          x1={element.x}
          y1={element.y}
          x2={element.x + element.w}
          y2={element.y + element.h}
          {...styleProps}
          fill="none"
          {...(markerStart ? { markerStart } : {})}
          {...(markerEnd ? { markerEnd } : {})}
          {...(transform ? { transform } : {})}
        />
      )

    case 'connector': {
      const route = computeConnectorRoute(element, allElements ?? [])
      return (
        <g>
          {/* Wide invisible stroke for comfortable pointer hit-testing */}
          <path
            d={route.pathData}
            fill="none"
            stroke="transparent"
            strokeWidth={Math.max(12, (strokeWidth ?? 2) + 8)}
          />
          <path
            d={route.pathData}
            {...styleProps}
            fill="none"
            stroke={stroke ?? '#1E3A5F'}
            strokeWidth={strokeWidth ?? 2}
            {...(markerStart ? { markerStart } : {})}
            {...(markerEnd ? { markerEnd } : {})}
          />
        </g>
      )
    }

    case 'path': {
      const pathD = element.pathData ?? `M${element.x},${element.y} L${element.x + element.w},${element.y + element.h}`
      const localTransform = computePathLocalTransform(pathD, element.x, element.y, element.w, element.h)
      const combinedTransform = [transform, localTransform].filter(Boolean).join(' ') || undefined
      return (
        <path
          d={pathD}
          {...styleProps}
          {...(markerStart ? { markerStart } : {})}
          {...(markerEnd ? { markerEnd } : {})}
          {...(combinedTransform ? { transform: combinedTransform } : {})}
        />
      )
    }

    case 'text': {
      const rawText = element.text ?? ''
      const fontSize = element.fontSize ?? 24
      const lines = wrapDesignTextLines(rawText, element.w, fontSize, element.letterSpacing ?? 0)
      const lineStep = Math.round(fontSize * (element.lineHeight ?? 1.35))
      const textX = element.textAlign === 'center'
        ? element.x + element.w / 2
        : element.textAlign === 'right'
          ? element.x + element.w
          : element.x
      return (
        <text
          x={textX}
          y={element.y + fontSize}
          fontSize={fontSize}
          fontFamily={element.fontFamily ?? DEFAULT_DESIGN_FONT_FAMILY}
          fontWeight={element.fontWeight ?? 'normal'}
          {...(element.letterSpacing !== undefined ? { letterSpacing: element.letterSpacing } : {})}
          textAnchor={textAnchorForAlign(element.textAlign)}
          {...styleProps}
          {...(transform ? { transform } : {})}
        >
          {lines.length <= 1
            ? (lines[0] ?? rawText)
            : lines.map((line, index) => (
              <tspan key={`${element.id}-line-${index}`} x={textX} dy={index === 0 ? 0 : lineStep}>
                {line || ' '}
              </tspan>
            ))}
        </text>
      )
    }

    case 'image': {
      const resolvedUrl = assetDataUrl ?? (element.imageAssetId ? assetDataUrls?.[element.imageAssetId] : undefined)
      return resolvedUrl ? (
        <image
          href={resolvedUrl}
          x={element.x}
          y={element.y}
          width={element.w}
          height={element.h}
          preserveAspectRatio="xMidYMid meet"
          {...(opacity !== undefined ? { opacity } : {})}
          {...(filter ? { filter } : {})}
          {...(transform ? { transform } : {})}
        />
      ) : (
        <rect
          x={element.x}
          y={element.y}
          width={element.w}
          height={element.h}
          fill="#F3F4F6"
          stroke="#CBD5E1"
          strokeWidth={1}
          {...(transform ? { transform } : {})}
        />
      )
    }

    case 'preset':
      if (element.presetPaths?.length || element.pathData) {
        const presetPaths = element.presetPaths?.length
          ? element.presetPaths
          : [{ d: element.pathData ?? '', fill: element.fill }]
        return (
          <g {...(transform ? { transform } : {})} {...(filter ? { filter } : {})}>
            <g transform={`translate(${element.x} ${element.y}) scale(${element.w / 200} ${element.h / 150})`}>
              {presetPaths.map((path, index) => (
                <path
                  key={`${element.id}-path-${index}`}
                  d={path.d}
                  {...styleProps}
                  filter={undefined}
                  fill={path.fill === null ? 'none' : formatSvgColor(path.fill) ?? styleProps.fill}
                  stroke={path.stroke === null ? 'none' : formatSvgColor(path.stroke) ?? styleProps.stroke}
                  {...(path.strokeWidth !== undefined ? { strokeWidth: path.strokeWidth } : {})}
                  {...(path.opacity !== undefined ? { opacity: path.opacity } : {})}
                />
              ))}
            </g>
          </g>
        )
      }
      return (
        <g {...(transform ? { transform } : {})}>
          <rect
            x={element.x}
            y={element.y}
            width={element.w}
            height={element.h}
            rx={8}
            ry={8}
            {...styleProps}
          />
          <text
            x={element.x + element.w / 2}
            y={element.y + element.h / 2}
            fontSize={11}
            fontFamily="sans-serif"
            fill="#999999"
            textAnchor="middle"
            dominantBaseline="middle"
          >
            {element.presetName ?? 'preset'}
          </text>
        </g>
      )

    case 'group': {
      // 当提供全页 elements 时渲染真嵌套 <g>（完整保留组 opacity/filter 与子元素树）
      if (allElements && element.childIds?.length) {
        const seen = visitedGroupIds ?? new Set<string>()
        if (seen.has(element.id)) return null
        const nextSeen = new Set(seen)
        nextSeen.add(element.id)
        const byId = new Map(allElements.map((item) => [item.id, item]))
        const children = element.childIds
          .map((id) => byId.get(id))
          .filter((item): item is DesignElement => Boolean(item && !item.hidden))
          .sort((a, b) => a.zIndex - b.zIndex)
        return (
          <g
            data-design-group={element.id}
            {...(opacity !== undefined ? { opacity } : {})}
            {...(filter ? { filter } : {})}
          >
            {children.map((child) => (
              <DesignElementRenderer
                key={child.id}
                element={child}
                assetDataUrl={child.imageAssetId ? assetDataUrls?.[child.imageAssetId] : undefined}
                assetDataUrls={assetDataUrls}
                allElements={allElements}
                defsPrefix={defsPrefix}
                visitedGroupIds={nextSeen}
              />
            ))}
            <rect
              x={element.x}
              y={element.y}
              width={element.w}
              height={element.h}
              fill="transparent"
              stroke="none"
            />
          </g>
        )
      }
      return (
        <rect
          x={element.x}
          y={element.y}
          width={element.w}
          height={element.h}
          fill="transparent"
          stroke="none"
          {...(transform ? { transform } : {})}
        />
      )
    }

    default:
      return null
  }
}

function textAnchorForAlign(align: DesignElement['textAlign']): 'start' | 'middle' | 'end' {
  switch (align) {
    case 'center':
      return 'middle'
    case 'right':
      return 'end'
    case 'left':
    default:
      return 'start'
  }
}
