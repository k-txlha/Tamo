import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { defaultPreferences } from '../../shared/settings'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  message: vi.fn(),
  login: vi.fn(),
  loginState: vi.fn()
}))
vi.mock('electron', () => ({
  app: { isPackaged: true, setLoginItemSettings: mocks.login, getLoginItemSettings: mocks.loginState },
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  dialog: { showMessageBox: mocks.message, showOpenDialog: vi.fn() },
  screen: { getAllDisplays: () => [{ id: 1, label: 'Display' }] },
  shell: { openPath: vi.fn() }
}))
import { registerSettingsIpc } from './settings-ipc'

describe('settings IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
  })

  it('confirms the precise retention count before applying and preserves pinned items', async () => {
    const db = new Database(':memory:')
    try {
      db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE items (id INTEGER PRIMARY KEY, deleted_at INTEGER, is_pinned INTEGER,
          last_used_at INTEGER, comment TEXT, source TEXT);
        CREATE TABLE item_assets (id INTEGER PRIMARY KEY, item_id INTEGER, is_pinned INTEGER NOT NULL DEFAULT 0);
        INSERT INTO items VALUES (1, NULL, 0, 0, NULL, 'clipboard'), (2, NULL, 1, 0, NULL, 'clipboard');`)
      const window = { webContents: { mainFrame: {} } } as BrowserWindow
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const schedulePolicy = vi.fn()
      registerSettingsIpc({
        db, window, root: 'synthetic', hold: () => () => {},
        changeHotkey: () => ({ commit: vi.fn(), rollback: vi.fn() }),
        schedulePolicy, changed: vi.fn(), settingsChanged: vi.fn()
      })
      const save = mocks.handlers.get('preferences:set')!
      mocks.message.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 })
      const next = { ...defaultPreferences, retentionDays: 1 }
      await save(event, next)
      expect(db.prepare('SELECT * FROM settings').all()).toEqual([])
      expect(mocks.message.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ message: '1 unprotected item will be removed.' }))
      await save(event, next)
      expect(schedulePolicy).toHaveBeenCalledOnce()
      expect(db.prepare("SELECT value FROM settings WHERE key = 'preferences'").get()).toBeDefined()
      await expect(save({ sender: {}, senderFrame: {} }, next)).rejects.toThrow('Invalid IPC sender')
    } finally {
      db.close()
    }
  })

  it('does not save settings when hotkey registration fails', async () => {
    const db = new Database(':memory:')
    try {
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
      const window = { webContents: { mainFrame: {} } } as BrowserWindow
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      registerSettingsIpc({
        db, window, root: 'synthetic', hold: () => () => {},
        changeHotkey: () => { throw new Error('Shortcut unavailable') },
        schedulePolicy: vi.fn(), changed: vi.fn(), settingsChanged: vi.fn()
      })
      await expect(mocks.handlers.get('preferences:set')!(event, { ...defaultPreferences, hotkey: 'Alt+V' }))
        .rejects.toThrow('Shortcut unavailable')
      expect(db.prepare('SELECT * FROM settings').all()).toEqual([])
    } finally {
      db.close()
    }
  })

  it('rolls back a prepared shortcut if Windows startup cannot be applied', async () => {
    const db = new Database(':memory:')
    try {
      db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
      const window = { webContents: { mainFrame: {} } } as BrowserWindow
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const commit = vi.fn()
      const rollback = vi.fn()
      mocks.loginState.mockReturnValue({ openAtLogin: false })
      registerSettingsIpc({
        db, window, root: 'synthetic', hold: () => () => {},
        changeHotkey: () => ({ commit, rollback }),
        schedulePolicy: vi.fn(), changed: vi.fn(), settingsChanged: vi.fn()
      })
      await expect(mocks.handlers.get('preferences:set')!(event, {
        ...defaultPreferences, hotkey: 'Alt+V', startWithWindows: true
      })).rejects.toThrow('Windows did not apply')
      expect(rollback).toHaveBeenCalledOnce()
      expect(commit).not.toHaveBeenCalled()
      expect(mocks.login).toHaveBeenLastCalledWith({ openAtLogin: false })
      expect(db.prepare('SELECT * FROM settings').all()).toEqual([])
    } finally {
      db.close()
    }
  })

  it('requires a new confirmation if the retention count changes during the dialog', async () => {
    const db = new Database(':memory:')
    try {
      db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE items (id INTEGER PRIMARY KEY, deleted_at INTEGER, is_pinned INTEGER,
          last_used_at INTEGER, comment TEXT, source TEXT);
        CREATE TABLE item_assets (id INTEGER PRIMARY KEY, item_id INTEGER, is_pinned INTEGER NOT NULL DEFAULT 0);`)
      const window = { webContents: { mainFrame: {} } } as BrowserWindow
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      mocks.message.mockImplementationOnce(async () => {
        db.prepare("INSERT INTO items VALUES (1, NULL, 0, 0, NULL, 'clipboard')").run()
        return { response: 1 }
      })
      registerSettingsIpc({
        db, window, root: 'synthetic', hold: () => () => {},
        changeHotkey: () => ({ commit: vi.fn(), rollback: vi.fn() }),
        schedulePolicy: vi.fn(), changed: vi.fn(), settingsChanged: vi.fn()
      })
      await expect(mocks.handlers.get('preferences:set')!(event, { ...defaultPreferences, retentionDays: 1 }))
        .rejects.toThrow('History changed')
      expect(db.prepare('SELECT * FROM settings').all()).toEqual([])
    } finally {
      db.close()
    }
  })
})
