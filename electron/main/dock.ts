import { BrowserWindow, dialog, ipcMain, screen, type IpcMainInvokeEvent } from 'electron'
import type { DockMode, DockPosition, DockState, DockStatus } from '../../shared/types'
import { GetForegroundWindow, hwndOf, setNoActivate } from '../native/win32'
import { dockBounds } from './geometry'

export class DockController {
  private status: DockStatus
  private animationTimer: NodeJS.Timeout | undefined
  private leaveTimer: NodeJS.Timeout | undefined
  private holds = 0
  private preview = false

  constructor(
    private readonly window: BrowserWindow,
    position: DockPosition,
    private readonly savePosition: (position: DockPosition) => void,
    private readonly saveTarget: (target: bigint) => void,
    private readonly getDisplayId: () => number | null = () => null,
    private readonly keepOpen: () => boolean = () => false
  ) {
    this.status = { position, mode: 'keyboard', state: 'hidden', dockExtent: 100 }
    window.setIgnoreMouseEvents(true, { forward: true })
    window.on('hide', () => {
      this.clearTimers()
      this.setState('hidden')
    })
  }

  getStatus(): DockStatus {
    return { ...this.status }
  }

  private clearTimers(): void {
    clearTimeout(this.animationTimer)
    clearTimeout(this.leaveTimer)
  }

  private publish(): void {
    if (!this.window.isDestroyed()) this.window.webContents.send('dock:state', this.getStatus())
  }

  private setState(state: DockState): void {
    this.status.state = state
    this.publish()
  }

  private setActivation(enabled: boolean): boolean {
    try {
      setNoActivate(this.window, enabled)
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not change window activation'
      console.error(message)
      dialog.showErrorBox('Whelf window error', message)
      return false
    }
  }

  reposition(): void {
    const fixedId = this.getDisplayId()
    const display = (fixedId === null ? undefined : screen.getAllDisplays().find((entry) => entry.id === fixedId)) ??
      screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const bounds = dockBounds(this.status.position, display.workArea, this.preview)
    const dock = dockBounds(this.status.position, display.workArea)
    this.status.dockExtent = 100 * (this.status.position === 'top' ? dock.height / bounds.height : dock.width / bounds.width)
    this.window.setBounds(bounds)
    this.publish()
  }

  setPreview(visible: boolean): void {
    this.preview = visible
    this.reposition()
  }

  open(mode: DockMode): void {
    if (!this.setActivation(mode === 'mouse')) return
    this.clearTimers()
    const foreground = BigInt(GetForegroundWindow())
    if (foreground && foreground !== hwndOf(this.window)) this.saveTarget(foreground)
    this.status.mode = mode
    this.reposition()
    this.window.setIgnoreMouseEvents(true, { forward: true })
    this.setState('opening')
    if (mode === 'mouse') this.window.showInactive()
    else {
      this.window.show()
      this.window.focus()
    }
    this.animationTimer = setTimeout(() => this.finishAnimation('opening'), 500)
  }

  toggle(): void {
    if (this.status.state === 'hidden' || this.status.state === 'closing' || this.status.state === 'indicator') this.open('keyboard')
    else this.close()
  }

  showIndicator(): void {
    if (this.status.state !== 'hidden') return
    this.reposition()
    if (!this.setActivation(true)) return
    this.window.setIgnoreMouseEvents(true, { forward: true })
    this.setState('indicator')
    this.window.showInactive()
    this.animationTimer = setTimeout(() => {
      if (this.status.state === 'indicator') this.window.hide()
    }, 700)
  }

  close(): void {
    if (this.holds > 0 || this.status.state === 'hidden' || this.status.state === 'closing') return
    this.clearTimers()
    this.setState('closing')
    this.animationTimer = setTimeout(() => this.finishAnimation('closing'), 400)
  }

  hold(): () => void {
    this.holds += 1
    clearTimeout(this.leaveTimer)
    let released = false
    return () => {
      if (released) return
      released = true
      this.holds -= 1
    }
  }

  finishAnimation(state: 'opening' | 'closing'): void {
    if (this.status.state !== state) return
    clearTimeout(this.animationTimer)
    if (state === 'opening') this.setState('open')
    else this.window.hide()
  }

  setInteractive(interactive: boolean): void {
    clearTimeout(this.leaveTimer)
    this.window.setIgnoreMouseEvents(!interactive, { forward: true })
    if (!interactive && !this.keepOpen() && this.status.mode === 'mouse' && this.status.state !== 'hidden') {
      this.leaveTimer = setTimeout(() => this.close(), 400)
    }
  }

  focus(): void {
    if (!this.setActivation(false)) throw new Error('Could not focus the dock')
    this.status.mode = 'keyboard'
    clearTimeout(this.leaveTimer)
    this.window.focus()
    this.publish()
  }

  setPosition(position: DockPosition): void {
    this.savePosition(position)
    this.status.position = position
    this.reposition()
    this.publish()
  }
}

export function registerDockIpc(window: BrowserWindow, dock: DockController): void {
  const validate = (event: IpcMainInvokeEvent): void => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Invalid IPC sender')
    }
  }
  ipcMain.handle('dock:status', (event) => {
    validate(event)
    return dock.getStatus()
  })
  ipcMain.handle('dock:position', (event, position: unknown) => {
    validate(event)
    if (position !== 'top' && position !== 'left' && position !== 'right') throw new Error('Invalid dock position')
    dock.setPosition(position)
  })
  ipcMain.handle('dock:interactive', (event, interactive: unknown) => {
    validate(event)
    if (typeof interactive !== 'boolean') throw new Error('Invalid interactivity state')
    dock.setInteractive(interactive)
  })
  ipcMain.handle('dock:focus', (event) => {
    validate(event)
    dock.focus()
  })
  ipcMain.handle('dock:animation-finished', (event, state: unknown) => {
    validate(event)
    if (state !== 'opening' && state !== 'closing') throw new Error('Invalid animation state')
    dock.finishAnimation(state)
  })
}
