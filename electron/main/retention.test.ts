import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { defaultPreferences } from '../../shared/settings'
import { applyLimits, applyRetention, countExpired, planLimits } from './retention'

function setup(): Database.Database {
  const db = new Database(':memory:')
  db.exec(`
    CREATE TABLE items (id INTEGER PRIMARY KEY, is_pinned INTEGER, last_used_at INTEGER,
      updated_at INTEGER, title TEXT, content TEXT, html TEXT, comment TEXT, language TEXT,
      source TEXT, deleted_at INTEGER);
    CREATE TABLE item_assets (id INTEGER PRIMARY KEY, item_id INTEGER, storage TEXT, path TEXT,
      thumb_path TEXT, original_name TEXT, caption TEXT, is_pinned INTEGER NOT NULL DEFAULT 0);
  `)
  return db
}

describe('retention and limits', () => {
  it('expires only eligible unpinned items using last-used timestamps', () => {
    const db = setup()
    try {
      const add = db.prepare(`INSERT INTO items
        (id, is_pinned, last_used_at, updated_at, source, comment) VALUES (?, ?, ?, 0, ?, ?)`)
      const now = 10 * 86_400_000
      add.run(1, 0, 0, 'clipboard', null)
      add.run(2, 1, 0, 'clipboard', null)
      add.run(3, 0, 0, 'clipboard', 'keep')
      add.run(4, 0, 0, 'upload', null)
      add.run(5, 0, now, 'clipboard', null)
      add.run(6, 0, 0, 'clipboard', null)
      db.prepare('INSERT INTO item_assets (item_id, is_pinned) VALUES (6, 1)').run()
      expect(countExpired(db, defaultPreferences, now)).toBe(1)
      expect(applyRetention(db, defaultPreferences, now)).toEqual([1])
      expect((db.prepare('SELECT id FROM items WHERE deleted_at IS NULL ORDER BY id').all() as Array<{ id: number }>)
        .map((row) => row.id)).toEqual([2, 3, 4, 5, 6])
      expect(applyRetention(db, { ...defaultPreferences, retentionDays: null }, now)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('accounts for shared files once and removes the oldest eligible items', () => {
    const sizes = new Map([['shared', 60], ['other', 20]])
    const plan = planLimits([
      { id: 1, pinned: false, textBytes: 5, paths: ['shared'] },
      { id: 2, pinned: true, textBytes: 5, paths: ['shared'] },
      { id: 3, pinned: false, textBytes: 5, paths: ['other'] }
    ], sizes, 3, 70)
    expect(plan).toEqual({ removeIds: [1, 3], blocked: null })
    expect(planLimits([
      { id: 1, pinned: true, textBytes: 1, paths: ['shared'] },
      { id: 2, pinned: false, textBytes: 1, paths: ['other'] }
    ], sizes, 2, 60)).toEqual({ removeIds: [], blocked: 'protected-budget' })
    expect(planLimits([
      { id: 1, pinned: true, textBytes: 0, paths: [] },
      { id: 2, pinned: true, textBytes: 0, paths: [] },
      { id: 3, pinned: false, textBytes: 0, paths: [] }
    ], sizes, 1, 100)).toEqual({ removeIds: [3], blocked: 'protected-count' })
  })

  it('enforces limits without counting or modifying linked originals', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-limits-'))
    const db = setup()
    try {
      mkdirSync(join(root, 'assets'))
      const managed = join(root, 'assets', 'a'.repeat(64))
      const linked = join(root, 'original.txt')
      writeFileSync(managed, 'managed')
      writeFileSync(linked, 'user original')
      db.prepare(`INSERT INTO items
        (id, is_pinned, last_used_at, updated_at, source) VALUES (?, ?, ?, 0, 'clipboard')`).run(1, 0, 1)
      db.prepare(`INSERT INTO items
        (id, is_pinned, last_used_at, updated_at, source) VALUES (?, ?, ?, 0, 'clipboard')`).run(2, 1, 2)
      db.prepare("INSERT INTO item_assets VALUES (?, ?, ?, ?, NULL, '', NULL, 0)").run(1, 1, 'linked', linked)
      db.prepare("INSERT INTO item_assets VALUES (?, ?, ?, ?, NULL, '', NULL, 0)").run(2, 2, 'managed', managed)
      const tooSmall = { ...defaultPreferences, maxItems: 1, budgetBytes: 6 }
      expect(await applyLimits(db, root, tooSmall, () => tooSmall, 100))
        .toEqual({ removeIds: [], blocked: 'protected-budget' })
      expect((db.prepare('SELECT deleted_at FROM items WHERE id = 1').get() as { deleted_at: number | null }).deleted_at).toBeNull()
      const settings = { ...defaultPreferences, maxItems: 1, budgetBytes: 7 }
      const result = await applyLimits(db, root, settings, () => settings, 100)
      expect(result.removeIds).toEqual([1])
      expect(readFileSync(linked, 'utf8')).toBe('user original')
      expect(readFileSync(managed, 'utf8')).toBe('managed')
      expect((db.prepare('SELECT deleted_at FROM items WHERE id = 2').get() as { deleted_at: number | null }).deleted_at).toBeNull()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not delete items if settings change during accounting', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-limits-'))
    const db = setup()
    try {
      db.prepare(`INSERT INTO items
        (id, is_pinned, last_used_at, updated_at, source) VALUES (1, 0, 1, 0, 'clipboard')`).run()
      const settings = { ...defaultPreferences, maxItems: 0 }
      await expect(applyLimits(db, root, settings, () => ({ ...settings, maxItems: 2 })))
        .rejects.toThrow('History or settings changed')
      expect((db.prepare('SELECT deleted_at FROM items WHERE id = 1').get() as { deleted_at: number | null }).deleted_at).toBeNull()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('protects a group that contains a pinned member from storage limits', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-member-limits-'))
    const db = setup()
    try {
      db.prepare(`INSERT INTO items
        (id, is_pinned, last_used_at, updated_at, source) VALUES (1, 0, 1, 0, 'clipboard')`).run()
      db.prepare(`INSERT INTO item_assets (item_id, storage, path, original_name, is_pinned)
        VALUES (1, 'linked', '', '', 1)`).run()
      const settings = { ...defaultPreferences, maxItems: 0 }
      await expect(applyLimits(db, root, settings, () => settings))
        .resolves.toEqual({ removeIds: [], blocked: 'protected-count' })
      expect((db.prepare('SELECT deleted_at FROM items WHERE id = 1').get() as { deleted_at: number | null }).deleted_at).toBeNull()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
