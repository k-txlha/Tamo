import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'

const mocks = vi.hoisted(() => ({ handle: vi.fn(), fetch: vi.fn(async () => new Response('asset')) }))
vi.mock('electron', () => ({ protocol: { handle: mocks.handle }, net: { fetch: mocks.fetch } }))
import { registerThumbnailProtocol } from './protocol'

describe('thumbnail protocol', () => {
  afterEach(() => vi.restoreAllMocks())

  it('serves only existing thumbnails inside the managed directory for live items', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-thumbnail-'))
    const thumbs = join(root, 'thumbs')
    mkdirSync(thumbs)
    const safe = join(thumbs, 'image.png')
    const outside = join(root, 'outside.png')
    writeFileSync(safe, 'safe')
    writeFileSync(outside, 'outside')
    const db = new Database(':memory:')
    db.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, deleted_at INTEGER, type TEXT);
      CREATE TABLE item_assets (id INTEGER PRIMARY KEY, item_id INTEGER, thumb_path TEXT, path TEXT, storage TEXT);
      INSERT INTO items VALUES (1, NULL, 'image'), (2, 1, 'image');
    `)
    const insert = db.prepare('INSERT INTO item_assets VALUES (?, ?, ?, ?, ?)')
    insert.run(1, 1, safe, safe, 'linked')
    insert.run(2, 1, outside, outside, 'linked')
    insert.run(3, 2, safe, safe, 'linked')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      registerThumbnailProtocol(db, thumbs)
      const handler = mocks.handle.mock.calls.at(-1)?.[1] as (request: Request) => Promise<Response>
      const allowed = await handler(new Request('whelf://thumbnail/1'))
      expect(allowed.status).toBe(200)
      expect(allowed.headers.get('content-type')).toBe('image/png')
      expect(await allowed.text()).toBe('safe')
      expect((await handler(new Request('whelf://thumbnail/2'))).status).toBe(404)
      expect((await handler(new Request('whelf://thumbnail/3'))).status).toBe(404)
      expect((await handler(new Request('whelf://thumbnail/999'))).status).toBe(404)
      expect((await handler(new Request('whelf://asset/1'))).status).toBe(415)
      expect((await handler(new Request('whelf://thumbnail/1?path=anything'))).status).toBe(404)
      expect(log).toHaveBeenCalledOnce()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('serves only recognized raster images and rejects escaped managed paths', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-asset-'))
    const thumbs = join(root, 'thumbs')
    const assets = join(root, 'assets')
    mkdirSync(thumbs)
    mkdirSync(assets)
    const image = join(assets, 'image.png')
    const outside = join(root, 'outside.png')
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    writeFileSync(image, png)
    writeFileSync(outside, png)
    const db = new Database(':memory:')
    db.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY, deleted_at INTEGER, type TEXT);
      CREATE TABLE item_assets (id INTEGER PRIMARY KEY, item_id INTEGER, thumb_path TEXT, path TEXT, storage TEXT);
      INSERT INTO items VALUES (1, NULL, 'image'), (2, NULL, 'file');
    `)
    const insert = db.prepare('INSERT INTO item_assets VALUES (?, ?, NULL, ?, ?)')
    insert.run(1, 1, image, 'managed')
    insert.run(2, 1, outside, 'managed')
    insert.run(3, 2, outside, 'linked')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      registerThumbnailProtocol(db, thumbs)
      const handler = mocks.handle.mock.calls.at(-1)?.[1] as (request: Request) => Promise<Response>
      const response = await handler(new Request('whelf://asset/1'))
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('image/png')
      expect((await handler(new Request('whelf://asset/2'))).status).toBe(404)
      const file = await handler(new Request('whelf://asset/3'))
      expect(file.status).toBe(200)
      expect(file.headers.get('content-type')).toBe('application/octet-stream')
      expect(file.headers.get('content-disposition')).toBe('attachment')
      expect(log).toHaveBeenCalledOnce()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
