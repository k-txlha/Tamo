import type Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { CardsPage, Item, ItemAsset, ItemCard, ItemInput, ItemType } from '../../shared/types'
import { classify } from '../../shared/classify'
import { normalizedText } from '../../shared/text'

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

function imageHash(asset: ItemAsset): string {
  if (asset.storage === 'linked') {
    return `image:${createHash('sha256').update(asset.path).digest('hex')}`
  }
  if (!asset.sha256) throw new Error('Cannot identify this managed image')
  const filename = basename(asset.path).toLowerCase()
  const hash = asset.sha256.toLowerCase()
  if (filename === `${hash}.png`) return `image:${asset.sha256}`
  if (filename === hash) return `managed:image:${asset.sha256}`
  throw new Error('Cannot identify this managed image')
}

function combineComments(comments: Array<string | null | undefined>): string | null {
  const values = comments.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
  const result = [...new Set(values)].join('\n')
  if (result.length > 200) throw new Error('Combined comments exceed 200 characters; shorten them before merging')
  return result || null
}

function combineCaptions(first: string | null, second: string | null): string | null {
  if (first && second && first !== second) {
    throw new Error('Matching images have different captions; reconcile them before continuing')
  }
  return first || second || null
}

function combineTitles(items: Item[], fallback?: string): string | null {
  const custom = items.map((item) => {
    if (!item.title || item.assets?.some((asset) => asset.original_name === item.title) ||
      item.title === `${item.assets?.length ?? 0} files`) return null
    return item.title
  }).filter((value): value is string => value !== null)
  const unique = [...new Set(custom)]
  if (unique.length > 1) throw new Error('Items have different custom names; reconcile them before continuing')
  return unique[0] ?? fallback ?? items[0]?.title ?? null
}

function combineField(items: Item[], field: 'content' | 'html' | 'language'): string | null {
  const values = [...new Set(items.map((item) => item[field]).filter((value): value is string => value !== null))]
  if (values.length > 1) throw new Error(`Items have different ${field} values; reconcile them before continuing`)
  return values[0] ?? null
}

interface ItemSnapshot {
  row: Item
  assets: ItemAsset[]
}

export interface StackRemoval {
  before: ItemSnapshot[]
  after: ItemSnapshot[]
  removedIds: number[]
}

export class ItemsRepository {
  constructor(private readonly db: Database.Database) {}

  listCards(type: ItemType | null, search: string, limit: number, offset: number): CardsPage {
    const query = search.trim()
    const conditions = ['i.deleted_at IS NULL', '(@type IS NULL OR i.type = @type)']
    const params: Record<string, string | number | null> = { type }
    let from = 'items i'
    let order = 'i.is_pinned DESC, CASE WHEN i.is_pinned = 1 THEN i.pin_order END ASC, i.last_used_at DESC, i.id DESC'
    if (query.length >= 3) {
      from += ' JOIN items_fts ON items_fts.rowid = i.id'
      conditions.push('items_fts MATCH @search')
      params.search = `"${query.replaceAll('"', '""')}"`
      order = 'i.is_pinned DESC, CASE WHEN i.is_pinned = 1 THEN i.pin_order END ASC, bm25(items_fts), i.last_used_at DESC, i.id DESC'
    } else if (query.length > 0) {
      conditions.push(`(i.title LIKE @search ESCAPE '\\' OR i.content LIKE @search ESCAPE '\\'
        OR i.comment LIKE @search ESCAPE '\\' OR EXISTS (
          SELECT 1 FROM item_assets a WHERE a.item_id = i.id
            AND (a.original_name LIKE @search ESCAPE '\\' OR a.caption LIKE @search ESCAPE '\\')
        ))`)
      params.search = `%${query.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`
    }
    const where = conditions.join(' AND ')
    const total = this.db.prepare(`SELECT count(*) AS total FROM ${from} WHERE ${where}`).get(params) as { total: number }
    const rows = this.db.prepare(`
      SELECT i.id, i.type, i.title, i.comment, substr(i.content, 1, 500) AS preview,
        i.language, i.is_pinned AS isPinned, i.last_used_at AS lastUsedAt,
        (SELECT count(*) FROM item_assets a WHERE a.item_id = i.id) AS assetCount,
        (SELECT original_name FROM item_assets a WHERE a.item_id = i.id ORDER BY position, id LIMIT 1) AS filename,
        (SELECT id FROM item_assets a WHERE a.item_id = i.id AND a.thumb_path IS NOT NULL ORDER BY position, id LIMIT 1) AS thumbnailAssetId,
        (SELECT group_concat(id, ',') FROM
          (SELECT id FROM item_assets a WHERE a.item_id = i.id AND a.thumb_path IS NOT NULL ORDER BY position, id LIMIT 3)
        ) AS thumbnailAssetIds,
        EXISTS (SELECT 1 FROM item_assets a WHERE a.item_id = i.id
          AND (a.storage = 'linked' OR a.original_path IS NOT NULL)) AS hasOrigin,
        (SELECT width FROM item_assets a WHERE a.item_id = i.id ORDER BY position, id LIMIT 1) AS width,
        (SELECT height FROM item_assets a WHERE a.item_id = i.id ORDER BY position, id LIMIT 1) AS height,
        (SELECT size_bytes FROM item_assets a WHERE a.item_id = i.id ORDER BY position, id LIMIT 1) AS sizeBytes,
        CASE WHEN (SELECT count(DISTINCT storage) FROM item_assets a WHERE a.item_id = i.id) > 1 THEN 'mixed'
          ELSE (SELECT storage FROM item_assets a WHERE a.item_id = i.id ORDER BY position, id LIMIT 1) END AS storage
      FROM ${from} WHERE ${where}
      ORDER BY ${order} LIMIT @limit OFFSET @offset
    `).all({ ...params, limit, offset }) as Array<Omit<ItemCard,     'isPinned' | 'thumbnailAssetIds' | 'hasOrigin'> & {
          isPinned: number; hasOrigin: number; thumbnailAssetIds: string | null
    }>
    return { total: total.total, items: rows.map((row) => ({
      ...row, isPinned: row.isPinned === 1, hasOrigin: Boolean(row.hasOrigin),
      thumbnailAssetIds: row.thumbnailAssetIds ? row.thumbnailAssetIds.split(',').map(Number) : []
    })) }
  }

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

  markUsed(ids: number[]): void {
    const update = this.db.prepare('UPDATE items SET last_used_at = ?, use_count = use_count + 1 WHERE id = ? AND deleted_at IS NULL')
    const now = Date.now()
    this.db.transaction(() => {
      for (const id of ids) {
        if (update.run(now, id).changes !== 1) throw new Error('Item no longer exists')
      }
    })()
  }

  mergeImages(targetId: number, sourceIds: number[]): Item {
    return this.mergeFileItems(targetId, sourceIds, true)
  }

  mergeFileItems(targetId: number, sourceIds: number[], imagesOnly = false): Item {
    return this.db.transaction(() => {
      const target = this.get(targetId)
      const ids = [...new Set(sourceIds)].filter((id) => id !== targetId)
      if (!target || (target.type !== 'image' && target.type !== 'file') || !target.assets?.length || !ids.length) {
        throw new Error('Invalid file group')
      }
      const sources = ids.map((id) => this.get(id))
      if (sources.some((item) => !item || (item.type !== 'image' && item.type !== 'file') || !item.assets?.length)) {
        throw new Error('Only existing images and files can be grouped')
      }
      const allImages = target.type === 'image' && sources.every((item) => item?.type === 'image')
      if (imagesOnly && !allImages) throw new Error('Only existing images can be added to a stack')
      const items = [target, ...sources.filter((item): item is Item => !!item)]
      const comment = combineComments(items.map((item) => item.comment))
      const count = items.reduce((total, item) => total + (item.assets?.length ?? 0), 0)
      const title = combineTitles(items, allImages ? undefined : `${count} files`)
      const content = combineField(items, 'content')
      const html = combineField(items, 'html')
      const language = combineField(items, 'language')
      const captions = new Map<string, string | null>()
      if (allImages) {
        for (const item of [target, ...sources]) {
          for (const asset of item?.assets ?? []) {
            const hash = imageHash(asset)
            if (captions.has(hash)) captions.set(hash, combineCaptions(captions.get(hash) ?? null, asset.caption))
            else captions.set(hash, asset.caption)
          }
        }
      }
      const next = this.db.prepare('SELECT coalesce(max(position), -1) + 1 AS position FROM item_assets WHERE item_id = ?')
        .get(targetId) as { position: number }
      let position = next.position
      const insert = this.db.prepare(`
        INSERT INTO item_assets (item_id, position, storage, path, original_name, mime, size_bytes, sha256, width, height, thumb_path, caption, original_path, is_pinned)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const source of sources) {
        if (!source) throw new Error('Item disappeared')
        for (const asset of source.assets ?? []) {
          insert.run(targetId, position++, asset.storage, asset.path, asset.original_name, asset.mime,
            asset.size_bytes, asset.sha256, asset.width, asset.height, asset.thumb_path, asset.caption,
            asset.original_path ?? null, asset.is_pinned ?? 0)
        }
      }
      const now = Date.now()
      this.db.prepare(`UPDATE items SET type = ?, content_hash = ?, title = ?, comment = ?, content = ?, html = ?,
        language = ?, source = ?, is_sensitive = ?, use_count = ?, created_at = ?, updated_at = ?, last_used_at = ? WHERE id = ?`)
        .run(allImages ? 'image' : 'file', `stack:${randomUUID()}`, title, comment, content, html, language,
          items.some((item) => item.source === 'upload') ? 'upload' : target.source,
          items.some((item) => item.is_sensitive) ? 1 : 0, items.reduce((sum, item) => sum + item.use_count, 0),
          Math.min(...items.map((item) => item.created_at)), now, now, targetId)
      const hide = this.db.prepare('UPDATE items SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
      for (const id of ids) hide.run(now, id)
      if (!target.is_pinned && sources.some((source) => source?.is_pinned)) this.pin(targetId, true)
      reindex(this.db, targetId)
      const merged = this.get(targetId)
      if (!merged) throw new Error('File group disappeared')
      return merged
    })()
  }

  insertOrBump(input: ItemInput): Item {
    const now = Date.now()
    return this.db.transaction(() => {
      const existing = this.db.prepare(
        'SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL'
      ).get(input.contentHash) as { id: number } | undefined

      if (existing) {
        const incoming = input.assets?.length === 1 ? input.assets[0] : undefined
        const current = incoming ? assetsFor(this.db, existing.id) : []
        if (incoming && current.length === 1) this.adoptOrigin(current[0]!, incoming)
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
          sha256, width, height, thumb_path, caption, original_path, is_pinned
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          asset.caption,
          asset.original_path ?? null,
          asset.is_pinned ?? 0
        )
      }

      reindex(this.db, id)
      return this.get(id)!
    })()
  }

  insertProtected(input: ItemInput): Item {
    return this.db.transaction(() => {
      const item = this.insertOrBump(input)
      if (item.is_pinned) return item
      const pinned = this.pin(item.id, true)
      if (!pinned) throw new Error('Could not protect uploaded item')
      return pinned
    })()
  }

  private adoptOrigin(existing: ItemAsset, incoming: Omit<ItemAsset, 'id' | 'item_id'>): void {
    const origin = incoming.storage === 'linked' ? incoming.path : incoming.original_path
    if (existing.storage === 'managed' && !existing.original_path && origin) {
      this.db.prepare('UPDATE item_assets SET original_path = ? WHERE id = ? AND original_path IS NULL')
        .run(origin, existing.id)
    }
  }

  editedTextConflict(id: number, content: string, asNew: boolean): number | null {
    const hash = `text:${createHash('sha256').update(normalizedText(content), 'utf8').digest('hex')}`
    const row = this.db.prepare('SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL')
      .get(hash) as { id: number } | undefined
    return row && (asNew || row.id !== id) ? row.id : null
  }

  saveEditedText(id: number, expected: string, content: string, asNew: boolean, mergeId: number | null): Item {
    return this.db.transaction(() => {
      const source = this.get(id)
      if (!source || source.type === 'image' || source.type === 'file' || source.content === null) {
        throw new Error('Editable item no longer exists')
      }
      if (source.content !== expected) throw new Error('Item changed while editing; copy your draft before reopening it')
      const conflictId = this.editedTextConflict(id, content, asNew)
      if (conflictId !== mergeId) throw new Error('A matching item changed; retry saving your draft')
      if (asNew && conflictId === id) throw new Error('This content already belongs to the original item; a new card cannot be created')
      const type = classify(content)
      const hash = `text:${createHash('sha256').update(normalizedText(content), 'utf8').digest('hex')}`
      const now = Date.now()
      if (conflictId !== null) {
        const target = this.get(conflictId)
        if (!target || target.content === null || target.type === 'image' || target.type === 'file') {
          throw new Error('Matching item no longer exists')
        }
        const comment = combineComments([target.comment, source.comment])
        if (!asNew && target.id !== source.id) {
          this.db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, source.id)
        }
        this.db.prepare(`UPDATE items SET type = ?, content = ?, html = NULL, comment = ?,
          title = CASE WHEN title = content THEN ? ELSE title END, updated_at = ?, last_used_at = ?
          WHERE id = ?`).run(type, content, comment, type === 'url' ? content : null, now, now, target.id)
        if (source.is_pinned && !target.is_pinned) this.pin(target.id, true)
        reindex(this.db, target.id)
        const merged = this.get(target.id)
        if (!merged) throw new Error('Merged item no longer exists')
        return merged
      }
      if (asNew) {
        const created = this.insertOrBump({
          type, title: type === 'url' ? content : null, content, contentHash: hash, source: 'manual'
        })
        return created
      }
      this.db.prepare(`UPDATE items SET type = ?, content = ?, content_hash = ?, html = NULL,
        title = CASE WHEN title = content OR title IS NULL THEN ? ELSE title END,
        updated_at = ?, last_used_at = ? WHERE id = ?`)
        .run(type, content, hash, type === 'url' ? content : null, now, now, id)
      reindex(this.db, id)
      const saved = this.get(id)
      if (!saved) throw new Error('Saved item no longer exists')
      return saved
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
          comment = CASE WHEN ? THEN ? ELSE comment END,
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
        Object.hasOwn(changes, 'comment') ? 1 : 0,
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

  reorderPin(id: number, beforeId: number | null, after = false): void {
    this.db.transaction(() => {
      const rows = this.db.prepare(
        'SELECT id FROM items WHERE is_pinned = 1 AND deleted_at IS NULL ORDER BY pin_order, id'
      ).all() as Array<{ id: number }>
      const ids = rows.map((row) => row.id)
      const from = ids.indexOf(id)
      if (from < 0 || (beforeId !== null && !ids.includes(beforeId))) throw new Error('Invalid pinned item')
      if (id === beforeId) return
      ids.splice(from, 1)
      const to = beforeId === null ? ids.length : ids.indexOf(beforeId) + (after ? 1 : 0)
      ids.splice(to, 0, id)
      const update = this.db.prepare('UPDATE items SET pin_order = ?, updated_at = ? WHERE id = ?')
      const now = Date.now()
      ids.forEach((itemId, index) => update.run(index, now, itemId))
    })()
  }

  pinMany(ids: number[], pinned: boolean): void {
    this.db.transaction(() => {
      for (const id of ids) {
        const item = this.get(id)
        if (!item) throw new Error('Item no longer exists')
        if (!!item.is_pinned !== pinned) this.pin(id, pinned)
      }
    })()
  }

  setAssetCaption(itemId: number, assetId: number, caption: string | null): void {
    this.db.transaction(() => {
      const item = this.get(itemId)
      if (!item || (item.type !== 'image' && item.type !== 'file') || !item.assets?.some((asset) => asset.id === assetId)) {
        throw new Error('File not found in group')
      }
      this.db.prepare('UPDATE item_assets SET caption = ? WHERE id = ? AND item_id = ?')
        .run(caption, assetId, itemId)
      this.db.prepare('UPDATE items SET updated_at = ?, last_used_at = ? WHERE id = ?')
        .run(Date.now(), Date.now(), itemId)
      reindex(this.db, itemId)
    })()
  }

  setAssetPinned(itemId: number, assetId: number, pinned: boolean): void {
    this.db.transaction(() => {
      const item = this.get(itemId)
      if (!item || (item.type !== 'image' && item.type !== 'file') ||
        !item.assets?.some((asset) => asset.id === assetId)) {
        throw new Error('File not found in group')
      }
      if (!!item.assets.find((asset) => asset.id === assetId)?.is_pinned === pinned) return
      this.db.prepare('UPDATE item_assets SET is_pinned = ?, pin_order = NULL WHERE id = ? AND item_id = ?')
        .run(pinned ? 1 : 0, assetId, itemId)
      this.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(Date.now(), itemId)
    })()
  }

  reorderGroupPin(itemId: number, assetId: number, targetId: number, after: boolean): void {
    this.db.transaction(() => {
      const item = this.get(itemId)
      if (!item || (item.type !== 'image' && item.type !== 'file') || !item.assets) {
        throw new Error('Group not found')
      }
      const pinned = item.assets.filter((asset) => asset.is_pinned)
        .sort((a, b) => (a.pin_order ?? a.position) - (b.pin_order ?? b.position) || a.position - b.position)
      const from = pinned.findIndex((asset) => asset.id === assetId)
      if (from < 0 || !pinned.some((asset) => asset.id === targetId)) throw new Error('Invalid pinned group member')
      if (assetId === targetId) return
      const positions = pinned.map((asset) => asset.position).sort((a, b) => a - b)
      const [moved] = pinned.splice(from, 1)
      const target = pinned.findIndex((asset) => asset.id === targetId)
      pinned.splice(target + (after ? 1 : 0), 0, moved!)
      const update = this.db.prepare('UPDATE item_assets SET pin_order = ? WHERE id = ? AND item_id = ?')
      pinned.forEach((asset, index) => update.run(positions[index], asset.id, itemId))
      this.db.prepare('UPDATE items SET updated_at = ? WHERE id = ?').run(Date.now(), itemId)
    })()
  }

  splitImages(itemId: number, assetIds: number[]): number[] {
    return this.db.transaction(() => {
      const item = this.get(itemId)
      if (!item || item.type !== 'image' || !item.assets || item.assets.length < 2 ||
        !assetIds.length || new Set(assetIds).size !== assetIds.length ||
        assetIds.some((id) => !item.assets!.some((asset) => asset.id === id))) {
        throw new Error('Invalid image selection')
      }
      const selected = item.assets.filter((asset) => assetIds.includes(asset.id))
      const ungroup = selected.length === item.assets.length
      const result: number[] = []
      for (const [index, asset] of selected.entries()) {
        const hash = imageHash(asset)
        const existingRow = this.db.prepare('SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL')
          .get(hash) as { id: number } | undefined
        let destination: Item
        if (existingRow) {
          const existing = this.get(existingRow.id)
          if (!existing || existing.type !== 'image' || existing.assets?.length !== 1) throw new Error('Invalid matching image')
          const caption = combineCaptions(existing.assets[0]!.caption, asset.caption)
          this.adoptOrigin(existing.assets[0]!, asset)
          const comment = combineComments([existing.comment, asset.caption, ungroup && index === 0 ? item.comment : null])
          const title = ungroup && index === 0 ? combineTitles([existing, item]) : existing.title
          this.db.prepare('UPDATE item_assets SET caption = ?, is_pinned = max(is_pinned, ?) WHERE id = ?')
            .run(caption, asset.is_pinned ?? 0, existing.assets[0]!.id)
          this.db.prepare('UPDATE items SET title = ?, comment = ?, is_sensitive = ?, updated_at = ? WHERE id = ?')
            .run(title, comment, existing.is_sensitive || item.is_sensitive ? 1 : 0, Date.now(), existing.id)
          if ((item.is_pinned || asset.is_pinned) && !existing.is_pinned) this.pin(existing.id, true)
          reindex(this.db, existing.id)
          destination = existing
        } else {
          const { id: _id, item_id: _itemId, ...copy } = asset
          destination = this.insertOrBump({
            type: 'image', title: ungroup && index === 0 ? item.title || asset.original_name : asset.original_name,
            comment: combineComments([asset.caption, ungroup && index === 0 ? item.comment : null]),
            contentHash: hash, source: item.source, isSensitive: !!item.is_sensitive,
            assets: [{ ...copy, position: 0 }]
          })
          if (item.is_pinned || asset.is_pinned) this.pin(destination.id, true)
        }
        result.push(destination.id)
        this.db.prepare('DELETE FROM item_assets WHERE id = ? AND item_id = ?').run(asset.id, itemId)
      }
      const remaining = assetsFor(this.db, itemId)
      if (!remaining.length) {
        this.db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(Date.now(), Date.now(), itemId)
      } else if (remaining.length === 1) {
        this.normalizeSingleImage(itemId, remaining[0]!)
      } else {
        this.db.prepare('UPDATE items SET updated_at = ?, last_used_at = ? WHERE id = ?').run(Date.now(), Date.now(), itemId)
        reindex(this.db, itemId)
      }
      return [...new Set(result)]
    })()
  }

  moveImagesToStack(sourceId: number, targetId: number, assetIds: number[]): number {
    return this.db.transaction(() => {
      if (sourceId === targetId) return targetId
      const source = this.get(sourceId)
      const target = this.get(targetId)
      if (!source || source.type !== 'image' || !source.assets ||
        !target || target.type !== 'image' || !target.assets || !assetIds.length ||
        new Set(assetIds).size !== assetIds.length ||
        assetIds.some((id) => !source.assets!.some((asset) => asset.id === id))) {
        throw new Error('Invalid image selection')
      }
      const selected = source.assets.filter((asset) => assetIds.includes(asset.id))
      const comment = combineComments([target.comment, source.comment])
      const title = selected.length === source.assets.length ? combineTitles([target, source]) : target.title
      const captions = new Map<string, string | null>()
      for (const asset of [...target.assets, ...selected]) {
        const hash = imageHash(asset)
        if (captions.has(hash)) captions.set(hash, combineCaptions(captions.get(hash) ?? null, asset.caption))
        else captions.set(hash, asset.caption)
      }
      let position = target.assets.reduce((max, asset) => Math.max(max, asset.position), -1) + 1
      const move = this.db.prepare('UPDATE item_assets SET item_id = ?, position = ?, pin_order = NULL WHERE id = ? AND item_id = ?')
      for (const asset of selected) move.run(targetId, position++, asset.id, sourceId)
      const now = Date.now()
      this.db.prepare('UPDATE items SET content_hash = ?, title = ?, comment = ?, updated_at = ?, last_used_at = ? WHERE id = ?')
        .run(`stack:${randomUUID()}`, title, comment, now, now, targetId)
      if (source.is_pinned && !target.is_pinned) this.pin(targetId, true)
      reindex(this.db, targetId)
      const remaining = assetsFor(this.db, sourceId)
      if (!remaining.length) this.db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, sourceId)
      else if (remaining.length === 1) this.normalizeSingleImage(sourceId, remaining[0]!)
      else reindex(this.db, sourceId)
      return targetId
    })()
  }

  private normalizeSingleImage(itemId: number, asset: ItemAsset): void {
    const item = this.get(itemId)
    if (!item) throw new Error('Image not found')
    const hash = imageHash(asset)
    const match = this.db.prepare('SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL AND id != ?')
      .get(hash, itemId) as { id: number } | undefined
    if (!match) {
      const comment = combineComments([item.comment, asset.caption])
      this.db.prepare('UPDATE items SET content_hash = ?, comment = ?, updated_at = ?, last_used_at = ? WHERE id = ?')
        .run(hash, comment, Date.now(), Date.now(), itemId)
      if (asset.is_pinned && !item.is_pinned) this.pin(itemId, true)
      reindex(this.db, itemId)
      return
    }
    const existing = this.get(match.id)
    if (!existing || existing.type !== 'image' || existing.assets?.length !== 1) throw new Error('Invalid matching image')
    const caption = combineCaptions(existing.assets[0]!.caption, asset.caption)
    this.adoptOrigin(existing.assets[0]!, asset)
    const comment = combineComments([existing.comment, item.comment, caption])
    const title = combineTitles([existing, item])
    this.db.prepare('UPDATE item_assets SET caption = ?, is_pinned = max(is_pinned, ?) WHERE id = ?')
      .run(caption, asset.is_pinned ?? 0, existing.assets[0]!.id)
    this.db.prepare('UPDATE items SET title = ?, comment = ?, is_sensitive = ?, updated_at = ? WHERE id = ?')
      .run(title, comment, existing.is_sensitive || item.is_sensitive ? 1 : 0, Date.now(), existing.id)
    if ((item.is_pinned || asset.is_pinned) && !existing.is_pinned) this.pin(existing.id, true)
    this.db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(Date.now(), Date.now(), itemId)
    reindex(this.db, existing.id)
  }

  private snapshot(id: number): ItemSnapshot {
    const row = this.db.prepare('SELECT * FROM items WHERE id = ?').get(id) as Item | undefined
    if (!row) throw new Error('Undo item no longer exists')
    return { row, assets: assetsFor(this.db, id) }
  }

  removeImageAssets(itemId: number, assetIds: number[]): StackRemoval {
    return this.db.transaction(() => {
      const item = this.get(itemId)
      if (!item || item.type !== 'image' || !item.assets || !assetIds.length ||
        new Set(assetIds).size !== assetIds.length ||
        assetIds.some((id) => !item.assets!.some((asset) => asset.id === id))) {
        throw new Error('Invalid image selection')
      }
      const selected = item.assets.filter((asset) => assetIds.includes(asset.id))
      const remaining = item.assets.filter((asset) => !assetIds.includes(asset.id))
      const before = [this.snapshot(itemId)]
      if (remaining.length === 1) {
        const match = this.db.prepare('SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL AND id != ?')
          .get(imageHash(remaining[0]!), itemId) as { id: number } | undefined
        if (match) before.push(this.snapshot(match.id))
      }
      const now = Date.now()
      const removedIds: number[] = []
      for (const asset of selected) {
        const inserted = this.db.prepare(`
          INSERT INTO items (type, title, content_hash, source, is_pinned, pin_order, is_sensitive,
            use_count, created_at, updated_at, last_used_at, deleted_at)
          VALUES ('image', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
        `).run(asset.original_name, `stack:removed:${randomUUID()}`, item.source,
          item.is_pinned || asset.is_pinned ? 1 : 0, item.is_pinned ? item.pin_order : null,
          item.is_sensitive, now, now, now, now)
        const id = Number(inserted.lastInsertRowid)
        this.db.prepare('UPDATE item_assets SET item_id = ?, position = 0, pin_order = NULL WHERE id = ? AND item_id = ?')
          .run(id, asset.id, itemId)
        removedIds.push(id)
      }
      if (!remaining.length) {
        this.db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, itemId)
      } else if (remaining.length === 1) {
        this.normalizeSingleImage(itemId, remaining[0]!)
      } else {
        this.db.prepare('UPDATE items SET updated_at = ?, last_used_at = ? WHERE id = ?').run(now, now, itemId)
        reindex(this.db, itemId)
      }
      return { before, after: before.map((value) => this.snapshot(value.row.id)), removedIds }
    })()
  }

  removeFileAssets(itemId: number, assetIds: number[]): StackRemoval {
    return this.db.transaction(() => {
      const item = this.get(itemId)
      if (!item || item.type !== 'file' || !item.assets || item.assets.length < 2 || !assetIds.length ||
        new Set(assetIds).size !== assetIds.length ||
        assetIds.some((id) => !item.assets!.some((asset) => asset.id === id))) {
        throw new Error('Invalid file selection')
      }
      const selected = item.assets.filter((asset) => assetIds.includes(asset.id))
      const remaining = item.assets.filter((asset) => !assetIds.includes(asset.id))
      let hash: string | null = null
      if (remaining.length) {
        if (remaining.every((asset) => asset.storage === 'linked')) {
          hash = `file:${createHash('sha256').update(remaining.map((asset) => asset.path).join('\0')).digest('hex')}`
        } else if (remaining.length === 1 && remaining[0]!.sha256) {
          hash = `managed:file:${remaining[0]!.sha256}`
        } else {
          if (remaining.some((asset) => asset.storage === 'managed' && !asset.sha256)) {
            throw new Error('Cannot identify the remaining file group safely')
          }
          const identity = remaining.map((asset) => [asset.storage, asset.path, asset.sha256, asset.original_name])
          hash = `file-group:${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`
        }
        const conflict = this.db.prepare('SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL AND id != ?')
          .get(hash, itemId)
        if (conflict) throw new Error('A matching file group already exists; resolve the duplicate before removing files')
      }
      const before = [this.snapshot(itemId)]
      const now = Date.now()
      const removedIds: number[] = []
      for (const asset of selected) {
        const inserted = this.db.prepare(`
          INSERT INTO items (type, title, content_hash, source, is_pinned, pin_order, is_sensitive,
            use_count, created_at, updated_at, last_used_at, deleted_at)
          VALUES ('file', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
        `).run(asset.original_name, `file:removed:${randomUUID()}`, item.source,
          item.is_pinned || asset.is_pinned ? 1 : 0, item.is_pinned ? item.pin_order : null,
          item.is_sensitive, now, now, now, now)
        const id = Number(inserted.lastInsertRowid)
        this.db.prepare('UPDATE item_assets SET item_id = ?, position = 0, pin_order = NULL WHERE id = ? AND item_id = ?')
          .run(id, asset.id, itemId)
        removedIds.push(id)
      }
      if (!remaining.length) {
        this.db.prepare('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, itemId)
      } else {
        const title = item.title === `${item.assets.length} files`
          ? remaining.length === 1 ? remaining[0]!.original_name : `${remaining.length} files`
          : item.title
        const comment = remaining.length === 1 ? combineComments([item.comment, remaining[0]!.caption]) : item.comment
        if (remaining.length === 1 && remaining[0]!.is_pinned && !item.is_pinned) this.pin(itemId, true)
        this.db.prepare('UPDATE items SET content_hash = ?, title = ?, comment = ?, updated_at = ?, last_used_at = ? WHERE id = ?')
          .run(hash, title, comment, now, now, itemId)
        reindex(this.db, itemId)
      }
      return { before, after: before.map((value) => this.snapshot(value.row.id)), removedIds }
    })()
  }

  splitFiles(itemId: number, assetIds: number[]): number[] {
    return this.db.transaction(() => {
      const item = this.get(itemId)
      if (!item || item.type !== 'file' || !item.assets || item.assets.length < 2 ||
        !assetIds.length || new Set(assetIds).size !== assetIds.length ||
        assetIds.some((id) => !item.assets!.some((asset) => asset.id === id))) {
        throw new Error('Invalid file selection')
      }
      const selected = item.assets.filter((asset) => assetIds.includes(asset.id))
      const ungroup = selected.length === item.assets.length
      const removal = this.removeFileAssets(itemId, assetIds)
      for (const [index, asset] of selected.entries()) {
        const hash = asset.storage === 'linked'
          ? `file:${createHash('sha256').update(asset.path).digest('hex')}`
          : asset.sha256 ? `managed:file:${asset.sha256}` : null
        if (!hash) throw new Error('Cannot identify this managed file safely')
        if (this.db.prepare('SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL').get(hash)) {
          throw new Error('A matching file already exists; resolve the duplicate before moving it out')
        }
        const title = ungroup && index === 0 ? combineTitles([item], asset.original_name) : asset.original_name
        const comment = combineComments([asset.caption, ungroup && index === 0 ? item.comment : null])
        const id = removal.removedIds[index]!
        this.db.prepare('UPDATE items SET content_hash = ?, title = ?, comment = ?, deleted_at = NULL, is_pinned = 0, pin_order = NULL WHERE id = ?')
          .run(hash, title, comment, id)
        if (item.is_pinned || asset.is_pinned) this.pin(id, true)
        reindex(this.db, id)
      }
      return removal.removedIds
    })()
  }

  undoImageRemoval(removal: StackRemoval): void {
    this.db.transaction(() => {
      const group = removal.before[0]?.row.type === 'image' ? 'stack' : 'group'
      for (const expected of removal.after) {
        if (JSON.stringify(this.snapshot(expected.row.id)) !== JSON.stringify(expected)) {
          throw new Error(`The ${group} changed after deletion; undo cannot safely restore it`)
        }
      }
      for (const id of removal.removedIds) {
        const removed = this.snapshot(id)
        if (removed.row.deleted_at === null || removed.assets.length !== 1) {
          throw new Error('The removed item changed; undo cannot safely restore it')
        }
      }
      const affected = new Set(removal.before.map((snapshot) => snapshot.row.id))
      for (const { row } of removal.before) {
        if (row.deleted_at !== null) continue
        const conflict = this.db.prepare('SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL')
          .get(row.content_hash) as { id: number } | undefined
        if (conflict && !affected.has(conflict.id)) throw new Error('A newer matching item exists; undo cannot restore the group')
      }
      const allIds = [...affected, ...removal.removedIds]
      const deleteAssets = this.db.prepare('DELETE FROM item_assets WHERE item_id = ?')
      for (const id of allIds) deleteAssets.run(id)
      const now = Date.now()
      for (const id of affected) this.db.prepare('UPDATE items SET deleted_at = ? WHERE id = ?').run(now, id)
      const update = this.db.prepare(`
        UPDATE items SET type = ?, title = ?, content = ?, html = ?, comment = ?, language = ?,
          content_hash = ?, source = ?, is_pinned = ?, pin_order = ?, is_sensitive = ?, use_count = ?,
          created_at = ?, updated_at = ?, last_used_at = ?, deleted_at = ? WHERE id = ?
      `)
      const insert = this.db.prepare(`
        INSERT INTO item_assets (id, item_id, position, storage, path, original_name, mime, size_bytes,
          sha256, width, height, thumb_path, caption, original_path, is_pinned, pin_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      for (const { row, assets } of removal.before) {
        update.run(row.type, row.title, row.content, row.html, row.comment, row.language,
          row.content_hash, row.source, row.is_pinned, row.pin_order, row.is_sensitive, row.use_count,
          row.created_at, row.updated_at, row.last_used_at, row.deleted_at, row.id)
        for (const asset of assets) {
          insert.run(asset.id, asset.item_id, asset.position, asset.storage, asset.path, asset.original_name,
            asset.mime, asset.size_bytes, asset.sha256, asset.width, asset.height, asset.thumb_path, asset.caption,
            asset.original_path ?? null, asset.is_pinned ?? 0, asset.pin_order ?? null)
        }
        reindex(this.db, row.id)
      }
      const deleteItem = this.db.prepare('DELETE FROM items WHERE id = ? AND deleted_at IS NOT NULL')
      for (const id of removal.removedIds) deleteItem.run(id)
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

  restore(ids: number[]): { restored: number[]; conflicts: number[]; unavailable: number[] } {
    const restored: number[] = []
    const conflicts: number[] = []
    const unavailable: number[] = []
    const find = this.db.prepare('SELECT content_hash FROM items WHERE id = ? AND deleted_at > ?')
    const existing = this.db.prepare('SELECT id FROM items WHERE content_hash = ? AND deleted_at IS NULL')
    const statement = this.db.prepare('UPDATE items SET deleted_at = NULL, updated_at = ?, last_used_at = ? WHERE id = ? AND deleted_at IS NOT NULL')
    this.db.transaction(() => {
      const now = Date.now()
      for (const id of [...new Set(ids)]) {
        const row = find.get(id, now - 60_000) as { content_hash: string } | undefined
        if (!row) {
          unavailable.push(id)
          continue
        }
        if (existing.get(row.content_hash)) {
          conflicts.push(id)
          continue
        }
        statement.run(now, now, id)
        restored.push(id)
      }
    })()
    return { restored, conflicts, unavailable }
  }

  clear(type: ItemType | null): number[] {
    return this.db.transaction(() => {
      const now = Date.now()
      const rows = this.db.prepare(`
        SELECT id FROM items
        WHERE deleted_at IS NULL
          AND is_pinned = 0
          AND NOT EXISTS (SELECT 1 FROM item_assets a WHERE a.item_id = items.id AND a.is_pinned = 1)
          AND (? IS NULL OR type = ?)
      `).all(type, type) as { id: number }[]
      const ids = rows.map((row) => row.id)
      if (ids.length) {
        this.db.prepare(`
          UPDATE items SET deleted_at = ?
          WHERE deleted_at IS NULL
            AND is_pinned = 0
            AND NOT EXISTS (SELECT 1 FROM item_assets a WHERE a.item_id = items.id AND a.is_pinned = 1)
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
