import { createHash, randomUUID } from 'node:crypto'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { nativeImage } from 'electron'
import type { BrowserWindow } from 'electron'
import type Database from 'better-sqlite3'
import { classify } from '../../shared/classify'
import type { Item, ItemAsset, ItemInput } from '../../shared/types'
import { ItemsRepository } from '../db/items.repo'
import { normalizedText, sha256 } from '../clipboard/capture'
import { copyManagedFile, MANAGED_LIMIT } from './storage'
import { reserveStoragePath, withStorageLock } from '../main/storage-lock'
import { linkedStorageReferences, storageKey } from '../main/storage-paths'

type AssetInput = Omit<ItemAsset, 'id' | 'item_id'>

export class IngestService {
  private readonly items: ItemsRepository

  constructor(
    private readonly db: Database.Database,
    private readonly root: string,
    private readonly window: BrowserWindow,
    private readonly getCopyLimit: () => number = () => MANAGED_LIMIT
  ) {
    this.items = new ItemsRepository(db)
  }

  text(text: string): Item {
    if (!text || Buffer.byteLength(text, 'utf8') > 2 * 1024 * 1024) throw new Error('Dropped text is empty or too large')
    const type = classify(text)
    const item = this.items.insertOrBump({
      type, content: text, title: type === 'url' ? text : null,
      contentHash: `text:${sha256(Buffer.from(normalizedText(text), 'utf8'))}`, source: 'drop'
    })
    this.window.webContents.send('items:changed', item.id)
    return item
  }

  async files(
    paths: string[],
    source: 'drop' | 'upload',
    allowLargeCopies: ReadonlySet<string> = new Set(),
    finalize?: (items: Item[]) => void,
    copyLimit = this.getCopyLimit(),
    allowLargeLinks: ReadonlySet<string> = new Set(),
    groupUpload = false,
    unavailableOrigins: ReadonlySet<string> = new Set()
  ): Promise<Item[]> {
    const releases: Array<() => void> = []
    try {
      return await this.ingestFiles(paths, source, allowLargeCopies, allowLargeLinks, releases, copyLimit, finalize, groupUpload, unavailableOrigins)
    } finally {
      for (const release of releases) release()
    }
  }

  private async ingestFiles(
    paths: string[],
    source: 'drop' | 'upload',
    allowLargeCopies: ReadonlySet<string>,
    allowLargeLinks: ReadonlySet<string>,
    releases: Array<() => void>,
    copyLimit: number,
    finalize?: (items: Item[]) => void,
    groupUpload = false,
    unavailableOrigins: ReadonlySet<string> = new Set()
  ): Promise<Item[]> {
    const inputs: ItemInput[] = []
    const sourcePaths = new Set(paths.map(storageKey))
    const protectLinkedSources = (destination: string): void => {
      const key = storageKey(destination)
      if (sourcePaths.has(key) || linkedStorageReferences(this.db).has(key)) {
        throw new Error('Cannot overwrite a linked original or input file')
      }
    }
    for (const [index, path] of paths.entries()) {
      if (!isAbsolute(path)) throw new Error('Dropped file path must be absolute')
      const info = await stat(path)
      if (!info.isFile() && !info.isDirectory()) throw new Error('Unsupported file type')
      if (source === 'upload' && info.isFile() && info.size > copyLimit &&
        !allowLargeCopies.has(path) && !allowLargeLinks.has(path)) {
        throw new Error('File exceeds the managed-copy limit; retry the upload')
      }
      const managed = info.isFile() && !allowLargeLinks.has(path) &&
        (info.size <= copyLimit || allowLargeCopies.has(path))
      let lastUpdate = 0
      const copy = managed ? await copyManagedFile(path, join(this.root, 'assets'), (copied, total) => {
        const now = Date.now()
        if (copied === total || now - lastUpdate >= 100) {
          lastUpdate = now
          this.window.webContents.send('ingest:progress', { index, count: paths.length, copied, total })
        }
      }, allowLargeCopies.has(path) ? Number.POSITIVE_INFINITY : copyLimit,
      (destination) => {
        protectLinkedSources(destination)
        releases.push(reserveStoragePath(destination))
      }) : null
      const image = info.isFile() && /\.(png|jpe?g|gif|webp|bmp)$/i.test(path)
      let thumbPath: string | null = null
      if (image) {
        const thumbnail = await nativeImage.createThumbnailFromPath(path, { width: 320, height: 320 })
        if (thumbnail.isEmpty()) throw new Error('Could not create image thumbnail')
        const thumbName = createHash('sha256').update(copy?.sha256 ?? path).digest('hex')
        const thumbs = join(this.root, 'thumbs')
        await mkdir(thumbs, { recursive: true })
        thumbPath = join(thumbs, `${thumbName}.png`)
        await withStorageLock(async () => {
          protectLinkedSources(thumbPath!)
          releases.push(reserveStoragePath(thumbPath!))
          await writeFile(thumbPath!, thumbnail.toPNG())
        })
      }
      const asset: AssetInput = {
        position: 0, storage: managed ? 'managed' : 'linked', path: copy?.path ?? path,
        original_path: managed && !unavailableOrigins.has(path) &&
          (() => {
            const fromStaging = relative(join(this.root, 'drag-temp'), path)
            return fromStaging === '..' || fromStaging.startsWith(`..${sep}`) || isAbsolute(fromStaging)
          })() ? path : null,
        original_name: basename(path), mime: null, size_bytes: copy?.size ?? info.size,
        sha256: copy?.sha256 ?? null, width: null, height: null, thumb_path: thumbPath, caption: null
      }
      const hash = managed ? `managed:${image ? 'image' : 'file'}:${copy!.sha256}`
        : `${image ? 'image' : 'file'}:${sha256(Buffer.from(path, 'utf8'))}`
      const input = {
        type: image ? 'image' : 'file', title: asset.original_name, contentHash: hash,
        source, assets: [asset]
      } satisfies ItemInput
      inputs.push(input)
    }
    const result = await withStorageLock(async () => this.db.transaction(() => {
      const imported = groupUpload && source === 'upload' && inputs.length > 1
        ? [this.items.insertProtected({
          type: inputs.every((input) => input.type === 'image') ? 'image' : 'file',
          title: `${inputs.length} files`,
          contentHash: `stack:${randomUUID()}`,
          source: 'upload',
          assets: inputs.flatMap((input) => {
            if (!input.assets?.length) throw new Error('Uploaded file has no asset')
            return input.assets
          }).map((asset, position) => ({ ...asset, position }))
        })]
        : inputs.map((input) =>
          source === 'upload' ? this.items.insertProtected(input) : this.items.insertOrBump(input))
      finalize?.(imported)
      return imported
    })())
    for (const item of result) this.window.webContents.send('items:changed', item.id)
    return result
  }
}
