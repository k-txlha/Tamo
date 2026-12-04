import { randomUUID } from 'node:crypto'
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type Database from 'better-sqlite3'
import type { ItemType, StackDetails } from '../../shared/types'
import { ClipboardCapture, normalizedText, sha256 } from '../clipboard/capture'
import { writeText } from '../clipboard/write'
import { ItemsRepository, type StackRemoval } from '../db/items.repo'
import { prepareDrag } from '../drag/dragOut'
import { writeDropFilesNative } from '../native/fileDrop'
import { hwndOf } from '../native/win32'
import type { DockController } from './dock'
import { withStorageLock } from './storage-lock'

const types = new Set<ItemType>(['text', 'url', 'color', 'image', 'file'])

function id(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

function ids(value: unknown): number[] {
  if (!Array.isArray(value) || !value.length || !value.every(id) || new Set(value).size !== value.length) {
    throw new Error('Invalid item selection')
  }
  return value
}

function payload(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid request')
  return value as Record<string, unknown>
}

export function registerOrganizeIpc(
  db: Database.Database, window: BrowserWindow, dock: DockController,
  capture: ClipboardCapture, root: string, schedulePurge: () => void, schedulePolicy: () => void = () => {}
): void {
  const items = new ItemsRepository(db)
  const undo = new Map<string, StackRemoval>()
  const validate = (event: IpcMainInvokeEvent): void => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Invalid IPC sender')
    }
  }
  const notify = (itemId: number): void => {
    window.webContents.send('items:changed', itemId)
    schedulePolicy()
  }

  ipcMain.handle('cards:all-ids', (event, value: unknown) => {
    validate(event)
    const request = payload(value)
    if (request.type !== null && (typeof request.type !== 'string' || !types.has(request.type as ItemType))) {
      throw new Error('Invalid item type')
    }
    if (typeof request.search !== 'string' || request.search.length > 500) throw new Error('Invalid search')
    const type = request.type as ItemType | null
    const result: number[] = []
    let offset = 0
    while (true) {
      const page = items.listCards(type, request.search, 50, offset)
      result.push(...page.items.map((item) => item.id))
      offset += page.items.length
      if (offset >= page.total || page.items.length === 0) break
    }
    return result
  })

  ipcMain.handle('items:pin-many', (event, value: unknown) => {
    validate(event)
    const request = payload(value)
    const selected = ids(request.ids)
    if (typeof request.pinned !== 'boolean') throw new Error('Invalid pin request')
    items.pinMany(selected, request.pinned)
    notify(selected[0]!)
  })
  ipcMain.handle('items:reorder-pin', (event, value: unknown) => {
    validate(event)
    const request = payload(value)
    if (!id(request.id) || (request.beforeId !== null && !id(request.beforeId)) || typeof request.after !== 'boolean') {
      throw new Error('Invalid pin order')
    }
    items.reorderPin(request.id, request.beforeId, request.after)
    notify(request.id)
  })
  ipcMain.handle('items:copy-many', async (event, value: unknown) => {
    validate(event)
    const selected = ids(value)
    const records = selected.map((itemId) => items.get(itemId))
    if (records.some((item) => !item)) throw new Error('Item no longer exists')
    if (records.every((item) => item && item.type !== 'image' && item.type !== 'file')) {
      if (records.some((item) => item?.content === null)) throw new Error('Item has no text content')
      const text = records.map((item) => item!.content!).join('\n')
      capture.suppress(`text:${sha256(Buffer.from(normalizedText(text), 'utf8'))}`)
      await writeText(text)
    } else {
      const drag = await prepareDrag(db, root, selected)
      if (!drag.paths.length) throw new Error('No files to copy')
      capture.suppress(`file:${sha256(Buffer.from(drag.paths.join('\0'), 'utf8'))}`)
      if (!writeDropFilesNative(hwndOf(window), drag.paths)) throw new Error('Could not write files to the clipboard')
    }
    items.markUsed(selected)
  })
  const getGroup = (event: IpcMainInvokeEvent, value: unknown, type: 'image' | 'file'): StackDetails | null => {
    validate(event)
    if (!id(value)) throw new Error('Invalid item id')
    const item = items.get(value)
    if (!item) return null
    if (item.type !== type || !item.assets?.length) throw new Error('Group not found')
    return {
      id: item.id, title: item.title, comment: item.comment, isPinned: !!item.is_pinned,
      assets: [...item.assets]
        .sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned) ||
          (a.is_pinned ? (a.pin_order ?? a.position) - (b.pin_order ?? b.position) : 0) || a.position - b.position)
        .map((asset) => ({
          id: asset.id, name: asset.original_name, caption: asset.caption, isPinned: !!asset.is_pinned,
          hasThumbnail: !!asset.thumb_path,
          hasOrigin: asset.storage === 'linked' || !!asset.original_path
        }))
    }
  }
  ipcMain.handle('stack:get', (event, value: unknown) => getGroup(event, value, 'image'))
  ipcMain.handle('group:get', (event, value: unknown) => getGroup(event, value, 'file'))
  ipcMain.handle('stack:merge', (event, value: unknown) => {
    validate(event)
    const selected = ids(value)
    if (selected.length < 2) throw new Error('Select at least two images')
    const merged = items.mergeImages(selected[0]!, selected.slice(1))
    schedulePurge()
    notify(merged.id)
  })
  ipcMain.handle('group:merge', (event, value: unknown) => {
    validate(event)
    const request = payload(value)
    if (!id(request.target)) throw new Error('Invalid drop target')
    const selected = ids(request.ids)
    const target = items.get(request.target)
    if (!target || (target.type !== 'image' && target.type !== 'file')) throw new Error('Invalid drop target')
    const sources = selected.filter((itemId) => itemId !== request.target)
    if (!sources.length) return
    const merged = items.mergeFileItems(request.target, sources)
    schedulePurge()
    notify(merged.id)
  })
  ipcMain.handle('stack:caption', (event, value: unknown) => {
    validate(event)
    const request = payload(value)
    if (!id(request.itemId) || !id(request.assetId) ||
      (request.caption !== null && (typeof request.caption !== 'string' || request.caption.length > 2 * 1024 * 1024))) {
      throw new Error('Invalid caption')
    }
    items.setAssetCaption(request.itemId, request.assetId, request.caption)
    notify(request.itemId)
  })
  ipcMain.handle('group:pin-asset', (event, value: unknown) => {
    validate(event)
    const request = payload(value)
    if (!id(request.itemId) || !id(request.assetId) || typeof request.pinned !== 'boolean') {
      throw new Error('Invalid member pin request')
    }
    items.setAssetPinned(request.itemId, request.assetId, request.pinned)
    notify(request.itemId)
  })
  ipcMain.handle('group:reorder-pin', (event, value: unknown) => {
    validate(event)
    const request = payload(value)
    if (!id(request.itemId) || !id(request.assetId) || !id(request.targetId) || typeof request.after !== 'boolean') {
      throw new Error('Invalid member pin order')
    }
    items.reorderGroupPin(request.itemId, request.assetId, request.targetId, request.after)
    notify(request.itemId)
  })
  ipcMain.handle('stack:split', (event, value: unknown) => {
    validate(event)
    const request = payload(value)
    if (!id(request.itemId)) throw new Error('Invalid item id')
    const result = items.splitImages(request.itemId, ids(request.assetIds))
    schedulePurge()
    notify(request.itemId)
    return result
  })
  ipcMain.handle('group:split', (event, value: unknown) => {
    validate(event)
    const request = payload(value)
    if (!id(request.itemId)) throw new Error('Invalid item id')
    const result = items.splitFiles(request.itemId, ids(request.assetIds))
    schedulePurge()
    notify(request.itemId)
    return result
  })
  const removeAssets = async (event: IpcMainInvokeEvent, value: unknown, type: 'image' | 'file'): Promise<string | null> => {
    validate(event)
    const request = payload(value)
    if (!id(request.itemId)) throw new Error('Invalid item id')
    const selected = ids(request.assetIds)
    const item = items.get(request.itemId)
    if (!item || item.type !== type) throw new Error('Group not found')
    if (item.is_pinned || selected.some((assetId) => item.assets?.some((asset) =>
      asset.id === assetId && asset.is_pinned))) {
      const release = dock.hold()
      try {
        const answer = await dialog.showMessageBox(window, {
          type: 'warning', title: 'Remove pinned items?', message: 'This group or a selected member is pinned.',
          detail: `Remove the selected ${type === 'image' ? 'images' : 'files'}?`,
          buttons: ['Cancel', 'Remove'], defaultId: 0, cancelId: 0
        })
        if (answer.response !== 1) return null
      } finally {
        release()
      }
    }
    const removal = type === 'image'
      ? items.removeImageAssets(request.itemId, selected)
      : items.removeFileAssets(request.itemId, selected)
    const token = randomUUID()
    undo.set(token, removal)
    setTimeout(() => undo.delete(token), 8_000)
    schedulePurge()
    notify(request.itemId)
    return token
  }
  ipcMain.handle('stack:remove', (event, value: unknown) => removeAssets(event, value, 'image'))
  ipcMain.handle('group:remove', (event, value: unknown) => removeAssets(event, value, 'file'))
  ipcMain.handle('stack:undo-remove', async (event, value: unknown) => {
    validate(event)
    if (typeof value !== 'string') throw new Error('Invalid undo request')
    const removal = undo.get(value)
    if (!removal) throw new Error('Undo has expired')
    await withStorageLock(async () => items.undoImageRemoval(removal))
    undo.delete(value)
    schedulePurge()
    notify(removal.before[0]!.row.id)
  })
}
