import { describe, expect, it } from 'vitest'
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { openDb } from '../db/connection'
import { ItemsRepository } from '../db/items.repo'
import { cleanOldDragStaging, DragPreparationRequiresAction, prepareDrag } from './dragOut'
import { MANAGED_LIMIT } from './storage'

describe('drag staging', () => {
  it('keeps old staging directories containing recorded originals', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-staging-original-'))
    const migrations = ['001_init.sql', '002_remove_code_items.sql', '003_original_paths.sql', '004_asset_pins.sql']
      .map((name) => readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', name), 'utf8'))
    const db = openDb(join(root, 'whelf.db'), migrations)
    try {
      const keep = join(root, 'drag-temp', '1-00000000-0000-0000-0000-000000000001')
      const remove = join(root, 'drag-temp', '1-00000000-0000-0000-0000-000000000002')
      mkdirSync(keep, { recursive: true })
      mkdirSync(remove, { recursive: true })
      const original = join(keep, 'original.txt')
      writeFileSync(original, 'original')
      writeFileSync(join(remove, 'temp.txt'), 'temp')
      new ItemsRepository(db).insertOrBump({ type: 'file', contentHash: 'origin', assets: [{
        position: 0, storage: 'managed', path: join(root, 'copy'), original_path: original,
        original_name: 'file.txt', mime: null, size_bytes: 8, sha256: null, width: null,
        height: null, thumb_path: null, caption: null
      }] })
      await cleanOldDragStaging(root, db, 100_000_000)
      expect(readFileSync(original, 'utf8')).toBe('original')
      expect(existsSync(remove)).toBe(false)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('drags only selected files from a group without modifying the originals', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-group-drag-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const paths = [join(root, 'one.txt'), join(root, 'two.txt')]
      for (const path of paths) writeFileSync(path, 'original')
      const item = new ItemsRepository(db).insertOrBump({
        type: 'file', contentHash: 'group', assets: paths.map((path, position) => ({
          position, storage: 'linked', path, original_name: basename(path),
          mime: null, size_bytes: 8, sha256: null, width: null, height: null, thumb_path: null, caption: null
        }))
      })
      const result = await prepareDrag(db, root, [item.id], Infinity, [item.assets![1]!.id])
      expect(result.paths).toEqual([paths[1]])
      expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual(['original', 'original'])
      await expect(prepareDrag(db, root, [item.id], Infinity, [999999])).rejects.toThrow('Invalid file selection')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('uses full text, preserves managed filenames, and never modifies linked sources', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drag-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const repo = new ItemsRepository(db)
      const linked = join(root, 'original.txt')
      const managed = join(root, 'hash')
      writeFileSync(linked, 'linked')
      writeFileSync(managed, 'managed')
      const asset = (path: string, storage: 'managed' | 'linked', name: string) => ({
        position: 0, storage, path, original_name: name, mime: null, size_bytes: 6,
        sha256: null, width: null, height: null, thumb_path: null, caption: null
      })
      const original = repo.insertOrBump({ type: 'file', contentHash: 'linked', assets: [asset(linked, 'linked', 'original.txt')] })
      const saved = repo.insertOrBump({ type: 'file', contentHash: 'managed', assets: [asset(managed, 'managed', 'picture.png')] })
      const text = repo.insertOrBump({ type: 'text', content: 'full text', contentHash: 'text' })
      expect((await prepareDrag(db, root, [text.id])).text).toBe('full text')
      const result = await prepareDrag(db, root, [original.id, saved.id, text.id])
      expect(result.paths[0]).toBe(linked)
      expect(basename(result.paths[1]!)).toBe('picture.png')
      expect(readFileSync(result.paths[1]!, 'utf8')).toBe('managed')
      expect(readFileSync(result.paths[2]!, 'utf8')).toBe('full text')
      expect(readFileSync(linked, 'utf8')).toBe('linked')
      expect(readFileSync(managed, 'utf8')).toBe('managed')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports a linked file that has disappeared', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-missing-drag-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const item = new ItemsRepository(db).insertOrBump({
        type: 'file', contentHash: 'missing', assets: [{
          position: 0, storage: 'linked', path: join(root, 'missing.txt'), original_name: 'missing.txt',
          mime: null, size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
        }]
      })
      await expect(prepareDrag(db, root, [item.id])).rejects.toThrow('File moved or deleted')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not stage managed files above the automatic preparation limit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drag-limit-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const path = join(root, 'managed')
      writeFileSync(path, '123456')
      const item = new ItemsRepository(db).insertOrBump({
        type: 'file', contentHash: 'managed-limit', assets: [{
          position: 0, storage: 'managed', path, original_name: 'example.txt',
          mime: null, size_bytes: 6, sha256: null, width: null, height: null, thumb_path: null, caption: null
        }]
      })
      await expect(prepareDrag(db, root, [item.id], 5)).rejects.toBeInstanceOf(DragPreparationRequiresAction)
      expect(existsSync(join(root, 'drag-temp'))).toBe(false)
      const result = await prepareDrag(db, root, [item.id], 6)
      expect(readFileSync(result.paths[0]!, 'utf8')).toBe('123456')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('enforces the actual 100 MB automatic preparation threshold', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drag-100mb-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const path = join(root, 'large')
      const fd = openSync(path, 'w')
      try { ftruncateSync(fd, MANAGED_LIMIT + 1) } finally { closeSync(fd) }
      const item = new ItemsRepository(db).insertOrBump({
        type: 'file', contentHash: 'threshold', assets: [{
          position: 0, storage: 'managed', path, original_name: 'large.bin',
          mime: null, size_bytes: MANAGED_LIMIT + 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
        }]
      })
      await expect(prepareDrag(db, root, [item.id], MANAGED_LIMIT)).rejects.toBeInstanceOf(DragPreparationRequiresAction)
      expect(existsSync(join(root, 'drag-temp'))).toBe(false)
      const resize = openSync(path, 'r+')
      try { ftruncateSync(resize, MANAGED_LIMIT) } finally { closeSync(resize) }
      const staged = await prepareDrag(db, root, [item.id], MANAGED_LIMIT)
      expect(statSync(staged.paths[0]!).size).toBe(MANAGED_LIMIT)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('exports only the selected images from a stack', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drag-images-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const first = join(root, 'first.png')
      const second = join(root, 'second.png')
      writeFileSync(first, 'first')
      writeFileSync(second, 'second')
      const asset = (path: string) => ({
        position: 0, storage: 'linked' as const, path, original_name: basename(path),
        mime: null, size_bytes: 5, sha256: null, width: null, height: null, thumb_path: null, caption: null
      })
      const item = new ItemsRepository(db).insertOrBump({
        type: 'image', contentHash: 'stack:images', assets: [asset(first), asset(second)]
      })
      const chosen = item.assets![1]!.id
      const result = await prepareDrag(db, root, [item.id], 100, [chosen])
      expect(result.paths).toEqual([second])
      expect(result.assetIds).toEqual([chosen])
      await expect(prepareDrag(db, root, [item.id], 100, [999])).rejects.toThrow('Invalid image selection')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
