import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { defaultDatabasePath, openDb, userDataPath } from './connection'
import { ItemsRepository } from './items.repo'

describe('application data isolation', () => {
  it('creates a production database without touching another Whelf database', () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-app-data-'))
    const legacyPath = defaultDatabasePath(join(root, 'Whelf'))
    const legacy = openDb(legacyPath, ['CREATE TABLE items (id INTEGER PRIMARY KEY, contentHash TEXT)'])
    legacy.pragma('user_version = 7')
    legacy.close()
    try {
      const migrations = ['001_init.sql', '002_remove_code_items.sql', '003_original_paths.sql', '004_asset_pins.sql', '005_asset_pin_order.sql']
        .map((name) => readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', name), 'utf8'))
      const productionPath = defaultDatabasePath(userDataPath(root, false))
      const production = openDb(productionPath, migrations)
      try {
        expect(production.pragma('user_version', { simple: true })).toBe(5)
        expect(productionPath).not.toBe(defaultDatabasePath(userDataPath(root, true)))
      } finally {
        production.close()
      }

      const original = new Database(legacyPath, { readonly: true })
      try {
        expect(original.pragma('user_version', { simple: true })).toBe(7)
        expect(original.pragma('table_info(items)')).toEqual(expect.arrayContaining([
          expect.objectContaining({ name: 'contentHash' })
        ]))
      } finally {
        original.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('code removal migration', () => {
  it('upgrades old assets without inventing original paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-origin-migration-'))
    const path = join(root, 'whelf.db')
    const migrations = ['001_init.sql', '002_remove_code_items.sql', '003_original_paths.sql', '004_asset_pins.sql', '005_asset_pin_order.sql']
      .map((name) => readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', name), 'utf8'))
    let db = openDb(path, migrations.slice(0, 2))
    try {
      const item = db.prepare(`INSERT INTO items
        (type, content_hash, created_at, updated_at, last_used_at)
        VALUES ('file', 'legacy', 1, 1, 1)`).run()
      db.prepare(`INSERT INTO item_assets
        (item_id, position, storage, path, original_name, size_bytes)
        VALUES (?, 0, 'managed', ?, 'old.txt', 1)`).run(item.lastInsertRowid, join(root, 'managed'))
      db.close()
      db = openDb(path, migrations)
      expect(db.pragma('user_version', { simple: true })).toBe(5)
      expect(new ItemsRepository(db).get(Number(item.lastInsertRowid))?.assets?.[0]?.original_path).toBeNull()
      expect(new ItemsRepository(db).get(Number(item.lastInsertRowid))?.assets?.[0]?.is_pinned).toBe(0)
      expect(new ItemsRepository(db).get(Number(item.lastInsertRowid))?.assets?.[0]?.pin_order).toBeNull()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('deletes old code items including pins while preserving other items and indexes', () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-migration-'))
    const path = join(root, 'whelf.db')
    const init = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    let db = openDb(path, [init])
    try {
      const keep = db.prepare(`INSERT INTO items
        (type, content, content_hash, created_at, updated_at, last_used_at)
        VALUES ('text', 'keep this', 'keep', 1, 1, 1)`).run()
      db.prepare(`INSERT INTO items
        (type, content, content_hash, is_pinned, created_at, updated_at, last_used_at)
        VALUES ('code', 'old snippet', 'old-code', 1, 1, 1, 1)`).run()
      db.prepare("INSERT INTO items_fts (rowid, content) SELECT id, content FROM items WHERE type = 'code'").run()
      db.close()
      db = openDb(path, [init, removeCode])
      expect(db.pragma('user_version', { simple: true })).toBe(2)
      expect(db.prepare("SELECT count(*) AS count FROM items WHERE type = 'code'").get()).toEqual({ count: 0 })
      expect(new ItemsRepository(db).get(Number(keep.lastInsertRowid))?.content).toBe('keep this')
      expect(db.prepare("SELECT count(*) AS count FROM items_fts WHERE items_fts MATCH 'snippet'").get()).toEqual({ count: 0 })
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
