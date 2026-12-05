import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { openDb } from '../db/connection'
import { ItemsRepository } from '../db/items.repo'
import { exportBackup, importBackup } from './backup'

const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
const assetPinOrder = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '005_asset_pin_order.sql'), 'utf8')

describe('folder backup', () => {
  it('merges history and managed files while preserving conflicts and linked originals', async () => {
    const base = mkdtempSync(join(tmpdir(), 'whelf-backup-'))
    const source = join(base, 'source')
    const target = join(base, 'target')
    const folder = join(base, 'backup')
    const from = openDb(join(source, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    const to = openDb(join(target, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      mkdirSync(join(source, 'assets'))
      const managed = join(source, 'assets', 'a'.repeat(64))
      const linked = join(base, 'original.txt')
      writeFileSync(managed, 'managed file')
      writeFileSync(linked, 'original file')
      const repo = new ItemsRepository(from)
      const copied = repo.insertOrBump({ type: 'text', content: 'backup text', contentHash: 'text:shared' })
      repo.pin(copied.id, true)
      const saved = repo.insertOrBump({
        type: 'file', contentHash: 'file:managed', assets: [{
          position: 0, storage: 'managed', path: managed, original_path: linked, original_name: 'saved.txt',
          mime: null, size_bytes: 12, sha256: 'a'.repeat(64), width: null, height: null,
          thumb_path: null, caption: null, is_pinned: 1
        }]
      })

      repo.pin(saved.id, true)
      from.prepare('UPDATE item_assets SET pin_order = 3 WHERE item_id = ?').run(saved.id)
      repo.insertOrBump({
        type: 'file', contentHash: 'file:linked', assets: [{
          position: 0, storage: 'linked', path: linked, original_name: 'original.txt',
          mime: null, size_bytes: 13, sha256: null, width: null, height: null,
          thumb_path: null, caption: null
        }]
      })
      const existing = new ItemsRepository(to).insertOrBump({
        type: 'text', content: 'existing text', contentHash: 'text:shared'
      })
      from.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('example', 'backup')
      to.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('example', 'current')
      await exportBackup(from, source, folder)
      expect(await importBackup(to, target, folder)).toEqual({ imported: 2, conflicts: 1, skippedCode: 0 })
      expect(new ItemsRepository(to).get(existing.id)?.content).toBe('existing text')
      expect(to.prepare('SELECT value FROM settings WHERE key = ?').get('example')).toEqual({ value: 'current' })
      const restored = new ItemsRepository(to).list(null)
      expect(restored.find((item) => item.content_hash === 'file:managed')?.is_pinned).toBe(1)
      expect(restored.find((item) => item.content_hash === 'file:managed')?.assets?.[0]?.original_path).toBe(linked)
      expect(restored.find((item) => item.content_hash === 'file:managed')?.assets?.[0]?.is_pinned).toBe(1)
      expect(restored.find((item) => item.content_hash === 'file:managed')?.assets?.[0]?.pin_order).toBe(3)
      expect(new ItemsRepository(to).listCards(null, 'saved', 50, 0).total).toBe(1)
      expect(restored.find((item) => item.content_hash === 'file:linked')?.assets?.[0]?.path).toBe(linked)
      expect(readFileSync(linked, 'utf8')).toBe('original file')
      expect(readFileSync(join(target, 'assets', 'a'.repeat(64)), 'utf8')).toBe('managed file')
    } finally {
      from.close()
      to.close()
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('reports skipped code from legacy backups without changing current history', async () => {
    const base = mkdtempSync(join(tmpdir(), 'whelf-old-backup-'))
    const from = openDb(join(base, 'source', 'whelf.db'), [migration])
    const to = openDb(join(base, 'target', 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      from.prepare(`INSERT INTO items
        (type, content, content_hash, created_at, updated_at, last_used_at)
        VALUES ('code', 'old snippet', 'legacy', 1, 1, 1)`).run()
      const keep = new ItemsRepository(to).insertOrBump({ type: 'text', content: 'keep', contentHash: 'keep' })
      const folder = join(base, 'backup')
      await exportBackup(from, join(base, 'source'), folder)
      await expect(importBackup(to, join(base, 'target'), folder)).resolves.toEqual({ imported: 0, conflicts: 0, skippedCode: 1 })
      expect(new ItemsRepository(to).get(keep.id)?.content).toBe('keep')
      expect(new ItemsRepository(to).list(null)).toHaveLength(1)
    } finally {
      from.close()
      to.close()
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('imports version 2 assets without inventing their original locations', async () => {
    const base = mkdtempSync(join(tmpdir(), 'whelf-legacy-asset-'))
    const source = join(base, 'source')
    const target = join(base, 'target')
    const from = openDb(join(source, 'whelf.db'), [migration, removeCode])
    const to = openDb(join(target, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      mkdirSync(join(source, 'assets'))
      const path = join(source, 'assets', 'c'.repeat(64))
      writeFileSync(path, 'legacy')
      const item = from.prepare(`INSERT INTO items
        (type, content_hash, created_at, updated_at, last_used_at)
        VALUES ('file', 'legacy-file', 1, 1, 1)`).run()
      from.prepare(`INSERT INTO item_assets
        (item_id, position, storage, path, original_name, size_bytes)
        VALUES (?, 0, 'managed', ?, 'legacy.txt', 6)`).run(item.lastInsertRowid, path)
      const folder = join(base, 'backup')
      await exportBackup(from, source, folder)
      await importBackup(to, target, folder)
      expect(new ItemsRepository(to).list(null)[0]?.assets?.[0]?.original_path).toBeNull()
    } finally {
      from.close()
      to.close()
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('rejects managed path escapes and conflicting destination files without overwriting them', async () => {
    const base = mkdtempSync(join(tmpdir(), 'whelf-backup-'))
    const source = join(base, 'source')
    const target = join(base, 'target')
    const folder = join(base, 'backup')
    const from = openDb(join(source, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    const to = openDb(join(target, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      mkdirSync(join(source, 'assets'))
      const name = 'b'.repeat(64)
      const managed = join(source, 'assets', name)
      writeFileSync(managed, 'backup content')
      new ItemsRepository(from).insertOrBump({
        type: 'file', contentHash: 'file:one', assets: [{
          position: 0, storage: 'managed', path: managed, original_name: 'one.txt',
          mime: null, size_bytes: 14, sha256: name, width: null, height: null,
          thumb_path: null, caption: null
        }]
      })
      await exportBackup(from, source, folder)
      const snapshot = new Database(join(folder, 'whelf.db'))
      snapshot.prepare('UPDATE item_assets SET path = ?').run('..\\outside')
      snapshot.close()
      await expect(importBackup(to, target, folder)).rejects.toThrow('unsafe managed path')
      const repaired = new Database(join(folder, 'whelf.db'))
      repaired.prepare('UPDATE item_assets SET path = ?').run(join('assets', name))
      repaired.close()
      mkdirSync(join(target, 'assets'))
      const collision = join(target, 'assets', name)
      writeFileSync(collision, 'existing content')
      await expect(importBackup(to, target, folder)).rejects.toThrow('conflicts with existing storage')
      expect(readFileSync(collision, 'utf8')).toBe('existing content')
      expect(new ItemsRepository(to).list(null)).toEqual([])
      new ItemsRepository(to).insertOrBump({
        type: 'file', contentHash: 'linked:one', assets: [{
          position: 0, storage: 'linked', path: collision, original_name: 'linked.txt',
          mime: null, size_bytes: 16, sha256: null, width: null, height: null,
          thumb_path: null, caption: null
        }]
      })
      await expect(importBackup(to, target, folder)).rejects.toThrow('conflicts with a linked original')
      expect(readFileSync(collision, 'utf8')).toBe('existing content')
      expect(new ItemsRepository(to).list(null)).toHaveLength(1)
    } finally {
      from.close()
      to.close()
      rmSync(base, { recursive: true, force: true })
    }
  })
})
