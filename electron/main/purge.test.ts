import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDb } from '../db/connection'
import { ItemsRepository } from '../db/items.repo'
import { purgeDeleted } from './purge'
import { reserveStoragePath } from './storage-lock'

describe('purge', () => {
  it('does not delete a managed path recorded as an original, even when both items are deleted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-purge-origin-'))
    const migrations = ['001_init.sql', '002_remove_code_items.sql', '003_original_paths.sql', '004_asset_pins.sql']
      .map((name) => readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', name), 'utf8'))
    const db = openDb(join(root, 'whelf.db'), migrations)
    try {
      mkdirSync(join(root, 'assets'))
      const original = join(root, 'assets', 'a'.repeat(64))
      const copy = join(root, 'assets', 'b'.repeat(64))
      writeFileSync(original, 'original')
      writeFileSync(copy, 'copy')
      const asset = {
        position: 0, storage: 'managed' as const, path: original, original_name: 'file.txt', mime: null,
        size_bytes: 8, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }
      const repo = new ItemsRepository(db)
      const owner = repo.insertOrBump({ type: 'file', contentHash: 'owner', assets: [asset] })
      const other = repo.insertOrBump({ type: 'file', contentHash: 'other', assets: [{ ...asset, path: copy, original_path: original }] })
      repo.delete([owner.id, other.id])
      await purgeDeleted(db, root, Date.now() + 60_001)
      expect(readFileSync(original, 'utf8')).toBe('original')
      expect(existsSync(copy)).toBe(false)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('keeps linked files and files referenced by live or still-undoable items', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-purge-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      mkdirSync(join(root, 'assets'))
      mkdirSync(join(root, 'thumbs'))
      const managed = join(root, 'assets', 'a'.repeat(64))
      const thumbnail = join(root, 'thumbs', `${'b'.repeat(64)}.png`)
      const linked = join(root, 'source.txt')
      for (const path of [managed, thumbnail, linked]) writeFileSync(path, 'keep')
      const asset = (path: string, storage: 'managed' | 'linked') => ({
        position: 0, storage, path, original_name: 'example.txt', mime: null,
        size_bytes: 4, sha256: null, width: null, height: null, thumb_path: thumbnail, caption: null
      })
      const repo = new ItemsRepository(db)
      const old = repo.insertOrBump({ type: 'file', contentHash: 'old', assets: [asset(managed, 'managed'), asset(linked, 'linked')] })
      const shared = repo.insertOrBump({ type: 'file', contentHash: 'shared', assets: [asset(managed, 'managed')] })
      const recent = repo.insertOrBump({ type: 'file', contentHash: 'recent', assets: [asset(managed, 'managed')] })
      repo.delete([old.id, recent.id])
      const now = Date.now()
      db.prepare('UPDATE items SET deleted_at = ? WHERE id = ?').run(now - 60_001, old.id)
      await purgeDeleted(db, root, now)
      expect(existsSync(managed)).toBe(true)
      expect(existsSync(thumbnail)).toBe(true)
      expect(readFileSync(linked, 'utf8')).toBe('keep')
      expect(repo.restore([recent.id]).restored).toEqual([recent.id])
      repo.delete([shared.id, recent.id])
      await purgeDeleted(db, root, now + 120_000)
      expect(existsSync(managed)).toBe(false)
      expect(existsSync(thumbnail)).toBe(false)
      expect(readFileSync(linked, 'utf8')).toBe('keep')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses to delete an out-of-storage managed path and leaves its row intact', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-purge-unsafe-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const path = join(root, 'original.txt')
      writeFileSync(path, 'original')
      const repo = new ItemsRepository(db)
      const item = repo.insertOrBump({ type: 'file', contentHash: 'unsafe', assets: [{
        position: 0, storage: 'managed', path, original_name: 'original.txt', mime: null,
        size_bytes: 8, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      repo.delete([item.id])
      await expect(purgeDeleted(db, root, Date.now() + 60_001)).rejects.toThrow('outside Whelf storage')
      expect(readFileSync(path, 'utf8')).toBe('original')
      expect(repo.restore([item.id]).restored).toEqual([item.id])
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not remove an asset reserved by an in-flight import', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-purge-reserved-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      mkdirSync(join(root, 'assets'))
      const path = join(root, 'assets', 'c'.repeat(64))
      writeFileSync(path, 'reserved')
      const repo = new ItemsRepository(db)
      const asset = {
        position: 0, storage: 'managed' as const, path, original_name: 'example.txt', mime: null,
        size_bytes: 8, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }
      const old = repo.insertOrBump({ type: 'file', contentHash: 'old', assets: [asset] })
      repo.delete([old.id])
      const release = reserveStoragePath(path)
      try {
        await purgeDeleted(db, root, Date.now() + 60_001)
        expect(readFileSync(path, 'utf8')).toBe('reserved')
        repo.insertOrBump({ type: 'file', contentHash: 'new', assets: [asset] })
      } finally {
        release()
      }
      expect(readFileSync(path, 'utf8')).toBe('reserved')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
