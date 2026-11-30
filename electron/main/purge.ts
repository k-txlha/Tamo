import { lstat, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import type Database from 'better-sqlite3'
import { isStoragePathReserved, withStorageLock } from './storage-lock'
import { isOwnedStoragePath, storageKey } from './storage-paths'

interface AssetPaths {
  storage: 'managed' | 'linked'
  path: string
  thumb_path: string | null
  original_path: string | null
}

export async function purgeDeleted(db: Database.Database, root: string, now = Date.now()): Promise<void> {
  await withStorageLock(async () => {
    const candidates = (() => {
      const assets = db.prepare(`
        SELECT a.storage, a.path, a.thumb_path, a.original_path FROM item_assets a
        JOIN items i ON i.id = a.item_id WHERE i.deleted_at IS NOT NULL AND i.deleted_at <= ?
      `).all(now - 60_000) as AssetPaths[]
      for (const asset of assets) {
        if (asset.storage === 'managed' && !isOwnedStoragePath(root, 'assets', asset.path)) {
          throw new Error('Cannot purge a managed asset outside Whelf storage')
        }

        if (asset.thumb_path && !isOwnedStoragePath(root, 'thumbs', asset.thumb_path)) {
          throw new Error('Cannot purge a thumbnail outside Whelf storage')
        }
      }
      const remaining = db.prepare(`
        SELECT a.storage, a.path, a.thumb_path, a.original_path FROM item_assets a JOIN items i ON i.id = a.item_id
        WHERE i.deleted_at IS NULL OR i.deleted_at > ?
      `).all(now - 60_000) as AssetPaths[]
      const references = new Set(remaining.flatMap((asset) =>
        [storageKey(asset.path), ...(asset.thumb_path ? [storageKey(asset.thumb_path)] : [])]))
      for (const asset of [...assets, ...remaining]) {
        if (asset.original_path) references.add(storageKey(asset.original_path))
        if (asset.storage === 'linked') references.add(storageKey(asset.path))
      }
      const paths = assets.flatMap((asset) =>
        [...(asset.storage === 'managed' ? [asset.path] : []), ...(asset.thumb_path ? [asset.thumb_path] : [])])
      return [...new Map(paths.filter((path) => !references.has(storageKey(path)) && !isStoragePathReserved(path))
        .map((path) => [storageKey(path), path])).values()]
    })()
    for (const path of candidates) {
      try {
        const directory = await lstat(dirname(path))
        if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('Unsafe Whelf storage directory')
        const file = await lstat(path)
        if (!file.isFile() || file.isSymbolicLink()) throw new Error('Unsafe Whelf managed file')
        await unlink(path)
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue
        throw error
      }
    }
    db.prepare('DELETE FROM items WHERE deleted_at IS NOT NULL AND deleted_at <= ?').run(now - 60_000)
  })
}

export function createPurgeScheduler(
  db: Database.Database,
  root: string,
  reportError: (error: unknown) => void
): { schedule: () => void; stop: () => void } {
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  let running = false
  const schedule = (): void => {
    if (stopped || running) return
    clearTimeout(timer)
    const row = db.prepare('SELECT min(deleted_at) AS oldest FROM items WHERE deleted_at IS NOT NULL')
      .get() as { oldest: number | null }
    if (row.oldest === null) return
    timer = setTimeout(() => {
      running = true
      void purgeDeleted(db, root).then(() => {
        running = false
        schedule()
      }).catch((error: unknown) => {
        running = false
        reportError(error)
      })
    }, Math.max(0, row.oldest + 60_000 - Date.now()))
  }
  schedule()
  return {
    schedule,
    stop: () => { stopped = true; clearTimeout(timer) }
  }
}
