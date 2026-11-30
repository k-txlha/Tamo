import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type Database from 'better-sqlite3'
import { ItemsRepository } from '../db/items.repo'
import { isSafeFilename } from './storage'
import { linkedStorageReferences, storageKey } from '../main/storage-paths'
import { withStorageLock } from '../main/storage-lock'

export interface PreparedDrag {
  ids: number[]
  paths: string[]
  text: string | null
  url: string | null
  stagingDirectory: string | null
  assetIds?: number[]
}

export class DragPreparationRequiresAction extends Error {}

async function sourceStat(path: string) {
  try {
    return await stat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error('File moved or deleted')
    throw error
  }
}

export async function prepareDrag(
  db: Database.Database, root: string, ids: number[], maxStagedBytes = Number.POSITIVE_INFINITY,
  assetIds?: number[]
): Promise<PreparedDrag> {
  if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id < 1) ||
    new Set(ids).size !== ids.length) throw new Error('Invalid drag selection')
  const repository = new ItemsRepository(db)
  const items = ids.map((id) => repository.get(id))
  if (items.some((item) => !item)) throw new Error('Item no longer exists')
  if (assetIds !== undefined) {
    const item = items[0]
    if (items.length !== 1 || !item || (item.type !== 'image' && item.type !== 'file') || !item.assets ||
      !assetIds.length || new Set(assetIds).size !== assetIds.length ||
      assetIds.some((id) => !Number.isSafeInteger(id) || id < 1 || !item.assets!.some((asset) => asset.id === id))) {
      throw new Error(item?.type === 'image' ? 'Invalid image selection' : 'Invalid file selection')
    }
    item.assets = item.assets.filter((asset) => assetIds.includes(asset.id))
  }
  const first = items[0]!
  if (items.length === 1 && first && first.type !== 'file' && first.type !== 'image') {
    if (first.content === null) throw new Error('Item has no text to drag')
    return { ids, paths: [], text: first.content, url: first.type === 'url' ? safeUrl(first.content) : null, stagingDirectory: null }
  }
  let stagedBytes = 0
  for (const item of items) {
    if (!item) throw new Error('Item no longer exists')
    if (item.type !== 'file' && item.type !== 'image') {
      stagedBytes += Buffer.byteLength(item.content ?? '', 'utf8') + 64
    } else {
      if (!item.assets?.length) throw new Error('Item has no files to drag')
      for (const asset of item.assets) {
        if (asset.storage === 'managed') stagedBytes += (await sourceStat(asset.path)).size
      }
    }
    if (stagedBytes > maxStagedBytes) throw new DragPreparationRequiresAction()
  }
  const folder = join(root, 'drag-temp', `${Date.now()}-${randomUUID()}`)
  const paths: string[] = []
  try {
    for (const [index, item] of items.entries()) {
      if (!item) throw new Error('Item no longer exists')
      const subfolder = join(folder, String(index))
      if (item.type !== 'file' && item.type !== 'image') {
        if (item.content === null) throw new Error('Item has no text to drag')
        await mkdir(subfolder, { recursive: true })
        const file = join(subfolder, `Whelf-${item.id}${item.type === 'url' ? '.url' : '.txt'}`)
        const content = item.type === 'url' ? `[InternetShortcut]\r\nURL=${safeUrl(item.content)}\r\n` : item.content
        await writeFile(file, content, { flag: 'wx' })
        paths.push(file)
        continue
      }
      if (!item.assets?.length) throw new Error('Item has no files to drag')
      for (const [assetIndex, asset] of item.assets.entries()) {
        const info = await sourceStat(asset.path)
        if (!info.isFile() && !info.isDirectory()) throw new Error('Unsupported file type')
        if (asset.storage === 'linked') {
          paths.push(asset.path)
        } else {
          if (!info.isFile()) throw new Error('Managed asset is not a file')
          if (!isSafeFilename(asset.original_name)) throw new Error('Invalid file name')
          const destinationDirectory = join(subfolder, String(assetIndex))
          await mkdir(destinationDirectory, { recursive: true })
          const destination = join(destinationDirectory, asset.original_name)
          await copyFile(asset.path, destination)
          paths.push(destination)
        }
      }
    }
    if (!paths.length) throw new Error('No files to drag')
    return { ids, paths, text: null, url: null, stagingDirectory: folder, assetIds }
  } catch (error) {
    try {
      await rm(folder, { recursive: true, force: true })
    } catch {
      console.error('Could not remove incomplete drag staging')
    }
    throw error
  }
}

function safeUrl(text: string): string {
  const candidate = text.startsWith('www.') ? `https://${text}` : text
  if (/\s/.test(candidate) || !URL.canParse(candidate)) throw new Error('Invalid URL for drag')
  const url = new URL(candidate)
  if (!['http:', 'https:', 'ftp:'].includes(url.protocol)) throw new Error('Invalid URL for drag')
  return candidate
}

export async function cleanOldDragStaging(root: string, db: Database.Database, now = Date.now()): Promise<void> {
  const directory = join(root, 'drag-temp')
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
    throw error
  }
  await withStorageLock(async () => {
    const protectedPaths = linkedStorageReferences(db)
    for (const entry of entries) {
      const match = /^(\d+)-[0-9a-f-]{36}$/i.exec(entry.name)
      if (!entry.isDirectory() || !match || Number(match[1]) > now - 24 * 60 * 60 * 1000) continue
      const path = join(directory, entry.name)
      const key = storageKey(path)
      if ([...protectedPaths].some((protectedPath) => protectedPath === key || protectedPath.startsWith(`${key}${sep}`))) continue
      await rm(path, { recursive: true, force: true })
    }
  })
}
