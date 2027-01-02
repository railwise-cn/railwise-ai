import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { z } from 'zod'
import {
  buildStandardPresetPlacements,
  CAD_STANDARD_NODE_LIBRARY,
  CadNodePlacementV1,
  expandStandardCadNode,
  type CadPresetTemplateId,
  type CadPrimitiveEntity
} from './standard-cad-nodes.js'
import { buildCadPreviewSvg, buildDxfDocument, computeCadBoundingBox, type CadBoundingBox } from './dxf-writer.js'

export const CAD_AI_ASSISTED_DISCLAIMER =
  '【AI 辅助制图声明】本 CAD 图元、DXF 文件及 COM 自动化脚本由 RailWise AI 安全 CAD 引擎生成，仅作为工程制图辅助草稿，不替代注册测绘师/注册土木工程师的正式审图、签字与出图盖章。'

export const CadBackendKindV1 = z.enum(['dxf-offline', 'windows-com-script'])
export type CadBackendKind = z.infer<typeof CadBackendKindV1>

export const CadComHostAppV1 = z.enum(['AutoCAD', 'ZWCAD'])
export type CadComHostApp = z.infer<typeof CadComHostAppV1>

const CadRawEntitySchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('LINE'),
      layer: z.string().trim().min(1).max(64),
      aciColor: z.number().int().min(1).max(255).default(7),
      x1: z.number().finite(),
      y1: z.number().finite(),
      x2: z.number().finite(),
      y2: z.number().finite()
    })
    .strict(),
  z
    .object({
      type: z.literal('CIRCLE'),
      layer: z.string().trim().min(1).max(64),
      aciColor: z.number().int().min(1).max(255).default(7),
      cx: z.number().finite(),
      cy: z.number().finite(),
      radius: z.number().positive()
    })
    .strict(),
  z
    .object({
      type: z.literal('LWPOLYLINE'),
      layer: z.string().trim().min(1).max(64),
      aciColor: z.number().int().min(1).max(255).default(7),
      closed: z.boolean().default(false),
      points: z.array(z.object({ x: z.number().finite(), y: z.number().finite() }).strict()).min(2).max(500)
    })
    .strict(),
  z
    .object({
      type: z.literal('TEXT'),
      layer: z.string().trim().min(1).max(64),
      aciColor: z.number().int().min(1).max(255).default(7),
      x: z.number().finite(),
      y: z.number().finite(),
      height: z.number().positive().max(100),
      text: z.string().trim().min(1).max(200),
      align: z.enum(['left', 'center', 'right']).optional()
    })
    .strict()
])

export const CadPlanRequestV1 = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    projectName: z.string().trim().min(1).max(120).optional(),
    preset: z.enum(['pit-monitoring-plan', 'shield-convergence-section']).optional(),
    backend: CadBackendKindV1.default('dxf-offline'),
    comHostApp: CadComHostAppV1.default('AutoCAD'),
    targetFileName: z.string().trim().min(1).max(160).optional(),
    nodes: z.array(CadNodePlacementV1).max(300).optional(),
    entities: z.array(CadRawEntitySchema).max(2000).optional()
  })
  .strict()

export type CadPlanRequest = z.infer<typeof CadPlanRequestV1>

export const CadApplyRequestV1 = z
  .object({
    planId: z.string().trim().min(1),
    previewToken: z.string().trim().min(1),
    expectedDigestSha256: z.string().trim().length(64).optional(),
    outputDir: z.string().trim().min(1).optional(),
    workspaceRoot: z.string().trim().min(1).optional()
  })
  .strict()

export type CadApplyRequest = z.infer<typeof CadApplyRequestV1>

export type CadPlanResult = {
  planId: string
  undoGroupId: string
  previewToken: string
  planDigestSha256: string
  expiresAt: string
  title: string
  backend: CadBackendKind
  comHostApp: CadComHostApp
  targetFileName: string
  entityCount: number
  layers: string[]
  boundingBox: CadBoundingBox
  svgPreview: string
  dxfByteLength: number
  comScriptPreview?: string
  disclaimer: string
}

export type CadUndoGroupRecord = {
  undoGroupId: string
  planId: string
  title: string
  backend: CadBackendKind
  comHostApp: CadComHostApp
  planDigestSha256: string
  entityCount: number
  layers: string[]
  appliedAt: string
  status: 'applied' | 'rolled_back'
  rolledBackAt?: string
  writtenFilePath?: string
  writtenScriptPath?: string
  existedBeforeApply: boolean
  previousContentBase64?: string
  disclaimer: string
}

export type CadApplyResult = {
  ok: true
  undoGroup: CadUndoGroupRecord
  dxfContent: string
  comScriptContent?: string
  writtenFilePath?: string
  writtenScriptPath?: string
  disclaimer: string
}

export class CadSafeMcpError extends Error {
  constructor(
    public readonly code:
      | 'validation_error'
      | 'plan_not_found'
      | 'preview_token_required'
      | 'preview_token_invalid'
      | 'preview_token_expired'
      | 'preview_token_reused'
      | 'digest_mismatch'
      | 'path_outside_workspace'
      | 'unsafe_com_script'
      | 'undo_group_not_found'
      | 'already_rolled_back',
    message: string
  ) {
    super(message)
    this.name = 'CadSafeMcpError'
  }
}

type StoredPlanRecord = {
  planId: string
  undoGroupId: string
  previewToken: string
  planDigestSha256: string
  createdAtMs: number
  expiresAtMs: number
  consumed: boolean
  title: string
  backend: CadBackendKind
  comHostApp: CadComHostApp
  targetFileName: string
  entities: CadPrimitiveEntity[]
  layers: string[]
  boundingBox: CadBoundingBox
  dxfContent: string
  svgPreview: string
  comScriptContent?: string
}

const PREVIEW_TOKEN_TTL_MS = 15 * 60 * 1000

const FORBIDDEN_COM_PATTERNS: RegExp[] = [
  /\btaskkill\b/i,
  /\bStop-Process\b/i,
  /\bkill\s+-9\b/i,
  /\bRemove-Item\b.*-Recurse/i,
  /\bFormat-Volume\b/i
]

function sanitizeFileName(raw: string, ext: '.dxf' | '.ps1'): string {
  const cleaned = raw
    .replaceAll('\\', '_')
    .replaceAll('/', '_')
    .replaceAll('..', '_')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  const base = cleaned.length > 0 ? cleaned : `railwise-cad-${Date.now()}`
  return base.toLowerCase().endsWith(ext) ? base : `${base}${ext}`
}

function escapePsSingle(value: string): string {
  return value.replaceAll("'", "''")
}

/**
 * Builds a strictly undo-bracketed PowerShell COM automation script for
 * AutoCAD / ZWCAD on Windows. Uses StartUndoMark()/EndUndoMark() so the user
 * can revert the entire AI batch in one Ctrl+Z inside CAD, and never invokes
 * process-termination commands.
 */
export function buildWindowsCadComScript(input: {
  hostApp: CadComHostApp
  title: string
  undoGroupId: string
  entities: readonly CadPrimitiveEntity[]
}): string {
  const progId = input.hostApp === 'ZWCAD' ? 'ZWCAD.Application' : 'AutoCAD.Application'
  const lines: string[] = [
    '# RailWise AI Safe CAD MCP — Windows COM Undo-Bracketed Script',
    `# Target Host: ${input.hostApp} (${progId})`,
    `# Title: ${input.title}`,
    `# UndoGroup: ${input.undoGroupId}`,
    `# ${CAD_AI_ASSISTED_DISCLAIMER}`,
    '$ErrorActionPreference = "Stop"',
    `$app = [Runtime.InteropServices.Marshal]::GetActiveObject('${progId}')`,
    'if (-not $app) { throw "Please open an active drawing in ' + input.hostApp + ' before applying." }',
    '$doc = $app.ActiveDocument',
    '$ms = $doc.ModelSpace',
    '$doc.StartUndoMark()',
    'try {'
  ]

  const ensuredLayers = new Set<string>()
  for (const e of input.entities) {
    if (!ensuredLayers.has(e.layer)) {
      ensuredLayers.add(e.layer)
      lines.push(
        `  $lyr = $doc.Layers.Add('${escapePsSingle(e.layer)}')`,
        `  $lyr.Color = ${e.aciColor}`
      )
    }
    if (e.type === 'LINE') {
      lines.push(
        `  $ent = $ms.AddLine([double[]]@(${e.x1.toFixed(4)}, ${e.y1.toFixed(4)}, 0), [double[]]@(${e.x2.toFixed(4)}, ${e.y2.toFixed(4)}, 0))`,
        `  $ent.Layer = '${escapePsSingle(e.layer)}'`
      )
    } else if (e.type === 'CIRCLE') {
      lines.push(
        `  $ent = $ms.AddCircle([double[]]@(${e.cx.toFixed(4)}, ${e.cy.toFixed(4)}, 0), ${e.radius.toFixed(4)})`,
        `  $ent.Layer = '${escapePsSingle(e.layer)}'`
      )
    } else if (e.type === 'LWPOLYLINE') {
      const coords = e.points.flatMap((p) => [p.x.toFixed(4), p.y.toFixed(4)]).join(', ')
      lines.push(
        `  $ent = $ms.AddLightWeightPolyline([double[]]@(${coords}))`,
        `  $ent.Closed = $${e.closed ? 'true' : 'false'}`,
        `  $ent.Layer = '${escapePsSingle(e.layer)}'`
      )
    } else if (e.type === 'TEXT') {
      lines.push(
        `  $ent = $ms.AddText('${escapePsSingle(e.text)}', [double[]]@(${e.x.toFixed(4)}, ${e.y.toFixed(4)}, 0), ${e.height.toFixed(4)})`,
        `  $ent.Layer = '${escapePsSingle(e.layer)}'`
      )
    }
  }

  lines.push(
    '  $doc.Regen(1)',
    '} finally {',
    '  $doc.EndUndoMark()',
    '}',
    `Write-Output 'RailWise CAD UndoGroup ${escapePsSingle(input.undoGroupId)} applied safely.'`
  )

  const script = `${lines.join('\n')}\n`
  assertSafeComScript(script)
  return script
}

export function assertSafeComScript(script: string): void {
  for (const pattern of FORBIDDEN_COM_PATTERNS) {
    if (pattern.test(script)) {
      throw new CadSafeMcpError(
        'unsafe_com_script',
        `Generated COM script matched forbidden destructive pattern: ${pattern.source}`
      )
    }
  }
  if (!script.includes('StartUndoMark()') || !script.includes('EndUndoMark()')) {
    throw new CadSafeMcpError(
      'unsafe_com_script',
      'Windows CAD COM script MUST be wrapped in StartUndoMark() / EndUndoMark().'
    )
  }
}

export function resolveSafeCadOutputPath(
  targetFileName: string,
  outputDir: string,
  workspaceRoot?: string
): string {
  const baseRoot = resolve(workspaceRoot ?? outputDir)
  const resolvedDir = isAbsolute(outputDir) ? resolve(outputDir) : resolve(baseRoot, outputDir)
  const candidate = resolve(resolvedDir, targetFileName)
  const rel = relative(baseRoot, candidate)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new CadSafeMcpError(
      'path_outside_workspace',
      `Refused to write CAD artifact outside authorized workspace root (${baseRoot}).`
    )
  }
  return candidate
}

export class CadSafeMcpEngine {
  private readonly plans = new Map<string, StoredPlanRecord>()
  private readonly undoGroups = new Map<string, CadUndoGroupRecord>()
  private readonly storagePath?: string
  private readonly nowMs: () => number

  constructor(options: { dataDir?: string; inMemory?: boolean; nowMs?: () => number } = {}) {
    this.nowMs = options.nowMs ?? (() => Date.now())
    if (!options.inMemory && options.dataDir) {
      this.storagePath = resolve(options.dataDir, 'cad-undo-groups.json')
      this.loadUndoGroups()
    }
  }

  private loadUndoGroups(): void {
    if (!this.storagePath || !existsSync(this.storagePath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.storagePath, 'utf8')) as { undoGroups?: CadUndoGroupRecord[] }
      for (const rec of parsed.undoGroups ?? []) {
        this.undoGroups.set(rec.undoGroupId, rec)
      }
    } catch {
      // Ignore corrupt cache and start clean without crashing runtime.
    }
  }

  private persistUndoGroups(): void {
    if (!this.storagePath) return
    mkdirSync(dirname(this.storagePath), { recursive: true })
    writeFileSync(
      this.storagePath,
      JSON.stringify({ undoGroups: this.listUndoGroups() }, null, 2),
      'utf8'
    )
  }

  listStandardNodes() {
    return CAD_STANDARD_NODE_LIBRARY
  }

  listUndoGroups(): CadUndoGroupRecord[] {
    return [...this.undoGroups.values()].sort((a, b) => b.appliedAt.localeCompare(a.appliedAt))
  }

  planEdit(rawInput: unknown): CadPlanResult {
    const parsed = CadPlanRequestV1.safeParse(rawInput)
    if (!parsed.success) {
      throw new CadSafeMcpError(
        'validation_error',
        parsed.error.issues[0]?.message ?? 'Invalid CAD plan payload'
      )
    }

    const input = parsed.data
    const expanded: CadPrimitiveEntity[] = []
    let title = input.title ?? ''

    if (input.preset) {
      const presetData = buildStandardPresetPlacements(
        input.preset as CadPresetTemplateId,
        input.projectName ?? input.title ?? '地铁保护区监测工程'
      )
      if (!title) title = presetData.title
      expanded.push(...presetData.extraEntities)
      for (const node of presetData.nodes) {
        expanded.push(...expandStandardCadNode(node))
      }
    }

    for (const node of input.nodes ?? []) {
      expanded.push(...expandStandardCadNode(node))
    }

    for (const ent of input.entities ?? []) {
      expanded.push(ent)
    }

    if (expanded.length === 0) {
      throw new CadSafeMcpError(
        'validation_error',
        'CAD plan must include at least one preset, standard node, or primitive entity.'
      )
    }

    if (!title) {
      title = input.projectName ? `${input.projectName} · 安全 CAD 监测草图` : 'RailWise 安全 CAD 监测草图'
    }

    const now = this.nowMs()
    const suffix = randomBytes(4).toString('hex')
    const planId = `cadplan_${now.toString(36)}_${suffix}`
    const undoGroupId = `RW_UNDO_${new Date(now).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}_${suffix.slice(0, 6).toUpperCase()}`
    const dxfContent = buildDxfDocument({ title, undoGroupId, entities: expanded })
    const svgPreview = buildCadPreviewSvg({ title, undoGroupId, entities: expanded })
    const comScriptContent =
      input.backend === 'windows-com-script'
        ? buildWindowsCadComScript({
            hostApp: input.comHostApp,
            title,
            undoGroupId,
            entities: expanded
          })
        : undefined

    const digest = createHash('sha256')
      .update(
        JSON.stringify({
          title,
          backend: input.backend,
          comHostApp: input.comHostApp,
          dxfContent,
          comScriptContent: comScriptContent ?? null
        })
      )
      .digest('hex')

    const previewToken = `rwcad_prev_${digest.slice(0, 16)}_${randomBytes(6).toString('hex')}`
    const expiresAtMs = now + PREVIEW_TOKEN_TTL_MS
    const targetFileName = sanitizeFileName(
      input.targetFileName ?? `${title.slice(0, 40)}-${undoGroupId}`,
      '.dxf'
    )
    const layers = [...new Set(expanded.map((e) => e.layer))]
    const boundingBox = computeCadBoundingBox(expanded)

    const stored: StoredPlanRecord = {
      planId,
      undoGroupId,
      previewToken,
      planDigestSha256: digest,
      createdAtMs: now,
      expiresAtMs,
      consumed: false,
      title,
      backend: input.backend,
      comHostApp: input.comHostApp,
      targetFileName,
      entities: expanded,
      layers,
      boundingBox,
      dxfContent,
      svgPreview,
      comScriptContent
    }
    this.plans.set(planId, stored)

    return {
      planId,
      undoGroupId,
      previewToken,
      planDigestSha256: digest,
      expiresAt: new Date(expiresAtMs).toISOString(),
      title,
      backend: input.backend,
      comHostApp: input.comHostApp,
      targetFileName,
      entityCount: expanded.length,
      layers,
      boundingBox,
      svgPreview,
      dxfByteLength: Buffer.byteLength(dxfContent, 'utf8'),
      ...(comScriptContent ? { comScriptPreview: comScriptContent } : {}),
      disclaimer: CAD_AI_ASSISTED_DISCLAIMER
    }
  }

  applyEdit(rawInput: unknown): CadApplyResult {
    const parsed = CadApplyRequestV1.safeParse(rawInput)
    if (!parsed.success) {
      const missingToken = parsed.error.issues.some((i) => i.path.includes('previewToken'))
      throw new CadSafeMcpError(
        missingToken ? 'preview_token_required' : 'validation_error',
        parsed.error.issues[0]?.message ?? 'Invalid CAD apply payload'
      )
    }

    const input = parsed.data
    const plan = this.plans.get(input.planId)
    if (!plan) {
      throw new CadSafeMcpError('plan_not_found', `CAD plan not found: ${input.planId}`)
    }
    if (plan.consumed) {
      throw new CadSafeMcpError(
        'preview_token_reused',
        `Preview token for plan ${plan.planId} has already been applied. Re-plan to generate a fresh previewToken.`
      )
    }
    if (plan.previewToken !== input.previewToken) {
      throw new CadSafeMcpError(
        'preview_token_invalid',
        'previewToken does not match the staged CAD plan.'
      )
    }
    if (this.nowMs() > plan.expiresAtMs) {
      throw new CadSafeMcpError(
        'preview_token_expired',
        'previewToken has expired (15-minute safety window). Please re-run cad_plan_edit.'
      )
    }
    if (input.expectedDigestSha256 && input.expectedDigestSha256 !== plan.planDigestSha256) {
      throw new CadSafeMcpError(
        'digest_mismatch',
        'Staged CAD plan SHA-256 digest does not match expectedDigestSha256.'
      )
    }

    let writtenFilePath: string | undefined
    let writtenScriptPath: string | undefined
    let existedBeforeApply = false
    let previousContentBase64: string | undefined

    if (input.outputDir) {
      writtenFilePath = resolveSafeCadOutputPath(
        plan.targetFileName,
        input.outputDir,
        input.workspaceRoot
      )
      mkdirSync(dirname(writtenFilePath), { recursive: true })
      if (existsSync(writtenFilePath)) {
        existedBeforeApply = true
        previousContentBase64 = readFileSync(writtenFilePath).toString('base64')
      }
      writeFileSync(writtenFilePath, plan.dxfContent, 'utf8')

      if (plan.comScriptContent) {
        const scriptName = sanitizeFileName(plan.targetFileName.replace(/\.dxf$/i, ''), '.ps1')
        writtenScriptPath = resolveSafeCadOutputPath(
          scriptName,
          input.outputDir,
          input.workspaceRoot
        )
        assertSafeComScript(plan.comScriptContent)
        writeFileSync(writtenScriptPath, plan.comScriptContent, 'utf8')
      }
    }

    plan.consumed = true

    const undoGroup: CadUndoGroupRecord = {
      undoGroupId: plan.undoGroupId,
      planId: plan.planId,
      title: plan.title,
      backend: plan.backend,
      comHostApp: plan.comHostApp,
      planDigestSha256: plan.planDigestSha256,
      entityCount: plan.entities.length,
      layers: plan.layers,
      appliedAt: new Date(this.nowMs()).toISOString(),
      status: 'applied',
      ...(writtenFilePath ? { writtenFilePath } : {}),
      ...(writtenScriptPath ? { writtenScriptPath } : {}),
      existedBeforeApply,
      ...(previousContentBase64 ? { previousContentBase64 } : {}),
      disclaimer: CAD_AI_ASSISTED_DISCLAIMER
    }

    this.undoGroups.set(undoGroup.undoGroupId, undoGroup)
    this.persistUndoGroups()

    return {
      ok: true,
      undoGroup,
      dxfContent: plan.dxfContent,
      ...(plan.comScriptContent ? { comScriptContent: plan.comScriptContent } : {}),
      ...(writtenFilePath ? { writtenFilePath } : {}),
      ...(writtenScriptPath ? { writtenScriptPath } : {}),
      disclaimer: CAD_AI_ASSISTED_DISCLAIMER
    }
  }

  rollbackUndoGroup(undoGroupId: string): { ok: true; undoGroup: CadUndoGroupRecord; restoredFile: boolean } {
    const rec = this.undoGroups.get(undoGroupId)
    if (!rec) {
      throw new CadSafeMcpError('undo_group_not_found', `UndoGroup not found: ${undoGroupId}`)
    }
    if (rec.status === 'rolled_back') {
      throw new CadSafeMcpError('already_rolled_back', `UndoGroup ${undoGroupId} was already rolled back.`)
    }

    let restoredFile = false
    if (rec.writtenFilePath) {
      if (rec.existedBeforeApply && rec.previousContentBase64 !== undefined) {
        writeFileSync(rec.writtenFilePath, Buffer.from(rec.previousContentBase64, 'base64'))
        restoredFile = true
      } else if (existsSync(rec.writtenFilePath)) {
        unlinkSync(rec.writtenFilePath)
        restoredFile = true
      }
    }
    if (rec.writtenScriptPath && existsSync(rec.writtenScriptPath)) {
      unlinkSync(rec.writtenScriptPath)
    }

    const updated: CadUndoGroupRecord = {
      ...rec,
      status: 'rolled_back',
      rolledBackAt: new Date(this.nowMs()).toISOString()
    }
    this.undoGroups.set(undoGroupId, updated)
    this.persistUndoGroups()

    return { ok: true, undoGroup: updated, restoredFile }
  }
}
