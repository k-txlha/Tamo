import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultPreferences } from '../../shared/settings'
import type { DockController } from './dock'

const mocks = vi.hoisted(() => ({ fullscreen: false }))
vi.mock('electron', () => ({
  screen: {
    getCursorScreenPoint: () => ({ x: 960, y: 0 }),
    getDisplayNearestPoint: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    getAllDisplays: () => [
      { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } },
      { id: 2, workArea: { x: 1920, y: 0, width: 1280, height: 1024 } }
    ]
  }
}))
vi.mock('../native/win32', () => ({
  isFullscreenOrUnavailable: () => mocks.fullscreen,
  isPrimaryMouseButtonDown: () => false
}))
import { watchEdge } from './edgeTrigger'

afterEach(() => {
  vi.useRealTimers()
  mocks.fullscreen = false
})

describe('edge settings', () => {
  it('uses the configured delay and respects the edge and fullscreen switches', () => {
    vi.useFakeTimers()
    const open = vi.fn()
    const dock: Pick<DockController, 'getStatus' | 'open' | 'setInteractive'> = {
      getStatus: () => ({ position: 'top', state: 'hidden', mode: 'mouse', dockExtent: 100 }), open, setInteractive: vi.fn()
    }
    const preferences = { ...defaultPreferences, edgeHover: false, hoverDelay: 300 }
    const stop = watchEdge(dock, () => preferences)
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
    preferences.edgeHover = true
    mocks.fullscreen = true
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
    preferences.hideFullscreen = false
    vi.advanceTimersByTime(349)
    expect(open).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(open).toHaveBeenCalledOnce()
    stop()
  })

  it('triggers only on the selected display and falls back when it is missing', () => {
    vi.useFakeTimers()
    const open = vi.fn()
    const dock: Pick<DockController, 'getStatus' | 'open' | 'setInteractive'> = {
      getStatus: () => ({ position: 'top', state: 'hidden', mode: 'mouse', dockExtent: 100 }), open, setInteractive: vi.fn()
    }
    const preferences = { ...defaultPreferences, displayId: 2, hoverDelay: 0 }
    const stop = watchEdge(dock, () => preferences)
    vi.advanceTimersByTime(500)
    expect(open).not.toHaveBeenCalled()
    preferences.displayId = 3
    vi.advanceTimersByTime(250)
    expect(open).toHaveBeenCalledOnce()
    stop()
  })
})
