import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, dialog, ipcMain, nativeImage, type BrowserWindow, type IpcMainInvokeEvent, type NativeImage } from 'electron'
import type Database from 'better-sqlite3'
import type { DragPreviewBounds } from '../../shared/types'
import { ItemsRepository } from '../db/items.repo'
import type { DockController } from '../main/dock'
import { IngestService } from './ingest'
import { DragPreparationRequiresAction, prepareDrag, type PreparedDrag } from './dragOut'
import { isSafeFilename, MANAGED_LIMIT } from './storage'

interface DroppedFile {
  path: string | null
  name: string
  bytes: Uint8Array | null
}

function validId(id: unknown): id is number {
  return Number.isSafeInteger(id) && Number(id) > 0
}

function validPreview(value: unknown): value is DragPreviewBounds {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const bounds = value as Record<string, unknown>
  return [bounds.x, bounds.y, bounds.width, bounds.height].every((part) =>
    typeof part === 'number' && Number.isFinite(part)) &&
    Number(bounds.width) > 0 && Number(bounds.height) > 0 &&
    Number(bounds.width) <= 4096 && Number(bounds.height) <= 4096
}

function fitDragPreview(image: NativeImage): NativeImage {
  const { width, height } = image.getSize()
  if (width < 1 || height < 1) throw new Error('Captured drag card has invalid dimensions')
  const scale = Math.min(1, 80 / width, 80 / height)
  const fitted = scale === 1 ? image : image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  })
  const { width: fittedWidth, height: fittedHeight } = fitted.getSize()
  const pixels = Buffer.from(fitted.toBitmap())
  if (pixels.byteLength !== fittedWidth * fittedHeight * 4) {
    throw new Error('Captured drag card has invalid bitmap data')
  }
  const radius = Math.min(6, Math.floor(Math.min(fittedWidth, fittedHeight) / 2))
  for (let y = 0; y < fittedHeight; y++) {
    for (let x = 0; x < fittedWidth; x++) {
      const cornerX = x < radius ? radius - 0.5 : x >= fittedWidth - radius ? fittedWidth - radius - 0.5 : null
      const cornerY = y < radius ? radius - 0.5 : y >= fittedHeight - radius ? fittedHeight - radius - 0.5 : null
      if (cornerX === null || cornerY === null) continue
      const distance = Math.hypot(x - cornerX, y - cornerY)
      const coverage = Math.max(0, Math.min(1, radius - distance + 0.5))
      if (coverage === 1) continue
      const offset = (y * fittedWidth + x) * 4
      for (let channel = 0; channel < 4; channel++) {
        pixels[offset + channel] = Math.round(pixels[offset + channel]! * coverage)
      }
    }
  }
  return nativeImage.createFromBuffer(pixels, { width: fittedWidth, height: fittedHeight })
}

function idsFrom(value: unknown): number[] {
  if (!Array.isArray(value) || !value.length || !value.every(validId) ||
    new Set(value).size !== value.length) throw new Error('Invalid drag selection')
  return value
}

function droppedFiles(value: unknown): DroppedFile[] {
  if (!Array.isArray(value) || !value.length || value.length > 500) throw new Error('Invalid dropped files')
  let bytesTotal = 0
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid dropped file')
    const file = entry as { path?: unknown; name?: unknown; bytes?: unknown }
    if (typeof file.name !== 'string' || !isSafeFilename(file.name)) {
      throw new Error('Invalid dropped file name')
    }
    if (typeof file.path === 'string' && isAbsolute(file.path) && file.bytes === null) {
      return { path: file.path, name: file.name, bytes: null }
    }
    if (file.path === null && file.bytes instanceof Uint8Array) {
      bytesTotal += file.bytes.byteLength
      if (bytesTotal > MANAGED_LIMIT) throw new Error('Dropped browser files exceed the size limit')
      return { path: null, name: file.name, bytes: file.bytes }
    }
    throw new Error('Invalid dropped file data')
  })
}

export function registerDragIpc(
  db: Database.Database,
  window: BrowserWindow,
  dock: DockController,
  root: string,
  schedulePurge: () => void = () => {},
  schedulePolicy: () => void = () => {},
  getCopyLimit: () => number = () => MANAGED_LIMIT
): void {
  const service = new IngestService(db, root, window, getCopyLimit)
  const repository = new ItemsRepository(db)
  const prepared = new Map<string, { drag: PreparedDrag; icon: NativeImage }>()
  const consumed = new WeakSet<PreparedDrag>()
  let active: PreparedDrag | null = null
  let activeTimer: NodeJS.Timeout | undefined
  const validate = (event: IpcMainInvokeEvent): void => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Invalid IPC sender')
    }
  }
  const notify = (id: number): void => window.webContents.send('items:changed', id)

  ipcMain.handle('ingest:text', (event, text: unknown) => {
    validate(event)
    if (typeof text !== 'string' || !text || text.length > 2 * 1024 * 1024) throw new Error('Invalid dropped text')
    service.text(text)
    schedulePolicy()
  })
  const ingestFiles = async (event: IpcMainInvokeEvent, payload: unknown): Promise<void> => {
    validate(event)
    if (!payload || typeof payload !== 'object') throw new Error('Invalid drop')
    const value = payload as { files?: unknown; target?: unknown; stack?: unknown }
    const files = droppedFiles(value.files)
    const copyLimit = getCopyLimit()
    if (files.some((file) => file.bytes !== null && file.bytes.byteLength > copyLimit)) {
      throw new Error('Dropped browser file exceeds your managed-copy limit')
    }
    if (value.target !== null && !validId(value.target)) throw new Error('Invalid drop target')
    if (typeof value.stack !== 'boolean') throw new Error('Invalid stack request')
    const target = value.target
    const allPaths = files.every((file) => file.path !== null)
    const droppedPaths = allPaths ? files.map((file) => normalize(file.path!).toLowerCase()).sort() : []
    const activePaths = active?.paths.map((path) => normalize(path).toLowerCase()).sort() ?? []
    const matchingDrag = active && allPaths && droppedPaths.length === activePaths.length &&
      droppedPaths.every((path, index) => path === activePaths[index])
    if (matchingDrag && active) {
      if (target === null) return
      if (active.assetIds) {
        const source = repository.get(active.ids[0]!)
        const targetItem = repository.get(target)
        if (!source || !targetItem || (source.type !== 'image' && source.type !== 'file') ||
          (targetItem.type !== 'image' && targetItem.type !== 'file')) {
          throw new Error('Drag source or target is no longer available')
        }
        if (source.id === target) return
        if (source.type === 'image' && targetItem.type === 'image') {
          const mergedId = repository.moveImagesToStack(source.id, target, active.assetIds)
          consumed.add(active)
          schedulePurge()
          notify(mergedId)
          return
        }
        const separatedIds = source.type === 'image'
          ? repository.splitImages(source.id, active.assetIds)
          : repository.splitFiles(source.id, active.assetIds)
        consumed.add(active)
        schedulePolicy()
        schedulePurge()
        for (const id of new Set([source.id, ...separatedIds])) notify(id)
        return
      }
      const sourceIds = active.ids.filter((id) => id !== target)
      if (sourceIds.length) {
        const merged = repository.mergeFileItems(target, sourceIds)
        consumed.add(active)
        schedulePurge()
        notify(merged.id)
      }
      return
    }
    const targetItem = target === null ? null : repository.get(target)
    if (target !== null && (!targetItem || (targetItem.type !== 'image' && targetItem.type !== 'file'))) {
      throw new Error('Invalid drop target')
    }
    const allImages = files.every((file) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name))
    const externalTarget = targetItem?.type === 'image' && allImages ? target : null
    const createStack = value.stack && allImages
    const temporary = join(root, 'drag-temp', `${Date.now()}-${randomUUID()}`)
    const paths: string[] = []
    const unavailableOrigins = new Set<string>()
    try {
      for (const [index, file] of files.entries()) {
        if (file.path) paths.push(file.path)
        else {
          if (!file.bytes) throw new Error('Dropped file data is missing')
          const directory = join(temporary, String(index))
          await mkdir(directory, { recursive: true })
          const path = join(directory, file.name)
          await writeFile(path, file.bytes, { flag: 'wx' })
          paths.push(path)
          unavailableOrigins.add(path)
        }
      }
      let mergedId: number | null = null
      await service.files(paths, 'drop', new Set(), (imported) => {
        const importedIds = [...new Set(imported.map((item) => item.id))]
        if (externalTarget !== null) {
          const sourceIds = importedIds.filter((id) => id !== externalTarget)
          if (sourceIds.length) mergedId = repository.mergeImages(externalTarget, sourceIds).id
        } else if (createStack && importedIds.length > 1) {
          const first = importedIds[0]!
          mergedId = repository.mergeImages(first, importedIds.slice(1)).id
        }
      }, copyLimit, new Set(), false, unavailableOrigins)
      schedulePolicy()
      if (mergedId !== null) notify(mergedId)
      if (mergedId !== null) schedulePurge()
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }
  ipcMain.handle('ingest:files', ingestFiles)
  ipcMain.handle('ingest:file-urls', async (event, value: unknown) => {
    validate(event)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid dropped file URLs')
    const request = value as { urls?: unknown; target?: unknown; stack?: unknown }
    if (!Array.isArray(request.urls) || !request.urls.length || request.urls.length > 500 ||
      !request.urls.every((uri) => typeof uri === 'string') || typeof request.stack !== 'boolean') {
      throw new Error('Invalid dropped file URLs')
    }
    const files = request.urls.map((uri) => {
      let parsed: URL
      try {
        parsed = new URL(uri)
      } catch {
        throw new Error('Invalid dropped file URL')
      }
      if (parsed.protocol !== 'file:') throw new Error('Only local file URLs are supported')
      const path = fileURLToPath(parsed)
      return { path, name: basename(path), bytes: null }
    })
    await ingestFiles(event, { files, target: request.target, stack: request.stack })
  })
  ipcMain.handle('ingest:upload', async (event) => {
    validate(event)
    const release = dock.hold()
    try {
      const result = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'] })
      if (result.canceled) return
      const large = new Set<string>()
      const links = new Set<string>()
      const copyLimit = getCopyLimit()
      for (const path of result.filePaths) {
        const info = await stat(path)
        if (info.size <= copyLimit) continue
        const answer = await dialog.showMessageBox(window, {
          type: 'question', buttons: ['Save copy', 'Link instead', 'Cancel'], defaultId: 1, cancelId: 2,
          message: `${basename(path)} exceeds your managed-copy limit.`,
          detail: 'Save a copy in Whelf or link to the original file?'
        })
        if (answer.response === 2) return
        if (answer.response === 0) large.add(path)
        if (answer.response === 1) links.add(path)
      }
      await service.files(result.filePaths, 'upload', large, undefined, copyLimit, links, true)
      schedulePolicy()
    } finally {
      release()
    }
  })
  let preparationQueue = Promise.resolve()
  ipcMain.handle('drag:prepare', async (event, value: unknown) => {
    validate(event)
    if (!value || typeof value !== 'object') throw new Error('Invalid drag request')
    const request = value as { ids?: unknown; explicit?: unknown; assetIds?: unknown }
    const selection = idsFrom(request.ids)
    const assetIds = request.assetIds === undefined ? undefined : idsFrom(request.assetIds)
    if (typeof request.explicit !== 'boolean') throw new Error('Invalid drag request')
    let unlock: () => void = () => {}
    const previous = preparationQueue
    preparationQueue = new Promise<void>((resolve) => { unlock = resolve })
    await previous
    try {
      const drag = await prepareDrag(db, root, selection, request.explicit ? Number.POSITIVE_INFINITY : MANAGED_LIMIT, assetIds)
      const token = randomUUID()
      if (drag.text !== null) return { needsAction: false as const, token, text: drag.text, url: drag.url }
      let icon: NativeImage
      try {
        const first = repository.get(selection[0]!)
        if (first?.type === 'image') {
          try {
            icon = await nativeImage.createThumbnailFromPath(drag.paths[0]!, { width: 128, height: 128 })
            if (icon.isEmpty()) throw new Error('Empty image thumbnail')
          } catch {
            console.warn('Could not load a drag thumbnail; using a shell icon')
            icon = await app.getFileIcon(drag.paths[0]!, { size: 'large' })
          }
        } else {
          icon = await app.getFileIcon(drag.paths[0]!, { size: 'large' })
        }
        if (icon.isEmpty()) throw new Error('Empty shell icon')
      } catch {
        console.warn('Could not load a file icon for native dragging; using a generic icon')
        const pixels = Buffer.alloc(32 * 32 * 4)
        for (let y = 4; y < 28; y++) {
          for (let x = 7; x < 25; x++) {
            if (y < 10 && x > 18 + y - 4) continue
            const offset = (y * 32 + x) * 4
            pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 220
            pixels[offset + 3] = 255
          }
        }
        icon = nativeImage.createFromBuffer(pixels, { width: 32, height: 32 })
      }
      prepared.set(token, { drag, icon })
      if (prepared.size > 6) {
        const oldest = prepared.keys().next().value
        if (oldest) {
          const discarded = prepared.get(oldest)
          prepared.delete(oldest)
          window.webContents.send('drag:invalidated', oldest)
          if (discarded?.drag.stagingDirectory) void rm(discarded.drag.stagingDirectory, { recursive: true, force: true })
            .catch(() => console.error('Could not remove unused drag staging'))
        }
      }
      return { needsAction: false as const, token, text: drag.text, url: drag.url }
    } catch (error) {
      if (error instanceof DragPreparationRequiresAction) return { needsAction: true as const }
      throw error
    } finally {
      unlock()
    }
  })
  ipcMain.handle('drag:start', async (event, value: unknown) => {
    validate(event)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid drag request')
    const request = value as { token?: unknown; preview?: unknown }
    if (typeof request.token !== 'string') throw new Error('Invalid drag token')
    if (request.preview !== undefined && !validPreview(request.preview)) throw new Error('Invalid drag preview')
    const entry = prepared.get(request.token)
    if (!entry) throw new Error('Drag is no longer available')
    const { drag } = entry
    let icon = entry.icon
    if (!drag.paths.length || drag.ids.some((id) => !repository.get(id))) throw new Error('Drag is no longer available')
    if (drag.assetIds && drag.assetIds.some((assetId) =>
      !repository.get(drag.ids[0]!)?.assets?.some((asset) => asset.id === assetId))) {
      throw new Error('Drag selection is no longer available')
    }
    for (const path of drag.paths) {
      try {
        statSync(path)
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error('File moved or deleted')
        throw error
      }
    }
    prepared.delete(request.token)
    const release = dock.hold()
    clearTimeout(activeTimer)
    active = drag
    try {
      try {
        if (request.preview !== undefined) {
          const preview = await event.sender.capturePage(request.preview)
          if (preview.isEmpty()) throw new Error('Captured drag card is empty')
          icon = fitDragPreview(preview)
        }
      } catch (error) {
        console.warn('Could not capture the card for native dragging; using a file icon', error)
      }
      event.sender.startDrag({ file: drag.paths[0]!, files: drag.paths, icon })
      if (!consumed.has(drag)) repository.markUsed(drag.ids)
    } finally {
      release()
      activeTimer = setTimeout(() => { active = null }, 1000)
    }
  })
  ipcMain.handle('drag:text-used', (event, value: unknown) => {
    validate(event)
    if (!validId(value)) throw new Error('Invalid item id')
    const item = repository.get(value)
    if (!item || item.type === 'image' || item.type === 'file') throw new Error('Invalid text drag')
    repository.markUsed([value])
  })
}
