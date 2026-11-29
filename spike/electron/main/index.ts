import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen
} from 'electron'
import { join, basename } from 'node:path'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { foregroundHwnd, pasteInto, setNoActivate, hwndOf } from './win32'

let dock: BrowserWindow | null = null
let previousHwnd = 0n
let lastPasteAt = 0

function dockBounds() {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display.workArea
  const width = Math.min(1020, wa.width)
  const height = Math.min(700, wa.height)
  return {
    x: Math.round(wa.x + (wa.width - width) / 2),
    y: wa.y,
    width,
    height
  }
}

function createDock() {
  const win = new BrowserWindow({
    ...dockBounds(),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    roundedCorners: false,
    resizable: false,
    movable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.setAlwaysOnTop(true, 'screen-saver')
  win.setIgnoreMouseEvents(true, { forward: true })

  if (import.meta.env.DEV) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL!)
  } else {
    win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }

  return win
}

function openKeyboard() {
  if (!dock) return
  setNoActivate(dock, false)
  previousHwnd = foregroundHwnd()
  if (previousHwnd === hwndOf(dock)) previousHwnd = 0n
  dock.show()
  dock.focus()
}

function openMouse() {
  if (!dock) return
  previousHwnd = foregroundHwnd()
  if (previousHwnd === hwndOf(dock)) return
  setNoActivate(dock, true)
  dock.showInactive()
  dock.webContents.send('spike:mode', 'mouse')
}

function closeDock() {
  dock?.hide()
}

function requireSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  return event.sender === dock?.webContents
}

async function copyText(text: string) {
  const item = new ClipboardItem({ 'text/plain': text })
  await clipboard.write([item])
}

async function pasteText(text: string) {
  if (Date.now() - lastPasteAt < 300) return false
  lastPasteAt = Date.now()
  await copyText(text)
  closeDock()
  if (!previousHwnd) previousHwnd = foregroundHwnd()
  return pasteInto(previousHwnd)
}

app.requestSingleInstanceLock()
app.on('second-instance', openKeyboard)

app.whenReady().then(() => {
  dock = createDock()

  globalShortcut.register('Alt+Space', () => {
    if (!dock) return
    if (dock.isVisible()) closeDock()
    else openKeyboard()
  })
  globalShortcut.register('Alt+Shift+Space', openMouse)

  const edgeTrigger = setInterval(() => {
    if (!dock || dock.isVisible()) return
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const wa = display.workArea
    const point = screen.getCursorScreenPoint()
    const center = wa.x + wa.width / 2
    const inZone = point.y <= wa.y + 3 && Math.abs(point.x - center) <= 120
    if (inZone) openMouse()
  }, 50)

  app.on('before-quit', () => clearInterval(edgeTrigger))

  ipcMain.handle('spike:openKeyboard', (event) => {
    if (!requireSender(event)) throw new Error('Invalid IPC sender')
    openKeyboard()
  })

  ipcMain.handle('spike:close', (event) => {
    if (!requireSender(event)) throw new Error('Invalid IPC sender')
    closeDock()
  })

  ipcMain.handle('spike:interactive', (event, interactive: unknown) => {
    if (!requireSender(event) || typeof interactive !== 'boolean') {
      throw new Error('Invalid IPC arguments')
    }
    dock?.setIgnoreMouseEvents(!interactive, { forward: true })
  })

  ipcMain.handle('spike:copyText', async (event, text: unknown) => {
    if (!requireSender(event) || typeof text !== 'string' || text.length > 1_000_000) {
      throw new Error('Invalid IPC arguments')
    }
    await copyText(text)
  })

  ipcMain.handle('spike:pasteText', async (event, text: unknown) => {
    if (!requireSender(event) || typeof text !== 'string' || text.length > 1_000_000) {
      throw new Error('Invalid IPC arguments')
    }
    return pasteText(text)
  })

  ipcMain.handle('spike:dropFiles', async (event, paths: unknown) => {
    if (!requireSender(event) || !Array.isArray(paths) || !paths.every((p) => typeof p === 'string')) {
      throw new Error('Invalid IPC arguments')
    }
    return paths
  })

  ipcMain.on('spike:startDragText', (event, text: unknown) => {
    if (!requireSender(event) || typeof text !== 'string') throw new Error('Invalid IPC arguments')
    void clipboard.write([
      new ClipboardItem({ 'text/plain': text })
    ])
  })

  ipcMain.on('spike:startDragFiles', async (event, ids: unknown) => {
    if (!requireSender(event) || !Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) {
      throw new Error('Invalid IPC arguments')
    }

    const paths: string[] = []
    for (const id of ids) {
      if (existsSync(id)) {
        paths.push(id)
        continue
      }
      const dir = await mkdtemp(join(tmpdir(), 'whelf-spike-'))
      const path = join(dir, `Whelf ${basename(id) || 'item'}.txt`)
      await writeFile(path, id, 'utf8')
      paths.push(path)
    }

    if (!paths.length || !dock) return
    const icon = nativeImage.createEmpty().resize({ width: 64, height: 64 })
    dock.webContents.startDrag({ file: paths[0]!, files: paths, icon })
  })
})

app.on('will-quit', () => globalShortcut.unregisterAll())
