import type { DockPosition } from '../../shared/types'

export function dockBounds(position: DockPosition, workArea: Electron.Rectangle, preview = false): Electron.Rectangle {
  const top = position === 'top'
  const dockWidth = Math.min(workArea.width, Math.max(top ? 560 : 260, Math.min(top ? 1100 : 420,
    Math.round(workArea.width * (top ? 0.5 : 0.18)))))
  const dockHeight = top
    ? Math.min(workArea.height, Math.max(220, Math.min(340, Math.round(workArea.height * 0.26))))
    : Math.min(workArea.height, Math.round(workArea.height * 0.7))
  const width = preview && !top ? Math.min(workArea.width, dockWidth + 720) : dockWidth
  const height = preview && top ? Math.min(workArea.height, dockHeight + 420) : dockHeight
  return {
    width,
    height,
    x: top ? Math.round(workArea.x + (workArea.width - width) / 2)
      : position === 'left' ? workArea.x : workArea.x + workArea.width - width,
    y: top ? workArea.y : Math.round(workArea.y + (workArea.height - height) / 2)
  }
}

export function inEdgeZone(
  position: DockPosition, cursor: Electron.Point, area: Electron.Rectangle, thickness: number
): boolean {
  if (position === 'top') {
    return cursor.y >= area.y && cursor.y < area.y + thickness &&
      Math.abs(cursor.x - (area.x + area.width / 2)) <= 120
  }
  const edge = position === 'left' ? area.x : area.x + area.width - 1
  return Math.abs(cursor.x - edge) < thickness &&
    Math.abs(cursor.y - (area.y + area.height / 2)) <= 120
}
