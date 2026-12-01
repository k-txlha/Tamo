import { describe, expect, it } from 'vitest'
import { dockBounds, inEdgeZone } from './geometry'

describe('dock geometry', () => {
  const area = { x: -1920, y: 40, width: 1920, height: 1040 }
  it('places each dock on the selected monitor and clamps to small work areas', () => {
    expect(dockBounds('top', area)).toEqual({ x: -1470, y: 40, width: 1020, height: 248 })
    expect(dockBounds('left', area)).toEqual({ x: -1920, y: 230, width: 340, height: 660 })
    expect(dockBounds('right', area)).toEqual({ x: -340, y: 230, width: 340, height: 660 })
    expect(dockBounds('top', { x: 0, y: 0, width: 800, height: 600 }))
      .toEqual({ x: 0, y: 0, width: 800, height: 248 })
  })

  it('expands native bounds only while the preview is visible', () => {
    expect(dockBounds('top', area, true)).toEqual({ x: -1470, y: 40, width: 1020, height: 700 })
    expect(dockBounds('left', area, true)).toEqual({ x: -1920, y: 230, width: 1100, height: 660 })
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
    expect(dockBounds('right', area, true)).toEqual({ x: -1100, y: 230, width: 1100, height: 660 })
    expect(dockBounds('left', { x: 0, y: 0, width: 700, height: 600 }, true))
      .toEqual({ x: 0, y: 0, width: 700, height: 600 })
  })
})
