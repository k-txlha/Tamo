import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { app, clipboard, nativeImage, type NativeImage } from 'electron'
import type Database from 'better-sqlite3'
import { classify } from '../../shared/classify'
import { normalizedText } from '../../shared/text'
import type { Item, ItemAsset, ItemInput } from '../../shared/types'
import { ItemsRepository } from '../db/items.repo'
import { readFileDropListNative } from '../native/fileDrop'
import { clipboardOwnerPath, GetClipboardSequenceNumber, hasPrivateClipboardFormat, hwndOf } from '../native/win32'
import type { BrowserWindow } from 'electron'
import { withStorageLock } from '../main/storage-lock'
import { PreferencesStore } from '../main/preferences'
import type { Preferences } from '../../shared/settings'
import { looksLikeSecret } from './secrets'
import { linkedStorageReferences, storageKey } from '../main/storage-paths'

export interface CaptureOptions {
  textLimitBytes?: number
  imageLimitBytes?: number
  paused?: boolean
}

export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export { normalizedText } from '../../shared/text'

interface CaptureFileChange {
  path: string
  previous: Buffer | null
}

async function writeCaptureFile(path: string, data: Buffer, changes: CaptureFileChange[], linkedPaths: Set<string>): Promise<void> {
  if (linkedPaths.has(storageKey(path))) throw new Error('Cannot overwrite a linked original')
  const directory = await lstat(dirname(path))
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('Unsafe clipboard storage directory')
  let existing = false
  try {
    const file = await lstat(path)
    if (!file.isFile() || file.isSymbolicLink()) throw new Error('Unsafe clipboard storage file')
    existing = true
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
  if (existing) {
    const previous = await readFile(path)
    changes.push({ path, previous })
    await writeFile(path, data)
  } else {
    const file = await open(path, 'wx')
    changes.push({ path, previous: null })
    try { await file.writeFile(data) } finally { await file.close() }
  }
}

async function rollbackCaptureFiles(changes: CaptureFileChange[]): Promise<void> {
  let failed = false
  for (const change of changes.reverse()) {
    try {
      if (change.previous !== null) await writeFile(change.path, change.previous)
      else await unlink(change.path)
    } catch (error) {
      if (!(change.previous === null && error instanceof Error && 'code' in error && error.code === 'ENOENT')) failed = true
    }
  }
  if (failed) throw new Error('Could not roll back clipboard storage')
}

export class ClipboardCapture {
  private readonly selfHashes = new Map<string, number>()
  private readonly pauseReasons = new Set<'user' | 'lock' | 'suspend'>()
  private readonly repository: ItemsRepository

  constructor(
    private readonly db: Database.Database,
    private readonly window: BrowserWindow,
    private readonly getPreferences: () => Preferences = () => new PreferencesStore(db).get()
  ) {
    this.repository = new ItemsRepository(db)
  }

  suppress(hash: string): void {
    this.selfHashes.set(hash, Date.now() + 2000)
  }

  setPaused(reason: 'user' | 'lock' | 'suspend', paused: boolean): void {
    if (paused) this.pauseReasons.add(reason)
    else this.pauseReasons.delete(reason)
  }

  private isSuppressed(hash: string): boolean {
    const now = Date.now()
    for (const [key, expires] of this.selfHashes) {
      if (expires <= now) this.selfHashes.delete(key)
    }
    return this.selfHashes.has(hash)
  }

  private ensureUnchanged(sequence: number): void {
    if (GetClipboardSequenceNumber() !== sequence) throw new Error('Clipboard changed during capture')
  }

  private ensurePrivacyUnchanged(preferences: Preferences): void {
    const current = this.getPreferences()
    if (current.pausedUntil !== preferences.pausedUntil ||
      current.captureImages !== preferences.captureImages || current.captureFiles !== preferences.captureFiles ||
      current.skipSecrets !== preferences.skipSecrets ||
      JSON.stringify(current.excludedApps) !== JSON.stringify(preferences.excludedApps) ||
      this.pauseReasons.size > 0) {
      throw new Error('Privacy settings changed during capture')
    }
  }

  async capture(options: CaptureOptions = {}): Promise<Item | null> {
    if (options.paused || this.pauseReasons.size > 0) return null
    const storedPreferences = this.getPreferences()
    const preferences = { ...storedPreferences, excludedApps: [...storedPreferences.excludedApps] }
    if (preferences.pausedUntil === -1 ||
      (preferences.pausedUntil !== null && preferences.pausedUntil > Date.now())) return null
    const sequence = GetClipboardSequenceNumber()
    if (hasPrivateClipboardFormat()) return null
    if (preferences.excludedApps.length) {
      const owner = clipboardOwnerPath()
      if (!owner) throw new Error('Could not identify clipboard source')
      if (preferences.excludedApps.some((name) => name.toLowerCase() === basename(owner).toLowerCase())) return null
    }
    this.ensureUnchanged(sequence)

    const files = readFileDropListNative(hwndOf(this.window))
    if (files && files.length) {
      this.ensureUnchanged(sequence)
      return withStorageLock(() => this.captureFiles(files, sequence, preferences))
    }

    const items = await clipboard.read()
    if (!items.length) return null

    if (items[0]!.types.includes('text/plain')) {
      const blob = await items[0]!.getType('text/plain')
      const text = await blob.text()
      if (!/[^\s\p{C}]/u.test(text)) return null
      if (Buffer.byteLength(text, 'utf8') > (options.textLimitBytes ?? 2 * 1024 * 1024)) return null
      if (preferences.skipSecrets && looksLikeSecret(text)) return null
      let html: string | undefined
      if (items[0]!.types.includes('text/html')) {
        const htmlBlob = await items[0]!.getType('text/html')
        if (htmlBlob.size > (options.textLimitBytes ?? 2 * 1024 * 1024)) {
          throw new Error('Clipboard HTML exceeds size limit')
        }
        html = await htmlBlob.text()
        if (preferences.skipSecrets && looksLikeSecret(html)) return null
      }
      const textHash = sha256(Buffer.from(normalizedText(text), 'utf8'))
      this.ensureUnchanged(sequence)
      this.ensurePrivacyUnchanged(preferences)
      if (this.isSuppressed(`text:${textHash}`)) return null
      const kind = classify(text)
      const title = kind === 'url' ? text : null
      return this.repository.insertOrBump({
        type: kind,
        title,
        content: text,
        html,
        contentHash: `text:${textHash}`,
        source: 'clipboard'
      })
    }

    if (items[0]!.types.includes('image/png')) {
      if (!preferences.captureImages) return null
      const blob = await items[0]!.getType('image/png')
      if (blob.size > (options.imageLimitBytes ?? 25 * 1024 * 1024)) return null
      const buffer = Buffer.from(await blob.arrayBuffer())
      const image = nativeImage.createFromBuffer(buffer)
      if (image.isEmpty()) throw new Error('Clipboard image could not be decoded')
      const bitmapHash = sha256(image.toBitmap())
      this.ensureUnchanged(sequence)
      if (this.isSuppressed(`image:${bitmapHash}`)) return null
      return withStorageLock(() => this.captureImage(image, bitmapHash, sequence, preferences))
    }

    return null
  }

  private async captureImage(image: NativeImage, bitmapHash: string, sequence: number, preferences: Preferences): Promise<Item> {
    this.ensureUnchanged(sequence)
    const png = image.toPNG()
    const assetsDir = join(app.getPath('userData'), 'assets')
    const thumbnailsDir = join(app.getPath('userData'), 'thumbs')
    await mkdir(assetsDir, { recursive: true })
    await mkdir(thumbnailsDir, { recursive: true })

    const changes: CaptureFileChange[] = []
    try {
      const linkedPaths = linkedStorageReferences(this.db)
      const assetPath = join(assetsDir, `${bitmapHash}.png`)
      await writeCaptureFile(assetPath, png, changes, linkedPaths)
      const thumbnail = image.resize({ width: 320 })
      const thumbPath = join(thumbnailsDir, `${bitmapHash}.png`)
      await writeCaptureFile(thumbPath, thumbnail.toPNG(), changes, linkedPaths)
      const size = (await stat(assetPath)).size
      this.ensureUnchanged(sequence)
      this.ensurePrivacyUnchanged(preferences)
      const input: ItemInput = {
        type: 'image',
        contentHash: `image:${bitmapHash}`,
        source: 'clipboard',
        assets: [{
          position: 0,
          storage: 'managed',
          path: assetPath,
          original_name: `${bitmapHash}.png`,
          mime: 'image/png',
          size_bytes: size,
          sha256: bitmapHash,
          width: image.getSize().width,
          height: image.getSize().height,
          thumb_path: thumbPath,
          caption: null
        }]
      }
      return this.repository.insertOrBump(input)
    } catch (error) {
      try { await rollbackCaptureFiles(changes) } catch {
        console.error('Could not roll back incomplete clipboard files')
        throw new Error('Could not roll back incomplete clipboard files')
      }
      throw error
    }
  }

  private async captureFiles(paths: string[], sequence: number, preferences: Preferences): Promise<Item | null> {
    this.ensureUnchanged(sequence)
    const hash = sha256(Buffer.from(paths.join('\0'), 'utf8'))
    if (this.isSuppressed(`file:${hash}`)) return null
    const assets: Array<Omit<ItemAsset, 'id' | 'item_id'>> = []
    let allImages = true
    for (const [position, path] of paths.entries()) {
      const info = await stat(path)
      allImages &&= info.isFile() && /\.(png|jpe?g|gif|webp|bmp)$/i.test(path)
      assets.push({
        position,
        storage: 'linked' as const,
        path,
        original_name: basename(path),
        mime: null,
        size_bytes: info.size,
        sha256: null,
        width: null,
        height: null,
        thumb_path: null,
        caption: null
      })
    }
    if (!assets.length) return null
    if (allImages ? !preferences.captureImages : !preferences.captureFiles) return null

    this.ensureUnchanged(sequence)
    const changes: CaptureFileChange[] = []
    try {
      if (allImages) {
        const linkedPaths = linkedStorageReferences(this.db)
        for (const asset of assets) linkedPaths.add(storageKey(asset.path))
        const thumbnailsDir = join(app.getPath('userData'), 'thumbs')
        await mkdir(thumbnailsDir, { recursive: true })
        for (const asset of assets) {
          const thumbnail = await nativeImage.createThumbnailFromPath(asset.path, { width: 320, height: 320 })
          if (thumbnail.isEmpty()) throw new Error('Could not create image thumbnail')
          const name = sha256(Buffer.from(asset.path, 'utf8'))
          const thumbPath = join(thumbnailsDir, `${name}.png`)
          await writeCaptureFile(thumbPath, thumbnail.toPNG(), changes, linkedPaths)
          asset.thumb_path = thumbPath
        }
        this.ensureUnchanged(sequence)
      }
      this.ensurePrivacyUnchanged(preferences)
      return this.repository.insertOrBump({
        type: allImages ? 'image' : 'file',
        title: assets.length === 1 ? assets[0]!.original_name : `${assets.length} files`,
        content: null,
        contentHash: allImages && assets.length > 1 ? `stack:${randomUUID()}` : `${allImages ? 'image' : 'file'}:${hash}`,
        source: 'clipboard',
        assets
      })
    } catch (error) {
      try { await rollbackCaptureFiles(changes) } catch {
        console.error('Could not roll back incomplete clipboard files')
        throw new Error('Could not roll back incomplete clipboard files')
      }
      throw error
    }
  }
}
