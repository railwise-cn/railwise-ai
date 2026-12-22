import {
  computeConnectorRoute,
  createDesignElement,
  nextZIndex,
  normalizeDesignElement,
  type DesignAsset,
  type DesignElement,
  type DesignPage
} from '@shared/design-document'
import { wrapDesignTextLines } from '@shared/design-svg-serializer'
import type { DesignCanvasCommandV1, DesignCanvasOperation } from '@shared/design-workspace'

// ---------------------------------------------------------------------------
// Free-Canvas Visual Critic（视觉自检）+ 一轮自动修补 + 离屏试渲染模拟
// ---------------------------------------------------------------------------

export type DesignVisualIssueSeverity = 'error' | 'warning' | 'info'

export type DesignVisualIssueKind =
  | 'text_overflow'
  | 'out_of_bounds'
  | 'low_contrast'
  | 'label_collision'

export type DesignVisualIssue = {
  id: string
  kind: DesignVisualIssueKind
  severity: DesignVisualIssueSeverity
  elementId: string
  relatedElementId?: string
  message: string
  autoFixable: boolean
  metrics?: Record<string, number>
}

export type DesignVisualAuditReport = {
  score: number
  issues: DesignVisualIssue[]
  summary: string
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '').trim()
  if (!/^[0-9A-Fa-f]{6}$/.test(clean)) return [0, 0, 0]
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16)
  ]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

export function wcagContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function elementBounds(el: DesignElement, allElements: ReadonlyArray<DesignElement>): {
  x: number
  y: number
  w: number
  h: number
} {
  if (el.type === 'connector') {
    return computeConnectorRoute(el, allElements).bounds
  }
  if (el.type === 'line') {
    const minX = Math.min(el.x, el.x + el.w)
    const minY = Math.min(el.y, el.y + el.h)
    return {
      x: minX,
      y: minY,
      w: Math.abs(el.w),
      h: Math.abs(el.h)
    }
  }
  return { x: el.x, y: el.y, w: el.w, h: el.h }
}

function backgroundColorBehindPoint(
  px: number,
  py: number,
  targetZIndex: number,
  page: DesignPage
): string {
  const sorted = [...page.elements]
    .filter((el) => !el.hidden && el.zIndex < targetZIndex && (el.opacity ?? 1) >= 0.4)
    .sort((a, b) => b.zIndex - a.zIndex)
  for (const el of sorted) {
    if (el.type !== 'rect' && el.type !== 'ellipse' && el.type !== 'preset') continue
    const fillHex = el.gradient?.stops?.[0]?.color ?? el.fill
    if (!fillHex) continue
    if (px >= el.x && px <= el.x + el.w && py >= el.y && py <= el.y + el.h) {
      return fillHex
    }
  }
  return page.background ?? 'FFFFFF'
}

function intersectionArea(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const yOverlap = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  return xOverlap * yOverlap
}

/**
 * 对当前画布页面执行自动视觉质量审计（Visual Critic）：
 * 1. 文本框溢出（折行高度超出文本框高度）
 * 2. 元素越界裁切（超出画布边界）
 * 3. WCAG 对比度不足（文字前景与底层背景对比度低于标准阈值）
 * 4. 标签/文本碰撞重叠
 */
export function runDesignVisualAudit(page: DesignPage): DesignVisualAuditReport {
  const issues: DesignVisualIssue[] = []
  const visible = page.elements.filter((el) => !el.hidden && el.type !== 'group')
  const marginTolerance = 2

  for (const el of visible) {
    const b = elementBounds(el, page.elements)

    // 1. Out-of-bounds clipping check (skip locked full-page references)
    if (!el.locked) {
      const clipLeft = b.x < -marginTolerance
      const clipTop = b.y < -marginTolerance
      const clipRight = b.x + b.w > page.width + marginTolerance
      const clipBottom = b.y + b.h > page.height + marginTolerance
      if (clipLeft || clipTop || clipRight || clipBottom) {
        issues.push({
          id: `oob_${el.id}`,
          kind: 'out_of_bounds',
          severity: 'warning',
          elementId: el.id,
          message: `元素「${el.name || el.type}」超出画布边界 (${Math.round(b.x)}, ${Math.round(b.y)}, ${Math.round(b.w)}×${Math.round(b.h)})`,
          autoFixable: true,
          metrics: { x: b.x, y: b.y, w: b.w, h: b.h }
        })
      }
    }

    // 2. Text overflow & contrast check
    if (el.type === 'text' && (el.text ?? '').trim().length > 0) {
      const fontSize = el.fontSize ?? 24
      const lineHeight = el.lineHeight ?? 1.35
      const lines = wrapDesignTextLines(el.text ?? '', el.w, fontSize, el.letterSpacing ?? 0)
      const requiredHeight = Math.ceil(lines.length * fontSize * lineHeight)
      if (requiredHeight > el.h + Math.max(4, fontSize * 0.25)) {
        issues.push({
          id: `overflow_${el.id}`,
          kind: 'text_overflow',
          severity: 'warning',
          elementId: el.id,
          message: `文本「${(el.text ?? '').slice(0, 14)}」需要高度约 ${requiredHeight}px，当前框高仅 ${Math.round(el.h)}px`,
          autoFixable: !el.locked,
          metrics: { requiredHeight, currentHeight: el.h, lineCount: lines.length }
        })
      }

      const fg = el.fill ?? '1A1A2E'
      const bg = backgroundColorBehindPoint(el.x + el.w / 2, el.y + el.h / 2, el.zIndex, page)
      const ratio = wcagContrastRatio(fg, bg)
      const isLargeText = fontSize >= 24 || (fontSize >= 18 && Number(el.fontWeight ?? 400) >= 600)
      const minRatio = isLargeText ? 3.0 : 4.5
      if (ratio < minRatio) {
        issues.push({
          id: `contrast_${el.id}`,
          kind: 'low_contrast',
          severity: ratio < 2.2 ? 'error' : 'warning',
          elementId: el.id,
          message: `文本「${(el.text ?? '').slice(0, 14)}」与背景对比度过低 (${ratio.toFixed(2)}:1 < ${minRatio}:1)`,
          autoFixable: !el.locked,
          metrics: { ratio: Number(ratio.toFixed(2)), minRatio }
        })
      }
    }
  }

  // 3. Pairwise colliding text labels
  const textEls = visible
    .filter((el) => el.type === 'text' && (el.text ?? '').trim().length > 0)
    .sort((a, b) => a.zIndex - b.zIndex)
  for (let i = 0; i < textEls.length; i += 1) {
    const a = textEls[i]!
    const areaA = Math.max(1, a.w * a.h)
    for (let j = i + 1; j < textEls.length; j += 1) {
      const b = textEls[j]!
      const areaB = Math.max(1, b.w * b.h)
      const overlap = intersectionArea(a, b)
      if (overlap / Math.min(areaA, areaB) > 0.15) {
        issues.push({
          id: `collide_${a.id}_${b.id}`,
          kind: 'label_collision',
          severity: 'warning',
          elementId: b.id,
          relatedElementId: a.id,
          message: `文本「${(b.text ?? '').slice(0, 12)}」与「${(a.text ?? '').slice(0, 12)}」区域重叠`,
          autoFixable: !b.locked
        })
      }
    }
  }

  const penalty = issues.reduce((sum, issue) => sum + (issue.severity === 'error' ? 18 : 8), 0)
  const score = Math.max(0, 100 - penalty)
  const summary =
    issues.length === 0
      ? '视觉自检通过：无文本溢出、越界裁切、低对比度或标注重叠。'
      : `发现 ${issues.length} 处视觉排版问题（评分 ${score}/100）。`

  return { score, issues, summary }
}

/**
 * 1 轮确定性视觉自检自动修补（返回修补后的页面和对应 patch 操作列表）。
 */
export function applyVisualAuditAutoFix(
  page: DesignPage,
  report: DesignVisualAuditReport
): {
  page: DesignPage
  appliedFixes: string[]
  patchOperations: DesignCanvasOperation[]
} {
  const nextPage = structuredClone(page)
  const patchesById = new Map<string, Record<string, unknown>>()
  const appliedFixes: string[] = []

  const mergePatch = (id: string, patch: Record<string, unknown>): void => {
    const prev = patchesById.get(id) ?? {}
    patchesById.set(id, { ...prev, ...patch })
  }

  for (const issue of report.issues) {
    if (!issue.autoFixable) continue
    const el = nextPage.elements.find((item) => item.id === issue.elementId)
    if (!el || el.locked) continue

    if (issue.kind === 'text_overflow' && issue.metrics?.requiredHeight) {
      const nextH = Math.min(
        Math.max(el.h, Math.ceil(issue.metrics.requiredHeight) + 6),
        Math.max(24, nextPage.height - Math.max(0, el.y) - 8)
      )
      if (nextH > el.h) {
        el.h = nextH
        mergePatch(el.id, { h: nextH })
        appliedFixes.push(`扩展文本「${(el.text ?? '').slice(0, 12)}」高度至 ${nextH}px`)
      }
    } else if (issue.kind === 'low_contrast' && el.type === 'text') {
      const bg = backgroundColorBehindPoint(el.x + el.w / 2, el.y + el.h / 2, el.zIndex, nextPage)
      const bgLum = relativeLuminance(bg)
      const betterFill = bgLum > 0.45 ? '0F172A' : 'FFFFFF'
      if (el.fill !== betterFill) {
        el.fill = betterFill
        mergePatch(el.id, { fill: betterFill })
        appliedFixes.push(`提升文本「${(el.text ?? '').slice(0, 12)}」对比度色为 #${betterFill}`)
      }
    } else if (issue.kind === 'out_of_bounds' && el.type !== 'connector' && el.type !== 'line') {
      const margin = 8
      const clampedW = Math.min(el.w, Math.max(16, nextPage.width - margin * 2))
      const clampedH = Math.min(el.h, Math.max(16, nextPage.height - margin * 2))
      const clampedX = Math.max(margin, Math.min(nextPage.width - clampedW - margin, el.x))
      const clampedY = Math.max(margin, Math.min(nextPage.height - clampedH - margin, el.y))
      if (clampedX !== el.x || clampedY !== el.y || clampedW !== el.w || clampedH !== el.h) {
        el.x = Math.round(clampedX)
        el.y = Math.round(clampedY)
        el.w = Math.round(clampedW)
        el.h = Math.round(clampedH)
        mergePatch(el.id, { x: el.x, y: el.y, w: el.w, h: el.h })
        appliedFixes.push(`将越界元素「${el.name || el.type}」回正至画布安全区内`)
      }
    } else if (issue.kind === 'label_collision' && issue.relatedElementId) {
      const other = nextPage.elements.find((item) => item.id === issue.relatedElementId)
      if (other) {
        const candidateBelow = Math.round(other.y + other.h + 6)
        const candidateAbove = Math.round(other.y - el.h - 6)
        const nextY = candidateBelow + el.h <= nextPage.height - 8
          ? candidateBelow
          : Math.max(8, candidateAbove)
        if (nextY !== el.y) {
          el.y = nextY
          mergePatch(el.id, { y: nextY })
          appliedFixes.push(`错开重叠文本「${(el.text ?? '').slice(0, 12)}」至 Y=${nextY}`)
        }
      }
    }
  }

  const patchOperations: DesignCanvasOperation[] = [...patchesById.entries()].map(
    ([elementId, patch]) => ({
      kind: 'update',
      elementId,
      patch: patch as Extract<DesignCanvasOperation, { kind: 'update' }>['patch']
    })
  )

  return {
    page: nextPage,
    appliedFixes,
    patchOperations
  }
}

/**
 * 离屏试执行一组 AI 画布命令，产出预览页面与人类可读变更摘要（不修改真实 store）。
 */
export function simulateCanvasCommandsOnPage(
  sourcePage: DesignPage,
  commands: ReadonlyArray<DesignCanvasCommandV1>,
  assets: ReadonlyArray<DesignAsset> = []
): {
  previewPage: DesignPage
  summaries: string[]
  operationCount: number
} {
  const previewPage = structuredClone(sourcePage)
  const validAssetIds = new Set(assets.map((a) => a.id))
  const summaries: string[] = []
  let operationCount = 0

  for (const command of commands) {
    for (const op of command.operations) {
      operationCount += 1
      if (op.kind === 'add') {
        const parsed = normalizeDesignElement(op.element)
        const normalized = parsed ? createDesignElement(parsed.type, parsed) : null
        if (
          !normalized ||
          previewPage.elements.some((el) => el.id === normalized.id) ||
          (normalized.type === 'image' && (!normalized.imageAssetId || !validAssetIds.has(normalized.imageAssetId)))
        ) {
          continue
        }
        normalized.zIndex = nextZIndex(previewPage.elements)
        previewPage.elements.push(normalized)
        summaries.push(`+ 新增 ${normalized.name || normalized.type}`)
      } else if (op.kind === 'update') {
        const target = previewPage.elements.find((el) => el.id === op.elementId)
        if (!target || target.locked) continue
        const { fill, stroke, ...rest } = op.patch
        Object.assign(target, rest, {
          ...(fill !== undefined ? { fill: fill ?? undefined } : {}),
          ...(stroke !== undefined ? { stroke: stroke ?? undefined } : {})
        })
        summaries.push(`~ 修改 ${target.name || target.type}`)
      } else if (op.kind === 'remove') {
        const removeSet = new Set(op.elementIds)
        const before = previewPage.elements.length
        previewPage.elements = previewPage.elements.filter((el) => !removeSet.has(el.id) || el.locked)
        const removed = before - previewPage.elements.length
        if (removed > 0) summaries.push(`- 删除 ${removed} 个元素`)
      } else if (op.kind === 'group') {
        summaries.push(`组合 ${op.elementIds.length} 个元素`)
      } else if (op.kind === 'ungroup') {
        summaries.push(`取消组合 ${op.groupIds.length} 个分组`)
      }
    }
  }

  return { previewPage, summaries, operationCount }
}
