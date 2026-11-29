import { app, BrowserWindow, dialog, powerMonitor, Tray } from 'electron'
import { join } from 'node:path'
import initSql from '../db/migrations/001_init.sql?raw'
import { defaultDatabasePath, openDb } from '../db/connection'
import { registerIpc } from './ipc'
import { createTray } from './tray'
import { ClipboardCapture } from '../clipboard/capture'
import { watchClipboard } from '../clipboard/watcher'
import { GetForegroundWindow, hwndOf } from '../native/win32'

let window: BrowserWindow | null = null
let tray: Tray | null = null
let stopClipboardWatcher: (() => void) | null = null
let pasteTarget = 0n
let isQuitting = false

function showWindow(): void {
  if (!window) return
  const foreground = BigInt(GetForegroundWindow())
  if (foreground && foreground !== hwndOf(window)) pasteTarget = foreground
  window.show()
  window.focus()
}

if (import.meta.env.DEV) {
  app.setPath('userData', join(app.getPath('appData'), 'Whelf-dev'))
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!window) return
    if (window.isMinimized()) window.restore()
    showWindow()
  })

  app.whenReady().then(() => {
    let db
    try {
      db = openDb(defaultDatabasePath(app.getPath('userData')), [initSql])
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown database error'
      dialog.showErrorBox('Whelf could not open its database', message)
      app.quit()
      return
    }
    window = new BrowserWindow({
      width: 960,
      height: 248,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      skipTaskbar: true,
      show: false,
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    window.on('close', (event) => {
      if (isQuitting) return
      event.preventDefault()
      window?.hide()
    })

    const capture = new ClipboardCapture(db, window)
    registerIpc(db, window, capture, () => pasteTarget)
    stopClipboardWatcher = watchClipboard(window, capture, (item) => {
      if (item) window?.webContents.send('items:changed')
    })
    tray = createTray(window, showWindow, (paused) => capture.setPaused('user', paused))
    powerMonitor.on('lock-screen', () => capture.setPaused('lock', true))
    powerMonitor.on('unlock-screen', () => capture.setPaused('lock', false))
    powerMonitor.on('suspend', () => capture.setPaused('suspend', true))
    powerMonitor.on('resume', () => capture.setPaused('suspend', false))

    if (import.meta.env.DEV) {
      window.loadURL(process.env.ELECTRON_RENDERER_URL!)
    } else {
      window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
    }
  })

  app.on('before-quit', () => {
    isQuitting = true
    stopClipboardWatcher?.()
    tray?.destroy()
  })
}
