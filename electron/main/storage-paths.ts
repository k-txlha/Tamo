import { basename, dirname, join, resolve } from 'node:path'
import type Database from 'better-sqlite3'

export function storageKey(path: string): string {
  return resolve(path).toLowerCase()
}

export function isOwnedStoragePath(root: string, directory: 'assets' | 'thumbs', path: string): boolean {
  return storageKey(dirname(path)) === storageKey(join(root, directory)) &&
    (directory === 'assets' ? /^[a-f0-9]{64}(?:\.png)?$/i : /^[a-f0-9]{64}\.png$/i).test(basename(path))
}

export function linkedStorageReferences(db: Database.Database): Set<string> {
  const rows = db.prepare(`
    SELECT path FROM item_assets WHERE storage = 'linked'
    UNION SELECT original_path AS path FROM item_assets WHERE original_path IS NOT NULL
  `).all() as Array<{ path: string }>
  return new Set(rows.map((row) => storageKey(row.path)))
}
