import { describe, expect, it } from 'vitest'
import { appendProviderText, type ProviderTextStreamState } from './deepseek-compat-model-client.js'

function feedFrames(frames: readonly string[]): { finalText: string; deltas: string[] } {
  const state: ProviderTextStreamState = { cumulative: false, lastFrame: '' }
  let text = ''
  const deltas: string[] = []
  for (const frame of frames) {
    const res = appendProviderText(text, frame, state)
    text = res.next
    if (res.delta) deltas.push(res.delta)
  }
  return { finalText: text, deltas }
}

describe('appendProviderText streaming normalization', () => {
  it('handles cumulative snapshots starting with a single ASCII character without stuttering', () => {
    const { finalText, deltas } = feedFrames(['a', 'a ', 'a B', 'a BB', 'a BBB', 'a BBBCCC'])
    expect(finalText).toBe('a BBBCCC')
    expect(deltas.join('')).toBe('a BBBCCC')
  })

  it('handles cumulative snapshots starting with a single CJK character without duplication', () => {
    const { finalText, deltas } = feedFrames(['好', '好的', '好的，', '好的，我来帮你整理'])
    expect(finalText).toBe('好的，我来帮你整理')
    expect(deltas.join('')).toBe('好的，我来帮你整理')
  })

  it('preserves legitimate repeated single characters in standard delta streams', () => {
    expect(feedFrames(['#', '#', ' ', '标题']).finalText).toBe('## 标题')
    expect(feedFrames(['哈', '哈', '！']).finalText).toBe('哈哈！')
    expect(feedFrames(['-', '-', '-', '\n']).finalText).toBe('---\n')
  })

  it('suppresses exact duplicate cumulative snapshots once cumulative or multi-char', () => {
    const { finalText, deltas } = feedFrames(['当前进度', '当前进度', '当前进度正常'])
    expect(finalText).toBe('当前进度正常')
    expect(deltas).toEqual(['当前进度', '正常'])
  })

  it('handles normal delta chunks without dropping tokens', () => {
    const { finalText } = feedFrames(['正在', '整理', '第二章', '内容。'])
    expect(finalText).toBe('正在整理第二章内容。')
  })
})
