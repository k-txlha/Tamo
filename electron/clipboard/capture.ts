import { createHash, randomUUID } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, clipboard, nativeImage, type NativeImage } from 'electron'
import type Database from 'better-sqlite3'
import { classify } from '../../shared/classify'
import type { Item, ItemAsset, ItemInput } from '../../shared/types'
import { ItemsRepository } from '../db/items.repo'
import { readFileDropListNative } from '../native/fileDrop'
import { clipboardOwnerPath, GetClipboardSequenceNumber, hasPrivateClipboardFormat, hwndOf } from '../native/win32'
import type { BrowserWindow } from 'electron'

export interface CaptureOptions {
  textLimitBytes?: number
  imageLimitBytes?: number
  paused?: boolean
}

export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

export function normalizedText(text: string): string {
  return text.replace(/\r\n?/g, '\n').normalize('NFC')
}

export class ClipboardCapture {
  private readonly selfHashes = new Map<string, number>()
  private readonly pauseReasons = new Set<'user' | 'lock' | 'suspend'>()
  private readonly repository: ItemsRepository

  constructor(
    private readonly db: Database.Database,
    private readonly window: BrowserWindow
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

  async capture(options: CaptureOptions = {}): Promise<Item | null> {
    if (options.paused || this.pauseReasons.size > 0) return null
    const sequence = GetClipboardSequenceNumber()
    if (hasPrivateClipboardFormat()) return null
    const excludedSetting = this.repository.settingsGet().excludedApps
    if (excludedSetting !== undefined) {
      const excluded: unknown = JSON.parse(excludedSetting)
      if (!Array.isArray(excluded) || !excluded.every((value) => typeof value === 'string')) {
        throw new Error('Invalid excluded app settings')
      }
      if (excluded.length) {
        const owner = clipboardOwnerPath()
        if (!owner) throw new Error('Could not identify clipboard source')
        if (excluded.some((name) => name.toLowerCase() === basename(owner).toLowerCase())) return null
      }
    }
    this.ensureUnchanged(sequence)

    const files = readFileDropListNative(hwndOf(this.window))
    if (files && files.length) {
      this.ensureUnchanged(sequence)
      return this.captureFiles(files, sequence)
    }

    const items = await clipboard.read()
    if (!items.length) return null

    if (items[0]!.types.includes('text/plain')) {
      const blob = await items[0]!.getType('text/plain')
      const text = await blob.text()
      if (!text) return null
      if (Buffer.byteLength(text, 'utf8') > (options.textLimitBytes ?? 2 * 1024 * 1024)) return null
      let html: string | undefined
      if (items[0]!.types.includes('text/html')) {
        const htmlBlob = await items[0]!.getType('text/html')
        if (htmlBlob.size > (options.textLimitBytes ?? 2 * 1024 * 1024)) {
          throw new Error('Clipboard HTML exceeds size limit')
        }
        html = await htmlBlob.text()
      }
      const textHash = sha256(Buffer.from(normalizedText(text), 'utf8'))
      this.ensureUnchanged(sequence)
      if (this.isSuppressed(`text:${textHash}`)) return null
      const kind = classify(text)
      const type = kind === 'url' ? 'url' : kind === 'color' ? 'color' : kind === 'code' ? 'code' : 'text'
      const title = kind === 'url' ? text : null
      return this.repository.insertOrBump({
        type,
        title,
        content: text,
        html,
        contentHash: `text:${textHash}`,
        source: 'clipboard'
      })
    }

    if (items[0]!.types.includes('image/png')) {
      const blob = await items[0]!.getType('image/png')
      if (blob.size > (options.imageLimitBytes ?? 25 * 1024 * 1024)) return null
      const buffer = Buffer.from(await blob.arrayBuffer())
      const image = nativeImage.createFromBuffer(buffer)
      if (image.isEmpty()) throw new Error('Clipboard image could not be decoded')
      const bitmapHash = sha256(image.toBitmap())
      this.ensureUnchanged(sequence)
      if (this.isSuppressed(`image:${bitmapHash}`)) return null
      return this.captureImage(image, bitmapHash, sequence)
    }

    return null
  }

  private async captureImage(image: NativeImage, bitmapHash: string, sequence: number): Promise<Item> {
    const png = image.toPNG()
    const assetsDir = join(app.getPath('userData'), 'assets')
    const thumbnailsDir = join(app.getPath('userData'), 'thumbs')
    await mkdir(assetsDir, { recursive: true })
    await mkdir(thumbnailsDir, { recursive: true })

    const assetPath = join(assetsDir, `${bitmapHash}.png`)
    await writeFile(assetPath, png)
    const thumbnail = image.resize({ width: 320 })
    const thumbPath = join(thumbnailsDir, `${bitmapHash}.png`)
    await writeFile(thumbPath, thumbnail.toPNG())
    const size = (await stat(assetPath)).size
    this.ensureUnchanged(sequence)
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
  }

  private async captureFiles(paths: string[], sequence: number): Promise<Item | null> {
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

    this.ensureUnchanged(sequence)
    if (allImages) {
      const thumbnailsDir = join(app.getPath('userData'), 'thumbs')
      await mkdir(thumbnailsDir, { recursive: true })
      for (const asset of assets) {
        const thumbnail = await nativeImage.createThumbnailFromPath(asset.path, { width: 320, height: 320 })
        if (thumbnail.isEmpty()) throw new Error('Could not create image thumbnail')
        const name = sha256(Buffer.from(asset.path, 'utf8'))
        const thumbPath = join(thumbnailsDir, `${name}.png`)
        await writeFile(thumbPath, thumbnail.toPNG())
        asset.thumb_path = thumbPath
      }
      this.ensureUnchanged(sequence)
    }
    return this.repository.insertOrBump({
      type: allImages ? 'image' : 'file',
      title: assets.length === 1 ? assets[0]!.original_name : `${assets.length} files`,
      content: null,
      contentHash: allImages && assets.length > 1 ? `stack:${randomUUID()}` : `${allImages ? 'image' : 'file'}:${hash}`,
      source: 'clipboard',
      assets
    })
  }
}
