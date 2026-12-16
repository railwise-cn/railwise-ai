import { describe, expect, it } from 'vitest'
import { computeDragHelperBounds } from './cua-drag-helper-service'

describe('computeDragHelperBounds', () => {
  it('docks compact floating helper cleanly at the right edge of the work area without covering center System Settings', () => {
    const bounds = computeDragHelperBounds({ x: 0, y: 25, width: 1440, height: 875 })
    expect(bounds.width).toBe(344)
    expect(bounds.height).toBe(304)
    // Right-docked: left edge > 1000px so center System Settings (~350..1050) stays unobstructed
    expect(bounds.x).toBe(1440 - 344 - 24)
    expect(bounds.y).toBe(25 + 84)
  })

  it('clamps cleanly on small displays', () => {
    const bounds = computeDragHelperBounds({ x: 100, y: 40, width: 400, height: 320 })
    expect(bounds.width).toBeLessThanOrEqual(400 - 32)
    expect(bounds.height).toBeLessThanOrEqual(320 - 48)
    expect(bounds.x).toBeGreaterThanOrEqual(100)
    expect(bounds.y).toBeGreaterThanOrEqual(40)
  })
})
