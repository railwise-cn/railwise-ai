import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { resolveBuiltinWorkspaceFileViewer } from './workspace-file-viewers'
import { parseAsciiDxfScene } from './WorkspaceDxfPreview'

describe('built-in workspace file viewers', () => {
  it('routes plain text rich-preview results to the rich viewer', () => {
    expect(resolveBuiltinWorkspaceFileViewer({ fileName: 'notes.txt' })?.id).toBe('rich')
  })

  it('renders a plain text rich result without requiring a code result', () => {
    const viewer = resolveBuiltinWorkspaceFileViewer({ fileName: 'notes.txt' })
    expect(viewer?.id).toBe('rich')

    expect(() => viewer?.render({
      WorkspaceRichPreview: () => createElement('div')
    }, {
      richResult: {
        kind: 'markdown',
        source: 'plain text',
        html: '<p>plain text</p>',
        sizeBytes: 10
      },
      textResult: null,
      language: 'text'
    })).not.toThrow()
  })

  it('routes surveying files (.suc, .in2, .ou2) and unknown text extensions to code viewer and .dxf to CAD viewer', () => {
    expect(resolveBuiltinWorkspaceFileViewer({ fileName: '0325.suc' })?.id).toBe('code')
    expect(resolveBuiltinWorkspaceFileViewer({ fileName: 'control.in2' })?.id).toBe('code')
    expect(resolveBuiltinWorkspaceFileViewer({ fileName: 'control.ou2' })?.id).toBe('code')
    expect(resolveBuiltinWorkspaceFileViewer({ fileName: 'custom.unknown_survey_ext' })?.id).toBe('code')
    expect(resolveBuiltinWorkspaceFileViewer({ fileName: 'network.dxf' })?.id).toBe('dxf')
  })

  it('parses ASCII DXF entities and layers for CAD preview', () => {
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', 'BASELINES', '62', '5', '10', '1000.0', '20', '2000.0', '11', '1050.0', '21', '2002.5',
      '0', 'CIRCLE', '8', 'CONTROL_POINTS', '62', '3', '10', '1050.0', '20', '2002.5', '40', '0.5',
      '0', 'TEXT', '8', 'LABELS', '62', '7', '10', '1050.5', '20', '2003.0', '40', '1.2', '1', 's7g01',
      '0', 'ENDSEC', '0', 'EOF'
    ].join('\n')
    const scene = parseAsciiDxfScene(dxf)
    expect(scene.entities).toHaveLength(3)
    expect(scene.layers).toEqual(['BASELINES', 'CONTROL_POINTS', 'LABELS'])
    expect(scene.maxX).toBeGreaterThan(1050)
  })
})
