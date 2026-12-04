import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import Database from 'better-sqlite3'
import type { Item, ItemAsset } from '../../shared/types'
import { isOwnedStoragePath, linkedStorageReferences, storageKey } from './storage-paths'
import { withStorageLock } from './storage-lock'

interface BackupItem extends Item {
  assets: ItemAsset[]
}

async function regularFile(path: string): Promise<void> {
  const directory = await lstat(dirname(path))
  const file = await lstat(path)
  if (!directory.isDirectory() || directory.isSymbolicLink() || !file.isFile() || file.isSymbolicLink()) {
    throw new Error('Backup contains an unsafe file or directory')
  }
}

async function digest(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

function backupPath(root: string, directory: 'assets' | 'thumbs', relative: string): string {
  if (isAbsolute(relative)) throw new Error('Backup contains an absolute managed path')
  const path = resolve(root, relative)
  if (!isOwnedStoragePath(root, directory, path)) throw new Error('Backup contains an unsafe managed path')
  return path
}

function validateItem(item: Item): void {
  const text = (value: unknown): boolean => value === null ||
    (typeof value === 'string' && value.length <= 2 * 1024 * 1024)
  const integer = (value: unknown): boolean => Number.isSafeInteger(value)
  if (!integer(item.id) || item.id < 1 ||
    !['text', 'url', 'color', 'image', 'file'].includes(item.type) ||
    !['clipboard', 'drop', 'upload', 'manual'].includes(item.source) ||
    !text(item.title) || !text(item.content) || !text(item.html) || !text(item.comment) || !text(item.language) ||
    (typeof item.comment === 'string' && item.comment.length > 200) ||
    typeof item.content_hash !== 'string' || !item.content_hash || item.content_hash.length > 256 ||
    ![0, 1].includes(item.is_pinned) || ![0, 1].includes(item.is_sensitive) ||
    (item.pin_order !== null && !integer(item.pin_order)) || !integer(item.use_count) ||
    !integer(item.created_at) || !integer(item.updated_at) || !integer(item.last_used_at) ||
    item.deleted_at !== null) throw new Error('Backup contains an invalid item')
}

function validateAsset(asset: ItemAsset): void {
  const text = (value: unknown): boolean => value === null ||
    (typeof value === 'string' && value.length <= 2 * 1024 * 1024)
  const optionalInteger = (value: unknown): boolean => value === null || Number.isSafeInteger(value)
  if (!Number.isSafeInteger(asset.id) || asset.id < 1 || !Number.isSafeInteger(asset.item_id) ||
    !Number.isSafeInteger(asset.position) || asset.position < 0 ||
    (asset.storage !== 'managed' && asset.storage !== 'linked') ||
    typeof asset.path !== 'string' || !asset.path || asset.path.length > 32_767 ||
    typeof asset.original_name !== 'string' || !asset.original_name || asset.original_name.length > 32_767 ||
    !text(asset.mime) || !text(asset.sha256) || !text(asset.thumb_path) || !text(asset.caption) ||
    (asset.is_pinned !== undefined && ![0, 1].includes(asset.is_pinned)) ||
    (asset.pin_order != null && (!Number.isSafeInteger(asset.pin_order) || asset.pin_order < 0)) ||
    !Number.isSafeInteger(asset.size_bytes) || asset.size_bytes < 0 ||
    !optionalInteger(asset.width) || !optionalInteger(asset.height)) {
    throw new Error('Backup contains an invalid asset')
  }
  if (asset.storage === 'linked' && !isAbsolute(asset.path)) throw new Error('Backup contains an invalid linked path')
  if (asset.original_path != null && (typeof asset.original_path !== 'string' ||
    asset.original_path.length > 32_767 || !isAbsolute(asset.original_path))) {
    throw new Error('Backup contains an invalid original path')
  }
}

export async function exportBackup(db: Database.Database, root: string, destination: string): Promise<void> {
  await withStorageLock(async () => {
    await mkdir(destination)
    const databasePath = join(destination, 'whelf.db')
    await db.backup(databasePath)
    const copy = new Database(databasePath)
    try {
      copy.pragma('foreign_keys = ON')
      copy.pragma('secure_delete = ON')
      copy.pragma('journal_mode = DELETE')
      copy.prepare('DELETE FROM items WHERE deleted_at IS NOT NULL').run()
      const assets = copy.prepare('SELECT * FROM item_assets ORDER BY id').all() as ItemAsset[]
      const files = new Map<string, { source: string; destination: string }>()
      const updates: Array<{ id: number; path: string; thumb: string | null }> = []
      for (const asset of assets) {
        let path = asset.path
        let thumb = asset.thumb_path
        for (const entry of [
          ...(asset.storage === 'managed' ? [{ directory: 'assets' as const, path: asset.path }] : []),
          ...(asset.thumb_path ? [{ directory: 'thumbs' as const, path: asset.thumb_path }] : [])
        ]) {
          if (!isOwnedStoragePath(root, entry.directory, entry.path)) throw new Error('Cannot export an unsafe managed path')
          const relative = join(entry.directory, basename(entry.path))
          const target = backupPath(destination, entry.directory, relative)
          files.set(storageKey(entry.path), { source: entry.path, destination: target })
          if (entry.directory === 'assets') path = relative
          else thumb = relative
        }
        updates.push({ id: asset.id, path, thumb })
      }
      for (const file of files.values()) {
        await regularFile(file.source)
        await mkdir(dirname(file.destination), { recursive: true })
        await copyFile(file.source, file.destination, constants.COPYFILE_EXCL)
      }
      copy.transaction(() => {
        const update = copy.prepare('UPDATE item_assets SET path = ?, thumb_path = ? WHERE id = ?')
        for (const entry of updates) update.run(entry.path, entry.thumb, entry.id)
      })()
      copy.exec('VACUUM')
    } finally {
      copy.close()
    }
  })
}

export async function importBackup(db: Database.Database, root: string, source: string): Promise<{ imported: number; conflicts: number; skippedCode: number }> {
  return withStorageLock(async () => {
    const databasePath = join(source, 'whelf.db')
    await regularFile(databasePath)
    const backup = new Database(databasePath, { readonly: true, fileMustExist: true })
    try {
      backup.pragma('trusted_schema = OFF')
      const version = backup.pragma('user_version', { simple: true }) as number
      if (![1, 2, 3, 4, 5].includes(version) ||
        backup.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('Backup database is invalid or unsupported')
      for (const table of ['items', 'item_assets']) {
        const row = backup.prepare('SELECT type FROM sqlite_master WHERE name = ?').get(table) as { type: string } | undefined
        if (row?.type !== 'table') throw new Error('Backup database has an invalid schema')
      }
      if (version >= 3 && !(backup.pragma('table_info(item_assets)') as Array<{ name: string }>)
        .some((column) => column.name === 'original_path')) throw new Error('Backup database has an invalid schema')
      if (version >= 4 && !(backup.pragma('table_info(item_assets)') as Array<{ name: string }>)
        .some((column) => column.name === 'is_pinned')) throw new Error('Backup database has an invalid schema')
      if (version >= 5 && !(backup.pragma('table_info(item_assets)') as Array<{ name: string }>)
        .some((column) => column.name === 'pin_order')) throw new Error('Backup database has an invalid schema')
      const rows = backup.prepare('SELECT * FROM items WHERE deleted_at IS NULL ORDER BY is_pinned DESC, pin_order, id').all() as Item[]
      const supported = rows.filter((row) => (row as { type: string }).type !== 'code')
      const skippedCode = rows.length - supported.length
      const items: BackupItem[] = supported.map((row) => {
        validateItem(row)
        const assets = backup.prepare('SELECT * FROM item_assets WHERE item_id = ? ORDER BY position, id').all(row.id) as ItemAsset[]
        for (const asset of assets) validateAsset(asset)
        return { ...row, assets }
      })
      const existing = db.prepare('SELECT 1 FROM items WHERE content_hash = ? AND deleted_at IS NULL')
      const candidates = items.filter((item) => !existing.get(item.content_hash))
      const linkedPaths = linkedStorageReferences(db)
      for (const item of candidates) {
        for (const asset of item.assets) {
          if (asset.storage === 'linked') linkedPaths.add(storageKey(asset.path))
          if (asset.original_path) linkedPaths.add(storageKey(asset.original_path))
        }
      }
      const files = new Map<string, { source: string; target: string }>()
      for (const item of candidates) {
        for (const asset of item.assets) {
          for (const entry of [
            ...(asset.storage === 'managed' ? [{ directory: 'assets' as const, path: asset.path }] : []),
            ...(asset.thumb_path ? [{ directory: 'thumbs' as const, path: asset.thumb_path }] : [])
          ]) {
            const from = backupPath(source, entry.directory, entry.path)
            const target = join(root, entry.directory, basename(from))
            files.set(storageKey(target), { source: from, target })
          }
        }
      }
      for (const file of files.values()) {
        await regularFile(file.source)
        const sourceHash = await digest(file.source)
        if (linkedPaths.has(storageKey(file.target))) {
          try {
            await regularFile(file.target)
          } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
              throw new Error('Backup managed file conflicts with a missing linked original')
            }
            throw error
          }
          if (await digest(file.target) !== sourceHash) throw new Error('Backup managed file conflicts with a linked original')
          continue
        }
        const directory = dirname(file.target)
        await mkdir(directory, { recursive: true })
        const info = await lstat(directory)
        if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe Whelf storage directory')
        const temporary = join(directory, `.backup-${randomUUID()}.tmp`)
        try {
          await copyFile(file.source, temporary, constants.COPYFILE_EXCL)
          if (await digest(temporary) !== sourceHash) throw new Error('Backup file changed during import')
          try {
            await copyFile(temporary, file.target, constants.COPYFILE_EXCL)
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
            await regularFile(file.target)
            if (await digest(file.target) !== sourceHash) throw new Error('Backup managed file conflicts with existing storage')
          }
        } finally {
          try {
            await unlink(temporary)
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
          }
        }
      }
      return db.transaction(() => {
        const insert = db.prepare(`INSERT INTO items
          (type, title, content, html, comment, language, content_hash, source, is_pinned, pin_order,
           is_sensitive, use_count, created_at, updated_at, last_used_at, deleted_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`)
        const addAsset = db.prepare(`INSERT INTO item_assets
          (item_id, position, storage, path, original_name, mime, size_bytes, sha256, width, height, thumb_path, caption, original_path, is_pinned, pin_order)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        const index = db.prepare(`INSERT INTO items_fts (rowid, title, content, comment, filenames)
          SELECT i.id, i.title, i.content, i.comment,
            (SELECT group_concat(a.original_name || ' ' || coalesce(a.caption,''), ' ') FROM item_assets a WHERE a.item_id = i.id)
          FROM items i WHERE i.id = ?`)
        const lastPin = db.prepare('SELECT coalesce(max(pin_order), -1) AS value FROM items WHERE deleted_at IS NULL AND is_pinned = 1')
          .get() as { value: number }
        let order = lastPin.value + 1
        let imported = 0
        for (const item of candidates) {
          if (existing.get(item.content_hash)) continue
          const result = insert.run(item.type, item.title, item.content, item.html, item.comment, item.language,
            item.content_hash, item.source, item.is_pinned, item.is_pinned ? order++ : null, item.is_sensitive,
            item.use_count, item.created_at, item.updated_at, item.last_used_at)
          const id = Number(result.lastInsertRowid)
          for (const asset of item.assets) {
            const path = asset.storage === 'managed' ? join(root, 'assets', basename(asset.path)) : asset.path
            const thumb = asset.thumb_path ? join(root, 'thumbs', basename(asset.thumb_path)) : null
            addAsset.run(id, asset.position, asset.storage, path, asset.original_name, asset.mime, asset.size_bytes,
              asset.sha256, asset.width, asset.height, thumb, asset.caption, asset.original_path ?? null, asset.is_pinned ?? 0, asset.pin_order ?? null)
          }
          index.run(id)
          imported += 1
        }
        return { imported, conflicts: items.length - imported, skippedCode }
      })()
    } finally {
      backup.close()
    }
  })
}
