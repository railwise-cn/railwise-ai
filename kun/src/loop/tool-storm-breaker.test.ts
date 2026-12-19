import { describe, expect, it } from 'vitest'
import { ToolStormBreaker } from './tool-storm-breaker.js'

describe('ToolStormBreaker CUA interactive loops', () => {
  it('allows repeated CUA observe-act loops without false tool_storm_suppressed', () => {
    const breaker = new ToolStormBreaker({ windowSize: 8, threshold: 3 })
    for (let step = 1; step <= 10; step += 1) {
      expect(
        breaker.inspect({
          callId: `act_${step}`,
          toolName: 'cua_press_key',
          arguments: { pid: 69564, window_id: 4514, key: 'left' }
        }).suppress
      ).toBe(false)
      expect(
        breaker.inspect({
          callId: `obs_${step}`,
          toolName: 'cua_get_window_state',
          arguments: { pid: 69564, window_id: 4514, include_accessibility_tree: false, include_screenshot: true }
        }).suppress
      ).toBe(false)
    }
  })

  it('allows multi-stroke cua_draw_path interleaved with cua_get_desktop_state without false storm suppression', () => {
    const breaker = new ToolStormBreaker({ windowSize: 8, threshold: 3 })
    for (let stroke = 1; stroke <= 6; stroke += 1) {
      expect(
        breaker.inspect({
          callId: `desktop_${stroke}`,
          toolName: 'cua_get_desktop_state',
          arguments: {}
        }).suppress
      ).toBe(false)
      expect(
        breaker.inspect({
          callId: `draw_${stroke}`,
          toolName: 'cua_draw_path',
          arguments: {
            relative: true,
            points: [{ x: 200 + stroke * 20, y: 400 }, { x: 260 + stroke * 20, y: 450 }]
          }
        }).suppress
      ).toBe(false)
    }
  })

  it('still suppresses genuinely stuck back-to-back identical CUA calls', () => {
    const breaker = new ToolStormBreaker({ windowSize: 8, threshold: 3 })
    // 3 consecutive blind observations with no intervening CUA action -> suppressed
    expect(breaker.inspect({ callId: 'o1', toolName: 'cua_get_window_state', arguments: { pid: 1, window_id: 2 } }).suppress).toBe(false)
    expect(breaker.inspect({ callId: 'o2', toolName: 'cua_get_window_state', arguments: { pid: 1, window_id: 2 } }).suppress).toBe(false)
    expect(breaker.inspect({ callId: 'o3', toolName: 'cua_get_window_state', arguments: { pid: 1, window_id: 2 } }).suppress).toBe(true)

    breaker.reset()
    // 8 consecutive identical CUA actions with zero observation or variation -> suppressed on 8th
    for (let i = 1; i <= 7; i += 1) {
      expect(breaker.inspect({ callId: `k${i}`, toolName: 'cua_press_key', arguments: { key: 'down' } }).suppress).toBe(false)
    }
    expect(breaker.inspect({ callId: 'k8', toolName: 'cua_press_key', arguments: { key: 'down' } }).suppress).toBe(true)
  })
})
