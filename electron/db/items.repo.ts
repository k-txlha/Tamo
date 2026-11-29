import type Database from 'better-sqlite3'
import type { Item, ItemAsset, ItemInput, ItemType } from '../../shared/types'

function reindex(db: Database.Database, id: number): void {
  db.prepare('DELETE FROM items_fts WHERE rowid = ?').run(id)
  db.prepare(`
    INSERT INTO items_fts (rowid, title, content, comment, filenames)
    SELECT i.id, i.title, i.content, i.comment,
      (SELECT group_concat(a.original_name || ' ' || coalesce(a.caption,''), ' ')
       FROM item_assets a WHERE a.item_id = i.id)
    FROM items i WHERE i.id = ?
  `).run(id)
}

function assetsFor(db: Database.Database, itemId: number): ItemAsset[] {
  return db.prepare(
    'SELECT * FROM item_assets WHERE item_id = ? ORDER BY position ASC'
  ).all(itemId) as ItemAsset[]
}

export class ItemsRepository {
  constructor(private readonly db: Database.Database) {}

  list(type: ItemType | null, limit = 50, offset = 0): Item[] {
    const rows = this.db.prepare(`
      SELECT * FROM items
      WHERE deleted_at IS NULL AND (? IS NULL OR type = ?)
      ORDER BY is_pinned DESC,
        CASE WHEN is_pinned = 1 THEN pin_order END ASC,
        last_used_at DESC
      LIMIT ? OFFSET ?
    `).all(type, type, limit, offset) as Item[]
    return rows.map((row) => ({ ...row, assets: assetsFor(this.db, row.id) }))
  }

  search(query: string, type: ItemType | null, limit = 100): Item[] {
    const trimmed = query.trim()
    if (!trimmed) return this.list(type, limit, 0)

    if (trimmed.length < 3) {
      const pattern = `%${trimmed.replaceAll('%', '\\%').replaceAll('_', '\\_')}%`
      const rows = this.db.prepare(`
        SELECT * FROM items
        WHERE deleted_at IS NULL
          AND (? IS NULL OR type = ?)
          AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' OR comment LIKE ? ESCAPE '\\')
        ORDER BY is_pinned DESC, last_used_at DESC
        LIMIT ?
      `).all(type, type, pattern, pattern, pattern, limit) as Item[]
      return rows.map((row) => ({ ...row, assets: assetsFor(this.db, row.id) }))
    }

    const ftsQuery = `"${trimmed.replaceAll('"', '""')}"`
    const rows = this.db.prepare(`
      SELECT i.* FROM items_fts f
      JOIN items i ON i.id = f.rowid
      WHERE items_fts MATCH ?
        AND i.deleted_at IS NULL
        AND (? IS NULL OR i.type = ?)
      ORDER BY i.is_pinned DESC, bm25(items_fts)
      LIMIT ?
    `).all(ftsQuery, type, type, limit) as Item[]
    return rows.map((row) => ({ ...row, assets: assetsFor(this.db, row.id) }))
  }

  get(id: number): Item | null {
    const row = this.db.prepare(
      'SELECT * FROM items WHERE id = ? AND deleted_at IS NULL'
    ).get(id) as Item | undefined
    return row ? { ...row, assets: assetsFor(this.db, row.id) } : null
  }

  insertOrBump(input: ItemInput): Item {
    const now = Date.now()
    return this.db.transaction(() => {
      const existing = this.db.prepare(
        'SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL'
      ).get(input.contentHash) as { id: number } | undefined

      if (existing) {
        this.db.prepare(`
          UPDATE items
          SET last_used_at = ?, use_count = use_count + 1, updated_at = ?
          WHERE id = ?
        `).run(now, now, existing.id)
        reindex(this.db, existing.id)
        return this.get(existing.id)!
      }

      const result = this.db.prepare(`
        INSERT INTO items (
          type, title, content, html, comment, language, content_hash, source,
          is_pinned, is_sensitive, use_count, created_at, updated_at, last_used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)
      `).run(
        input.type,
        input.title ?? null,
        input.content ?? null,
        input.html ?? null,
        input.comment ?? null,
        input.language ?? null,
        input.contentHash,
        input.source ?? 'clipboard',
        input.isSensitive ? 1 : 0,
        now,
        now,
        now
      )

      const id = Number(result.lastInsertRowid)
      const insertAsset = this.db.prepare(`
        INSERT INTO item_assets (
          item_id, position, storage, path, original_name, mime, size_bytes,
          sha256, width, height, thumb_path, caption
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)

      for (const [position, asset] of (input.assets ?? []).entries()) {
        insertAsset.run(
          id,
          asset.position ?? position,
          asset.storage,
          asset.path,
          asset.original_name,
          asset.mime,
          asset.size_bytes,
          asset.sha256,
          asset.width,
          asset.height,
          asset.thumb_path,
          asset.caption
        )
      }

      reindex(this.db, id)
      return this.get(id)!
    })()
  }

  update(id: number, changes: Partial<ItemInput>): Item | null {
    const allowed = this.get(id)
    if (!allowed) return null

    return this.db.transaction(() => {
      const now = Date.now()
      this.db.prepare(`
        UPDATE items SET
          type = coalesce(?, type),
          title = coalesce(?, title),
          content = coalesce(?, content),
          html = coalesce(?, html),
          comment = coalesce(?, comment),
          language = coalesce(?, language),
          content_hash = coalesce(?, content_hash),
          is_sensitive = coalesce(?, is_sensitive),
          updated_at = ?,
          last_used_at = ?
        WHERE id = ? AND deleted_at IS NULL
      `).run(
        changes.type ?? null,
        changes.title ?? null,
        changes.content ?? null,
        changes.html ?? null,
        changes.comment ?? null,
        changes.language ?? null,
        changes.contentHash ?? null,
        changes.isSensitive === undefined ? null : changes.isSensitive ? 1 : 0,
        now,
        now,
        id
      )
      reindex(this.db, id)
      return this.get(id)
    })()
  }

  pin(id: number, pinned: boolean): Item | null {
    return this.db.transaction(() => {
      if (!pinned) {
        this.db.prepare(
          'UPDATE items SET is_pinned = 0, pin_order = NULL, updated_at = ? WHERE id = ?'
        ).run(Date.now(), id)
      } else {
        const max = this.db.prepare(
          'SELECT coalesce(max(pin_order), -1) + 1 AS next FROM items WHERE is_pinned = 1'
        ).get() as { next: number }
        this.db.prepare(
          'UPDATE items SET is_pinned = 1, pin_order = ?, updated_at = ? WHERE id = ?'
        ).run(max.next, Date.now(), id)
      }
      reindex(this.db, id)
      return this.get(id)
    })()
  }

  delete(ids: number[]): number[] {
    if (!ids.length) return []
    return this.db.transaction(() => {
      const now = Date.now()
      const affected: number[] = []
      const statement = this.db.prepare(
        'UPDATE items SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL'
      )
      for (const id of [...new Set(ids)]) {
        const result = statement.run(now, id)
        if (result.changes > 0) affected.push(id)
      }
      return affected
    })()
  }

  restore(ids: number[]): void {
    if (!ids.length) return
    const statement = this.db.prepare(
      'UPDATE items SET deleted_at = NULL, updated_at = ?, last_used_at = ? WHERE id = ?'
    )
    this.db.transaction(() => {
      const now = Date.now()
      for (const id of [...new Set(ids)]) statement.run(now, now, id)
    })()
  }

  clear(type: ItemType | null): number[] {
    return this.db.transaction(() => {
      const now = Date.now()
      const rows = this.db.prepare(`
        SELECT id FROM items
        WHERE deleted_at IS NULL
          AND is_pinned = 0
          AND (? IS NULL OR type = ?)
      `).all(type, type) as { id: number }[]
      const ids = rows.map((row) => row.id)
      if (ids.length) {
        this.db.prepare(`
          UPDATE items SET deleted_at = ?
          WHERE deleted_at IS NULL
            AND is_pinned = 0
            AND (? IS NULL OR type = ?)
        `).run(now, type, type)
      }
      return ids
    })()
  }

  settingsGet(): Record<string, string> {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>
    return Object.fromEntries(rows.map((row) => [row.key, row.value]))
  }

  settingsSet(key: string, value: string): void {
    this.db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value)
  }
}
