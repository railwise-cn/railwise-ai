import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assertSafeComScript,
  CadSafeMcpEngine,
  CadSafeMcpError
} from './cad-safe-mcp-engine.js'

describe('Wave B2: railwise-cad dual-backend safe CAD MCP engine', () => {
  it('lists all 6 standard rail/geotech monitoring CAD nodes', () => {
    const engine = new CadSafeMcpEngine({ inMemory: true })
    const nodes = engine.listStandardNodes()
    expect(nodes.map((n) => n.id)).toEqual(['BM', 'DBC', 'CX', 'ZL', 'SL', 'TB'])
  })

  it('enforces previewToken before apply, writes valid DXF, and supports UndoGroup rollback', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'rw-cad-test-'))
    try {
      let now = 1_780_000_000_000
      const engine = new CadSafeMcpEngine({ dataDir: workspace, nowMs: () => now })

      const plan = engine.planEdit({
        preset: 'pit-monitoring-plan',
        projectName: '宁波轨道交通保护区深基坑',
        backend: 'dxf-offline',
        targetFileName: 'pit-plan.dxf'
      })

      expect(plan.previewToken).toMatch(/^rwcad_prev_/)
      expect(plan.undoGroupId).toMatch(/^RW_UNDO_/)
      expect(plan.entityCount).toBeGreaterThan(25)
      expect(plan.svgPreview).toContain('<svg')
      expect(plan.svgPreview).toContain(plan.undoGroupId)

      // Reject tampered previewToken
      expect(() =>
        engine.applyEdit({
          planId: plan.planId,
          previewToken: 'rwcad_prev_forged_token',
          outputDir: workspace,
          workspaceRoot: workspace
        })
      ).toThrowError(CadSafeMcpError)

      // Reject path escape outside workspaceRoot
      expect(() =>
        engine.applyEdit({
          planId: plan.planId,
          previewToken: plan.previewToken,
          outputDir: join(workspace, '..'),
          workspaceRoot: workspace
        })
      ).toThrowError(/outside authorized workspace root/)

      // Apply with valid token
      const applied = engine.applyEdit({
        planId: plan.planId,
        previewToken: plan.previewToken,
        expectedDigestSha256: plan.planDigestSha256,
        outputDir: workspace,
        workspaceRoot: workspace
      })

      expect(applied.ok).toBe(true)
      expect(applied.writtenFilePath).toBe(join(workspace, 'pit-plan.dxf'))
      expect(existsSync(applied.writtenFilePath!)).toBe(true)

      const dxf = readFileSync(applied.writtenFilePath!, 'utf8')
      expect(dxf).toContain('AC1015')
      expect(dxf).toContain('SECTION')
      expect(dxf).toContain('ENTITIES')
      expect(dxf).toContain('RW-BM')
      expect(dxf).toContain('RW-DBC')
      expect(dxf).toContain('RW-CX')
      expect(dxf).toContain('EOF')

      // Reject token replay
      expect(() =>
        engine.applyEdit({
          planId: plan.planId,
          previewToken: plan.previewToken,
          outputDir: workspace,
          workspaceRoot: workspace
        })
      ).toThrowError(/already been applied/)

      // Rollback removes newly created DXF cleanly
      now += 1000
      const rolled = engine.rollbackUndoGroup(applied.undoGroup.undoGroupId)
      expect(rolled.undoGroup.status).toBe('rolled_back')
      expect(rolled.restoredFile).toBe(true)
      expect(existsSync(applied.writtenFilePath!)).toBe(false)
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('restores prior DXF bytes on rollback when overwriting an existing file', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'rw-cad-overwrite-'))
    try {
      const existingPath = join(workspace, 'existing.dxf')
      writeFileSync(existingPath, 'ORIGINAL_DXF_CONTENT\n', 'utf8')

      const engine = new CadSafeMcpEngine({ dataDir: workspace })
      const plan = engine.planEdit({
        title: '测斜管增补',
        backend: 'dxf-offline',
        targetFileName: 'existing.dxf',
        nodes: [{ nodeType: 'CX', x: 5, y: 8, label: 'CX-09' }]
      })

      engine.applyEdit({
        planId: plan.planId,
        previewToken: plan.previewToken,
        outputDir: workspace,
        workspaceRoot: workspace
      })
      expect(readFileSync(existingPath, 'utf8')).toContain('AC1015')

      engine.rollbackUndoGroup(plan.undoGroupId)
      expect(readFileSync(existingPath, 'utf8')).toBe('ORIGINAL_DXF_CONTENT\n')
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })

  it('generates Undo-bracketed Windows AutoCAD/ZWCAD COM scripts and forbids kill commands', () => {
    let now = 1_780_000_000_000
    const engine = new CadSafeMcpEngine({ inMemory: true, nowMs: () => now })

    const plan = engine.planEdit({
      preset: 'shield-convergence-section',
      backend: 'windows-com-script',
      comHostApp: 'ZWCAD'
    })

    expect(plan.comScriptPreview).toBeDefined()
    expect(plan.comScriptPreview).toContain('ZWCAD.Application')
    expect(plan.comScriptPreview).toContain('$doc.StartUndoMark()')
    expect(plan.comScriptPreview).toContain('$doc.EndUndoMark()')
    expect(plan.comScriptPreview).not.toMatch(/taskkill|Stop-Process/i)

    // Verify expired previewToken is rejected
    now += 16 * 60 * 1000
    expect(() =>
      engine.applyEdit({
        planId: plan.planId,
        previewToken: plan.previewToken
      })
    ).toThrowError(/expired/)

    // Static safety guard rejects taskkill
    expect(() =>
      assertSafeComScript('$doc.StartUndoMark()\ntaskkill /F /IM acad.exe\n$doc.EndUndoMark()')
    ).toThrowError(/forbidden destructive pattern/)
  })
})
