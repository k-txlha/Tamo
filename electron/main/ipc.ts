import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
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

const itemTypes = new Set<ItemType>(['text', 'url', 'code', 'color', 'image', 'file'])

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
  if (event.sender !== window.webContents) throw new Error('Invalid IPC sender')
}

export function registerIpc(
  db: Database.Database,
  window: BrowserWindow,
  capture: ClipboardCapture,
  getPasteTarget: () => bigint
): void {
  const items = new ItemsRepository(db)

  async function copyItem(id: number): Promise<void> {
    const item = items.get(id)
    if (!item) throw new Error('Item not found')
    if (item.type === 'text' || item.type === 'url' || item.type === 'code' || item.type === 'color') {
      if (item.content === null) throw new Error('Item has no text content')
      capture.suppress(`text:${sha256(Buffer.from(normalizedText(item.content), 'utf8'))}`)
      await writeText(item.content, item.html ?? undefined)
      return
    }
    const paths = item.assets?.map((asset) => asset.path) ?? []
    if (!paths.length) throw new Error('Item has no files')
    if (item.type === 'image' && paths.length === 1) {
      const image = nativeImage.createFromPath(paths[0]!)
      if (image.isEmpty()) throw new Error('Image could not be loaded')
      capture.suppress(`image:${sha256(image.toBitmap())}`)
      await writeImage(image)
      return
    }
    capture.suppress(`file:${sha256(Buffer.from(paths.join('\0'), 'utf8'))}`)
    if (!writeDropFilesNative(hwndOf(window), paths)) throw new Error('Could not write files to the clipboard')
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
    return items.update(value.id, validateItemUpdate(value.changes))
  })

  ipcMain.handle('items:pin', (event, payload: unknown) => {
    validateSender(event, window)
    if (!payload || typeof payload !== 'object') throw new Error('Invalid pin request')
    const value = payload as { id?: unknown; pinned?: unknown }
    if (!validId(value.id) || typeof value.pinned !== 'boolean') throw new Error('Invalid pin request')
    return items.pin(value.id, value.pinned)
  })

  ipcMain.handle('items:delete', (event, ids: unknown) => {
    validateSender(event, window)
    if (!Array.isArray(ids) || ids.length > 500 || !ids.every(validId)) {
      throw new Error('Invalid item ids')
    }
    return items.delete(ids)
  })

  ipcMain.handle('items:restore', (event, ids: unknown) => {
    validateSender(event, window)
    if (!Array.isArray(ids) || ids.length > 500 || !ids.every(validId)) {
      throw new Error('Invalid item ids')
    }
    items.restore(ids)
  })

  ipcMain.handle('items:clear', (event, type: unknown) => {
    validateSender(event, window)
    if (!validOptionalItemType(type)) throw new Error('Invalid item type')
    return items.clear(type)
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

  ipcMain.handle('settings:get', (event) => {
    validateSender(event, window)
    return items.settingsGet()
  })

  ipcMain.handle('settings:set', (event, payload: unknown) => {
    validateSender(event, window)
    if (!payload || typeof payload !== 'object') throw new Error('Invalid setting')
    const value = payload as { key?: unknown; value?: unknown }
    if (
      typeof value.key !== 'string' ||
      value.key.length < 1 ||
      value.key.length > 100 ||
      typeof value.value !== 'string' ||
      value.value.length > 10_000
    ) {
      throw new Error('Invalid setting')
    }
    items.settingsSet(value.key, value.value)
  })

  ipcMain.handle('dock:hide', (event) => {
    validateSender(event, window)
    window.hide()
  })

  ipcMain.handle('items:copy', async (event, id: unknown) => {
    validateSender(event, window)
    if (!validId(id)) throw new Error('Invalid item id')
    await copyItem(id)
    return true
  })

  ipcMain.handle('items:paste', async (event, id: unknown) => {
    validateSender(event, window)
    if (!validId(id)) throw new Error('Invalid item id')
    await copyItem(id)
    const target = getPasteTarget()
    window.hide()
    if (!target) return false
    return pasteInto(target)
  })
}
