import { describe, expect, it } from 'vitest'
import type { ChatBlock } from '../../agent/types'
import { deriveTurnSections } from './derive-turn-sections'
import type { Turn } from './message-timeline-turns'

function sections(blocks: ChatBlock[]) {
  return deriveTurnSections({
    turn: { blocks } satisfies Turn,
    isProcessing: false,
    liveProcessText: '',
    liveContent: '',
    workspaceRoot: '/tmp'
  })
}

function processingSections(input: {
  blocks?: ChatBlock[]
  liveProcessText?: string
  liveContent?: string
}) {
  return deriveTurnSections({
    turn: { blocks: input.blocks ?? [] } satisfies Turn,
    isProcessing: true,
    liveProcessText: input.liveProcessText ?? '',
    liveContent: input.liveContent ?? '',
    workspaceRoot: '/tmp'
  })
}

describe('deriveTurnSections', () => {
  it('renders the final assistant answer as content even when reasoning was persisted after it', () => {
    const result = sections([
      { kind: 'assistant', id: 'answer', text: '你好！' },
      { kind: 'reasoning', id: 'reasoning', text: 'The user greeted me.' }
    ])

    expect(result.assistantContentBlocks).toEqual([
      { kind: 'assistant', id: 'answer', text: '你好！' }
    ])
    expect(result.processBlocks.map((block) => block.kind)).toEqual(['reasoning'])
  })

  it('uses the last assistant text as final content without duplicating it in process work', () => {
    const result = sections([
      { kind: 'assistant', id: 'preface', text: '我先检查一下。' },
      {
        kind: 'tool',
        id: 'tool_1',
        summary: 'read',
        status: 'success',
        toolKind: 'tool_call'
      }
    ])

    expect(result.assistantContentBlocks).toEqual([
      { kind: 'assistant', id: 'preface', text: '我先检查一下。' }
    ])
    expect(result.processBlocks.map((block) => block.kind)).toEqual(['tool'])
  })

  it('keeps completed assistant text that was separated by tool output', () => {
    const result = sections([
      { kind: 'assistant', id: 'intro', text: 'I found the likely cause.' },
      {
        kind: 'tool',
        id: 'tool_read',
        summary: 'read: source',
        status: 'success',
        toolKind: 'tool_call',
        detail: 'read output'
      },
      {
        kind: 'assistant',
        id: 'analysis',
        text: [
          'Here is the detailed analysis:',
          '',
          '```txt',
          'command output line 1',
          'command output line 2',
          '```'
        ].join('\n')
      },
      {
        kind: 'tool',
        id: 'tool_issue',
        summary: 'web_fetch: issue',
        status: 'success',
        toolKind: 'tool_call',
        detail: 'https://github.com/XingYu-Zhong/WorkWise/issues/96'
      },
      { kind: 'assistant', id: 'next', text: 'The issue link above should still be visible.' }
    ])

    expect(result.assistantContentBlocks.map((block) => block.id)).toEqual([
      'intro',
      'analysis',
      'next'
    ])
    expect(result.assistantContentBlocks.map((block) => block.text).join('\n\n')).toContain(
      'command output line 2'
    )
    expect(result.processBlocks.map((block) => block.id)).toEqual(['tool_read', 'tool_issue'])
  })

  it('folds intermediate assistant narration before tool calls into processBlocks in concise mode while keeping the final answer visible', () => {
    const result = deriveTurnSections({
      turn: {
        blocks: [
          { kind: 'assistant', id: 'step_1', text: '正在检查工作区目录结构…' },
          { kind: 'tool', id: 'tool_1', summary: 'read', status: 'success', toolKind: 'tool_call' },
          { kind: 'assistant', id: 'step_2', text: '正在生成 20 页幻灯片…' },
          { kind: 'tool', id: 'tool_2', summary: 'ppt_master_export', status: 'success', toolKind: 'file_change' },
          { kind: 'assistant', id: 'final', text: '已为您生成 20 页 PPT：[宁波睿威介绍.pptx](宁波睿威介绍.pptx)' }
        ]
      },
      isProcessing: false,
      liveProcessText: '',
      liveContent: '',
      workspaceRoot: '/tmp',
      foldIntermediateNarration: true
    })

    expect(result.assistantContentBlocks.map((block) => block.id)).toEqual(['final'])
    expect(result.processBlocks.map((block) => block.id)).toEqual([
      'step_1',
      'tool_1',
      'step_2',
      'tool_2'
    ])
  })

  it('does not create assistant content from tool-only process work', () => {
    const result = sections([
      {
        kind: 'tool',
        id: 'tool_1',
        summary: 'read',
        status: 'success',
        toolKind: 'tool_call'
      }
    ])

    expect(result.assistantContentBlocks).toEqual([])
    expect(result.processBlocks.map((block) => block.kind)).toEqual(['tool'])
  })

  it('surfaces generated media blocks outside the collapsed process work', () => {
    const result = sections([
      {
        kind: 'tool',
        id: 'tool_img',
        summary: 'generate_image',
        status: 'success',
        toolKind: 'tool_call',
        meta: {
          attachments: [{ id: 'att_img', name: 'img.png', mimeType: 'image/png' }],
          generatedFiles: [{ relativePath: '.deepseekgui-images/img.png', mimeType: 'image/png' }]
        }
      },
      {
        kind: 'tool',
        id: 'tool_read',
        summary: 'read',
        status: 'success',
        toolKind: 'tool_call'
      }
    ])

    expect(result.generatedFileBlocks.map((block) => block.id)).toEqual(['tool_img'])
    expect(result.processBlocks.map((block) => block.id)).toEqual(['tool_img', 'tool_read'])
  })

  it('extracts file changes from JSON-wrapped tool output diffs', () => {
    const patch = [
      'diff --git a/demo.ts b/demo.ts',
      '--- a/demo.ts',
      '+++ b/demo.ts',
      '@@ -1,1 +1,1 @@',
      '-old',
      '+new'
    ].join('\n')
    const result = sections([
      {
        kind: 'tool',
        id: 'tool_1',
        summary: 'Edit',
        status: 'success',
        toolKind: 'file_change',
        filePath: '/tmp/demo.ts',
        detail: JSON.stringify({ path: '/tmp/demo.ts', diff: patch }, null, 2)
      }
    ])

    expect(result.turnFileChanges).toMatchObject([
      {
        id: 'tool_1',
        detail: patch,
        filePath: 'demo.ts'
      }
    ])
  })

  it('merges repeated file changes for the same displayed path', () => {
    const firstPatch = [
      'diff --git a/.workwise/sdd/draft/plan/requirement.md b/.workwise/sdd/draft/plan/requirement.md',
      '--- a/.workwise/sdd/draft/plan/requirement.md',
      '+++ b/.workwise/sdd/draft/plan/requirement.md',
      '@@ -1,1 +1,1 @@',
      '-old title',
      '+new title'
    ].join('\n')
    const secondPatch = [
      'diff --git a/.workwise/sdd/draft/plan/requirement.md b/.workwise/sdd/draft/plan/requirement.md',
      '--- a/.workwise/sdd/draft/plan/requirement.md',
      '+++ b/.workwise/sdd/draft/plan/requirement.md',
      '@@ -4,1 +4,2 @@',
      ' context',
      '+new detail'
    ].join('\n')
    const result = sections([
      {
        kind: 'tool',
        id: 'tool_first_edit',
        summary: 'Edit requirement',
        status: 'success',
        toolKind: 'file_change',
        filePath: '/tmp/.workwise/sdd/draft/plan/requirement.md',
        detail: firstPatch
      },
      {
        kind: 'tool',
        id: 'tool_second_edit',
        summary: 'Edit requirement again',
        status: 'success',
        toolKind: 'file_change',
        filePath: '/tmp/.workwise/sdd/draft/plan/requirement.md',
        detail: secondPatch
      }
    ])

    expect(result.turnFileChanges).toHaveLength(1)
    expect(result.turnFileChanges[0]).toMatchObject({
      id: 'tool_first_edit',
      filePath: '.workwise/sdd/draft/plan/requirement.md'
    })
    expect(result.turnFileChanges[0]?.detail).toContain('+new title')
    expect(result.turnFileChanges[0]?.detail).toContain('+new detail')
  })

  it('renders live assistant output as conversation content, not technical work', () => {
    const result = processingSections({
      liveProcessText: 'private reasoning',
      liveContent: '这里是正在生成的回答。'
    })

    expect(result.assistantContentBlocks).toEqual([
      { kind: 'assistant', id: 'live-assistant', text: '这里是正在生成的回答。' }
    ])
    expect(result.processBlocks).toEqual([
      { kind: 'reasoning', id: 'live-reasoning', text: 'private reasoning' }
    ])
  })

  it('keeps assistant content in chronological process order while a later tool is still running', () => {
    const result = processingSections({
      blocks: [
        { kind: 'assistant', id: 'answer', text: '先给你一部分结果。' },
        {
          kind: 'tool',
          id: 'tool_1',
          summary: 'read',
          status: 'running',
          toolKind: 'tool_call'
        }
      ]
    })

    expect(result.assistantContentBlocks).toEqual([
      { kind: 'assistant', id: 'answer', text: '先给你一部分结果。' }
    ])
    expect(result.processBlocks).toEqual([
      {
        kind: 'tool',
        id: 'tool_1',
        summary: 'read',
        status: 'running',
        toolKind: 'tool_call'
      }
    ])
  })

  it('keeps assistant output in the conversation while process steps continue', () => {
    const result = processingSections({
      blocks: [
        {
          kind: 'tool',
          id: 'tool_1',
          summary: 'read',
          status: 'success',
          toolKind: 'tool_call'
        },
        { kind: 'assistant', id: 'answer', text: '读完了，下一步继续查。' },
        {
          kind: 'tool',
          id: 'tool_2',
          summary: 'grep',
          status: 'running',
          toolKind: 'tool_call'
        }
      ]
    })

    expect(result.assistantContentBlocks).toEqual([
      { kind: 'assistant', id: 'answer', text: '读完了，下一步继续查。' }
    ])
    expect(result.processBlocks.map((block) => block.id)).toEqual(['tool_1', 'tool_2'])
  })

  it('flags budget-exhausted and dangling-colon interrupted turns for concise footer closure', () => {
    const budgetTurn = deriveTurnSections({
      turn: {
        blocks: [
          { kind: 'assistant', id: 'pre', text: '改走整文件重写方式给脚本加重试：' },
          { kind: 'tool', id: 't1', summary: 'write_file', status: 'error', toolKind: 'file_change', detail: 'execution_budget_exhausted' },
          { kind: 'system', id: 'sys1', text: '任务已达到执行时间上限。', severity: 'warning' }
        ]
      },
      isProcessing: false,
      liveProcessText: '',
      liveContent: '',
      workspaceRoot: '/tmp',
      foldIntermediateNarration: true
    })
    expect(budgetTurn.interruptionKind).toBe('budget')

    const colonInterruptedTurn = deriveTurnSections({
      turn: {
        blocks: [
          { kind: 'assistant', id: 'pre2', text: '直接在本地副本分段读取全文：' },
          { kind: 'tool', id: 't2', summary: 'read_file', status: 'success', toolKind: 'tool_call' }
        ]
      },
      isProcessing: false,
      liveProcessText: '',
      liveContent: '',
      workspaceRoot: '/tmp',
      foldIntermediateNarration: true
    })
    expect(colonInterruptedTurn.interruptionKind).toBe('interrupted')
  })
})
