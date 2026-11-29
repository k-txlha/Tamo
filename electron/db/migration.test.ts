import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDb } from './connection'
import { ItemsRepository } from './items.repo'

describe('code removal migration', () => {
  it('deletes old code items including pins while preserving other items and indexes', () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-migration-'))
    const path = join(root, 'whelf.db')
    const init = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    let db = openDb(path, [init])
    try {
      const keep = new ItemsRepository(db).insertOrBump({ type: 'text', content: 'keep this', contentHash: 'keep' })
      db.prepare(`INSERT INTO items
        (type, content, content_hash, is_pinned, created_at, updated_at, last_used_at)
        VALUES ('code', 'old snippet', 'old-code', 1, 1, 1, 1)`).run()
      db.prepare("INSERT INTO items_fts (rowid, content) SELECT id, content FROM items WHERE type = 'code'").run()
      db.close()
      db = openDb(path, [init, removeCode])
      expect(db.pragma('user_version', { simple: true })).toBe(2)
      expect(db.prepare("SELECT count(*) AS count FROM items WHERE type = 'code'").get()).toEqual({ count: 0 })
      expect(new ItemsRepository(db).get(keep.id)?.content).toBe('keep this')
      expect(db.prepare("SELECT count(*) AS count FROM items_fts WHERE items_fts MATCH 'snippet'").get()).toEqual({ count: 0 })
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
