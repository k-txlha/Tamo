import { screen } from 'electron'
import { isFullscreenOrUnavailable, isPrimaryMouseButtonDown } from '../native/win32'
import type { DockController } from './dock'
import { inEdgeZone } from './geometry'
import { defaultPreferences, type Preferences } from '../../shared/settings'

export function watchEdge(
  dock: Pick<DockController, 'getStatus' | 'open' | 'setInteractive'>,
  getPreferences: () => Preferences = () => defaultPreferences
): () => void {
  let timer: NodeJS.Timeout | undefined
  let enteredAt: number | undefined
  let latched = false
  let reportedError = false
  let stopped = false
  let edgeDrag = false
  const poll = (): void => {
    if (stopped) return
    const cursor = screen.getCursorScreenPoint()
    const preferences = getPreferences()
    const display = (preferences.displayId === null ? undefined :
      screen.getAllDisplays().find((entry) => entry.id === preferences.displayId)) ?? screen.getDisplayNearestPoint(cursor)
    const status = dock.getStatus()
    const dragging = isPrimaryMouseButtonDown()
    const near = preferences.edgeHover && inEdgeZone(status.position, cursor, display.workArea, dragging ? 16 : 3)
    if (edgeDrag && !dragging) {
      edgeDrag = false
      dock.setInteractive(false)
    }
    if (!near) {
      enteredAt = undefined
      latched = false
    } else if ((status.state === 'hidden' || status.state === 'indicator') && !latched) {
      let blocked = true
      try {
        blocked = preferences.hideFullscreen && isFullscreenOrUnavailable()
        reportedError = false
      } catch {
        if (!reportedError) console.error('Edge trigger disabled: could not check Windows fullscreen state')
        reportedError = true
      }
      if (blocked) {
        enteredAt = undefined
      } else {
        enteredAt ??= Date.now()
        if (Date.now() - enteredAt >= (dragging ? 50 : preferences.hoverDelay)) {
          latched = true
          dock.open('mouse')
          if (dragging) {
            edgeDrag = true
            dock.setInteractive(true)
          }
        }
      }
    }
    timer = setTimeout(poll, near ? 50 : 250)
  }
  poll()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
