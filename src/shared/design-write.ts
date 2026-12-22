import type { EngineeringScaleDenominator } from './survey-design-symbols'
import type { DesignFigureManifestMarker, SurveyPointManifestV1 } from './survey-point-manifest'

export type DesignWriteAssetPayload = {
  workspaceRoot: string
  currentFilePath: string
  fileName: string
  dataBase64: string
  format?: 'png' | 'svg'
  designDocumentId?: string
  designPageId?: string
  designPageIndex?: number
  scaleDenominator?: EngineeringScaleDenominator
  coordOrigin?: { northM?: number; eastM?: number }
}

export type DesignWriteAssetResult =
  | {
      ok: true
      path: string
      markdownPath: string
      createdAt: string
      manifestPath?: string
      manifestMarkdownPath?: string
      manifestSha256?: string
      pointCount?: number
      figureMarker?: string
    }
  | {
      ok: false
      message: string
    }

export type ReadFigurePointManifestsPayload = {
  documentPath: string
  workspaceRoot: string
  markdown: string
}

export type ReadFigurePointManifestEntry = {
  marker: DesignFigureManifestMarker
  figurePath?: string
  manifestPath: string
  resolvedManifestPath?: string
  status: 'loaded' | 'missing' | 'invalid' | 'unsafe'
  manifest?: SurveyPointManifestV1
  sha256Mismatch?: boolean
  error?: string
}
