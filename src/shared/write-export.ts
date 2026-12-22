import type {
  ExportElementStyle,
  ExportElementType,
  ExportTemplateFeatureOptions
} from './write-export-templates'

export const WRITE_EXPORT_FORMATS = ['html', 'pdf', 'doc', 'docx'] as const

export type WriteExportFormat = (typeof WRITE_EXPORT_FORMATS)[number]

export type WriteExportPdfEngine = 'pagedjs' | 'chromium'

export type WriteExportPayload = {
  path: string
  workspaceRoot?: string
  format: WriteExportFormat
  content: string
  /**
   * 导出模板 id（支持 docx 与 pdf/html 模板化导出）。缺省时用默认模板。
   * 内置模板以 'builtin-' 开头，用户自定义模板为其他 id。
   */
  templateId?: string
  /**
   * 本次导出的临时样式覆盖。
   * 覆盖模板中对应元素的样式字段，不持久化。
   * key 是元素类型（h1/h2/h3/p/table/code），value 是要覆盖的字段。
   */
  styleOverride?: Partial<Record<ExportElementType, Partial<ExportElementStyle>>>
  /**
   * 本次导出的工程排版功能开关覆盖（封面/目录/页眉页脚/自动编号/图表题注/三线表/参考模板）。
   */
  featureOverride?: Partial<ExportTemplateFeatureOptions>
  /**
   * 可选参考 .docx/.dotx 模板路径，提取其页眉、默认字体与页边距元数据用于本次导出。
   */
  referenceDocxPath?: string
  /**
   * PDF 排版引擎：'pagedjs'（出版级 CSS @page 分页 + pdf-lib 书签树，默认）或 'chromium'。
   */
  pdfEngine?: WriteExportPdfEngine
}

export type WriteExportPreviewHtmlPayload = {
  path: string
  workspaceRoot?: string
  content: string
  templateId?: string
  styleOverride?: Partial<Record<ExportElementType, Partial<ExportElementStyle>>>
  featureOverride?: Partial<ExportTemplateFeatureOptions>
  referenceDocxPath?: string
  pdfEngine?: WriteExportPdfEngine
}

export type WriteExportPreviewHtmlResult =
  | {
      ok: true
      html: string
      headings: Array<{ level: number; text: string; htmlId: string }>
      landscapeCount: number
    }
  | {
      ok: false
      message: string
    }

export type WritePickReferenceDocxResult = {
  canceled: boolean
  path: string | null
}

export type WriteRichClipboardPayload = {
  path: string
  workspaceRoot?: string
  content: string
}

export type WriteExportResult =
  | {
      ok: true
      path: string
      format: WriteExportFormat
      exportedAt: string
    }
  | {
      ok: false
      canceled: true
      message?: string
    }
  | {
      ok: false
      canceled: false
      message: string
    }

export type WriteRichClipboardResult =
  | {
      ok: true
      copiedAt: string
    }
  | {
      ok: false
      message: string
    }
