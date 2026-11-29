import { app, BrowserWindow, dialog, globalShortcut, ipcMain } from 'electron'
import { join } from 'node:path'
import initSql from '../../electron/db/migrations/001_init.sql?raw'
import removeCodeSql from '../../electron/db/migrations/002_remove_code_items.sql?raw'
import { defaultDatabasePath, openDb } from '../../electron/db/connection'
import { ClipboardCapture } from '../../electron/clipboard/capture'
import { watchClipboard } from '../../electron/clipboard/watcher'
import { registerIpc } from '../../electron/main/ipc'
import { GetForegroundWindow, hwndOf } from '../../electron/native/win32'
import { writeFlaggedTestText } from './privacy-test'

app.setPath('userData', join(app.getPath('appData'), 'Whelf-phase2-diagnostic'))

app.whenReady().then(() => {
  let db
  try {
    db = openDb(defaultDatabasePath(app.getPath('userData')), [initSql, removeCodeSql])
  } catch (error) {
    dialog.showErrorBox('Diagnostic database error', error instanceof Error ? error.message : 'Unknown error')
    app.quit()
    return
  }
  const win = new BrowserWindow({
    width: 720,
    height: 600,
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  let target = BigInt(GetForegroundWindow())
  const capture = new ClipboardCapture(db, win)
  registerIpc(db, win, capture, () => target)
  ipcMain.handle('diagnostic:flagged', (event, flag: unknown) => {
    if (event.sender !== win.webContents || (flag !== 'exclude' && flag !== 'history' && flag !== 'ignore')) {
      throw new Error('Invalid diagnostic request')
    }
    writeFlaggedTestText(win, flag)
  })
  const stop = watchClipboard(win, capture, (item) => {
    if (item) win.webContents.send('items:changed', item.id)
  })
  const focusTimer = setInterval(() => {
    const current = BigInt(GetForegroundWindow())
    if (current && current !== hwndOf(win)) target = current
  }, 100)
  if (!globalShortcut.register('Ctrl+Shift+F12', () => {
    const current = BigInt(GetForegroundWindow())
    if (current && current !== hwndOf(win)) target = current
    win.show()
    win.focus()
  })) {
    dialog.showErrorBox('Diagnostic shortcut unavailable', 'Ctrl+Shift+F12 could not be registered.')
  }
  win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  win.show()
  win.on('close', () => {
    clearInterval(focusTimer)
    stop()
    globalShortcut.unregisterAll()
    db.close()
  })
  win.on('closed', () => {
    app.quit()
  })
})
