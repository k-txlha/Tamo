import { app, BrowserWindow, dialog, globalShortcut, powerMonitor, protocol, screen, Tray } from 'electron'
import { join } from 'node:path'
import initSql from '../db/migrations/001_init.sql?raw'
import removeCodeSql from '../db/migrations/002_remove_code_items.sql?raw'
import originalPathsSql from '../db/migrations/003_original_paths.sql?raw'
import assetPinsSql from '../db/migrations/004_asset_pins.sql?raw'
import assetPinOrderSql from '../db/migrations/005_asset_pin_order.sql?raw'
import { defaultDatabasePath, openDb } from '../db/connection'
import { registerIpc } from './ipc'
import { createTray } from './tray'
import { ClipboardCapture } from '../clipboard/capture'
import { watchClipboard } from '../clipboard/watcher'
import { ItemsRepository } from '../db/items.repo'
import { DockController, registerDockIpc } from './dock'
import { watchEdge } from './edgeTrigger'
import { registerThumbnailProtocol } from './protocol'
import type { DockPosition } from '../../shared/types'
import { registerDragIpc } from '../drag/ipc'
import { cleanOldDragStaging } from '../drag/dragOut'
import { createPurgeScheduler } from './purge'
import { registerOrganizeIpc } from './organize-ipc'
import { registerPreviewIpc } from './preview-ipc'
import { PreferencesStore } from './preferences'
import { createPolicyScheduler } from './policy-scheduler'
import { registerSettingsIpc } from './settings-ipc'
import { ShortcutManager } from './shortcuts'
import { registerContextMenuIpc } from './context-menu'
import type { Preferences } from '../../shared/settings'

let window: BrowserWindow | null = null
let tray: Tray | null = null
let stopClipboardWatcher: (() => void) | null = null
let stopEdgeWatcher: (() => void) | null = null
let stopPurge: (() => void) | null = null
let stopPolicies: (() => void) | null = null
let stopPauseTimer: (() => void) | null = null
let dock: DockController | null = null
let pasteTarget = 0n
let isQuitting = false
let editor: { editing: () => boolean; release: () => void } | null = null
let quitPromptOpen = false
let contextMenu: ReturnType<typeof registerContextMenuIpc> | null = null

function showWindow(): void {
  dock?.open('keyboard')
}

protocol.registerSchemesAsPrivileged([{ scheme: 'whelf', privileges: { standard: true, secure: true } }])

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
      db = openDb(defaultDatabasePath(app.getPath('userData')), [initSql, removeCodeSql, originalPathsSql, assetPinsSql, assetPinOrderSql])
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown database error'
      dialog.showErrorBox('Whelf could not open its database', message)
      app.quit()
      return
    }
    window = new BrowserWindow({
      width: 1020,
      height: 700,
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
      show: false,
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    })

    window.setAlwaysOnTop(true, 'screen-saver')
    const repository = new ItemsRepository(db)
    const preferenceStore = new PreferencesStore(db)
    let preferences: Preferences
    try {
      preferences = preferenceStore.get()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid saved settings'
      dialog.showErrorBox('Whelf settings error', message)
      app.quit()
      return
    }
    const getPreferences = () => preferences
    contextMenu = registerContextMenuIpc(window, () => {
      if (!contextMenu?.isOpen() && !window?.isFocused() && preferences.closeOnBlur && !preferences.keepOpen &&
        dock?.getStatus().mode === 'keyboard') dock.close()
    }, () => preferences.uiScale)
    const storedPosition = repository.settingsGet().dockPosition
    if (storedPosition !== undefined && storedPosition !== 'top' && storedPosition !== 'left' && storedPosition !== 'right') {
      dialog.showErrorBox('Whelf settings error', 'The saved dock position is invalid.')
      app.quit()
      return
    }
    const position: DockPosition = storedPosition === 'left' || storedPosition === 'right' ? storedPosition : 'top'
    dock = new DockController(window, position,
      (next) => repository.settingsSet('dockPosition', next),
      (target) => { pasteTarget = target },
      () => preferences.displayId,
      () => preferences.keepOpen)
    registerDockIpc(window, dock)
    const purge = createPurgeScheduler(db, app.getPath('userData'), () => {
      console.error('Could not purge deleted Whelf items')
      dialog.showErrorBox('Whelf storage error', 'Could not complete cleanup of deleted items. Some managed files may remain.')
    })
    stopPurge = purge.stop
    const activeWindow = window
    const activeDock = dock
    const policies = createPolicyScheduler({
      db, root: app.getPath('userData'), getPreferences,
      canRun: () => !editor?.editing(),
      schedulePurge: purge.schedule,
      changed: () => { if (!activeWindow.isDestroyed()) activeWindow.webContents.send('items:changed', 0) },
      warn: (reason) => dialog.showErrorBox('Whelf storage limit',
        reason === 'protected-budget'
          ? 'Pinned items exceed the storage budget. No items were removed to satisfy the budget.'
          : 'Pinned items exceed the history limit. Unpin items or raise the limit.'),
      reportError: () => {
        console.error('Could not enforce Whelf storage policies')
        dialog.showErrorBox('Whelf storage error', 'Could not enforce retention or storage limits. Check managed files and retry.')
      }
    })
    stopPolicies = policies.stop
    if (preferences.clearOnRestart && repository.clear(null).length) purge.schedule()
    policies.schedule()
    registerDragIpc(db, window, dock, app.getPath('userData'), purge.schedule, policies.schedule, () => preferences.copyLimitBytes)
    void cleanOldDragStaging(app.getPath('userData'), db).catch(() => {
      console.error('Could not clean old drag staging files')
    })
    registerThumbnailProtocol(db, join(app.getPath('userData'), 'thumbs'))
    window.on('close', (event) => {
      if (isQuitting) return
      event.preventDefault()
      dock?.close()
    })
    window.on('blur', () => {
      if (contextMenu?.isOpen()) return
      if (preferences.closeOnBlur && !preferences.keepOpen && dock?.getStatus().mode === 'keyboard') dock.close()
    })

    const capture = new ClipboardCapture(db, window, getPreferences)
    registerIpc(db, window, capture, () => pasteTarget, () => activeDock.close(), () => activeDock.hold(),
      purge.schedule, policies.schedule, getPreferences)
    registerOrganizeIpc(db, window, activeDock, capture, app.getPath('userData'), purge.schedule, policies.schedule)
    editor = registerPreviewIpc(db, window, activeDock, capture, purge.schedule, policies.schedule)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    stopClipboardWatcher = watchClipboard(window, capture, (item) => {
      if (item) {
        window?.webContents.send('items:changed', item.id)
        if (preferences.copyIndicator) dock?.showIndicator()
        policies.schedule()
      }
    })
    let pauseTimer: NodeJS.Timeout | undefined
    let refreshTray = (): void => {}
    const syncPause = (): void => {
      clearTimeout(pauseTimer)
      const until = preferences.pausedUntil
      if (until !== null && until !== -1) {
        const remaining = until - Date.now()
        if (remaining > 0) {
          pauseTimer = setTimeout(() => {
            try { syncPause() } catch {
              console.error('Could not update Whelf capture pause')
              dialog.showErrorBox('Whelf privacy error', 'Could not update the capture pause. Check your settings.')
            }
          }, Math.min(remaining, 2_147_483_647))
        } else {
          const next = { ...preferences, pausedUntil: null }
          preferenceStore.set(next)
          preferences = next
        }
      }
      refreshTray()
      if (!activeWindow.isDestroyed()) activeWindow.webContents.send('preferences:changed')
    }
    const trayController = createTray(window, showWindow, (paused) => {
      try {
        const next = { ...preferences, pausedUntil: paused ? -1 : null }
        preferenceStore.set(next)
        preferences = next
        syncPause()
      } catch {
        console.error('Could not update Whelf capture pause')
        dialog.showErrorBox('Whelf privacy error', 'Could not update the capture pause. Check your settings.')
      }
    }, () => dock?.close(), () => preferences.pausedUntil === -1 ||
      (preferences.pausedUntil !== null && preferences.pausedUntil > Date.now()))
    tray = trayController.tray
    refreshTray = trayController.refresh
    stopPauseTimer = () => clearTimeout(pauseTimer)
    syncPause()
    stopEdgeWatcher = watchEdge(dock, getPreferences)
    const displayChanged = (): void => {
      dock?.reposition()
      if (!activeWindow.isDestroyed()) activeWindow.webContents.send('preferences:changed')
    }
    screen.on('display-added', displayChanged)
    screen.on('display-removed', displayChanged)
    screen.on('display-metrics-changed', displayChanged)
    const shortcuts = new ShortcutManager(
      (shortcut) => globalShortcut.register(shortcut, () => dock?.toggle()),
      (shortcut) => globalShortcut.unregister(shortcut)
    )
    registerSettingsIpc({
      db, window, root: app.getPath('userData'), hold: () => activeDock.hold(),
      changeHotkey: (next) => shortcuts.prepare(next),
      schedulePolicy: policies.schedule,
      changed: () => { if (!activeWindow.isDestroyed()) activeWindow.webContents.send('items:changed', 0) },
      settingsChanged: () => { preferences = preferenceStore.get(); syncPause(); activeDock.reposition() }
    })
    const startupShortcut = preferences.hotkey
    if (!shortcuts.start(startupShortcut)) {
      void dialog.showMessageBox({
        type: 'warning',
        title: 'Whelf shortcut unavailable',
        message: `${preferences.hotkey} could not be registered.`,
        detail: 'Choose an alternative shortcut or open Whelf from the tray.',
        buttons: ['Ctrl+Shift+Space', 'Alt+V', 'Use tray'],
        defaultId: 0,
        cancelId: 2
      }).then(({ response }) => {
        if (preferences.hotkey !== startupShortcut) return
        const shortcut = response === 0 ? 'Ctrl+Shift+Space' : response === 1 ? 'Alt+V' : null
        if (shortcut) {
          if (!shortcuts.start(shortcut)) {
            dialog.showErrorBox('Whelf shortcut unavailable', `${shortcut} could not be registered. Open Whelf from the tray.`)
          } else {
            preferences = { ...preferences, hotkey: shortcut }
            preferenceStore.set(preferences)
          }
        }
      }).catch(() => {
        console.error('Could not configure the Whelf shortcut')
        dialog.showErrorBox('Whelf shortcut unavailable', 'Could not save the selected shortcut. Open Whelf from the tray.')
      })
    }
    powerMonitor.on('lock-screen', () => capture.setPaused('lock', true))
    powerMonitor.on('unlock-screen', () => capture.setPaused('lock', false))
    powerMonitor.on('suspend', () => capture.setPaused('suspend', true))
    powerMonitor.on('resume', () => { capture.setPaused('suspend', false); policies.schedule() })

    if (import.meta.env.DEV) {
      window.loadURL(process.env.ELECTRON_RENDERER_URL!)
    } else {
      window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
    }
  })

  app.on('before-quit', (event) => {
    if (editor?.editing()) {
      event.preventDefault()
      if (!quitPromptOpen && window) {
        quitPromptOpen = true
        void dialog.showMessageBox(window, {
          type: 'warning', title: 'Discard editor draft?',
          message: 'An editor is open. Quitting will discard any unsaved changes.',
          buttons: ['Cancel', 'Quit'], defaultId: 0, cancelId: 0
        }).then(({ response }) => {
          quitPromptOpen = false
          if (response === 1) {
            editor?.release()
            app.quit()
          }
        }).catch(() => {
          quitPromptOpen = false
          console.error('Could not confirm quitting with an editor open')
          dialog.showErrorBox('Whelf could not quit', 'Could not confirm whether to discard the editor draft.')
        })
      }
      return
    }
    isQuitting = true
    contextMenu?.close()
    stopClipboardWatcher?.()
    stopEdgeWatcher?.()
    stopPurge?.()
    stopPolicies?.()
    stopPauseTimer?.()
    globalShortcut.unregisterAll()
    tray?.destroy()
  })
}
