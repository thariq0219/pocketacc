import { describe, expect, it } from 'vitest'
import { iconPlacement } from './appIcon'

describe('home-screen icon layout', () => {
  it('centres the logo inside the maskable safe zone, keeping its shape', () => {
    expect(iconPlacement(1000, 250)).toEqual({ x: 113, y: 220, w: 287, h: 72 })
    expect(iconPlacement(300, 300)).toEqual({ x: 113, y: 113, w: 287, h: 287 })
    // Even a square logo's corners stay inside the circle Android cuts (radius 40 % of the side).
    const { x, y } = iconPlacement(300, 300)
    expect(Math.hypot(256 - x, 256 - y)).toBeLessThan(512 * 0.4)
  })
})
