import { lstat } from 'node:fs/promises'
import { dirname } from 'node:path'
import type Database from 'better-sqlite3'
import type { Preferences } from '../../shared/settings'
import { isOwnedStoragePath, storageKey } from './storage-paths'
import { withStorageLock } from './storage-lock'

interface PolicyItem {
  id: number
  is_pinned: number
  last_used_at: number
  updated_at: number
  title: string | null
  content: string | null
  html: string | null
  comment: string | null
  language: string | null
}

interface PolicyAsset {
  id: number
  item_id: number
  storage: 'managed' | 'linked'
  path: string
  thumb_path: string | null
  original_name: string
  caption: string | null
}

interface CostedItem {
  id: number
  pinned: boolean
  textBytes: number
  paths: string[]
}

export interface LimitsPlan {
  removeIds: number[]
  blocked: 'protected-budget' | 'protected-count' | null
}

export class LimitsChangedError extends Error {
  constructor() {
    super('History or settings changed while calculating storage limits')
  }
}

export function planLimits(items: CostedItem[], sizes: Map<string, number>, maxItems: number, budgetBytes: number): LimitsPlan {
  const refs = new Map<string, number>()
  const pinnedPaths = new Set<string>()
  let total = 0
  let pinnedTotal = 0
  let pinnedCount = 0
  for (const item of items) {
    total += item.textBytes
    if (item.pinned) {
      pinnedTotal += item.textBytes
      pinnedCount += 1
    }
    for (const path of new Set(item.paths)) {
      refs.set(path, (refs.get(path) ?? 0) + 1)
      if (item.pinned) pinnedPaths.add(path)
    }
  }
  for (const [path] of refs) {
    const size = sizes.get(path)
    if (size === undefined) throw new Error('Managed file size is unavailable')
    total += size
    if (pinnedPaths.has(path)) pinnedTotal += size
  }
  if (pinnedTotal > budgetBytes) return { removeIds: [], blocked: 'protected-budget' }
  let remaining = items.length
  const removeIds: number[] = []
  for (const item of items) {
    if (remaining <= maxItems && total <= budgetBytes) break
    if (item.pinned) continue
    removeIds.push(item.id)
    remaining -= 1
    total -= item.textBytes
    for (const path of new Set(item.paths)) {
      const count = refs.get(path)
      if (count === undefined) throw new Error('Managed file reference is unavailable')
      if (count === 1) {
        refs.delete(path)
        total -= sizes.get(path)!
      } else {
        refs.set(path, count - 1)
      }
    }
  }
  return { removeIds, blocked: pinnedCount > maxItems ? 'protected-count' : null }
}

function retentionIds(db: Database.Database, settings: Preferences, now: number): number[] {
  if (settings.retentionDays === null) return []
  const cutoff = now - settings.retentionDays * 86_400_000
  return (db.prepare(`
    SELECT id FROM items WHERE deleted_at IS NULL AND is_pinned = 0
      AND NOT EXISTS (SELECT 1 FROM item_assets a WHERE a.item_id = items.id AND a.is_pinned = 1)
      AND last_used_at < ?
      AND NOT (? = 1 AND coalesce(trim(comment), '') <> '')
      AND NOT (? = 1 AND source = 'upload')
    ORDER BY last_used_at, id
  `).all(cutoff, settings.keepCommented ? 1 : 0, settings.keepUploads ? 1 : 0) as Array<{ id: number }>)
    .map((row) => row.id)
}

export function countExpired(db: Database.Database, settings: Preferences, now = Date.now()): number {
  return retentionIds(db, settings, now).length
}

export function applyRetention(db: Database.Database, settings: Preferences, now = Date.now()): number[] {
  return db.transaction(() => {
    const ids = retentionIds(db, settings, now)
    const remove = db.prepare(`UPDATE items SET deleted_at = ?, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL AND is_pinned = 0
        AND NOT EXISTS (SELECT 1 FROM item_assets a WHERE a.item_id = items.id AND a.is_pinned = 1)`)
    for (const id of ids) remove.run(now, now, id)
    return ids
  })()
}

function snapshot(db: Database.Database): { items: PolicyItem[]; assets: PolicyAsset[] } {
  const items = db.prepare(`
    SELECT id, CASE WHEN is_pinned = 1 OR EXISTS (
      SELECT 1 FROM item_assets a WHERE a.item_id = items.id AND a.is_pinned = 1
    ) THEN 1 ELSE 0 END AS is_pinned,
      last_used_at, updated_at, title, content, html, comment, language
    FROM items WHERE deleted_at IS NULL ORDER BY last_used_at, id
  `).all() as PolicyItem[]
  const assets = db.prepare(`
    SELECT a.id, a.item_id, a.storage, a.path, a.thumb_path, a.original_name, a.caption FROM item_assets a
    JOIN items i ON i.id = a.item_id WHERE i.deleted_at IS NULL ORDER BY a.id
  `).all() as PolicyAsset[]
  return { items, assets }
}

export async function applyLimits(
  db: Database.Database, root: string, settings: Preferences,
  currentSettings: () => Preferences, now = Date.now()
): Promise<LimitsPlan> {
  return withStorageLock(async () => {
    const before = snapshot(db)
    const files = new Map<string, string>()
    const pathsByItem = new Map<number, string[]>()
    const textByItem = new Map<number, number>()
    for (const asset of before.assets) {
      textByItem.set(asset.item_id, (textByItem.get(asset.item_id) ?? 0) +
        Buffer.byteLength(asset.original_name, 'utf8') + Buffer.byteLength(asset.caption ?? '', 'utf8'))
      const paths = [
        ...(asset.storage === 'managed' ? [{ directory: 'assets' as const, path: asset.path }] : []),
        ...(asset.thumb_path ? [{ directory: 'thumbs' as const, path: asset.thumb_path }] : [])
      ]
      const itemPaths = pathsByItem.get(asset.item_id) ?? []
      for (const entry of paths) {
        if (!isOwnedStoragePath(root, entry.directory, entry.path)) throw new Error('Unsafe managed file in storage accounting')
        const key = storageKey(entry.path)
        files.set(key, entry.path)
        itemPaths.push(key)
      }
      pathsByItem.set(asset.item_id, itemPaths)
    }
    const sizes = new Map<string, number>()
    for (const [key, path] of files) {
      const directory = await lstat(dirname(path))
      const file = await lstat(path)
      if (!directory.isDirectory() || directory.isSymbolicLink() || !file.isFile() || file.isSymbolicLink()) {
        throw new Error('Unsafe managed file in storage accounting')
      }
      sizes.set(key, file.size)
    }
    if (JSON.stringify(before) !== JSON.stringify(snapshot(db)) ||
      JSON.stringify(settings) !== JSON.stringify(currentSettings())) {
      throw new LimitsChangedError()
    }
    const costed = before.items.map((item): CostedItem => ({
      id: item.id,
      pinned: item.is_pinned === 1,
      textBytes: [item.title, item.content, item.html, item.comment, item.language]
        .reduce<number>((sum, value) => sum + Buffer.byteLength(value ?? '', 'utf8'), textByItem.get(item.id) ?? 0),
      paths: pathsByItem.get(item.id) ?? []
    }))
    const plan = planLimits(costed, sizes, settings.maxItems, settings.budgetBytes)
    if (plan.blocked !== 'protected-budget' && plan.removeIds.length) {
      db.transaction(() => {
        const remove = db.prepare(`UPDATE items SET deleted_at = ?, updated_at = ?
          WHERE id = ? AND deleted_at IS NULL AND is_pinned = 0
            AND NOT EXISTS (SELECT 1 FROM item_assets a WHERE a.item_id = items.id AND a.is_pinned = 1)`)
        for (const id of plan.removeIds) {
          if (remove.run(now, now, id).changes !== 1) throw new Error('History changed while enforcing storage limits')
        }
      })()
    }
    return plan
  })
}
