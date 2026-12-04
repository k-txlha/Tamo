import { BrowserWindow, ipcMain, screen, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import type { ContextMenuIcon, ContextMenuOption, ContextMenuRequest, LabelPopupRequest } from '../../shared/ipc'
import type { Theme, UiScale } from '../../shared/settings'

const icons = new Set<ContextMenuIcon>([
  'clipboard', 'trash', 'x', 'pencil', 'external-link', 'message',
  'folder-open', 'expand', 'image', 'file', 'file-output'
])
const themes = new Set<Theme>(['system', 'pitch-black', 'dark', 'light'])

interface ActivePopup {
  window: BrowserWindow
  kind: 'menu' | 'label'
  optionIds: Set<string>
  resolve: (value: string | null) => void
}

type PopupRequest =
  | { kind: 'menu'; request: ContextMenuRequest }
  | { kind: 'label'; request: LabelPopupRequest }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function parseOption(value: unknown): ContextMenuOption {
  if (!isRecord(value) || typeof value.id !== 'string' || !/^[a-z0-9-]{1,48}$/.test(value.id) ||
    typeof value.label !== 'string' || value.label.length < 1 || value.label.length > 100 ||
    typeof value.icon !== 'string' || !icons.has(value.icon as ContextMenuIcon) ||
    (value.shortcut !== undefined && (typeof value.shortcut !== 'string' || value.shortcut.length < 1 || value.shortcut.length > 32)) ||
    (value.destructive !== undefined && typeof value.destructive !== 'boolean') ||
    (value.disabled !== undefined && typeof value.disabled !== 'boolean')) {
    throw new Error('Invalid context menu option')
  }
  return {
    id: value.id,
    label: value.label,
    icon: value.icon as ContextMenuIcon,
    ...(value.shortcut === undefined ? {} : { shortcut: value.shortcut }),
    ...(value.destructive === undefined ? {} : { destructive: value.destructive }),
    ...(value.disabled === undefined ? {} : { disabled: value.disabled })
  }
}

function parseRequest(value: unknown): ContextMenuRequest {
  if (!isRecord(value) || !Array.isArray(value.options) || value.options.length < 1 || value.options.length > 24 ||
    !Number.isFinite(value.screenX) || !Number.isFinite(value.screenY) ||
    typeof value.theme !== 'string' || !themes.has(value.theme as Theme) ||
    (value.accent !== null && (typeof value.accent !== 'string' || value.accent.length > 64))) {
    throw new Error('Invalid context menu request')
  }
  const options = value.options.map(parseOption)
  if (new Set(options.map((option) => option.id)).size !== options.length) {
    throw new Error('Duplicate context menu option')
  }
  return {
    options,
    screenX: value.screenX as number,
    screenY: value.screenY as number,
    theme: value.theme as Theme,
    accent: value.accent as string | null
  }
}

function parseLabelRequest(value: unknown): LabelPopupRequest {
  if (!isRecord(value) || (value.title !== 'Add Label' && value.title !== 'Edit Label') ||
    typeof value.value !== 'string' || value.value.length > 200 ||
    !Number.isFinite(value.screenX) || !Number.isFinite(value.screenY) ||
    typeof value.theme !== 'string' || !themes.has(value.theme as Theme) ||
    (value.accent !== null && (typeof value.accent !== 'string' || value.accent.length > 64))) {
    throw new Error('Invalid label popup request')
  }
  return {
    title: value.title,
    value: value.value,
    screenX: value.screenX as number,
    screenY: value.screenY as number,
    theme: value.theme as Theme,
    accent: value.accent as string | null
  }
}

function validateOwner(event: IpcMainInvokeEvent, owner: BrowserWindow): void {
  if (event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) {
    throw new Error('Invalid context menu sender')
  }
}

export function registerContextMenuIpc(owner: BrowserWindow, onPopupBlur: () => void, getUiScale: () => UiScale = () => 'default'): {
  isOpen: () => boolean
  close: () => void
} {
  let active: ActivePopup | null = null
  const finish = (selection: string | null): void => {
    const current = active
    if (!current) return
    active = null
    current.resolve(selection)
    if (!current.window.isDestroyed()) current.window.close()
  }
  const preload = join(import.meta.dirname, '../preload/context-menu.cjs')
  const renderer = join(import.meta.dirname, '../renderer/index.html')

  const openPopup = ({ kind, request }: PopupRequest): Promise<string | null> => {
    if (active) finish(null)

    const display = screen.getDisplayNearestPoint({ x: request.screenX, y: request.screenY })
    const uiScale = getUiScale()
    const factor = uiScale === 'compact' ? 0.875 : uiScale === 'large' ? 1.125 : 1
    const area = display.workArea
    const width = Math.min(area.width, Math.round((kind === 'menu' ? 256 : 360) * factor))
    const height = kind === 'menu'
      ? Math.min(area.height, Math.round(Math.min(420, request.options.length * 34 + 16) * factor))
      : Math.min(area.height, Math.round(208 * factor))
    const x = Math.max(area.x, Math.min(request.screenX, area.x + area.width - width))
    const y = Math.max(area.y, Math.min(request.screenY, area.y + area.height - height))
    const popupWindow = new BrowserWindow({
      x,
      y,
      width,
      height,
      parent: owner,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: true,
      webPreferences: {
        preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    })
    popupWindow.setAlwaysOnTop(true, 'screen-saver')
    popupWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    popupWindow.webContents.on('will-navigate', (navigationEvent) => navigationEvent.preventDefault())

    const urlOptions: Record<string, string> = kind === 'menu'
      ? {
          'context-menu': '',
          items: JSON.stringify(request.options),
          theme: request.theme,
          uiScale,
          accent: request.accent ?? ''
        }
      : {
          'label-popup': '',
          title: request.title,
          value: request.value,
          theme: request.theme,
          uiScale,
          accent: request.accent ?? ''
        }
    const optionIds = kind === 'menu'
      ? new Set(request.options.filter((option) => !option.disabled).map((option) => option.id))
      : new Set<string>()

    return new Promise<string | null>((resolve, reject) => {
      active = {
        window: popupWindow,
        kind,
        optionIds,
        resolve
      }
      popupWindow.on('blur', () => {
        if (active?.window !== popupWindow) return
        finish(null)
        setTimeout(onPopupBlur, 50)
      })
      popupWindow.on('closed', () => finish(null))
      const load = import.meta.env.DEV
        ? Promise.resolve().then(() => {
            const url = new URL(process.env.ELECTRON_RENDERER_URL!)
            for (const [key, entry] of Object.entries(urlOptions)) url.searchParams.set(key, entry)
            return popupWindow.loadURL(url.toString())
          })
        : popupWindow.loadFile(renderer, { query: urlOptions })
      void load.then(() => {
        if (active?.window !== popupWindow) return
        popupWindow.show()
        popupWindow.focus()
      }).catch((error: unknown) => {
        if (active?.window === popupWindow) active = null
        popupWindow.removeAllListeners('blur')
        popupWindow.removeAllListeners('closed')
        if (!popupWindow.isDestroyed()) popupWindow.destroy()
        reject(error)
      })
    })
  }

  ipcMain.handle('context-menu:show', (event, value: unknown) => {
    validateOwner(event, owner)
    return openPopup({ kind: 'menu', request: parseRequest(value) })
  })

  ipcMain.handle('label-popup:show', (event, value: unknown) => {
    validateOwner(event, owner)
    return openPopup({ kind: 'label', request: parseLabelRequest(value) })
  })

  ipcMain.handle('context-menu:select', (event, id: unknown) => {
    if (!active || active.kind !== 'menu' || event.sender !== active.window.webContents ||
      event.senderFrame !== active.window.webContents.mainFrame) {
      throw new Error('Invalid context menu sender')
    }
    if (typeof id !== 'string' || !active.optionIds.has(id)) throw new Error('Invalid context menu action')
    const selectedMenu = active
    setTimeout(() => {
      if (active !== selectedMenu) return
      finish(id)
      if (!owner.isDestroyed()) owner.focus()
    }, 0)
  })

  ipcMain.handle('label-popup:submit', (event, value: unknown) => {
    if (!active || active.kind !== 'label' || event.sender !== active.window.webContents ||
      event.senderFrame !== active.window.webContents.mainFrame) {
      throw new Error('Invalid label popup sender')
    }
    if (typeof value !== 'string' || value.length > 200) throw new Error('Invalid label value')
    const submittedPopup = active
    setTimeout(() => {
      if (active !== submittedPopup) return
      finish(value)
      if (!owner.isDestroyed()) owner.focus()
    }, 0)
  })

  ipcMain.handle('context-menu:dismiss', (event) => {
    if (!active || event.sender !== active.window.webContents || event.senderFrame !== active.window.webContents.mainFrame) {
      throw new Error('Invalid context menu sender')
    }
    const dismissedMenu = active
    setTimeout(() => {
      if (active !== dismissedMenu) return
      finish(null)
      if (!owner.isDestroyed()) owner.focus()
    }, 0)
  })

  ipcMain.handle('context-menu:close', (event) => {
    validateOwner(event, owner)
    finish(null)
  })

  return {
    isOpen: () => active !== null,
    close: () => finish(null)
  }
}
