import { app, dialog, ipcMain, screen, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import type { SettingsInfo } from '../../shared/settings'
import { exportBackup, importBackup } from './backup'
import { PreferencesStore, validatePreferences } from './preferences'
import { countExpired } from './retention'

export function registerSettingsIpc(options: {
  db: Database.Database
  window: BrowserWindow
  root: string
  hold: () => () => void
  changeHotkey: (next: string) => { commit: () => void; rollback: () => void }
  schedulePolicy: () => void
  changed: () => void
  settingsChanged: () => void
}): void {
  const store = new PreferencesStore(options.db)
  const validateSender = (event: IpcMainInvokeEvent): void => {
    if (event.sender !== options.window.webContents || event.senderFrame !== options.window.webContents.mainFrame) {
      throw new Error('Invalid IPC sender')
    }
  }
  const info = (): SettingsInfo => ({
    preferences: store.get(),
    displays: screen.getAllDisplays().map((display) => ({ id: display.id, label: display.label || `Display ${display.id}` })),
    canStartWithWindows: app.isPackaged
  })
  ipcMain.handle('preferences:get', (event) => {
    validateSender(event)
    return info()
  })
  ipcMain.handle('preferences:set', async (event, value: unknown) => {
    validateSender(event)
    const next = validatePreferences(value)
    const previous = store.get()
    if (next.displayId !== null && next.displayId !== previous.displayId &&
      !screen.getAllDisplays().some((display) => display.id === next.displayId)) {
      throw new Error('Selected display is no longer available')
    }
    if (next.retentionDays !== null &&
      (previous.retentionDays === null || next.retentionDays < previous.retentionDays)) {
      const count = countExpired(options.db, next)
      const release = options.hold()
      try {
        const answer = await dialog.showMessageBox(options.window, {
          type: 'warning', title: 'Change retention?',
          message: `${count} unprotected item${count === 1 ? '' : 's'} will be removed.`,
          detail: 'Pinned items and items protected by the selected retention settings will be kept.',
          buttons: ['Cancel', 'Apply'], defaultId: 0, cancelId: 0
        })
        if (answer.response !== 1) return info()
      } finally {
        release()
      }
      if (JSON.stringify(store.get()) !== JSON.stringify(previous)) throw new Error('Settings changed; retry your change')
      if (countExpired(options.db, next) !== count) throw new Error('History changed; review the retention count again')
    }
    if (next.startWithWindows !== previous.startWithWindows && !app.isPackaged) {
      throw new Error('Start with Windows is available in the installed app')
    }
    const hotkey = next.hotkey !== previous.hotkey ? options.changeHotkey(next.hotkey) : null
    const loginChanged = next.startWithWindows !== previous.startWithWindows
    try {
      if (loginChanged) {
        app.setLoginItemSettings({ openAtLogin: next.startWithWindows })
        if (app.getLoginItemSettings().openAtLogin !== next.startWithWindows) {
          throw new Error('Windows did not apply the startup setting')
        }
      }
      store.set(next)
    } catch (error) {
      hotkey?.rollback()
      if (loginChanged) app.setLoginItemSettings({ openAtLogin: previous.startWithWindows })
      throw error
    }
    hotkey?.commit()
    options.settingsChanged()
    options.schedulePolicy()
    return info()
  })
  ipcMain.handle('preferences:open-data', async (event) => {
    validateSender(event)
    const error = await shell.openPath(options.root)
    if (error) throw new Error(`Could not open Whelf data folder: ${error}`)
  })
  ipcMain.handle('backup:export', async (event) => {
    validateSender(event)
    const release = options.hold()
    try {
      const warning = await dialog.showMessageBox(options.window, {
        type: 'warning', title: 'Export unencrypted backup?',
        message: 'The backup contains unencrypted clipboard history, settings and managed files.',
        detail: 'Anyone with access to the folder can read them. Linked originals are not copied.',
        buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0
      })
      if (warning.response !== 1) return null
      const selection = await dialog.showOpenDialog(options.window, { properties: ['openDirectory', 'createDirectory'] })
      if (selection.canceled || !selection.filePaths[0]) return null
      const destination = join(selection.filePaths[0], `Whelf Backup ${Date.now()}`)
      await exportBackup(options.db, options.root, destination)
      return destination
    } finally {
      release()
    }
  })
  ipcMain.handle('backup:import', async (event) => {
    validateSender(event)
    const release = options.hold()
    try {
      const warning = await dialog.showMessageBox(options.window, {
        type: 'warning', title: 'Import backup?',
        message: 'Import merges history and keeps existing items and settings on conflicts.',
        detail: 'Linked files may be unavailable here. Current retention and limits can remove imported unpinned items.',
        buttons: ['Cancel', 'Continue'], defaultId: 0, cancelId: 0
      })
      if (warning.response !== 1) return null
      const selection = await dialog.showOpenDialog(options.window, { properties: ['openDirectory'] })
      if (selection.canceled || !selection.filePaths[0]) return null
      const result = await importBackup(options.db, options.root, selection.filePaths[0])
      if (result.imported) {
        options.changed()
        options.schedulePolicy()
      }
      return result
    } finally {
      release()
    }
  })
}
