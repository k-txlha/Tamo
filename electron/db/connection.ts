import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

function validateExistingSchema(db: Database.Database, version: number): void {
  if (version === 0) {
    const objects = db.prepare(`
      SELECT name FROM sqlite_master
      WHERE name NOT LIKE 'sqlite_%' AND type IN ('table', 'view')
      LIMIT 1
    `).get()
    if (objects) throw new Error('Unversioned database is not empty')
    return
  }

  const expected: Record<string, string[]> = {
    items: ['id', 'type', 'title', 'content', 'html', 'comment', 'language', 'content_hash', 'source', 'is_pinned', 'pin_order', 'is_sensitive', 'use_count', 'created_at', 'updated_at', 'last_used_at', 'deleted_at'],
    item_assets: ['id', 'item_id', 'position', 'storage', 'path', 'original_name', 'mime', 'size_bytes', 'sha256', 'width', 'height', 'thumb_path', 'caption'],
    settings: ['key', 'value'],
    items_fts: ['title', 'content', 'comment', 'filenames']
  }
  if (version >= 3) expected.item_assets!.push('original_path')
  if (version >= 4) expected.item_assets!.push('is_pinned')
  if (version >= 5) expected.item_assets!.push('pin_order')

  for (const [table, required] of Object.entries(expected)) {
    const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>
    if (required.some((name) => !columns.some((column) => column.name === name))) {
      throw new Error(`Incompatible database schema: ${table} is missing required columns`)
    }
  }
}

export function openDb(databasePath: string, migrations: string[]): Database.Database {
  mkdirSync(dirname(databasePath), { recursive: true })
  const db = new Database(databasePath)
  try {
    const current = db.pragma('user_version', { simple: true }) as number
    if (current > migrations.length) {
      throw new Error(`Incompatible database version ${current}; this app supports up to ${migrations.length}`)
    }
    validateExistingSchema(db, current)

    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('foreign_keys = ON')
    db.pragma('secure_delete = ON')

    for (let version = current; version < migrations.length; version += 1) {
      db.transaction(() => {
        db.exec(migrations[version]!)
        db.pragma(`user_version = ${version + 1}`)
      })()
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function defaultDatabasePath(userDataPath: string): string {
  return join(userDataPath, 'whelf.db')
}

export function userDataPath(appDataPath: string, isDevelopment: boolean): string {
  return join(appDataPath, isDevelopment ? 'Whelf-dev' : 'Whelf-Clipboard-Shelf')
}
