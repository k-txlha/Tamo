import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { openDb } from './connection'
import { ItemsRepository } from './items.repo'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'whelf-db-'))
  const databasePath = join(dir, 'whelf.db')
  const migration = readFileSync(join(process.cwd(), 'electron/db/migrations/001_init.sql'), 'utf8')
  const db = openDb(databasePath, [migration])
  return {
    dir,
    db,
    repository: new ItemsRepository(db),
    cleanup: () => {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

describe('ItemsRepository', () => {
  it('inserts once and bumps duplicates', () => {
    const context = setup()
    try {
      const first = context.repository.insertOrBump({
        type: 'text',
        content: 'Hello Whelf',
        contentHash: 'text-hello'
      })

      const second = context.repository.insertOrBump({
        type: 'text',
        content: 'Hello Whelf',
        contentHash: 'text-hello'
      })

      expect(second.id).toBe(first.id)
      expect(second.use_count).toBe(1)
      expect(context.repository.list(null)).toHaveLength(1)
    } finally {
      context.cleanup()
    }
  })

  it('clear never removes pinned items', () => {
    const context = setup()
    try {
      const pinned = context.repository.insertOrBump({
        type: 'text',
        content: 'Pinned',
        contentHash: 'text-pinned'
      })
      context.repository.pin(pinned.id, true)
      context.repository.insertOrBump({
        type: 'text',
        content: 'Temporary',
        contentHash: 'text-temp'
      })

      const cleared = context.repository.clear(null)
      expect(cleared).toEqual([expect.any(Number)])
      expect(context.repository.get(pinned.id)).not.toBeNull()
      expect(context.repository.list(null)).toHaveLength(1)
    } finally {
      context.cleanup()
    }
  })

  it('searches content and persists after reopening', () => {
    const context = setup()
    try {
      context.repository.insertOrBump({
        type: 'code',
        title: 'TypeScript sample',
        content: 'const answer = 42',
        language: 'typescript',
        contentHash: 'code-typescript'
      })
      expect(context.repository.search('script', null)).toHaveLength(1)
      context.db.close()

      const migration = readFileSync(join(process.cwd(), 'electron/db/migrations/001_init.sql'), 'utf8')
      const reopened = openDb(context.db.name, [migration])
      try {
        expect(new ItemsRepository(reopened).search('answer', null)).toHaveLength(1)
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(join(context.db.name, '..'), { recursive: true, force: true })
    }
  })
})

describe('database compatibility', () => {
  it.each([0, 1, 7])('rejects an incompatible version %i database without changing it', (version) => {
    const dir = mkdtempSync(join(tmpdir(), 'whelf-incompatible-'))
    const path = join(dir, 'whelf.db')
    try {
      const original = new Database(path)
      original.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, contentHash TEXT)')
      original.prepare('INSERT INTO items (contentHash) VALUES (?)').run('preserved')
      original.pragma(`user_version = ${version}`)
      original.close()

      const migration = readFileSync(join(process.cwd(), 'electron/db/migrations/001_init.sql'), 'utf8')
      expect(() => openDb(path, [migration])).toThrow(
        version === 0 ? 'Unversioned database' : version === 1 ? 'Incompatible database schema' : 'Incompatible database version'
      )

      const reopened = new Database(path, { readonly: true })
      try {
        expect(reopened.pragma('user_version', { simple: true })).toBe(version)
        expect(reopened.prepare('SELECT contentHash FROM items').get()).toEqual({ contentHash: 'preserved' })
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
