import { describe, expect, it } from 'vitest'
import { deliveryFlow, deliveryPrompt, TASK_DELIVERY_TEMPLATES, taskDeliveryTemplate } from './templates.js'

describe('Task delivery templates', () => {
  it('registers engineering-scheme alongside existing delivery templates', () => {
    const ids = TASK_DELIVERY_TEMPLATES.map((t) => t.id)
    expect(ids).toEqual(expect.arrayContaining([
      'monitoring-report',
      'tender-document',
      'research-document',
      'engineering-scheme'
    ]))
    const scheme = taskDeliveryTemplate('engineering-scheme')
    expect(scheme.name).toBe('技术设计书 / 监测实施方案')
    expect(scheme.stages.length).toBeGreaterThanOrEqual(5)
    expect(scheme.instruction).toContain('GB 50026-2020')
    expect(scheme.instruction).toContain('保留空白')
  })

  it('generates scheme-aware delivery prompt and flow definition', () => {
    const prompt = deliveryPrompt('engineering-scheme', {
      workspaceRoot: '/tmp/workspace',
      goal: '编制地铁保护区盾构穿越监测实施方案',
      outputFormats: ['md', 'docx', 'pdf']
    })
    expect(prompt).toContain('技术设计书 / 监测实施方案')
    expect(prompt).toContain('YAML frontmatter')
    expect(prompt).toContain('DOCX / PDF')

    const flow = deliveryFlow('engineering-scheme', {
      workspaceRoot: '/tmp/workspace',
      goal: '编制地铁保护区盾构穿越监测实施方案'
    }, 'scheme-identity-1')
    expect(flow.variables).toMatchObject({ templateId: 'engineering-scheme', delivery: true })
    expect(flow.nodes.some((n) => n.type === 'railwise.task_delivery')).toBe(true)
  })
})
