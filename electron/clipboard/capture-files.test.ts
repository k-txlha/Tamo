import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { defaultPreferences } from '../../shared/settings'
import { openDb } from '../db/connection'
import { ItemsRepository } from '../db/items.repo'

const mocks = vi.hoisted(() => ({ root: '', paths: [] as string[], duringThumbnail: () => {} }))
vi.mock('electron', () => ({
  app: { getPath: () => mocks.root },
  clipboard: {},
  nativeImage: { createThumbnailFromPath: async () => {
    mocks.duringThumbnail()
    return { isEmpty: () => false, toPNG: () => Buffer.from('new thumbnail') }
  } }
}))
vi.mock('../native/fileDrop', () => ({ readFileDropListNative: () => mocks.paths }))
vi.mock('../native/win32', () => ({
  GetClipboardSequenceNumber: () => 1, hasPrivateClipboardFormat: () => false,
  clipboardOwnerPath: () => null, hwndOf: () => 1n
}))
import { ClipboardCapture } from './capture'

describe('capture file rollback', () => {
  it('restores an existing thumbnail and never modifies a linked original when privacy changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-capture-privacy-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const original = join(root, 'original.png')
      writeFileSync(original, 'original content')
      const thumbs = join(root, 'thumbs')
      mkdirSync(thumbs)
      const thumb = join(thumbs, `${createHash('sha256').update(original).digest('hex')}.png`)
      writeFileSync(thumb, 'existing thumbnail')
      mocks.root = root
      mocks.paths = [original]
      const preferences = { ...defaultPreferences }
      mocks.duringThumbnail = () => { preferences.pausedUntil = -1 }
      const capture = new ClipboardCapture(db, {} as BrowserWindow, () => preferences)
      await expect(capture.capture()).rejects.toThrow('Privacy settings changed')
      expect(readFileSync(original, 'utf8')).toBe('original content')
      expect(readFileSync(thumb, 'utf8')).toBe('existing thumbnail')
      expect(readdirSync(thumbs)).toHaveLength(1)
      expect(new ItemsRepository(db).list(null)).toEqual([])
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not overwrite a thumbnail path that is also a linked original', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-capture-linked-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const original = join(root, 'original.png')
      writeFileSync(original, 'original content')
      const thumbs = join(root, 'thumbs')
      mkdirSync(thumbs)
      const linked = join(thumbs, `${createHash('sha256').update(original).digest('hex')}.png`)
      writeFileSync(linked, 'linked original')
      new ItemsRepository(db).insertOrBump({
        type: 'file', contentHash: 'linked:existing', assets: [{
          position: 0, storage: 'linked', path: linked, original_name: 'linked.png',
          mime: null, size_bytes: 15, sha256: null, width: null, height: null,
          thumb_path: null, caption: null
        }]
      })
      mocks.root = root
      mocks.paths = [original]
      mocks.duringThumbnail = () => {}
      const capture = new ClipboardCapture(db, {} as BrowserWindow, () => defaultPreferences)
      await expect(capture.capture()).rejects.toThrow('Cannot overwrite a linked original')
      expect(readFileSync(linked, 'utf8')).toBe('linked original')
      expect(new ItemsRepository(db).list(null)).toHaveLength(1)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
