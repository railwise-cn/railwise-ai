import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { extractAssistantMath } from './assistant-math'
import { StreamdownAssistant } from '../components/chat/StreamdownAssistant'

// Strip KaTeX's hidden MathML `<annotation encoding="application/x-tex">` before checking visible HTML.
function visibleHtml(html: string): string {
  return html.replace(/<span class="katex-mathml">[\s\S]*?<\/span>/g, '')
}

describe('extractAssistantMath + StreamdownAssistant KaTeX rendering', () => {
  it('renders \\[...\\], \\(...\\), $$...$$, $...$, and defensive bare-bracket LaTeX as KaTeX without leaking raw TeX', () => {
    const sample = [
      '2. 面积因子',
      '',
      '\\[ \\text{面积因子}=\\frac{\\text{实际面积}-\\text{标准面积}}{\\text{标准面积}}\\times 0.8+1 \\]',
      '',
      '| 业务 | 公式 |',
      '| --- | --- |',
      '| GIS 系统开发 | \\(AE=(S\\times PDR)\\times SWF\\times RDF\\); \\(P=AE/176\\times F+DNC\\) |',
      '',
      '- 以 3 m 档为例，参考基数为 \\(5\\times9{,}000\\times1.00=45{,}000\\) 元；40 m 档为 (10{,}000\\times6=60{,}000) 元。',
      '- 行内美元公式：$C_{\\text{人工费}} = \\dfrac{C_{\\text{年}}}{D_{\\text{工作日}}} \\times \\dfrac{1}{L}$',
      '',
      '$$\\text{总成本} = \\text{成本基数} \\times \\text{工作量}$$'
    ].join('\n')

    const extracted = extractAssistantMath(sample)
    expect(extracted.registry.size).toBe(7)

    const html = renderToStaticMarkup(
      createElement(StreamdownAssistant, { text: sample, streaming: false })
    )
    const visible = visibleHtml(html)
    expect(html.match(/class="katex"/g)).toHaveLength(7)
    expect(visible).not.toContain('\\frac')
    expect(visible).not.toContain('\\times')
    expect(visible).not.toContain('\\text{')
    expect(html).not.toContain('write-math-error')
    expect(html).not.toContain('katex-error')
  })

  it('preserves currency amounts, fenced code blocks, inline code, and unclosed mid-stream delimiters untouched', () => {
    const sample = [
      '预算从 $100 调整到 $200，或者区间 $50-$80 不应触发公式。',
      '',
      '行内代码 `\\(a \\times b\\)` 与 `$$x+y$$` 保持原样。',
      '',
      '```tex',
      '\\[ \\frac{1}{2} \\]',
      '```',
      '',
      '流式未闭合公式：\\[ \\frac{\\text{实际面积}}{\\text{标准面积}'
    ].join('\n')

    const extracted = extractAssistantMath(sample)
    expect(extracted.registry.size).toBe(0)
    expect(extracted.text).toBe(sample)

    const html = renderToStaticMarkup(
      createElement(StreamdownAssistant, { text: sample, streaming: true })
    )
    expect(html).not.toContain('class="katex"')
    expect(html).toContain('$100')
    expect(html).toContain('$200')
    expect(html).toContain('\\frac{1}{2}')
  })

  it('renders fenced math/latex code blocks and bare CJK/Unicode inside AI formulas without error boxes', () => {
    const sample = [
      '```math',
      '总成本 = 成本基数 \\times 工作量',
      '```',
      '',
      '允许闭合差：\\( ±8\\sqrt{L} \\)'
    ].join('\n')

    const html = renderToStaticMarkup(
      createElement(StreamdownAssistant, { text: sample, streaming: false })
    )
    expect(html.match(/class="katex"/g)).toHaveLength(2)
    expect(html).not.toContain('write-math-error')
  })

  it('renders bare-bracket standalone display math and nested-paren inline math (exact real-world model output)', () => {
    const sample = [
      '[ \\text{面积因子}=\\frac{\\text{实际面积}-\\text{标准面积}}{\\text{标准面积}}\\times 0.8+1 ]',
      '',
      '| 业务 | 公式 |',
      '| --- | --- |',
      '| GIS 系统开发 | (AE=(S\\times PDR)\\times SWF\\times RDF); (P=AE/176\\times F+DNC) |',
      '',
      '- 参考基数为 (5\\times9{,}000\\times1.00=45{,}000) 元；最低参考基数 (10{,}000\\times6=60{,}000) 元。'
    ].join('\n')

    const extracted = extractAssistantMath(sample)
    expect(extracted.registry.size).toBe(5)

    const html = renderToStaticMarkup(
      createElement(StreamdownAssistant, { text: sample, streaming: false })
    )
    const visible = visibleHtml(html)
    expect(html.match(/class="katex"/g)).toHaveLength(5)
    expect(visible).not.toContain('\\times')
    expect(visible).not.toContain('\\frac')
    expect(visible).not.toContain('\\text{')
    expect(html).not.toContain('write-math-error')
  })

  it('renders multiline bare-bracket math, rejects Chinese-prose dollar ranges, and renders <br> inside Markdown tables', () => {
    const sample = [
      '[',
      '  \\text{总成本} = \\frac{\\text{直接费}}{1 - P_{\\text{管理}}}',
      ']',
      '',
      '优惠$10、满$20减，预算从$50涨到$八十。',
      '',
      '| 阶段 | 控制要求 |',
      '| --- | --- |',
      '| 穿越期 | 沉降：15mm<br>收敛：10mm<br/>水平位移：8mm |',
      '',
      '不安全标签保持转义：<script>alert(1)</script>'
    ].join('\n')

    const extracted = extractAssistantMath(sample)
    expect(extracted.registry.size).toBe(1)

    const html = renderToStaticMarkup(
      createElement(StreamdownAssistant, { text: sample, streaming: false })
    )
    const visible = visibleHtml(html)
    expect(html.match(/class="katex"/g)).toHaveLength(1)
    expect(visible).not.toContain('\\frac')
    expect(visible).toContain('$10')
    expect(visible).toContain('$50')
    expect(visible).not.toContain('&lt;br&gt;')
    expect(visible).toMatch(/<br\s*\/?>/)
    expect(visible).not.toContain('<script>')
  })
})
