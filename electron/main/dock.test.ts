import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    BrowserWindow: class extends EventEmitter {
      webContents = { send: vi.fn() }
      setIgnoreMouseEvents = vi.fn()
      setBounds = vi.fn()
      show = vi.fn()
      showInactive = vi.fn()
      focus = vi.fn()
      isDestroyed = () => false
      hide = vi.fn(() => this.emit('hide'))
    },
    dialog: { showErrorBox: vi.fn() },
    screen: {
      getCursorScreenPoint: () => ({ x: 100, y: 100 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getAllDisplays: () => [{ id: 2, workArea: { x: 1920, y: 0, width: 1280, height: 1024 } }]
    },
    ipcMain: { handle: vi.fn() }
  }
})
vi.mock('../native/win32', () => ({
  GetForegroundWindow: () => 10n,
  hwndOf: () => 20n,
  setNoActivate: vi.fn()
}))
import { DockController } from './dock'
import { BrowserWindow } from 'electron'

describe('dock state', () => {
  afterEach(() => vi.useRealTimers())

  it('uses the selected display and falls back when it is unavailable', () => {
    const window = new BrowserWindow()
    let displayId = 2
    const dock = new DockController(window, 'top', vi.fn(), vi.fn(), () => displayId)
    dock.reposition()
    expect(window.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ x: 2240 }))
    displayId = 3
    dock.reposition()
    expect(window.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ x: 480 }))
  })

  it('publishes the dock fraction when a preview changes native bounds', () => {
    const window = new BrowserWindow()
    const dock = new DockController(window, 'top', vi.fn(), vi.fn())
    dock.setPreview(true)
    expect(dock.getStatus().dockExtent).toBeCloseTo(100 * 281 / (281 + 420))
    expect(window.webContents.send).toHaveBeenLastCalledWith('dock:state', dock.getStatus())
    dock.setPreview(false)
    expect(dock.getStatus().dockExtent).toBe(100)
  })

  it('reopens while closing and ignores stale animation completions', () => {
    vi.useFakeTimers()
    const window = new BrowserWindow()
    const saveTarget = vi.fn()
    const dock = new DockController(window, 'top', vi.fn(), saveTarget)
    dock.open('keyboard')
    expect(dock.getStatus().state).toBe('opening')
    expect(saveTarget).toHaveBeenCalledWith(10n)
    dock.finishAnimation('opening')
    dock.close()
    dock.open('mouse')
    dock.finishAnimation('closing')
    expect(dock.getStatus()).toEqual({ position: 'top', mode: 'mouse', state: 'opening', dockExtent: 100 })
    vi.advanceTimersByTime(500)
    expect(dock.getStatus().state).toBe('open')
    expect(window.hide).not.toHaveBeenCalled()
  })

  it('closes mouse mode after leaving but not keyboard mode', () => {
    vi.useFakeTimers()
    const window = new BrowserWindow()
    const dock = new DockController(window, 'left', vi.fn(), vi.fn())
    dock.open('mouse')
    dock.finishAnimation('opening')
    dock.setInteractive(false)
    vi.advanceTimersByTime(399)
    expect(dock.getStatus().state).toBe('open')
    vi.advanceTimersByTime(1)
    expect(dock.getStatus().state).toBe('closing')
    vi.advanceTimersByTime(400)
    expect(dock.getStatus().state).toBe('hidden')
    dock.open('keyboard')
    dock.finishAnimation('opening')
    dock.setInteractive(false)
    vi.advanceTimersByTime(800)
    expect(dock.getStatus().state).toBe('open')
  })

  it('shows the indicator without activation and lets a hotkey reopen it', () => {
    vi.useFakeTimers()
    const window = new BrowserWindow()
    const dock = new DockController(window, 'right', vi.fn(), vi.fn())
    dock.showIndicator()
    expect(dock.getStatus().state).toBe('indicator')
    expect(window.showInactive).toHaveBeenCalledOnce()
    dock.toggle()
    vi.advanceTimersByTime(700)
    expect(dock.getStatus().state).toBe('open')
    expect(window.hide).not.toHaveBeenCalled()
  })

  it('keeps the dock open while a drag or upload dialog is active', () => {
    vi.useFakeTimers()
    const window = new BrowserWindow()
    const dock = new DockController(window, 'top', vi.fn(), vi.fn())
    dock.open('keyboard')
    dock.finishAnimation('opening')
    const release = dock.hold()
    dock.close()
    expect(dock.getStatus().state).toBe('open')
    release()
    dock.close()
    expect(dock.getStatus().state).toBe('closing')
  })
})
