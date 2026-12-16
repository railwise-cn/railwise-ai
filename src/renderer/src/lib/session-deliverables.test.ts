import { describe, expect, it } from 'vitest'
import type { TaskRunV1 } from '@shared/agent-workbench'
import type { ChatBlock } from '../agent/types'
import { extractSessionDeliverables } from './session-deliverables'

function makeTask(partial: Partial<TaskRunV1>): TaskRunV1 {
  return {
    id: 'task_1',
    threadId: 'thr_1',
    originThreadId: 'thr_1',
    workspaceRoot: '/workspace',
    goal: '做一份演示文稿',
    status: 'completed',
    revision: 1,
    createdAt: '2026-11-28T10:00:00.000Z',
    updatedAt: '2026-11-28T10:05:00.000Z',
    artifacts: [],
    ...partial
  } as TaskRunV1
}

describe('extractSessionDeliverables', () => {
  it('collects newest-first deliverables from generatedFiles, tool filePaths, and valid task artifacts while ignoring scratch files', () => {
    const blocks: ChatBlock[] = [
      {
        kind: 'tool',
        id: 'tool_svg',
        summary: 'write_file',
        status: 'success',
        filePath: 'output/svg_output/slide_01.svg'
      },
      {
        kind: 'tool',
        id: 'tool_doc',
        summary: 'write_file',
        status: 'success',
        filePath: 'report.docx'
      },
      {
        kind: 'tool',
        id: 'tool_ppt',
        summary: 'ppt_master_build_pptx',
        status: 'success',
        meta: {
          generatedFiles: [
            {
              path: '/workspace/output/宁波智威介绍.pptx',
              relativePath: 'output/宁波智威介绍.pptx',
              name: '宁波智威介绍.pptx',
              kind: 'document'
            }
          ]
        }
      }
    ]

    const result = extractSessionDeliverables({
      blocks,
      tasks: [
        makeTask({
          artifacts: [
            {
              id: 'art_1',
              relativePath: '台账.xlsx',
              validation: 'valid',
              sha256: 'abc123',
              authorizedRoot: '/workspace'
            } as TaskRunV1['artifacts'][number]
          ]
        })
      ],
      threadId: 'thr_1',
      workspaceRoot: '/workspace'
    })

    expect(result.deliverables).toEqual([
      { path: '台账.xlsx', workspaceRoot: '/workspace' },
      { path: 'output/宁波智威介绍.pptx', workspaceRoot: '/workspace' },
      { path: 'report.docx', workspaceRoot: '/workspace' }
    ])
    expect(result.latestAutoOpen?.target).toEqual({
      path: '台账.xlsx',
      workspaceRoot: '/workspace'
    })
  })

  it('does not auto-open HTML deliverables when a dev preview URL is active, but keeps them in the deliverable switcher', () => {
    const blocks: ChatBlock[] = [
      {
        kind: 'tool',
        id: 'tool_html',
        summary: 'write_file',
        status: 'success',
        filePath: 'preview.html'
      }
    ]

    const withDevPreview = extractSessionDeliverables({
      blocks,
      tasks: [],
      threadId: 'thr_1',
      workspaceRoot: '/workspace',
      hasDevPreview: true
    })
    expect(withDevPreview.deliverables).toEqual([{ path: 'preview.html', workspaceRoot: '/workspace' }])
    expect(withDevPreview.latestAutoOpen).toBeNull()

    const withoutDevPreview = extractSessionDeliverables({
      blocks,
      tasks: [],
      threadId: 'thr_1',
      workspaceRoot: '/workspace',
      hasDevPreview: false
    })
    expect(withoutDevPreview.latestAutoOpen?.target).toEqual({
      path: 'preview.html',
      workspaceRoot: '/workspace'
    })
  })

  it('excludes PPT process markdown files and groups SVG slides into one live slide-deck preview until PPTX is exported', () => {
    const blocks: ChatBlock[] = [
      { kind: 'tool', id: 't1', summary: 'write', status: 'success', filePath: 'ruiwei-ppt/design_spec.md' },
      { kind: 'tool', id: 't2', summary: 'write', status: 'success', filePath: 'ruiwei-ppt/spec_lock.md' },
      { kind: 'tool', id: 't3', summary: 'write', status: 'success', filePath: 'ruiwei-ppt/svg_output/slide_01.svg' },
      { kind: 'tool', id: 't4', summary: 'write', status: 'success', filePath: 'ruiwei-ppt/svg_output/slide_02.svg' },
      { kind: 'tool', id: 't5', summary: 'write', status: 'success', filePath: 'ruiwei-ppt/notes/slide_01.md' },
      { kind: 'tool', id: 't6', summary: 'write', status: 'success', filePath: 'ruiwei-ppt/notes/slide_02.md' }
    ]

    const inProgress = extractSessionDeliverables({
      blocks,
      tasks: [],
      threadId: 'thr_1',
      workspaceRoot: '/workspace'
    })

    expect(inProgress.deliverables).toEqual([
      { path: 'ruiwei-ppt/svg_output', workspaceRoot: '/workspace' }
    ])
    expect(inProgress.latestAutoOpen?.target).toEqual({
      path: 'ruiwei-ppt/svg_output',
      workspaceRoot: '/workspace'
    })

    const exported = extractSessionDeliverables({
      blocks: [
        ...blocks,
        {
          kind: 'tool',
          id: 't7',
          summary: 'ppt_master_export',
          status: 'success',
          meta: {
            generatedFiles: [{ relativePath: 'ruiwei-ppt/宁波睿威介绍.pptx' }]
          }
        }
      ],
      tasks: [],
      threadId: 'thr_1',
      workspaceRoot: '/workspace'
    })

    expect(exported.deliverables).toEqual([
      { path: 'ruiwei-ppt/宁波睿威介绍.pptx', workspaceRoot: '/workspace' }
    ])
    expect(exported.latestAutoOpen?.target).toEqual({
      path: 'ruiwei-ppt/宁波睿威介绍.pptx',
      workspaceRoot: '/workspace'
    })
  })

  it('ignores read-only tool blocks and skill workflow/reference markdown paths', () => {
    const blocks: ChatBlock[] = [
      {
        kind: 'tool',
        id: 'read_ref',
        summary: 'read_file .agents/skills/di-bao-monitoring/references/report-workflow.md',
        status: 'success',
        filePath: '/Users/demo/.agents/skills/di-bao-monitoring/references/report-workflow.md'
      },
      {
        kind: 'tool',
        id: 'write_ref',
        summary: 'write_file',
        status: 'success',
        filePath: 'report-workflow.md'
      },
      {
        kind: 'tool',
        id: 'write_doc',
        summary: 'write_file',
        status: 'success',
        filePath: 'output/地保监测日报_第08期.docx'
      }
    ]

    const result = extractSessionDeliverables({
      blocks,
      tasks: [],
      threadId: 'thr_1',
      workspaceRoot: '/workspace'
    })

    expect(result.deliverables).toEqual([
      { path: 'output/地保监测日报_第08期.docx', workspaceRoot: '/workspace' }
    ])
  })

  it('deduplicates Windows absolute, dot-relative, and drive-case deliverable paths into one entry', () => {
    const blocks: ChatBlock[] = [
      {
        kind: 'tool',
        id: 'win_write_1',
        summary: 'write_file',
        status: 'success',
        filePath: 'C:\\Users\\Survey\\Proj\\output\\Report.docx'
      },
      {
        kind: 'tool',
        id: 'win_write_2',
        summary: 'docx_export',
        status: 'success',
        meta: {
          generatedFiles: [
            {
              relativePath: '.\\output\\report.docx',
              path: 'c:/users/survey/proj/output/report.docx',
              name: 'report.docx',
              kind: 'document'
            }
          ]
        }
      }
    ]

    const result = extractSessionDeliverables({
      blocks,
      tasks: [],
      threadId: 'thr_win',
      workspaceRoot: 'C:\\Users\\Survey\\Proj'
    })

    expect(result.deliverables).toHaveLength(1)
    expect(result.deliverables[0]).toEqual({
      path: 'output/report.docx',
      workspaceRoot: 'C:/Users/Survey/Proj'
    })
    expect(result.deliverableEntries).toHaveLength(1)
    expect(result.deliverableEntries[0]?.key).toBe('c:/users/survey/proj::output/report.docx')
  })
})
