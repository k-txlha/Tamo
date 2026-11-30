import { app, dialog, ipcMain, nativeImage, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, realpath, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type Database from 'better-sqlite3'
import { ItemsRepository } from '../db/items.repo'
import { ClipboardCapture, normalizedText, sha256 } from '../clipboard/capture'
import { writeText } from '../clipboard/write'
import type { DockController } from './dock'
import { prepareDrag } from '../drag/dragOut'
import type { ItemAsset } from '../../shared/types'

const executableExtensions = new Set([
  '.exe', '.com', '.scr', '.msi', '.msp', '.bat', '.cmd', '.ps1', '.psm1', '.psd1',
  '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.hta', '.cpl', '.msc', '.jar', '.lnk', '.url', '.reg'
])

function validId(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

export function registerPreviewIpc(
  db: Database.Database, window: BrowserWindow, dock: DockController,
  capture: ClipboardCapture, schedulePurge: () => void, schedulePolicy: () => void = () => {}
): { editing: () => boolean; release: () => void } {
  const items = new ItemsRepository(db)
  let releaseHold: (() => void) | null = null
  const validate = (event: IpcMainInvokeEvent): void => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Invalid IPC sender')
    }
  }
  const release = (): void => {
    const wasEditing = releaseHold !== null
    releaseHold?.()
    releaseHold = null
    if (wasEditing) schedulePolicy()
  }
  const assetPath = (value: unknown): string => {
    if (!validId(value)) throw new Error('Invalid asset id')
    const row = db.prepare(`
      SELECT a.path FROM item_assets a JOIN items i ON i.id = a.item_id
      WHERE a.id = ? AND i.deleted_at IS NULL AND i.type IN ('image', 'file')
    `).get(value) as { path: string } | undefined
    if (!row) throw new Error('File no longer exists')
    return row.path
  }
  const assetForOpen = (value: unknown): ItemAsset => {
    if (!validId(value)) throw new Error('Invalid asset id')
    const asset = db.prepare(`
      SELECT a.* FROM item_assets a JOIN items i ON i.id = a.item_id
      WHERE a.id = ? AND i.deleted_at IS NULL AND i.type IN ('image', 'file')
    `).get(value) as ItemAsset | undefined
    if (!asset) throw new Error('File no longer exists')
    return asset
  }
  const originalPath = (asset: ItemAsset): string => {
    const path = asset.storage === 'linked' ? asset.path : asset.original_path
    if (!path) throw new Error('Original file location is unavailable')
    return path
  }
  const singleItemPath = (value: unknown): string => {
    if (!validId(value)) throw new Error('Invalid item id')
    const item = items.get(value)
    if (!item || (item.type !== 'file' && item.type !== 'image') || item.assets?.length !== 1) {
      throw new Error('This item does not contain a single file')
    }
    return item.assets[0]!.path
  }
  ipcMain.handle('preview:visible', (event, visible: unknown) => {
    validate(event)
    if (typeof visible !== 'boolean') throw new Error('Invalid preview state')
    dock.setPreview(visible)
  })
  ipcMain.handle('editor:active', (event, active: unknown) => {
    validate(event)
    if (typeof active !== 'boolean') throw new Error('Invalid editor state')
    if (active && !releaseHold) releaseHold = dock.hold()
    if (!active) release()
  })
  ipcMain.handle('editor:save', async (event, value: unknown) => {
    validate(event)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid edit')
    const request = value as { id?: unknown; expected?: unknown; content?: unknown; asNew?: unknown }
    if (!validId(request.id) || typeof request.expected !== 'string' || typeof request.content !== 'string' ||
      Buffer.byteLength(request.content, 'utf8') > 2 * 1024 * 1024 ||
      typeof request.asNew !== 'boolean') throw new Error('Invalid edited text')
    const original = items.get(request.id)
    if (!original || original.content !== request.expected || original.type === 'image' || original.type === 'file') {
      throw new Error('Item changed while editing; copy your draft before reopening it')
    }
    const match = items.editedTextConflict(request.id, request.content, request.asNew)
    if (request.asNew && match === request.id) {
      throw new Error('This content already belongs to the original item; a new card cannot be created')
    }
    if (match !== null) {
      const releaseDialog = dock.hold()
      try {
        const answer = await dialog.showMessageBox(window, {
          type: 'question', title: 'Matching item exists',
          message: 'An item with this content already exists.',
          detail: 'Merge with the existing item? Comments and pin status will be preserved.',
          buttons: ['Cancel', 'Merge'], defaultId: 0, cancelId: 0
        })
        if (answer.response !== 1) return null
      } finally {
        releaseDialog()
      }
    }
    const saved = items.saveEditedText(request.id, request.expected, request.content, request.asNew, match)
    if (!request.asNew && match !== null && match !== request.id) schedulePurge()
    window.webContents.send('items:changed', saved.id)
    schedulePolicy()
    return saved.id
  })
  ipcMain.handle('preview:copy-text', async (event, value: unknown) => {
    validate(event)
    if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 2 * 1024 * 1024) {
      throw new Error('Invalid text to copy')
    }
    capture.suppress(`text:${sha256(Buffer.from(normalizedText(value), 'utf8'))}`)
    await writeText(value)
  })
  ipcMain.handle('preview:open-url', async (event, value: unknown) => {
    validate(event)
    if (!validId(value)) throw new Error('Invalid item id')
    const item = items.get(value)
    if (!item || item.type !== 'url' || !item.content) throw new Error('URL no longer exists')
    const text = item.content.startsWith('www.') ? `https://${item.content}` : item.content
    let url: URL
    try { url = new URL(text) } catch { throw new Error('Invalid URL') }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only HTTP and HTTPS links can be opened')
    await shell.openExternal(url.href)
  })
  ipcMain.handle('preview:file-icon', async (event, value: unknown) => {
    validate(event)
    const path = assetPath(value)
    await stat(path)
    try {
      const thumbnail = await nativeImage.createThumbnailFromPath(path, { width: 320, height: 240 })
      if (!thumbnail.isEmpty()) return thumbnail.toDataURL()
    } catch (error) {
      console.error('File thumbnail unavailable; using a shell icon')
    }
    const icon = await app.getFileIcon(path, { size: 'large' })
    if (icon.isEmpty()) throw new Error('Could not load a file icon')
    return icon.toDataURL()
  })
  const openAsset = async (value: unknown): Promise<void> => {
    const asset = assetForOpen(value)
    const path = asset.path
    const resolved = await realpath(path)
    if ([path, resolved, asset.original_name].some((name) => executableExtensions.has(extname(name).toLowerCase()))) {
      const releaseDialog = dock.hold()
      try {
        const answer = await dialog.showMessageBox(window, {
          type: 'warning', title: 'Open executable file?',
          message: 'This file may run a program or script.',
          detail: 'Open it anyway?', buttons: ['Cancel', 'Open'], defaultId: 0, cancelId: 0
        })
        if (answer.response !== 1) return
      } finally {
        releaseDialog()
      }
      if (await realpath(assetPath(value)) !== resolved) throw new Error('File changed while confirming')
    }
    const target = asset.storage === 'managed'
      ? (await prepareDrag(db, app.getPath('userData'), [asset.item_id], Number.POSITIVE_INFINITY, [asset.id])).paths[0]!
      : resolved
    const error = await shell.openPath(target)
    if (error) throw new Error(`Could not open file: ${error}`)
  }
  ipcMain.handle('preview:open-file', async (event, value: unknown) => {
    validate(event)
    await openAsset(value)
  })
  ipcMain.handle('preview:open-text', async (event, value: unknown) => {
    validate(event)
    if (!validId(value)) throw new Error('Invalid item id')
    const item = items.get(value)
    if (!item || item.type !== 'text' || item.content === null) throw new Error('Text no longer exists')
    const folder = join(app.getPath('userData'), 'drag-temp', `${Date.now()}-${randomUUID()}`)
    await mkdir(folder, { recursive: true })
    const path = join(folder, `Whelf-${item.id}.txt`)
    await writeFile(path, item.content, { flag: 'wx' })
    const error = await shell.openPath(path)
    if (error) throw new Error(`Could not open text: ${error}`)
  })
  ipcMain.handle('preview:show-file', async (event, value: unknown) => {
    validate(event)
    const path = originalPath(assetForOpen(value))
    await stat(path)
    shell.showItemInFolder(path)
  })
  ipcMain.handle('preview:show-item-file', async (event, value: unknown) => {
    validate(event)
    if (!validId(value)) throw new Error('Invalid item id')
    const item = items.get(value)
    if (!item || (item.type !== 'file' && item.type !== 'image') || item.assets?.length !== 1) {
      throw new Error('This item does not contain a single file')
    }
    const path = originalPath(item.assets[0]!)
    await stat(path)
    shell.showItemInFolder(path)
  })
  ipcMain.handle('preview:copy-item-path', async (event, value: unknown) => {
    validate(event)
    const path = singleItemPath(value)
    capture.suppress(`text:${sha256(Buffer.from(normalizedText(path), 'utf8'))}`)
    await writeText(path)
  })
  ipcMain.handle('preview:copy-asset-path', async (event, value: unknown) => {
    validate(event)
    const path = assetPath(value)
    capture.suppress(`text:${sha256(Buffer.from(normalizedText(path), 'utf8'))}`)
    await writeText(path)
  })
  return { editing: () => releaseHold !== null, release }
}
