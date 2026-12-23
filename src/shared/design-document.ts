/**
 * Design 工作区核心数据模型。
 *
 * 这是 renderer / main / preload 三层共享的单一数据源：
 * - 设计文档（DesignDocumentV1）、页面（DesignPage）、元素（DesignElement）
 * - 画布格式预设（DesignCanvasFormat）
 * - 元素类型枚举（DesignElementType）
 *
 * 坐标系：96dpi 像素，原点左上角，y 向下。
 * 与 PPT Master 的 canvas_contract.py 一致（✅ 已核实 canvas_contract.py:115-123）。
 *
 * 约束来源（✅ svg_quality_checker.py:330-424）：
 * - 颜色用 hex 无 #（如 '1E3A5F'），与 fill/opacity 分离（不用 rgba）
 * - 全 inline 属性，无 class/style
 * - 无 mask/foreignObject/SMIL 动画
 *
 * 画布尺寸：任意正整数像素（✅ canvas_contract.py 只要求原点 0,0 + 正数 + 落在
 * PowerPoint 1-56 inch 范围内）。1280×720 只是 ppt169 预设的默认值，不是硬约束。
 *
 * 架构详见 docs/DESIGN_WORKSPACE_ARCHITECTURE.md。
 */

import { normalizePptxImportReport, type PptxDocumentMetadata } from './pptx-document'

// ---------------------------------------------------------------------------
// 画布格式预设
// ---------------------------------------------------------------------------

/**
 * 画布格式预设 key。
 * 每个对应一组默认尺寸（见 DESIGN_CANVAS_PRESETS）。
 * 'custom' 时用页面自定义的 width/height。
 */
export const DESIGN_CANVAS_FORMATS = [
  'ppt169',
  'ppt43',
  'a4',
  'poster-a2',
  'social-square',
  'social-story',
  'wechat-cover',
  'banner',
  'custom'
] as const

export type DesignCanvasFormat = (typeof DESIGN_CANVAS_FORMATS)[number]

/**
 * 画布尺寸预设表。
 *
 * 尺寸来源依据（✅ 已核实）：
 * - ppt169/ppt43：PPT Master config.py 的 CANVAS_FORMATS（1280×720 / 1024×768）
 * - a4：210×297mm @ 96dpi ≈ 794×1123px
 * - poster-a2：420×594mm @ 96dpi ≈ 1191×1684px
 * - social-square/social-story：Instagram/小红书常见尺寸
 * - wechat-cover：微信公众号封面常见尺寸
 * - banner：网页横幅常见尺寸
 */
export const DESIGN_CANVAS_PRESETS: ReadonlyArray<{
  format: Exclude<DesignCanvasFormat, 'custom'>
  width: number
  height: number
  labelKey: string
}> = [
  { format: 'ppt169', width: 1280, height: 720, labelKey: 'designFormatPpt169' },
  { format: 'ppt43', width: 1024, height: 768, labelKey: 'designFormatPpt43' },
  { format: 'a4', width: 794, height: 1123, labelKey: 'designFormatA4' },
  { format: 'poster-a2', width: 1191, height: 1684, labelKey: 'designFormatPosterA2' },
  { format: 'social-square', width: 1080, height: 1080, labelKey: 'designFormatSocialSquare' },
  { format: 'social-story', width: 1080, height: 1920, labelKey: 'designFormatSocialStory' },
  { format: 'wechat-cover', width: 900, height: 383, labelKey: 'designFormatWechatCover' },
  { format: 'banner', width: 1920, height: 600, labelKey: 'designFormatBanner' }
]

/** 默认格式（新建文档时） */
export const DEFAULT_DESIGN_CANVAS_FORMAT: DesignCanvasFormat = 'ppt169'

/**
 * Design 文档硬上限。
 *
 * 这些值同时供 renderer、IPC 与 main 持久化层使用。文档文件本身最多
 * 8 MiB；保存层仍会对最终 pretty-printed JSON（包含结尾换行）做一次
 * 精确校验，确保“保存成功”的文件一定能被读取层重新打开。
 */
export const DESIGN_DOCUMENT_LIMITS = Object.freeze({
  fileBytes: 8 * 1024 * 1024,
  pages: 256,
  elementsPerPage: 5_000,
  elementsTotal: 20_000,
  assets: 1_024,
  genericArrayItems: 20_000,
  genericObjectKeys: 128,
  genericContainers: 100_000,
  nestingDepth: 12,
  genericStringChars: 256 * 1024,
  idChars: 160,
  nameChars: 512,
  textChars: 256 * 1024,
  pathDataChars: 100_000,
  presetPathsPerElement: 256,
  childIdsPerGroup: 5_000,
  tokenValues: 1_024,
  fontFamilyChars: 512,
  fontWeightChars: 64,
  presetNameChars: 128
})

export type DesignDocumentLimitResult =
  | { ok: true; serializedBytes: number }
  | { ok: false; message: string }

export type DesignAppliedCommandRecord = {
  idempotencyKey: string
  revision: number
  appliedOperations: number
}

/**
 * 根据格式 key 获取预设尺寸。custom 格式返回 null（由调用方提供尺寸）。
 */
export function canvasSizeForFormat(
  format: DesignCanvasFormat,
  custom?: { width: number; height: number }
): { width: number; height: number } {
  if (format === 'custom') {
    const customWidth = Number.isFinite(custom?.width) ? custom!.width : 1280
    const customHeight = Number.isFinite(custom?.height) ? custom!.height : 720
    return {
      width: Math.max(1, Math.round(customWidth)),
      height: Math.max(1, Math.round(customHeight))
    }
  }
  const preset = DESIGN_CANVAS_PRESETS.find((p) => p.format === format)
  return preset
    ? { width: preset.width, height: preset.height }
    : { width: 1280, height: 720 }
}

// ---------------------------------------------------------------------------
// 元素类型
// ---------------------------------------------------------------------------

/**
 * 画布元素类型。每种对应一个 SVG 节点：
 * - rect → <rect>
 * - ellipse → <ellipse>
 * - line → <line>
 * - path → <path d>
 * - text → <text>
 * - image → <image href>
 * - preset → <g>（PPT Master 187 形状之一，由 preset_shape_svg.py 生成）
 * - group → <g>（子元素分组）
 *
 * 支持的 SVG 元素清单来源（✅ svg_to_pptx/drawingml_converter.py:244-256）。
 */
export const DESIGN_ELEMENT_TYPES = [
  'rect',
  'ellipse',
  'line',
  'path',
  'text',
  'image',
  'preset',
  'group',
  'connector'
] as const

export type DesignElementType = (typeof DESIGN_ELEMENT_TYPES)[number]

export const DESIGN_LINE_MARKERS = [
  'none',
  'arrow',
  'open-arrow',
  'dot',
  'dimension-tick'
] as const

export type DesignLineMarker = (typeof DESIGN_LINE_MARKERS)[number]

export const DESIGN_STROKE_DASH_PRESETS: Readonly<Record<'solid' | 'dashed' | 'dashdot' | 'centerline', string>> = {
  solid: '',
  dashed: '8 4',
  dashdot: '12 4 2 4',
  centerline: '20 4 3 4'
}

export function resolveStrokeDasharray(value: string | undefined): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'solid' || trimmed === 'none') return undefined
  if (trimmed in DESIGN_STROKE_DASH_PRESETS) {
    return DESIGN_STROKE_DASH_PRESETS[trimmed as keyof typeof DESIGN_STROKE_DASH_PRESETS] || undefined
  }
  if (/^[0-9.,\s]+$/.test(trimmed)) return trimmed
  return undefined
}

export type DesignGradientStop = {
  /** 0-100 percentage offset */
  offset: number
  /** 6-digit hex without '#' */
  color: string
  /** Optional 0-1 stop opacity */
  opacity?: number
}

export type DesignLinearGradient = {
  type: 'linear'
  /** Gradient angle in degrees (0 = left-to-right, 90 = top-to-bottom) */
  angle: number
  stops: DesignGradientStop[]
}

export type DesignShadow = {
  offsetX: number
  offsetY: number
  blur: number
  /** 6-digit hex without '#' */
  color: string
  /** 0-1 opacity */
  opacity: number
}

export const DESIGN_CONNECTOR_ANCHORS = [
  'auto',
  'top',
  'right',
  'bottom',
  'left',
  'center'
] as const

export type DesignConnectorAnchor = (typeof DESIGN_CONNECTOR_ANCHORS)[number]

export const DESIGN_CONNECTOR_ROUTINGS = [
  'straight',
  'orthogonal',
  'curved'
] as const

export type DesignConnectorRouting = (typeof DESIGN_CONNECTOR_ROUTINGS)[number]

export type DesignElementSurveyMeta = {
  symbolId?: string
  pointId?: string
  category?: string
  mileage?: string
  northM?: number
  eastM?: number
  layer?: string
}

export type DesignCadUnderlay = {
  id: string
  name: string
  sourceFileName?: string
  /** Optional inline ASCII DXF source (persisted when compact; large DXFs stay cached in renderer runtime). */
  dxfContent?: string
  scale: number
  offsetX: number
  offsetY: number
  rotation?: number
  visible: boolean
  opacity: number
  hiddenLayers?: string[]
  autoRotateTall?: boolean
  entityCount?: number
}

export type DesignPresetPath = {
  d: string
  /** undefined inherits the element paint; null explicitly means none. */
  fill?: string | null
  /** undefined inherits the element paint; null explicitly means none. */
  stroke?: string | null
  strokeWidth?: number
  opacity?: number
}

// ---------------------------------------------------------------------------
// 单个画布元素
// ---------------------------------------------------------------------------

/**
 * 单个画布元素。每个元素可直接渲染为一个 SVG 节点。
 *
 * 字段设计原则：
 * - 几何（x/y/w/h/rotation）：所有元素都有，数值为 96dpi 像素
 * - 样式（fill/stroke/opacity）：可选，全 inline 无 class
 * - 颜色：hex 无 # 字符串（如 '1E3A5F'），符合 svg_quality_checker 约束
 * - 类型特有属性放各自字段（text/imageSrc/presetName/pathData/childIds）
 */
export type DesignElement = {
  /** 元素 id，格式 'el_<时间戳><随机>'，文档内唯一 */
  id: string
  type: DesignElementType

  // 几何（96dpi 像素，左上原点）
  x: number
  y: number
  w: number
  h: number
  /** 旋转角度（度），0 为正，顺时针 */
  rotation: number

  // 样式（全可选，全 inline）
  /** 填充色，hex 无 #（如 '1E3A5F' */
  fill?: string
  /** 描边色，hex 无 # */
  stroke?: string
  /** 描边宽度（像素） */
  strokeWidth?: number
  /** 描边端点样式 */
  strokeLinecap?: 'butt' | 'round' | 'square'
  /** 描边拐角样式 */
  strokeLinejoin?: 'miter' | 'round' | 'bevel'
  /** 描边虚线样式（preset 名 'solid' | 'dashed' | 'dashdot' | 'centerline' 或 SVG dasharray 数值串） */
  strokeDasharray?: string
  /** 线条起点端符 */
  markerStart?: DesignLineMarker
  /** 线条终点端符 */
  markerEnd?: DesignLineMarker
  /** 矩形圆角半径 X / Y */
  rx?: number
  ry?: number
  /** 线性渐变填充（优先于纯色 fill） */
  gradient?: DesignLinearGradient
  /** 柔和投影效果 */
  shadow?: DesignShadow
  /** 不透明度 0-1。注意：svg_quality_checker 禁止 <g opacity=> 和 rgba，
   *  导出器会把透明度施加到具体元素，而不是结构分组。 */
  opacity?: number

  // type=text 特有
  text?: string
  fontSize?: number
  fontFamily?: string
  fontWeight?: string
  textAlign?: 'left' | 'center' | 'right'
  /** 字间距（像素），对应 SVG letter-spacing */
  letterSpacing?: number
  /** 行高倍数（默认 1.35） */
  lineHeight?: number

  // type=image 特有
  /** 图片资源 id（指向 document.assets），不是直接路径 */
  imageAssetId?: string

  // type=preset 特有
  /** PPT Master DrawingML 预设形状名（如 'rightArrow'）。
   *  取值来自 preset_shape_svg.py list（✅ 187 个，全 ASCII camelCase） */
  presetName?: string

  // type=path 特有
  /** SVG path d 属性值（如 'M10,10 L100,100'） */
  pathData?: string
  /** 复杂预设形状的有序多路径。pathData 继续保留首路径以兼容旧文档。 */
  presetPaths?: DesignPresetPath[]

  // type=group 特有
  /** 子元素 id 列表（文档内引用） */
  childIds?: string[]

  // type=connector 特有（智能连线，拖动关联节点自动重算路由）
  fromElementId?: string
  toElementId?: string
  fromAnchor?: DesignConnectorAnchor
  toAnchor?: DesignConnectorAnchor
  routing?: DesignConnectorRouting

  // 测绘/监测工程元数据（可选）
  surveyMeta?: DesignElementSurveyMeta

  // 通用元数据
  /** 图层面板显示名。缺省时用 type + 序号 */
  name?: string
  /** z 序（越大越在上）。同一文档内唯一性由 store 维护 */
  zIndex: number
  /** 锁定（不可选中/编辑） */
  locked?: boolean
  /** 隐藏（不渲染） */
  hidden?: boolean
}

// ---------------------------------------------------------------------------
// 单页画布
// ---------------------------------------------------------------------------

/**
 * 单页画布，对应一张幻灯片/一张图。
 * 一个文档可有多个页面（多页设计/PPT）。
 */
export type DesignPage = {
  id: string
  /** 页面名（如 'slide_01_cover'）。缺省用 'Page N' */
  name: string
  /** 画布宽度（96dpi 像素，任意正整数） */
  width: number
  /** 画布高度（96dpi 像素，任意正整数） */
  height: number
  /** 页面元素列表（按 zIndex 排序渲染） */
  elements: DesignElement[]
  /** 背景色（hex 无 #）。缺省透明或白 */
  background?: string
  /** 整页参考图资源 id（导入 PPT 时生成），用于“视觉保真”模式 */
  fidelityImageAssetId?: string
  /** 页面显示模式：editable=矢量元素可编辑；fidelity=整页参考图（视觉保真） */
  displayMode?: 'editable' | 'fidelity'
  /** 锁定式 CAD 矢量底图图层元数据（DXF 离屏 Canvas2D 渲染 + OSNAP 空间索引） */
  cadUnderlays?: DesignCadUnderlay[]
}

export type DesignImportDiagnosticSeverity = 'info' | 'warning' | 'error'

export type DesignImportDiagnostic = {
  code: string
  severity: DesignImportDiagnosticSeverity
  message: string
  pageNumber?: number
  pageId?: string
  elementId?: string
}

/**
 * Durable provenance and quality report for an imported PPTX.
 * The source path is intentionally excluded; only the user-visible filename
 * and bounded conversion facts are persisted with the design document.
 */
export type DesignImportReportV1 = {
  schemaVersion: 'v1'
  sourceType: 'pptx'
  sourceFileName: string
  sourceSlideCount: number
  convertedSlideCount: number
  importedAt: number
  mode: 'editable' | 'mixed' | 'fidelity'
  summary: {
    elementCount: number
    textElementCount: number
    imageElementCount: number
    warningCount: number
    errorCount: number
  }
  diagnostics: DesignImportDiagnostic[]
}

// ---------------------------------------------------------------------------
// 资源（图片等）
// ---------------------------------------------------------------------------

/**
 * 文档资源（主要是图片）。
 * 资源文件存在文档目录的 assets/ 下，元素通过 imageAssetId 引用。
 */
export type DesignAsset = {
  id: string
  /** 文件名（在文档专属 assets/ 目录下，如 'cover.png'；不得包含路径分隔符） */
  filename: string
  mimeType: string
  /** 原始像素尺寸（用于等比缩放计算） */
  width: number
  height: number
  /** 文件字节大小（用于限制/校验） */
  byteSize: number
}

// ---------------------------------------------------------------------------
// 设计文档
// ---------------------------------------------------------------------------

/**
 * 完整设计文档。序列化为 JSON 存盘。
 *
 * 序列化路径：
 * - 存盘：DesignDocumentV1 JSON + assets/ 图片 → <workspace>/.workwise/design/
 * - SVG 渲染：每页 elements → SVG 节点（CanvasView 组件）
 * - 导出 PPTX：每页 → <svg viewBox="0 0 W H"> → svg_to_pptx.py
 */
export type DesignDocumentV1 = {
  /** v2 is used for documents carrying a native PPTX editing model. */
  schemaVersion: 'v1' | 'v2'
  id: string
  /**
   * 单调递增的内容 revision。任何可持久化画板变更必须递增，
   * main 进程用它和 expectedRevision 一起阻止旧 renderer 覆盖新数据。
   */
  revision: number
  /** 文档名（也是项目目录名） */
  name: string
  /** Free-canvas documents omit this for legacy compatibility. */
  documentKind?: 'free-canvas' | 'pptx'
  /** 画布格式（新建文档时选，影响默认尺寸）。custom 时各页可不同尺寸 */
  format: DesignCanvasFormat
  /** 页面列表 */
  pages: DesignPage[]
  /** 资源列表 */
  assets: DesignAsset[]
  /**
   * 最近成功应用的 Agent 画板命令。它随文档持久化且不受 undo/redo 回滚，
   * 使运行时重放同一命令时可以返回原始确认而不会再次修改画板。
   */
  appliedCommands: DesignAppliedCommandRecord[]
  /** Native PPTX provenance and adapter state. */
  pptx?: PptxDocumentMetadata
  /** Structured conversion report retained for diagnostics and re-imports. */
  importReport?: DesignImportReportV1
  /** 可选设计 Token（颜色、字体和间距规范） */
  designTokens?: {
    colors?: string[]
    fonts?: string[]
    spacing?: number[]
  }
  createdAt: number
  updatedAt: number
}

/** Explicit V2 alias used by new PPTX integrations without breaking V1 readers. */
export type DesignDocumentV2 = Omit<DesignDocumentV1, 'schemaVersion' | 'documentKind'> & {
  schemaVersion: 'v2'
  documentKind: 'free-canvas' | 'pptx'
}

// ---------------------------------------------------------------------------
// 工厂函数与工具
// ---------------------------------------------------------------------------

/** 生成元素 id */
export function generateDesignElementId(): string {
  return `el_${crypto.randomUUID()}`
}

/** 生成页面 id */
export function generateDesignPageId(): string {
  return `page_${crypto.randomUUID()}`
}

/** 生成文档 id */
export function generateDesignDocumentId(): string {
  return `doc_${crypto.randomUUID()}`
}

/**
 * 计算下一个可用的 zIndex（当前最大值 + 1）。
 * 用于创建新元素时分配 z 序，保证新元素在最上层。
 * 空列表时返回 0。
 */
export function nextZIndex(elements: ReadonlyArray<DesignElement>): number {
  let max = -1
  for (const el of elements) {
    if (typeof el.zIndex === 'number' && el.zIndex > max) max = el.zIndex
  }
  return max + 1
}

/**
 * 把内部颜色（hex 无 #，如 '1E3A5F'）格式化为 SVG 属性值（带 #，如 '#1E3A5F'）。
 *
 * 渲染 SVG 时必须用此函数：SVG 规范要求 fill/stroke 属性带 #（如 fill="#1E3A5F"），
 * 但数据模型内部存无 # 格式（便于比较/存储，也与 svg_to_pptx 的 parse_svg_color
 * 兼容——它对 # 可有可无，见 utils.py:1650）。
 *
 * 非法颜色回退为 '#000000'（黑），避免渲染出 malformed SVG。
 */
export function formatSvgColor(internalColor: string | undefined): string | undefined {
  if (internalColor === undefined) return undefined
  if (isValidDesignColor(internalColor)) return `#${internalColor}`
  return '#000000'
}

/**
 * 创建一个默认元素（指定类型，其余用合理初始值）。
 * 用于工具栏点击"添加矩形/圆/文字"等场景。
 */
export function createDesignElement(
  type: DesignElementType,
  overrides: Partial<DesignElement> = {}
): DesignElement {
  const base: DesignElement = {
    id: generateDesignElementId(),
    type,
    x: 100,
    y: 100,
    w: 200,
    h: 120,
    rotation: 0,
    fill: '1E3A5F',
    zIndex: 0,
    ...overrides
  }
  // 类型特有默认值
  if (type === 'text') {
    base.text = overrides.text ?? '文本'
    base.fontSize = overrides.fontSize ?? 24
    base.fontFamily = overrides.fontFamily ?? "system-ui, 'Microsoft YaHei', sans-serif"
    base.fontWeight = overrides.fontWeight ?? 'normal'
    // 显式传入 undefined 表示“无填充”（例如 SVG fill="none"），不得回退默认色
    base.fill = 'fill' in overrides ? overrides.fill : '1A1A2E'
  }
  if (type === 'ellipse') {
    base.fill = 'fill' in overrides ? overrides.fill : '4A90D9'
  }
  if (type === 'line') {
    base.stroke = overrides.stroke ?? '1A1A2E'
    base.strokeWidth = overrides.strokeWidth ?? 2
    base.fill = undefined
  }
  if (type === 'image') {
    base.fill = undefined
  }
  if (type === 'path') {
    base.pathData = overrides.pathData ?? 'M0,0 L100,0 L100,100 L0,100 Z'
    if (overrides.fill === undefined && overrides.stroke === undefined) {
      base.fill = undefined
      base.stroke = 'C41E3A'
      base.strokeWidth = overrides.strokeWidth ?? 2
    } else {
      base.fill = overrides.fill
      base.stroke = overrides.stroke
      base.strokeWidth = overrides.strokeWidth
    }
  }
  if (type === 'preset') {
    base.presetName = overrides.presetName ?? 'rect'
    base.fill = overrides.fill ?? '1E3A5F'
  }
  if (type === 'group') {
    base.childIds = overrides.childIds ?? []
    base.fill = undefined
  }
  if (type === 'connector') {
    base.stroke = overrides.stroke ?? '1E3A5F'
    base.strokeWidth = overrides.strokeWidth ?? 2
    base.fill = undefined
    base.markerEnd = overrides.markerEnd ?? 'arrow'
    base.routing = overrides.routing ?? 'orthogonal'
    base.fromAnchor = overrides.fromAnchor ?? 'auto'
    base.toAnchor = overrides.toAnchor ?? 'auto'
  }
  return base
}

/**
 * 创建一个默认页面（指定格式或自定义尺寸）。
 */
export function createDesignPage(options?: {
  format?: DesignCanvasFormat
  customSize?: { width: number; height: number }
  name?: string
}): DesignPage {
  const format = options?.format ?? DEFAULT_DESIGN_CANVAS_FORMAT
  const size = canvasSizeForFormat(format, options?.customSize)
  return {
    id: generateDesignPageId(),
    name: options?.name ?? 'Page 1',
    width: size.width,
    height: size.height,
    elements: [],
    background: 'FFFFFF'
  }
}

/**
 * 创建一个默认文档。
 */
export function createDesignDocument(options?: {
  name?: string
  format?: DesignCanvasFormat
  customSize?: { width: number; height: number }
}): DesignDocumentV1 {
  const now = Date.now()
  const format = options?.format ?? DEFAULT_DESIGN_CANVAS_FORMAT
  return {
    schemaVersion: 'v1',
    id: generateDesignDocumentId(),
    revision: 0,
    name: options?.name ?? '未命名设计',
    documentKind: 'free-canvas',
    format,
    pages: [createDesignPage({ format, customSize: options?.customSize })],
    assets: [],
    appliedCommands: [],
    createdAt: now,
    updatedAt: now
  }
}

// ---------------------------------------------------------------------------
// 归一化（从 JSON 反序列化时的防御性处理）
// ---------------------------------------------------------------------------

/**
 * 校验颜色字符串是否合法（6 位 hex 无 #）。
 */
export function isValidDesignColor(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9A-Fa-f]{6}$/.test(value)
}

function jsonStringUtf8Bytes(value: string): number {
  let bytes = 2 // surrounding quotes
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 0x22 || code === 0x5c) {
      bytes += 2
    } else if (code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
      bytes += 2
    } else if (code <= 0x1f) {
      bytes += 6
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const low = value.charCodeAt(index + 1)
      if (low >= 0xdc00 && low <= 0xdfff) {
        bytes += 4
        index += 1
      } else {
        bytes += 6
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      bytes += 6
    } else if (code <= 0x7f) {
      bytes += 1
    } else if (code <= 0x7ff) {
      bytes += 2
    } else {
      bytes += 3
    }
  }
  return bytes
}

function exceedsStringLimit(value: unknown, maxChars: number): boolean {
  return typeof value === 'string' && value.length > maxChars
}

/**
 * 在任何归一化或 JSON.stringify 之前检查原始 IPC/磁盘对象。
 * 除字段级限制外，还遍历未知字段，阻止利用深层/宽对象绕过 schema。
 */
export function validateDesignDocumentResourceLimits(input: unknown): DesignDocumentLimitResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Design document must be a JSON object.' }
  }

  const seen = new WeakSet<object>()
  const stack: Array<{ value: unknown; depth: number }> = [{ value: input, depth: 0 }]
  let containers = 0
  let estimatedBytes = 2
  // The traversal estimate intentionally over-counts numbers and punctuation.
  // Use it only as an early-abort guard; the exact compact JSON byte count below
  // remains the authoritative 8 MiB decision.
  const earlyAbortBytes = DESIGN_DOCUMENT_LIMITS.fileBytes * 2

  while (stack.length > 0) {
    const current = stack.pop()!
    const value = current.value
    if (value === null || value === undefined) {
      estimatedBytes += 4
      continue
    }
    if (typeof value === 'string') {
      if (value.length > DESIGN_DOCUMENT_LIMITS.genericStringChars) {
        return { ok: false, message: 'Design document contains a string that exceeds 256 Ki characters.' }
      }
      estimatedBytes += jsonStringUtf8Bytes(value)
      if (estimatedBytes > earlyAbortBytes) {
        return { ok: false, message: 'Design document exceeds the 8 MiB serialized limit.' }
      }
      continue
    }
    if (typeof value === 'number') {
      estimatedBytes += 32
      continue
    }
    if (typeof value === 'boolean') {
      estimatedBytes += 5
      continue
    }
    if (typeof value !== 'object') {
      return { ok: false, message: 'Design document contains a non-JSON value.' }
    }
    if (current.depth > DESIGN_DOCUMENT_LIMITS.nestingDepth) {
      return { ok: false, message: `Design document nesting exceeds ${DESIGN_DOCUMENT_LIMITS.nestingDepth}.` }
    }
    if (seen.has(value)) {
      return { ok: false, message: 'Design document contains a cyclic reference.' }
    }
    seen.add(value)
    containers += 1
    if (containers > DESIGN_DOCUMENT_LIMITS.genericContainers) {
      return { ok: false, message: 'Design document contains too many nested containers.' }
    }

    if (Array.isArray(value)) {
      if (value.length > DESIGN_DOCUMENT_LIMITS.genericArrayItems) {
        return { ok: false, message: 'Design document contains an oversized array.' }
      }
      estimatedBytes += value.length + 2
      for (const item of value) stack.push({ value: item, depth: current.depth + 1 })
    } else {
      const keys = Object.keys(value)
      if (keys.length > DESIGN_DOCUMENT_LIMITS.genericObjectKeys) {
        return { ok: false, message: 'Design document contains an object with too many fields.' }
      }
      estimatedBytes += keys.length + 2
      for (const key of keys) {
        estimatedBytes += jsonStringUtf8Bytes(key) + 1
        stack.push({
          value: (value as Record<string, unknown>)[key],
          depth: current.depth + 1
        })
      }
    }

    if (estimatedBytes > earlyAbortBytes) {
      return { ok: false, message: 'Design document exceeds the 8 MiB serialized limit.' }
    }
  }

  const raw = input as Record<string, unknown>
  if (
    exceedsStringLimit(raw.id, DESIGN_DOCUMENT_LIMITS.idChars) ||
    exceedsStringLimit(raw.name, DESIGN_DOCUMENT_LIMITS.nameChars)
  ) {
    return { ok: false, message: 'Design document id or name exceeds its limit.' }
  }
  if (Array.isArray(raw.pages)) {
    if (raw.pages.length > DESIGN_DOCUMENT_LIMITS.pages) {
      return { ok: false, message: `Design document exceeds ${DESIGN_DOCUMENT_LIMITS.pages} pages.` }
    }
    let totalElements = 0
    for (const pageValue of raw.pages) {
      if (!pageValue || typeof pageValue !== 'object' || Array.isArray(pageValue)) continue
      const page = pageValue as Record<string, unknown>
      if (
        exceedsStringLimit(page.id, DESIGN_DOCUMENT_LIMITS.idChars) ||
        exceedsStringLimit(page.name, DESIGN_DOCUMENT_LIMITS.nameChars)
      ) {
        return { ok: false, message: 'Design page id or name exceeds its limit.' }
      }
      if (!Array.isArray(page.elements)) continue
      if (page.elements.length > DESIGN_DOCUMENT_LIMITS.elementsPerPage) {
        return {
          ok: false,
          message: `A Design page exceeds ${DESIGN_DOCUMENT_LIMITS.elementsPerPage} elements.`
        }
      }
      totalElements += page.elements.length
      if (totalElements > DESIGN_DOCUMENT_LIMITS.elementsTotal) {
        return {
          ok: false,
          message: `Design document exceeds ${DESIGN_DOCUMENT_LIMITS.elementsTotal} elements.`
        }
      }
      for (const elementValue of page.elements) {
        if (!elementValue || typeof elementValue !== 'object' || Array.isArray(elementValue)) continue
        const element = elementValue as Record<string, unknown>
        if (
          exceedsStringLimit(element.id, DESIGN_DOCUMENT_LIMITS.idChars) ||
          exceedsStringLimit(element.name, DESIGN_DOCUMENT_LIMITS.nameChars) ||
          exceedsStringLimit(element.text, DESIGN_DOCUMENT_LIMITS.textChars) ||
          exceedsStringLimit(element.pathData, DESIGN_DOCUMENT_LIMITS.pathDataChars) ||
          exceedsStringLimit(element.fontFamily, DESIGN_DOCUMENT_LIMITS.fontFamilyChars) ||
          exceedsStringLimit(element.fontWeight, DESIGN_DOCUMENT_LIMITS.fontWeightChars) ||
          exceedsStringLimit(element.presetName, DESIGN_DOCUMENT_LIMITS.presetNameChars) ||
          exceedsStringLimit(element.imageAssetId, DESIGN_DOCUMENT_LIMITS.idChars)
        ) {
          return { ok: false, message: 'Design element contains an oversized string field.' }
        }
        if (
          Array.isArray(element.presetPaths) &&
          element.presetPaths.length > DESIGN_DOCUMENT_LIMITS.presetPathsPerElement
        ) {
          return { ok: false, message: 'Design element contains too many preset paths.' }
        }
        if (Array.isArray(element.presetPaths)) {
          for (const pathValue of element.presetPaths) {
            if (
              pathValue &&
              typeof pathValue === 'object' &&
              exceedsStringLimit(
                (pathValue as Record<string, unknown>).d,
                DESIGN_DOCUMENT_LIMITS.pathDataChars
              )
            ) {
              return { ok: false, message: 'Design preset path exceeds its string limit.' }
            }
          }
        }
        if (
          Array.isArray(element.childIds) &&
          element.childIds.length > DESIGN_DOCUMENT_LIMITS.childIdsPerGroup
        ) {
          return { ok: false, message: 'Design group contains too many child references.' }
        }
      }
    }
  }
  if (Array.isArray(raw.assets) && raw.assets.length > DESIGN_DOCUMENT_LIMITS.assets) {
    return { ok: false, message: `Design document exceeds ${DESIGN_DOCUMENT_LIMITS.assets} assets.` }
  }
  if (Array.isArray(raw.assets)) {
    for (const assetValue of raw.assets) {
      if (!assetValue || typeof assetValue !== 'object' || Array.isArray(assetValue)) continue
      const asset = assetValue as Record<string, unknown>
      if (
        exceedsStringLimit(asset.id, 128) ||
        exceedsStringLimit(asset.filename, 255) ||
        exceedsStringLimit(asset.mimeType, 64)
      ) {
        return { ok: false, message: 'Design asset contains an oversized string field.' }
      }
    }
  }
  if (raw.importReport !== undefined) {
    const report = raw.importReport as Record<string, unknown>
    if (
      !report ||
      typeof report !== 'object' ||
      report.schemaVersion !== 'v1' ||
      report.sourceType !== 'pptx' ||
      typeof report.sourceFileName !== 'string' ||
      report.sourceFileName.length > 255 ||
      !Number.isSafeInteger(report.sourceSlideCount) ||
      (report.sourceSlideCount as number) < 1 ||
      !Number.isSafeInteger(report.convertedSlideCount) ||
      (report.convertedSlideCount as number) < 0 ||
      typeof report.importedAt !== 'number' ||
      !Number.isFinite(report.importedAt) ||
      !['editable', 'mixed', 'fidelity'].includes(String(report.mode)) ||
      !report.summary ||
      typeof report.summary !== 'object' ||
      !Array.isArray(report.diagnostics) ||
      report.diagnostics.length > 2_000
    ) {
      return { ok: false, message: 'Design document contains an invalid PPTX import report.' }
    }
    const summary = report.summary as Record<string, unknown>
    for (const key of ['elementCount', 'textElementCount', 'imageElementCount', 'warningCount', 'errorCount']) {
      if (!Number.isSafeInteger(summary[key]) || (summary[key] as number) < 0) {
        return { ok: false, message: 'Design document contains an invalid PPTX import summary.' }
      }
    }
    for (const diagnostic of report.diagnostics) {
      if (
        !diagnostic ||
        typeof diagnostic !== 'object' ||
        typeof (diagnostic as Record<string, unknown>).code !== 'string' ||
        typeof (diagnostic as Record<string, unknown>).message !== 'string' ||
        !['info', 'warning', 'error'].includes(String((diagnostic as Record<string, unknown>).severity))
      ) {
        return { ok: false, message: 'Design document contains an invalid PPTX import diagnostic.' }
      }
    }
  }
  if (raw.designTokens && typeof raw.designTokens === 'object' && !Array.isArray(raw.designTokens)) {
    const tokens = raw.designTokens as Record<string, unknown>
    for (const value of [tokens.colors, tokens.fonts, tokens.spacing]) {
      if (Array.isArray(value) && value.length > DESIGN_DOCUMENT_LIMITS.tokenValues) {
        return { ok: false, message: 'Design tokens contain too many values.' }
      }
    }
  }

  let serialized: string
  try {
    serialized = JSON.stringify(input)
  } catch {
    return { ok: false, message: 'Design document cannot be serialized safely.' }
  }
  const serializedBytes = new TextEncoder().encode(serialized).byteLength
  if (serializedBytes > DESIGN_DOCUMENT_LIMITS.fileBytes) {
    return { ok: false, message: 'Design document exceeds the 8 MiB serialized limit.' }
  }
  return { ok: true, serializedBytes }
}

/**
 * 归一化一个元素（从存盘 JSON 读取时，补全/修正字段）。
 * 用于防御损坏或部分缺失的数据。
 */
export function normalizeDesignElement(input: Partial<DesignElement> | null | undefined): DesignElement | null {
  if (!input || typeof input !== 'object') return null
  if (
    !input.id ||
    typeof input.id !== 'string' ||
    input.id.length > DESIGN_DOCUMENT_LIMITS.idChars ||
    exceedsStringLimit(input.name, DESIGN_DOCUMENT_LIMITS.nameChars) ||
    exceedsStringLimit(input.text, DESIGN_DOCUMENT_LIMITS.textChars) ||
    exceedsStringLimit(input.pathData, DESIGN_DOCUMENT_LIMITS.pathDataChars) ||
    exceedsStringLimit(input.fontFamily, DESIGN_DOCUMENT_LIMITS.fontFamilyChars) ||
    exceedsStringLimit(input.fontWeight, DESIGN_DOCUMENT_LIMITS.fontWeightChars) ||
    exceedsStringLimit(input.presetName, DESIGN_DOCUMENT_LIMITS.presetNameChars) ||
    exceedsStringLimit(input.imageAssetId, DESIGN_DOCUMENT_LIMITS.idChars) ||
    (Array.isArray(input.presetPaths) &&
      input.presetPaths.length > DESIGN_DOCUMENT_LIMITS.presetPathsPerElement) ||
    (Array.isArray(input.childIds) &&
      input.childIds.length > DESIGN_DOCUMENT_LIMITS.childIdsPerGroup)
  ) return null
  if (!input.type || !DESIGN_ELEMENT_TYPES.includes(input.type as DesignElementType)) return null

  const isLineLike = input.type === 'line' || input.type === 'connector'
  const normalizedStrokeDash = resolveStrokeDasharray(input.strokeDasharray)
  const normalizedGradient = normalizeDesignGradient(input.gradient)
  const normalizedShadow = normalizeDesignShadow(input.shadow)
  const normalizedSurveyMeta = normalizeDesignSurveyMeta(input.surveyMeta)
  const rawW = typeof input.w === 'number' && Number.isFinite(input.w) ? input.w : null
  const rawH = typeof input.h === 'number' && Number.isFinite(input.h) ? input.h : null
  const validLineGeometry = isLineLike && rawW !== null && rawH !== null && (rawW !== 0 || rawH !== 0)
  const element: DesignElement = {
    id: input.id,
    type: input.type as DesignElementType,
    x: typeof input.x === 'number' && Number.isFinite(input.x) ? input.x : 0,
    y: typeof input.y === 'number' && Number.isFinite(input.y) ? input.y : 0,
    // 线条/连线用带符号的 w/h 表达方向（支持水平线 h=0、垂直线 w=0 及负方向），仅当 w/h 同时为 0 或非法时回退默认值；
    // 其他元素仍要求正尺寸，缺失或非法时回退默认值。
    w: isLineLike
      ? (validLineGeometry ? rawW : 100)
      : (rawW !== null && rawW > 0 ? rawW : 100),
    h: isLineLike
      ? (validLineGeometry ? rawH : 100)
      : (rawH !== null && rawH > 0 ? rawH : 100),
    rotation: typeof input.rotation === 'number' && Number.isFinite(input.rotation) ? input.rotation : 0,
    zIndex: typeof input.zIndex === 'number' && Number.isFinite(input.zIndex) ? input.zIndex : 0,
    ...(input.fill !== undefined ? { fill: isValidDesignColor(input.fill) ? input.fill : '000000' } : {}),
    ...(input.stroke !== undefined ? { stroke: isValidDesignColor(input.stroke) ? input.stroke : '000000' } : {}),
    ...(typeof input.strokeWidth === 'number' ? { strokeWidth: input.strokeWidth } : {}),
    ...(input.strokeLinecap === 'butt' ||
      input.strokeLinecap === 'round' ||
      input.strokeLinecap === 'square'
      ? { strokeLinecap: input.strokeLinecap }
      : {}),
    ...(input.strokeLinejoin === 'miter' ||
      input.strokeLinejoin === 'round' ||
      input.strokeLinejoin === 'bevel'
      ? { strokeLinejoin: input.strokeLinejoin }
      : {}),
    ...(normalizedStrokeDash ? { strokeDasharray: normalizedStrokeDash } : {}),
    ...(input.markerStart && DESIGN_LINE_MARKERS.includes(input.markerStart)
      ? { markerStart: input.markerStart }
      : {}),
    ...(input.markerEnd && DESIGN_LINE_MARKERS.includes(input.markerEnd)
      ? { markerEnd: input.markerEnd }
      : {}),
    ...(typeof input.rx === 'number' && Number.isFinite(input.rx) && input.rx >= 0 ? { rx: input.rx } : {}),
    ...(typeof input.ry === 'number' && Number.isFinite(input.ry) && input.ry >= 0 ? { ry: input.ry } : {}),
    ...(normalizedGradient ? { gradient: normalizedGradient } : {}),
    ...(normalizedShadow ? { shadow: normalizedShadow } : {}),
    ...(typeof input.opacity === 'number' && input.opacity >= 0 && input.opacity <= 1 ? { opacity: input.opacity } : {}),
    ...(typeof input.text === 'string' ? { text: input.text } : {}),
    ...(typeof input.fontSize === 'number' && input.fontSize > 0 ? { fontSize: input.fontSize } : {}),
    ...(typeof input.fontFamily === 'string' ? { fontFamily: input.fontFamily } : {}),
    ...(typeof input.fontWeight === 'string' ? { fontWeight: input.fontWeight } : {}),
    ...(input.textAlign !== undefined ? { textAlign: input.textAlign } : {}),
    ...(typeof input.letterSpacing === 'number' && Number.isFinite(input.letterSpacing) ? { letterSpacing: input.letterSpacing } : {}),
    ...(typeof input.lineHeight === 'number' && Number.isFinite(input.lineHeight) && input.lineHeight > 0.5 && input.lineHeight <= 4
      ? { lineHeight: input.lineHeight }
      : {}),
    ...(typeof input.imageAssetId === 'string' ? { imageAssetId: input.imageAssetId } : {}),
    ...(typeof input.presetName === 'string' ? { presetName: input.presetName } : {}),
    ...(typeof input.pathData === 'string' ? { pathData: input.pathData } : {}),
    ...(Array.isArray(input.presetPaths)
      ? {
          presetPaths: input.presetPaths.flatMap((rawPath) => {
            if (!rawPath || typeof rawPath !== 'object' || typeof rawPath.d !== 'string') return []
            const path: DesignPresetPath = { d: rawPath.d }
            if (rawPath.fill === null || isValidDesignColor(rawPath.fill)) path.fill = rawPath.fill
            if (rawPath.stroke === null || isValidDesignColor(rawPath.stroke)) path.stroke = rawPath.stroke
            if (
              typeof rawPath.strokeWidth === 'number' &&
              Number.isFinite(rawPath.strokeWidth) &&
              rawPath.strokeWidth >= 0
            ) {
              path.strokeWidth = rawPath.strokeWidth
            }
            if (
              typeof rawPath.opacity === 'number' &&
              Number.isFinite(rawPath.opacity) &&
              rawPath.opacity >= 0 &&
              rawPath.opacity <= 1
            ) {
              path.opacity = rawPath.opacity
            }
            return [path]
          })
        }
      : {}),
    ...(Array.isArray(input.childIds) ? { childIds: input.childIds.filter((id): id is string => typeof id === 'string') } : {}),
    ...(typeof input.fromElementId === 'string' && input.fromElementId.length <= DESIGN_DOCUMENT_LIMITS.idChars
      ? { fromElementId: input.fromElementId }
      : {}),
    ...(typeof input.toElementId === 'string' && input.toElementId.length <= DESIGN_DOCUMENT_LIMITS.idChars
      ? { toElementId: input.toElementId }
      : {}),
    ...(input.fromAnchor && DESIGN_CONNECTOR_ANCHORS.includes(input.fromAnchor)
      ? { fromAnchor: input.fromAnchor }
      : {}),
    ...(input.toAnchor && DESIGN_CONNECTOR_ANCHORS.includes(input.toAnchor)
      ? { toAnchor: input.toAnchor }
      : {}),
    ...(input.routing && DESIGN_CONNECTOR_ROUTINGS.includes(input.routing)
      ? { routing: input.routing }
      : {}),
    ...(normalizedSurveyMeta ? { surveyMeta: normalizedSurveyMeta } : {}),
    ...(typeof input.name === 'string' ? { name: input.name } : {}),
    ...(input.locked === true ? { locked: true } : {}),
    ...(input.hidden === true ? { hidden: true } : {})
  }
  return element
}

function normalizeDesignGradient(input: unknown): DesignLinearGradient | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const raw = input as Partial<DesignLinearGradient>
  if (raw.type !== 'linear' || !Array.isArray(raw.stops) || raw.stops.length < 2) return undefined
  const stops: DesignGradientStop[] = []
  for (const s of raw.stops.slice(0, 16)) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) continue
    const offset = typeof s.offset === 'number' && Number.isFinite(s.offset)
      ? Math.max(0, Math.min(100, s.offset))
      : null
    if (offset === null || !isValidDesignColor(s.color)) continue
    stops.push({
      offset,
      color: s.color.toUpperCase(),
      ...(typeof s.opacity === 'number' && Number.isFinite(s.opacity) && s.opacity >= 0 && s.opacity <= 1
        ? { opacity: s.opacity }
        : {})
    })
  }
  if (stops.length < 2) return undefined
  const angle = typeof raw.angle === 'number' && Number.isFinite(raw.angle) ? ((raw.angle % 360) + 360) % 360 : 0
  return { type: 'linear', angle, stops }
}

function normalizeDesignShadow(input: unknown): DesignShadow | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const raw = input as Partial<DesignShadow>
  if (!isValidDesignColor(raw.color)) return undefined
  const offsetX = typeof raw.offsetX === 'number' && Number.isFinite(raw.offsetX) ? raw.offsetX : 0
  const offsetY = typeof raw.offsetY === 'number' && Number.isFinite(raw.offsetY) ? raw.offsetY : 4
  const blur = typeof raw.blur === 'number' && Number.isFinite(raw.blur) && raw.blur >= 0 ? Math.min(100, raw.blur) : 8
  const opacity = typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)
    ? Math.max(0, Math.min(1, raw.opacity))
    : 0.2
  return { offsetX, offsetY, blur, color: raw.color.toUpperCase(), opacity }
}

function normalizeDesignSurveyMeta(input: unknown): DesignElementSurveyMeta | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const raw = input as Record<string, unknown>
  const meta: DesignElementSurveyMeta = {}
  const symbolId = boundedString(raw.symbolId, 128)
  const pointId = boundedString(raw.pointId, 128)
  const category = boundedString(raw.category, 128)
  const mileage = boundedString(raw.mileage, 128)
  const layer = boundedString(raw.layer, 128)
  if (symbolId) meta.symbolId = symbolId
  if (pointId) meta.pointId = pointId
  if (category) meta.category = category
  if (mileage) meta.mileage = mileage
  if (layer) meta.layer = layer
  if (typeof raw.northM === 'number' && Number.isFinite(raw.northM)) meta.northM = raw.northM
  if (typeof raw.eastM === 'number' && Number.isFinite(raw.eastM)) meta.eastM = raw.eastM
  return Object.keys(meta).length > 0 ? meta : undefined
}

function normalizeDesignCadUnderlays(input: unknown): DesignCadUnderlay[] | undefined {
  if (!Array.isArray(input) || input.length === 0) return undefined
  const seen = new Set<string>()
  const result: DesignCadUnderlay[] = []
  for (const item of input.slice(0, 16)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const raw = item as Partial<DesignCadUnderlay>
    const id = boundedString(raw.id, DESIGN_DOCUMENT_LIMITS.idChars)
    const name = boundedString(raw.name, DESIGN_DOCUMENT_LIMITS.nameChars)
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    const scale = typeof raw.scale === 'number' && Number.isFinite(raw.scale) && raw.scale > 0 ? raw.scale : 1
    const offsetX = typeof raw.offsetX === 'number' && Number.isFinite(raw.offsetX) ? raw.offsetX : 0
    const offsetY = typeof raw.offsetY === 'number' && Number.isFinite(raw.offsetY) ? raw.offsetY : 0
    const opacity = typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)
      ? Math.max(0, Math.min(1, raw.opacity))
      : 0.85
    const sourceFileName = boundedString(raw.sourceFileName, 255)
    const hiddenLayers = Array.isArray(raw.hiddenLayers)
      ? raw.hiddenLayers.filter((l): l is string => typeof l === 'string' && l.length <= 256).slice(0, 512)
      : undefined
    result.push({
      id,
      name,
      ...(sourceFileName ? { sourceFileName } : {}),
      ...(typeof raw.dxfContent === 'string' && raw.dxfContent.length <= DESIGN_DOCUMENT_LIMITS.genericStringChars
        ? { dxfContent: raw.dxfContent }
        : {}),
      scale,
      offsetX,
      offsetY,
      ...(typeof raw.rotation === 'number' && Number.isFinite(raw.rotation) ? { rotation: raw.rotation } : {}),
      visible: raw.visible !== false,
      opacity,
      ...(hiddenLayers && hiddenLayers.length > 0 ? { hiddenLayers } : {}),
      ...(raw.autoRotateTall === true ? { autoRotateTall: true } : {}),
      ...(typeof raw.entityCount === 'number' && Number.isFinite(raw.entityCount) && raw.entityCount >= 0
        ? { entityCount: Math.round(raw.entityCount) }
        : {})
    })
  }
  return result.length > 0 ? result : undefined
}

function normalizeDesignImportReport(input: unknown): DesignImportReportV1 | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as Partial<DesignImportReportV1>
  if (
    raw.schemaVersion !== 'v1' ||
    raw.sourceType !== 'pptx' ||
    typeof raw.sourceFileName !== 'string' ||
    raw.sourceFileName.length === 0 ||
    raw.sourceFileName.length > 255 ||
    !Number.isSafeInteger(raw.sourceSlideCount) ||
    raw.sourceSlideCount! < 1 ||
    !Number.isSafeInteger(raw.convertedSlideCount) ||
    raw.convertedSlideCount! < 0 ||
    typeof raw.importedAt !== 'number' ||
    !Number.isFinite(raw.importedAt) ||
    !['editable', 'mixed', 'fidelity'].includes(String(raw.mode)) ||
    !raw.summary ||
    typeof raw.summary !== 'object' ||
    !Array.isArray(raw.diagnostics) ||
    raw.diagnostics.length > 2_000
  ) return null
  const summary = raw.summary
  const summaryKeys = ['elementCount', 'textElementCount', 'imageElementCount', 'warningCount', 'errorCount'] as const
  if (summaryKeys.some((key) => !Number.isSafeInteger(summary[key]) || summary[key] < 0)) return null
  const diagnostics: DesignImportDiagnostic[] = []
  for (const value of raw.diagnostics) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const diagnostic = value as Partial<DesignImportDiagnostic>
    if (
      typeof diagnostic.code !== 'string' || diagnostic.code.length === 0 || diagnostic.code.length > 80 ||
      typeof diagnostic.message !== 'string' || diagnostic.message.length === 0 || diagnostic.message.length > 2_000 ||
      (diagnostic.severity !== 'info' && diagnostic.severity !== 'warning' && diagnostic.severity !== 'error')
    ) return null
    diagnostics.push({
      code: diagnostic.code,
      severity: diagnostic.severity,
      message: diagnostic.message,
      ...(typeof diagnostic.pageNumber === 'number' && Number.isSafeInteger(diagnostic.pageNumber) && diagnostic.pageNumber > 0
        ? { pageNumber: diagnostic.pageNumber } : {}),
      ...(typeof diagnostic.pageId === 'string' && diagnostic.pageId.length <= DESIGN_DOCUMENT_LIMITS.idChars
        ? { pageId: diagnostic.pageId } : {}),
      ...(typeof diagnostic.elementId === 'string' && diagnostic.elementId.length <= DESIGN_DOCUMENT_LIMITS.idChars
        ? { elementId: diagnostic.elementId } : {})
    })
  }
  return {
    schemaVersion: 'v1',
    sourceType: 'pptx',
    sourceFileName: raw.sourceFileName,
    sourceSlideCount: raw.sourceSlideCount!,
    convertedSlideCount: raw.convertedSlideCount!,
    importedAt: raw.importedAt,
    mode: raw.mode!,
    summary: {
      elementCount: summary.elementCount,
      textElementCount: summary.textElementCount,
      imageElementCount: summary.imageElementCount,
      warningCount: summary.warningCount,
      errorCount: summary.errorCount
    },
    diagnostics
  }
}

/**
 * 归一化文档（从存盘 JSON 读取时的防御性处理）。
 * 跳过损坏的页面/元素，保证返回值始终合法可用。
 */
export function normalizeDesignDocument(input: Partial<DesignDocumentV1> | null | undefined): DesignDocumentV1 | null {
  if (!input || typeof input !== 'object') return null
  if (!validateDesignDocumentResourceLimits(input).ok) return null

  const pages: DesignPage[] = []
  if (Array.isArray(input.pages)) {
    for (const rawPage of input.pages) {
      if (!rawPage || typeof rawPage !== 'object') continue
      const page = rawPage as Partial<DesignPage>
      if (!page.id || typeof page.id !== 'string') continue
      const elements: DesignElement[] = []
      if (Array.isArray(page.elements)) {
        for (const rawElement of page.elements) {
          const element = normalizeDesignElement(rawElement)
          if (element) elements.push(element)
        }
      }
      const cadUnderlays = normalizeDesignCadUnderlays(page.cadUnderlays)
      pages.push({
        id: page.id,
        name: typeof page.name === 'string' && page.name.trim() ? page.name.trim() : 'Page',
        width: typeof page.width === 'number' && Number.isFinite(page.width) && page.width > 0 ? Math.round(page.width) : 1280,
        height: typeof page.height === 'number' && Number.isFinite(page.height) && page.height > 0 ? Math.round(page.height) : 720,
        elements,
        ...(page.background !== undefined && isValidDesignColor(page.background) ? { background: page.background } : {}),
        ...(typeof page.fidelityImageAssetId === 'string' && page.fidelityImageAssetId.trim()
          ? { fidelityImageAssetId: page.fidelityImageAssetId.trim() }
          : {}),
        ...(page.displayMode === 'fidelity' || page.displayMode === 'editable'
          ? { displayMode: page.displayMode }
          : {}),
        ...(cadUnderlays ? { cadUnderlays } : {})
      })
    }
  }

  // 没有 page 或损坏的文档，返回 null（调用方新建空文档）
  if (pages.length === 0) return null

  const now = Date.now()
  const designTokens = normalizeDesignTokens(input.designTokens)
  const appliedCommands = normalizeAppliedCommands(input.appliedCommands)
  if (appliedCommands === null) return null
  const importReport = input.importReport === undefined
    ? undefined
    : normalizeDesignImportReport(input.importReport)
  if (input.importReport !== undefined && importReport === null) return null
  const normalized: DesignDocumentV1 = {
    schemaVersion: input.schemaVersion === 'v2' ? 'v2' : 'v1',
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : generateDesignDocumentId(),
    revision:
      typeof input.revision === 'number' &&
      Number.isSafeInteger(input.revision) &&
      input.revision >= 0
        ? input.revision
        : 0,
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : '未命名设计',
    ...(input.documentKind === 'pptx' || input.documentKind === 'free-canvas'
      ? { documentKind: input.documentKind }
      : {}),
    format: input.format && DESIGN_CANVAS_FORMATS.includes(input.format as DesignCanvasFormat)
      ? (input.format as DesignCanvasFormat)
      : DEFAULT_DESIGN_CANVAS_FORMAT,
    pages,
    assets: normalizeDesignAssets(input.assets),
    appliedCommands,
    ...(input.pptx && typeof input.pptx === 'object' && !Array.isArray(input.pptx)
      ? { pptx: normalizePptxMetadata(input.pptx) }
      : {}),
    ...(importReport ? { importReport } : {}),
    ...(designTokens ? { designTokens } : {}),
    createdAt: typeof input.createdAt === 'number' ? input.createdAt : now,
    updatedAt: typeof input.updatedAt === 'number' ? input.updatedAt : now
  }
  return validateDesignDocumentStructure(normalized) ? normalized : null
}

function boundedString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed && trimmed.length <= max ? trimmed : undefined
}

function normalizePptxMetadata(input: unknown): PptxDocumentMetadata | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const raw = input as Record<string, unknown>
  const backend = raw.editorBackend === 'pptx-vanilla-viewer' || raw.editorBackend === 'pptist' || raw.editorBackend === 'legacy-svg'
    ? raw.editorBackend
    : 'legacy-svg'
  const editorVersion = boundedString(raw.editorVersion, 128) ?? 'unknown'
  const editorModel = normalizeBoundedPptxObject(raw.editorModel)
  const protectedObjects = Array.isArray(raw.protectedObjects)
    ? raw.protectedObjects.map((value) => normalizeBoundedPptxObject(value)).filter((value): value is Record<string, unknown> => Boolean(value)).slice(0, 30_000)
    : undefined
  const source = raw.source && typeof raw.source === 'object' && !Array.isArray(raw.source)
    ? (() => {
        const value = raw.source as Record<string, unknown>
        return {
          ...(boundedString(value.path, 1024) ? { path: boundedString(value.path, 1024) } : {}),
          ...(boundedString(value.sha256, 128) ? { sha256: boundedString(value.sha256, 128) } : {}),
          ...(typeof value.bytes === 'number' && Number.isSafeInteger(value.bytes) && value.bytes >= 0 ? { bytes: value.bytes } : {}),
          ...(boundedString(value.cachedFilename, 256) ? { cachedFilename: boundedString(value.cachedFilename, 256) } : {})
        }
      })()
    : undefined
  return {
    editorBackend: backend,
    editorVersion,
    ...(editorModel ? { editorModel } : {}),
    ...(protectedObjects?.length ? { protectedObjects } : {}),
    ...(normalizePptxImportReport(raw.importReport) ? { importReport: normalizePptxImportReport(raw.importReport) } : {}),
    ...(source && Object.keys(source).length > 0 ? { source } : {})
  }
}

/** Preserve the native editor model without allowing prototype-bearing or oversized payloads. */
function normalizeBoundedPptxObject(input: unknown): Record<string, unknown> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  try {
    const serialized = JSON.stringify(input)
    if (!serialized || serialized.length > 8 * 1024 * 1024) return undefined
    const parsed = JSON.parse(serialized) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

const SAFE_COMMAND_IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,160}$/

function normalizeAppliedCommands(input: unknown): DesignAppliedCommandRecord[] | null {
  if (input === undefined) return []
  if (!Array.isArray(input) || input.length > 200) return null
  const seen = new Set<string>()
  const records: DesignAppliedCommandRecord[] = []
  for (const candidate of input) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null
    const raw = candidate as Partial<DesignAppliedCommandRecord>
    if (
      typeof raw.idempotencyKey !== 'string' ||
      !SAFE_COMMAND_IDEMPOTENCY_KEY.test(raw.idempotencyKey) ||
      seen.has(raw.idempotencyKey) ||
      !Number.isSafeInteger(raw.revision) ||
      (raw.revision ?? -1) < 0 ||
      !Number.isSafeInteger(raw.appliedOperations) ||
      (raw.appliedOperations ?? -1) < 0 ||
      (raw.appliedOperations ?? 65) > 64
    ) {
      return null
    }
    seen.add(raw.idempotencyKey)
    records.push({
      idempotencyKey: raw.idempotencyKey,
      revision: raw.revision!,
      appliedOperations: raw.appliedOperations!
    })
  }
  return records
}

const SAFE_ASSET_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/
const DESIGN_ASSET_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

function normalizeDesignAssets(input: unknown): DesignAsset[] {
  if (!Array.isArray(input)) return []
  const seenIds = new Set<string>()
  const seenFiles = new Set<string>()
  const assets: DesignAsset[] = []
  for (const candidate of input) {
    if (!candidate || typeof candidate !== 'object') continue
    const raw = candidate as Partial<DesignAsset>
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    const filename = typeof raw.filename === 'string' ? raw.filename.trim() : ''
    const mimeType = typeof raw.mimeType === 'string' ? raw.mimeType.trim().toLowerCase() : ''
    if (
      !id ||
      id.length > 128 ||
      !SAFE_ASSET_FILENAME.test(filename) ||
      !DESIGN_ASSET_MIME_TYPES.has(mimeType) ||
      seenIds.has(id) ||
      seenFiles.has(filename.toLowerCase())
    ) {
      continue
    }
    const width =
      typeof raw.width === 'number' && Number.isSafeInteger(raw.width) && raw.width > 0
        ? raw.width
        : 1
    const height =
      typeof raw.height === 'number' && Number.isSafeInteger(raw.height) && raw.height > 0
        ? raw.height
        : 1
    const byteSize =
      typeof raw.byteSize === 'number' && Number.isSafeInteger(raw.byteSize) && raw.byteSize >= 0
        ? raw.byteSize
        : 0
    seenIds.add(id)
    seenFiles.add(filename.toLowerCase())
    assets.push({ id, filename, mimeType, width, height, byteSize })
  }
  return assets
}

function normalizeDesignTokens(input: unknown): DesignDocumentV1['designTokens'] | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as NonNullable<DesignDocumentV1['designTokens']>
  const colors = Array.isArray(raw.colors)
    ? raw.colors
      .filter(isValidDesignColor)
      .slice(0, DESIGN_DOCUMENT_LIMITS.tokenValues)
    : undefined
  const fonts = Array.isArray(raw.fonts)
    ? raw.fonts
      .filter((font): font is string =>
        typeof font === 'string' && font.length <= DESIGN_DOCUMENT_LIMITS.fontFamilyChars
      )
      .slice(0, DESIGN_DOCUMENT_LIMITS.tokenValues)
    : undefined
  const spacing = Array.isArray(raw.spacing)
    ? raw.spacing
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      .slice(0, DESIGN_DOCUMENT_LIMITS.tokenValues)
    : undefined
  if (!colors && !fonts && !spacing) return null
  return {
    ...(colors ? { colors } : {}),
    ...(fonts ? { fonts } : {}),
    ...(spacing ? { spacing } : {})
  }
}

/**
 * 校验文档的引用结构。归一化只修复缺省字段；重复 id、孤立资源引用和
 * group 循环属于数据损坏，必须拒绝而不能静默丢内容。
 */
export function validateDesignDocumentStructure(document: DesignDocumentV1): boolean {
  if (!validateDesignDocumentResourceLimits(document).ok) return false
  if (document.schemaVersion === 'v2' && document.documentKind !== 'pptx' && document.documentKind !== 'free-canvas') return false
  if (document.documentKind === 'pptx' && !document.pptx) return false
  if (!Number.isSafeInteger(document.revision) || document.revision < 0) return false
  if (
    !Array.isArray(document.appliedCommands) ||
    document.appliedCommands.length > 200 ||
    document.appliedCommands.some((record) =>
      !SAFE_COMMAND_IDEMPOTENCY_KEY.test(record.idempotencyKey) ||
      !Number.isSafeInteger(record.revision) ||
      record.revision < 0 ||
      record.revision > document.revision ||
      !Number.isSafeInteger(record.appliedOperations) ||
      record.appliedOperations < 0 ||
      record.appliedOperations > 64
    ) ||
    new Set(document.appliedCommands.map((record) => record.idempotencyKey)).size !==
      document.appliedCommands.length
  ) {
    return false
  }
  const pageIds = new Set<string>()
  const assetIds = new Set(document.assets.map((asset) => asset.id))

  for (const page of document.pages) {
    if (!page.id || pageIds.has(page.id)) return false
    pageIds.add(page.id)
    const elementById = new Map<string, DesignElement>()
    for (const element of page.elements) {
      if (!element.id || elementById.has(element.id)) return false
      elementById.set(element.id, element)
      if (element.type === 'image' && (!element.imageAssetId || !assetIds.has(element.imageAssetId))) {
        return false
      }
    }

    const parentByChild = new Map<string, string>()
    for (const element of page.elements) {
      if (element.type !== 'group') continue
      const uniqueChildren = new Set(element.childIds ?? [])
      if (uniqueChildren.size !== (element.childIds?.length ?? 0)) return false
      for (const childId of uniqueChildren) {
        if (childId === element.id || !elementById.has(childId) || parentByChild.has(childId)) return false
        parentByChild.set(childId, element.id)
      }
    }

    const visiting = new Set<string>()
    const visited = new Set<string>()
    const visit = (id: string): boolean => {
      if (visited.has(id)) return true
      if (visiting.has(id)) return false
      visiting.add(id)
      const element = elementById.get(id)
      for (const childId of element?.type === 'group' ? element.childIds ?? [] : []) {
        if (!visit(childId)) return false
      }
      visiting.delete(id)
      visited.add(id)
      return true
    }
    for (const element of page.elements) {
      if (!visit(element.id)) return false
    }
  }
  return true
}

export function designGroupBounds(
  elements: ReadonlyArray<DesignElement>,
  childIds: ReadonlyArray<string>
): { x: number; y: number; w: number; h: number } | null {
  const byId = new Map(elements.map((element) => [element.id, element]))
  const descendants = collectDesignDescendantIds(elements, childIds)
    .map((id) => byId.get(id))
    .filter((element): element is DesignElement => Boolean(element && element.type !== 'group'))
  if (descendants.length === 0) return null
  const left = Math.min(...descendants.map((element) => element.x))
  const top = Math.min(...descendants.map((element) => element.y))
  const right = Math.max(...descendants.map((element) => element.x + element.w))
  const bottom = Math.max(...descendants.map((element) => element.y + element.h))
  return { x: left, y: top, w: Math.max(1, right - left), h: Math.max(1, bottom - top) }
}

export function collectDesignDescendantIds(
  elements: ReadonlyArray<DesignElement>,
  roots: ReadonlyArray<string>
): string[] {
  const byId = new Map(elements.map((element) => [element.id, element]))
  const collected: string[] = []
  const seen = new Set<string>()
  const visit = (id: string): void => {
    if (seen.has(id)) return
    seen.add(id)
    const element = byId.get(id)
    if (!element) return
    collected.push(id)
    if (element.type === 'group') {
      for (const childId of element.childIds ?? []) visit(childId)
    }
  }
  for (const root of roots) visit(root)
  return collected
}

/** 深复制页面并重写 group childIds 与 connector 引用，避免副本继续引用源页元素。 */
export function duplicateDesignPage(sourcePage: DesignPage): DesignPage {
  const idMap = new Map(sourcePage.elements.map((element) => [element.id, generateDesignElementId()]))
  const elements = sourcePage.elements.map((element) => ({
    ...structuredClone(element),
    id: idMap.get(element.id)!,
    ...(element.type === 'group'
      ? { childIds: (element.childIds ?? []).map((id) => idMap.get(id)).filter((id): id is string => Boolean(id)) }
      : {}),
    ...(element.type === 'connector'
      ? {
          ...(element.fromElementId && idMap.has(element.fromElementId)
            ? { fromElementId: idMap.get(element.fromElementId) }
            : {}),
          ...(element.toElementId && idMap.has(element.toElementId)
            ? { toElementId: idMap.get(element.toElementId) }
            : {})
        }
      : {})
  }))
  return {
    ...structuredClone(sourcePage),
    id: generateDesignPageId(),
    name: `${sourcePage.name} copy`,
    elements
  }
}

// ---------------------------------------------------------------------------
// 智能连线路由（connector：straight / orthogonal / curved）
// ---------------------------------------------------------------------------

export type ConnectorRoutePoint = { x: number; y: number }

export type ConnectorAnchorDirection = 'top' | 'right' | 'bottom' | 'left' | 'center'

export type ComputedConnectorRoute = {
  start: ConnectorRoutePoint
  end: ConnectorRoutePoint
  startSide: ConnectorAnchorDirection
  endSide: ConnectorAnchorDirection
  points: ConnectorRoutePoint[]
  pathData: string
  bounds: { x: number; y: number; w: number; h: number }
}

function elementCenter(el: DesignElement): ConnectorRoutePoint {
  return { x: el.x + el.w / 2, y: el.y + el.h / 2 }
}

function resolveAnchorSide(
  el: DesignElement,
  anchor: DesignConnectorAnchor | undefined,
  toward: ConnectorRoutePoint
): ConnectorAnchorDirection {
  if (anchor && anchor !== 'auto') return anchor
  const c = elementCenter(el)
  const dx = toward.x - c.x
  const dy = toward.y - c.y
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? 'right' : 'left'
  }
  return dy >= 0 ? 'bottom' : 'top'
}

function pointOnElementAnchor(
  el: DesignElement,
  side: ConnectorAnchorDirection
): ConnectorRoutePoint {
  const cx = el.x + el.w / 2
  const cy = el.y + el.h / 2
  let localX = cx
  let localY = cy
  switch (side) {
    case 'top':
      localY = el.y
      break
    case 'bottom':
      localY = el.y + el.h
      break
    case 'left':
      localX = el.x
      break
    case 'right':
      localX = el.x + el.w
      break
    case 'center':
    default:
      break
  }
  if (!el.rotation) return { x: localX, y: localY }
  const rad = (el.rotation * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const rx = localX - cx
  const ry = localY - cy
  return {
    x: cx + rx * cos - ry * sin,
    y: cy + rx * sin + ry * cos
  }
}

function anchorNormal(side: ConnectorAnchorDirection): ConnectorRoutePoint {
  switch (side) {
    case 'top': return { x: 0, y: -1 }
    case 'bottom': return { x: 0, y: 1 }
    case 'left': return { x: -1, y: 0 }
    case 'right': return { x: 1, y: 0 }
    default: return { x: 0, y: 0 }
  }
}

/**
 * 计算 connector 元素的起止锚点、路径点集、SVG pathData 及外包框。
 * 支持直线（straight）、正交折线（orthogonal）、平滑贝塞尔曲线（curved）。
 */
export function computeConnectorRoute(
  connector: DesignElement,
  elements: ReadonlyArray<DesignElement>
): ComputedConnectorRoute {
  const byId = new Map(elements.map((el) => [el.id, el]))
  const fromEl = connector.fromElementId ? byId.get(connector.fromElementId) : undefined
  const toEl = connector.toElementId ? byId.get(connector.toElementId) : undefined

  const fallbackStart: ConnectorRoutePoint = { x: connector.x, y: connector.y }
  const fallbackEnd: ConnectorRoutePoint = {
    x: connector.x + connector.w,
    y: connector.y + connector.h
  }

  const targetHint = toEl ? elementCenter(toEl) : fallbackEnd
  const sourceHint = fromEl ? elementCenter(fromEl) : fallbackStart

  const startSide: ConnectorAnchorDirection = fromEl
    ? resolveAnchorSide(fromEl, connector.fromAnchor, targetHint)
    : connector.fromAnchor && connector.fromAnchor !== 'auto'
      ? connector.fromAnchor
      : Math.abs(fallbackEnd.x - fallbackStart.x) >= Math.abs(fallbackEnd.y - fallbackStart.y)
        ? (fallbackEnd.x >= fallbackStart.x ? 'right' : 'left')
        : (fallbackEnd.y >= fallbackStart.y ? 'bottom' : 'top')

  const endSide: ConnectorAnchorDirection = toEl
    ? resolveAnchorSide(toEl, connector.toAnchor, sourceHint)
    : connector.toAnchor && connector.toAnchor !== 'auto'
      ? connector.toAnchor
      : Math.abs(fallbackEnd.x - fallbackStart.x) >= Math.abs(fallbackEnd.y - fallbackStart.y)
        ? (fallbackEnd.x >= fallbackStart.x ? 'left' : 'right')
        : (fallbackEnd.y >= fallbackStart.y ? 'top' : 'bottom')

  const start = fromEl ? pointOnElementAnchor(fromEl, startSide) : fallbackStart
  const end = toEl ? pointOnElementAnchor(toEl, endSide) : fallbackEnd

  const routing: DesignConnectorRouting = connector.routing ?? 'orthogonal'
  const fmt = (n: number): string => String(Number(n.toFixed(2)))
  let points: ConnectorRoutePoint[] = [start, end]
  let pathData: string

  if (routing === 'straight') {
    points = [start, end]
    pathData = `M ${fmt(start.x)} ${fmt(start.y)} L ${fmt(end.x)} ${fmt(end.y)}`
  } else if (routing === 'curved') {
    const dist = Math.hypot(end.x - start.x, end.y - start.y)
    const handleLen = Math.max(28, Math.min(180, dist * 0.42))
    const n1 = anchorNormal(startSide)
    const n2 = anchorNormal(endSide)
    const c1: ConnectorRoutePoint = n1.x === 0 && n1.y === 0
      ? { x: start.x + (end.x - start.x) * 0.4, y: start.y }
      : { x: start.x + n1.x * handleLen, y: start.y + n1.y * handleLen }
    const c2: ConnectorRoutePoint = n2.x === 0 && n2.y === 0
      ? { x: end.x - (end.x - start.x) * 0.4, y: end.y }
      : { x: end.x + n2.x * handleLen, y: end.y + n2.y * handleLen }
    points = [start, c1, c2, end]
    pathData = `M ${fmt(start.x)} ${fmt(start.y)} C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(end.x)} ${fmt(end.y)}`
  } else {
    // Orthogonal Manhattan routing respecting anchor exit directions
    const horizontalStart = startSide === 'left' || startSide === 'right'
    const horizontalEnd = endSide === 'left' || endSide === 'right'
    const stub = 20
    const n1 = anchorNormal(startSide)
    const n2 = anchorNormal(endSide)
    if (horizontalStart && horizontalEnd) {
      const sOutX = start.x + n1.x * stub
      const eOutX = end.x + n2.x * stub
      const facing = (n1.x > 0 && end.x >= start.x + stub) || (n1.x < 0 && end.x <= start.x - stub)
      if (facing && n1.x === -n2.x) {
        const midX = (start.x + end.x) / 2
        points = [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]
      } else {
        const midY = (start.y + end.y) / 2
        points = [
          start,
          { x: sOutX, y: start.y },
          { x: sOutX, y: midY },
          { x: eOutX, y: midY },
          { x: eOutX, y: end.y },
          end
        ]
      }
    } else if (!horizontalStart && !horizontalEnd) {
      const sOutY = start.y + n1.y * stub
      const eOutY = end.y + n2.y * stub
      const facing = (n1.y > 0 && end.y >= start.y + stub) || (n1.y < 0 && end.y <= start.y - stub)
      if (facing && n1.y === -n2.y) {
        const midY = (start.y + end.y) / 2
        points = [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end]
      } else {
        const midX = (start.x + end.x) / 2
        points = [
          start,
          { x: start.x, y: sOutY },
          { x: midX, y: sOutY },
          { x: midX, y: eOutY },
          { x: end.x, y: eOutY },
          end
        ]
      }
    } else if (horizontalStart) {
      points = [start, { x: end.x, y: start.y }, end]
    } else {
      points = [start, { x: start.x, y: end.y }, end]
    }
    pathData = points.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${fmt(pt.x)} ${fmt(pt.y)}`).join(' ')
  }

  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  return {
    start,
    end,
    startSide,
    endSide,
    points,
    pathData,
    bounds: {
      x: Number(minX.toFixed(2)),
      y: Number(minY.toFixed(2)),
      w: Math.max(1, Number((maxX - minX).toFixed(2))),
      h: Math.max(1, Number((maxY - minY).toFixed(2)))
    }
  }
}
