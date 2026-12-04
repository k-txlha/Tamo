import { describe, expect, it } from 'vitest'
import { dockBounds, inEdgeZone } from './geometry'

describe('dock geometry', () => {
  const area = { x: -1920, y: 40, width: 1920, height: 1040 }
  it('places each dock on the selected monitor and clamps to small work areas', () => {
    expect(dockBounds('top', area)).toEqual({ x: -1440, y: 40, width: 960, height: 270 })
    expect(dockBounds('left', area)).toEqual({ x: -1920, y: 196, width: 346, height: 728 })
    expect(dockBounds('right', area)).toEqual({ x: -346, y: 196, width: 346, height: 728 })
    expect(dockBounds('top', { x: 0, y: 0, width: 800, height: 600 }))
      .toEqual({ x: 120, y: 0, width: 560, height: 220 })
    expect(dockBounds('top', { x: 0, y: 0, width: 400, height: 180 }))
      .toEqual({ x: 0, y: 0, width: 400, height: 180 })
  })

  it('expands native bounds only while the preview is visible', () => {
    expect(dockBounds('top', area, true)).toEqual({ x: -1440, y: 40, width: 960, height: 690 })
    expect(dockBounds('left', area, true)).toEqual({ x: -1920, y: 196, width: 1066, height: 728 })
  })

  it('limits hover to the middle of the chosen edge', () => {
    expect(inEdgeZone('top', { x: -960, y: 42 }, area, 3)).toBe(true)
    expect(inEdgeZone('top', { x: -960, y: 43 }, area, 3)).toBe(false)
    expect(inEdgeZone('top', { x: -1200, y: 40 }, area, 3)).toBe(false)
    expect(inEdgeZone('left', { x: -1920, y: 560 }, area, 3)).toBe(true)
    expect(inEdgeZone('right', { x: -1, y: 560 }, area, 3)).toBe(true)
    expect(inEdgeZone('right', { x: -1, y: 100 }, area, 3)).toBe(false)
  })

  it('expands side docks for previews without leaving the work area', () => {
    expect(dockBounds('right', area, true)).toEqual({ x: -1066, y: 196, width: 1066, height: 728 })
    expect(dockBounds('left', { x: 0, y: 0, width: 700, height: 600 }, true))
      .toEqual({ x: 0, y: 90, width: 700, height: 420 })
  })

  it.each([
    [1366, 768, 683, 220, 260, 538],
    [1920, 1080, 960, 281, 346, 756],
    [2560, 1440, 1100, 340, 420, 1008],
    [3440, 1440, 1100, 340, 420, 1008]
  ])('sizes a %ix%i work area proportionally', (width, height, topWidth, topHeight, sideWidth, sideHeight) => {
    const workArea = { x: 0, y: 0, width, height }
    expect(dockBounds('top', workArea)).toMatchObject({ width: topWidth, height: topHeight })
    expect(dockBounds('left', workArea)).toMatchObject({ width: sideWidth, height: sideHeight })
    expect(dockBounds('right', workArea)).toMatchObject({ width: sideWidth, height: sideHeight, x: width - sideWidth })
  })

  it.each([1, 1.5, 2])('keeps bounds in a work area at %sx display scaling', (scale) => {
    const workArea = { x: -Math.round(1920 / scale), y: 0, width: Math.round(1920 / scale), height: Math.round(1080 / scale) }
    for (const position of ['top', 'left', 'right'] as const) {
      for (const preview of [false, true]) {
        const bounds = dockBounds(position, workArea, preview)
        expect(bounds.x).toBeGreaterThanOrEqual(workArea.x)
        expect(bounds.y).toBeGreaterThanOrEqual(workArea.y)
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(workArea.x + workArea.width)
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height)
      }
    }
  })
})
