import { describe, expect, it } from 'vitest'
import { CuaTreeDiffEngine } from './cua-tree-diff.js'

describe('CuaTreeDiffEngine', () => {
  it('returns full snapshot on first read and compact incremental diff on subsequent reads', () => {
    const engine = new CuaTreeDiffEngine()
    const snap1 = [
      'snapshot_id: s0001',
      '[1] window "Calculator"',
      '[2] statictext "0"',
      '[3] button "7"',
      '[4] button "8"',
      '[5] button "9"',
      '[6] button "multiply"',
      '[7] button "equals"',
      '[8] button "clear"'
    ].join('\n')

    const first = engine.process({ windowKey: '100:1:', text: snap1, snapshotId: 's0001', showDiff: true })
    expect(first.mode).toBe('full')

    const snap2 = [
      'snapshot_id: s0002',
      '[1] window "Calculator"',
      '[2] statictext "42"',
      '[3] button "7"',
      '[4] button "8"',
      '[5] button "9"',
      '[6] button "multiply"',
      '[7] button "equals"',
      '[9] button "copy"'
    ].join('\n')

    const second = engine.process({ windowKey: '100:1:', text: snap2, snapshotId: 's0002', showDiff: true })
    expect(second.mode).toBe('computed_diff')
    expect(second.changedCount).toBe(1)
    expect(second.addedCount).toBe(1)
    expect(second.removedCount).toBe(1)
    expect(second.text).toContain('~ [2] statictext "42"')
    expect(second.text).toContain('+ [9] button "copy"')
    expect(second.text).toContain('- removed rows: 8')

    // Identical third read produces compact unchanged summary
    const third = engine.process({ windowKey: '100:1:', text: snap2, snapshotId: 's0003', showDiff: true })
    expect(third.mode).toBe('unchanged')
    expect(third.text).toContain('No accessibility tree changes')
  })

  it('preserves native cua-driver since:latest diffs verbatim', () => {
    const engine = new CuaTreeDiffEngine()
    const native = 'snapshot_id: s0009\nno change since s0008; focused element is [2]'
    const res = engine.process({ windowKey: '100:1:', text: native, showDiff: true })
    expect(res.mode).toBe('unchanged')
    expect(res.text).toBe(native)
  })
})
