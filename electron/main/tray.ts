import { Menu, Tray, nativeImage, type BrowserWindow } from 'electron'

export function createTray(
  window: BrowserWindow, showWindow: () => void, setPaused: (paused: boolean) => void,
  hideWindow: () => void = () => window.hide(), isPaused: () => boolean = () => false
): { tray: Tray; refresh: () => void } {
  const size = 16
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = (y * size + x) * 4
      const border = x < 2 || y < 2 || x >= size - 2 || y >= size - 2
      pixels[offset] = border ? 139 : 20
      pixels[offset + 1] = border ? 92 : 20
      pixels[offset + 2] = border ? 246 : 20
      pixels[offset + 3] = 255
    }
  }
  const icon = nativeImage.createFromBuffer(pixels, { width: size, height: size })
  const tray = new Tray(icon)
  tray.setToolTip('Whelf')
  const refresh = (): void => tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Whelf', click: showWindow },
    { label: 'Pause capture', type: 'checkbox', checked: isPaused(), click: (item) => { setPaused(item.checked); refresh() } },
    { type: 'separator' },
    { role: 'quit' }
  ]))
  refresh()
  tray.on('click', () => window.isVisible() ? hideWindow() : showWindow())
  return { tray, refresh }
}
