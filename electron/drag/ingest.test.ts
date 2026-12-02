import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { openDb } from '../db/connection'
import { ItemsRepository } from '../db/items.repo'
import { MANAGED_LIMIT } from './storage'
import { IngestService } from './ingest'

vi.mock('electron', () => ({
  BrowserWindow: class { webContents = { send: vi.fn() } },
  app: {}, clipboard: {}, nativeImage: {}
}))

describe('file ingestion', () => {
  it('saves small files, links large drops and protects uploads without changing sources', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-ingest-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const small = join(root, 'small.txt')
      const large = join(root, 'large.txt')
      writeFileSync(small, 'example')
      const handle = openSync(large, 'w')
      ftruncateSync(handle, MANAGED_LIMIT + 1)
      closeSync(handle)
      const service = new IngestService(db, root, new BrowserWindow())
      const uploaded = (await service.files([small], 'upload'))[0]!
      const dropped = (await service.files([large], 'drop'))[0]!
      expect(uploaded.is_pinned).toBe(1)
      expect(uploaded.assets?.[0]?.storage).toBe('managed')
      expect(uploaded.assets?.[0]?.original_path).toBe(small)
      expect(readFileSync(uploaded.assets![0]!.path, 'utf8')).toBe('example')
      expect(readFileSync(small, 'utf8')).toBe('example')
      expect(dropped.assets?.[0]?.storage).toBe('linked')
      expect(dropped.assets?.[0]?.path).toBe(large)
      expect(service.text('#abc').type).toBe('color')
      new ItemsRepository(db).clear(null)
      expect(new ItemsRepository(db).get(uploaded.id)).not.toBeNull()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rolls back the entire import if a later file or grouping fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-ingest-atomic-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const file = join(root, 'first.txt')
      writeFileSync(file, 'original')
      const window = new BrowserWindow()
      const service = new IngestService(db, root, window)
      await expect(service.files([file, join(root, 'missing.txt')], 'drop')).rejects.toThrow()
      expect(new ItemsRepository(db).list(null)).toHaveLength(0)
      await expect(service.files([file], 'drop', new Set(), () => { throw new Error('Grouping failed') }))
        .rejects.toThrow('Grouping failed')
      expect(new ItemsRepository(db).list(null)).toHaveLength(0)
      expect(window.webContents.send).not.toHaveBeenCalledWith('items:changed', expect.anything())
      expect(readFileSync(file, 'utf8')).toBe('original')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('requires an explicit choice before linking an oversized upload', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-upload-limit-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const path = join(root, 'original.txt')
      writeFileSync(path, 'large')
      const service = new IngestService(db, root, new BrowserWindow(), () => 2)
      await expect(service.files([path], 'upload')).rejects.toThrow('retry the upload')
      const [item] = await service.files([path], 'upload', new Set(), undefined, 2, new Set([path]))
      expect(item?.assets?.[0]?.storage).toBe('linked')
      expect(readFileSync(path, 'utf8')).toBe('large')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not overwrite a linked original at a managed copy destination', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-ingest-linked-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const input = join(root, 'input.txt')
      writeFileSync(input, 'input content')
      const assets = join(root, 'assets')
      mkdirSync(assets)
      const linked = join(assets, createHash('sha256').update('input content').digest('hex'))
      writeFileSync(linked, 'linked original')
      new ItemsRepository(db).insertOrBump({
        type: 'file', contentHash: 'linked:existing', assets: [{
          position: 0, storage: 'linked', path: linked, original_name: 'linked.txt',
          mime: null, size_bytes: 15, sha256: null, width: null, height: null,
          thumb_path: null, caption: null
        }]
      })
      const service = new IngestService(db, root, new BrowserWindow())
      await expect(service.files([input], 'drop')).rejects.toThrow('Cannot overwrite a linked original')
      expect(readFileSync(linked, 'utf8')).toBe('linked original')
      expect(new ItemsRepository(db).list(null)).toHaveLength(1)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
