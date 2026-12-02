import { app, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { stat } from 'node:fs/promises'
import type Database from 'better-sqlite3'
import type { ItemType } from '../../shared/types'
import { ItemsRepository } from '../db/items.repo'
import { writeText, writeImage } from '../clipboard/write'
import { nativeImage } from 'electron'
import { writeDropFilesNative } from '../native/fileDrop'
import { hwndOf } from '../native/win32'
import { pasteInto } from '../native/paste'
import { ClipboardCapture, normalizedText, sha256 } from '../clipboard/capture'
import { validateItemUpdate } from './validate-item-update'
import { prepareDrag } from '../drag/dragOut'
import { withStorageLock } from './storage-lock'
import { defaultPreferences, type Preferences } from '../../shared/settings'

const itemTypes = new Set<ItemType>(['text', 'url', 'color', 'image', 'file'])

function validItemType(value: unknown): value is ItemType {
  return typeof value === 'string' && itemTypes.has(value as ItemType)
}

function validOptionalItemType(value: unknown): value is ItemType | null {
  return value === null || validItemType(value)
}

function validId(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) > 0
}

function validateSender(event: IpcMainInvokeEvent, window: BrowserWindow): void {
  if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
    throw new Error('Invalid IPC sender')
  }
}

export function registerIpc(
  db: Database.Database,
  window: BrowserWindow,
  capture: ClipboardCapture,
  getPasteTarget: () => bigint,
  hideDock: () => void = () => window.hide(),
  holdDock: () => () => void = () => () => {},
  schedulePurge: () => void = () => {},
  schedulePolicy: () => void = () => {},
  getPreferences: () => Preferences = () => defaultPreferences
): void {
  const items = new ItemsRepository(db)

  async function copyItem(id: number, plain = false, assetId?: number): Promise<void> {
    const item = items.get(id)
    if (!item) throw new Error('Item not found')
    if (assetId !== undefined && ((item.type !== 'image' && item.type !== 'file') ||
      !item.assets?.some((asset) => asset.id === assetId))) throw new Error('File not found in group')
    if (item.type === 'text' || item.type === 'url' || item.type === 'color') {
      if (item.content === null) throw new Error('Item has no text content')
      capture.suppress(`text:${sha256(Buffer.from(normalizedText(item.content), 'utf8'))}`)
      await writeText(item.content, plain ? undefined : item.html ?? undefined)
      items.markUsed([id])
      return
    }
    if (plain) throw new Error('Plain-text paste is only available for text items')
    let paths = item.assets?.filter((asset) => assetId === undefined || asset.id === assetId).map((asset) => asset.path) ?? []
    if (!paths.length) throw new Error('Item has no files')
    if (item.type === 'image' && paths.length === 1) {
      const image = nativeImage.createFromPath(paths[0]!)
      if (!image.isEmpty()) {
        capture.suppress(`image:${sha256(image.toBitmap())}`)
        await writeImage(image)
        items.markUsed([id])
        return
      }
      const info = await stat(paths[0]!)
      if (!info.isFile()) throw new Error('Image file could not be loaded')
      const release = holdDock()
      try {
        await dialog.showMessageBox(window, {
          type: 'info',
          title: 'Image copied as a file',
          message: 'This image format cannot be copied as pixels.',
          detail: 'Whelf will copy the image file instead. Some applications may not accept it.',
          buttons: ['OK']
        })
      } finally {
        release()
      }
    }
    paths = (await prepareDrag(db, app.getPath('userData'), [id], Number.POSITIVE_INFINITY,
      assetId === undefined ? undefined : [assetId])).paths
    capture.suppress(`file:${sha256(Buffer.from(paths.join('\0'), 'utf8'))}`)
    if (!writeDropFilesNative(hwndOf(window), paths)) throw new Error('Could not write files to the clipboard')
    items.markUsed([id])
  }

  async function pasteItem(id: number, plain: boolean): Promise<boolean> {
    await copyItem(id, plain)
    const target = getPasteTarget()
    const settings = getPreferences()
    if (settings.autoClose && !settings.keepOpen) window.hide()
    const pasted = target ? await pasteInto(target) : false
    if (!pasted) dialog.showErrorBox('Whelf could not paste', 'The item was copied. Select the destination and paste it manually.')
    return pasted
  }

  ipcMain.handle('items:list', (event, query: unknown) => {
    validateSender(event, window)
    if (!query || typeof query !== 'object') throw new Error('Invalid item list query')
    const value = query as { type?: unknown; limit?: unknown; offset?: unknown }
    const itemType = value.type === undefined ? null : value.type
    if (!validOptionalItemType(itemType)) throw new Error('Invalid item type')
    const limit = value.limit === undefined ? 50 : value.limit
    const offset = value.offset === undefined ? 0 : value.offset
    if (!Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 500) {
      throw new Error('Invalid item limit')
    }
    if (!Number.isInteger(offset) || Number(offset) < 0) throw new Error('Invalid item offset')
    return items.list(itemType, Number(limit), Number(offset))
  })

  ipcMain.handle('cards:list', (event, query: unknown) => {
    validateSender(event, window)
    if (!query || typeof query !== 'object') throw new Error('Invalid card query')
    const value = query as { type?: unknown; search?: unknown; limit?: unknown; offset?: unknown }
    if (!validOptionalItemType(value.type)) throw new Error('Invalid item type')
    if (typeof value.search !== 'string' || value.search.length > 500) throw new Error('Invalid search query')
    if (!Number.isSafeInteger(value.limit) || Number(value.limit) < 1 || Number(value.limit) > 50) {
      throw new Error('Invalid card limit')
    }
    if (!Number.isSafeInteger(value.offset) || Number(value.offset) < 0) throw new Error('Invalid card offset')
    return items.listCards(value.type, value.search, Number(value.limit), Number(value.offset))
  })

  ipcMain.handle('items:get', (event, id: unknown) => {
    validateSender(event, window)
    if (!validId(id)) throw new Error('Invalid item id')
    return items.get(id)
  })

  ipcMain.handle('items:update', (event, payload: unknown) => {
    validateSender(event, window)
    if (!payload || typeof payload !== 'object') throw new Error('Invalid item update')
    const value = payload as { id?: unknown; changes?: unknown }
    if (!validId(value.id) || !value.changes || typeof value.changes !== 'object') {
      throw new Error('Invalid item update')
    }
    const result = items.update(value.id, validateItemUpdate(value.changes))
    schedulePolicy()
    return result
  })

  ipcMain.handle('items:pin', (event, payload: unknown) => {
    validateSender(event, window)
    if (!payload || typeof payload !== 'object') throw new Error('Invalid pin request')
    const value = payload as { id?: unknown; pinned?: unknown }
    if (!validId(value.id) || typeof value.pinned !== 'boolean') throw new Error('Invalid pin request')
    const result = items.pin(value.id, value.pinned)
    schedulePolicy()
    return result
  })

  ipcMain.handle('items:delete', async (event, ids: unknown) => {
    validateSender(event, window)
    if (!Array.isArray(ids) || !ids.every(validId)) {
      throw new Error('Invalid item ids')
    }
    if (ids.some((id) => {
      const item = items.get(id)
      return !!item && (item.is_pinned === 1 || item.assets?.some((asset) => asset.is_pinned === 1))
    })) {
      const release = holdDock()
      try {
        const answer = await dialog.showMessageBox(window, {
          type: 'warning', title: 'Delete pinned items?', message: 'This selection includes pinned items.',
          detail: 'Delete the selected items?', buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0
        })
        if (answer.response !== 1) return []
      } finally {
        release()
      }
    }
    const deleted = items.delete(ids)
    if (deleted.length) schedulePurge()
    return deleted
  })

  ipcMain.handle('items:restore', async (event, ids: unknown) => {
    validateSender(event, window)
    if (!Array.isArray(ids) || !ids.every(validId)) {
      throw new Error('Invalid item ids')
    }
    const result = await withStorageLock(async () => items.restore(ids))
    schedulePurge()
    schedulePolicy()
    return result
  })

  ipcMain.handle('items:clear', (event, type: unknown) => {
    validateSender(event, window)
    if (!validOptionalItemType(type)) throw new Error('Invalid item type')
    const deleted = items.clear(type)
    if (deleted.length) schedulePurge()
    return deleted
  })

  ipcMain.handle('items:search', (event, payload: unknown) => {
    validateSender(event, window)
    if (!payload || typeof payload !== 'object') throw new Error('Invalid search query')
    const value = payload as { query?: unknown; type?: unknown }
    if (typeof value.query !== 'string' || value.query.length > 500) throw new Error('Invalid search query')
    const itemType = value.type === undefined ? null : value.type
    if (!validOptionalItemType(itemType)) throw new Error('Invalid item type')
    return items.search(value.query, itemType)
  })

  ipcMain.handle('dock:hide', (event) => {
    validateSender(event, window)
    hideDock()
  })

  ipcMain.handle('items:copy', async (event, id: unknown) => {
    validateSender(event, window)
    if (!validId(id)) throw new Error('Invalid item id')
    await copyItem(id)
    return true
  })

  ipcMain.handle('items:copy-asset', async (event, value: unknown) => {
    validateSender(event, window)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid copy request')
    const request = value as { itemId?: unknown; assetId?: unknown }
    if (!validId(request.itemId) || !validId(request.assetId)) throw new Error('Invalid copy request')
    await copyItem(request.itemId, false, request.assetId)
  })

  ipcMain.handle('items:paste', async (event, id: unknown) => {
    validateSender(event, window)
    if (!validId(id)) throw new Error('Invalid item id')
    const item = items.get(id)
    const plain = getPreferences().pastePlain && !!item && ['text', 'url', 'color'].includes(item.type)
    return pasteItem(id, plain)
  })

  ipcMain.handle('items:paste-plain', async (event, id: unknown) => {
    validateSender(event, window)
    if (!validId(id)) throw new Error('Invalid item id')
    return pasteItem(id, true)
  })
}
