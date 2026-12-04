import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BrowserWindow } from 'electron'
import { openDb } from '../db/connection'
import { ItemsRepository } from '../db/items.repo'
import { ClipboardCapture } from '../clipboard/capture'
import { registerIpc } from './ipc'
import { defaultPreferences } from '../../shared/settings'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  notice: vi.fn(async () => ({ response: 0 })),
  writeFiles: vi.fn((_hwnd: bigint, _paths: string[]) => true),
  writeImage: vi.fn(async () => {}),
  writeText: vi.fn(async (_text: string, _html?: string) => {}),
  paste: vi.fn(async () => true),
  empty: true,
  root: ''
}))

vi.mock('electron', () => ({
  BrowserWindow: class { webContents = { mainFrame: {}, send: vi.fn() }; hide() {} },
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  dialog: { showMessageBox: mocks.notice, showErrorBox: vi.fn() },
  nativeImage: { createFromPath: () => ({ isEmpty: () => mocks.empty, toBitmap: () => Buffer.from('pixels') }) },
  app: { getPath: () => mocks.root }, clipboard: {}
}))
vi.mock('../native/fileDrop', () => ({ writeDropFilesNative: mocks.writeFiles }))
vi.mock('../native/win32', () => ({ hwndOf: () => 1n }))
vi.mock('../native/paste', () => ({ pasteInto: mocks.paste }))
vi.mock('../clipboard/write', () => ({ writeText: mocks.writeText, writeImage: mocks.writeImage }))

describe('image copy fallback', () => {
  it('copies only a validated group member using the regular image and file behavior', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-member-copy-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      mocks.root = root
      mocks.writeFiles.mockClear()
      mocks.writeImage.mockClear()
      const paths = ['one.txt', 'two.txt'].map((name) => join(root, name))
      paths.forEach((path) => writeFileSync(path, 'original'))
      const repo = new ItemsRepository(db)
      const group = repo.insertOrBump({ type: 'file', contentHash: 'group', assets: paths.map((path, position) => ({
        position, storage: 'linked', path, original_name: `${position}.txt`, mime: null,
        size_bytes: 8, sha256: null, width: null, height: null, thumb_path: null, caption: null
      })) })
      const image = repo.insertOrBump({ type: 'image', contentHash: 'images', assets: paths.map((path, position) => ({
        position, storage: 'linked', path, original_name: `${position}.png`, mime: null,
        size_bytes: 8, sha256: null, width: null, height: null, thumb_path: null, caption: null
      })) })
      const window = new BrowserWindow()
      registerIpc(db, window, new ClipboardCapture(db, window), () => 0n)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const copy = mocks.handlers.get('items:copy-asset')!
      await copy(event, { itemId: group.id, assetId: group.assets![1]!.id })
      expect(mocks.writeFiles).toHaveBeenCalledWith(1n, [paths[1]])
      mocks.empty = false
      await copy(event, { itemId: image.id, assetId: image.assets![0]!.id })
      expect(mocks.writeImage).toHaveBeenCalledOnce()
      await expect(copy(event, { itemId: group.id, assetId: image.assets![0]!.id })).rejects.toThrow('File not found in group')
      await expect(copy({ sender: {}, senderFrame: {} }, { itemId: group.id, assetId: group.assets![0]!.id })).rejects.toThrow('Invalid IPC sender')
      expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual(['original', 'original'])
    } finally {
      mocks.empty = true
      mocks.writeFiles.mockClear()
      mocks.writeImage.mockClear()
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('notifies before copying unsupported images as files, and does not fall back for missing files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-image-copy-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const path = join(root, 'image.gif')
      writeFileSync(path, 'synthetic image')
      mocks.root = root
      const item = new ItemsRepository(db).insertOrBump({
        type: 'image', contentHash: 'test-image', assets: [{
          position: 0, storage: 'managed', path, original_name: 'image.gif', mime: null,
          size_bytes: 15, sha256: null, width: null, height: null, thumb_path: null, caption: null
        }]
      })
      const window = new BrowserWindow()
      const capture = new ClipboardCapture(db, window)
      const suppress = vi.spyOn(capture, 'suppress')
      const release = vi.fn()
      registerIpc(db, window, capture, () => 0n, () => {}, () => release)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const copy = mocks.handlers.get('items:copy')!
      await expect(copy(event, item.id)).resolves.toBe(true)
      expect(mocks.notice).toHaveBeenCalledOnce()
      expect(mocks.notice.mock.invocationCallOrder[0]).toBeLessThan(mocks.writeFiles.mock.invocationCallOrder[0]!)
      const copiedPaths = mocks.writeFiles.mock.calls[0]?.[1]
      expect(copiedPaths).toHaveLength(1)
      expect(copiedPaths?.[0]).not.toBe(path)
      expect(copiedPaths?.[0]).toMatch(/image\.gif$/)
      expect(readFileSync(copiedPaths![0]!, 'utf8')).toBe('synthetic image')
      expect(suppress).toHaveBeenCalledWith(expect.stringMatching(/^file:/))
      expect(release).toHaveBeenCalledOnce()
      expect(mocks.writeImage).not.toHaveBeenCalled()
      mocks.empty = false
      await expect(copy(event, item.id)).resolves.toBe(true)
      expect(mocks.writeImage).toHaveBeenCalledOnce()
      expect(suppress).toHaveBeenCalledWith(expect.stringMatching(/^image:/))
      expect(mocks.notice).toHaveBeenCalledOnce()
      expect(mocks.writeFiles).toHaveBeenCalledOnce()
      mocks.empty = true
      unlinkSync(path)
      await expect(copy(event, item.id)).rejects.toThrow()
      expect(mocks.notice).toHaveBeenCalledOnce()
      expect(mocks.writeFiles).toHaveBeenCalledOnce()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('requires confirmation before deleting pinned cards', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-pinned-delete-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const repo = new ItemsRepository(db)
      const item = repo.insertOrBump({ type: 'text', content: 'pinned', contentHash: 'pinned-delete' })
      repo.pin(item.id, true)
      const window = new BrowserWindow()
      registerIpc(db, window, new ClipboardCapture(db, window), () => 0n)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const remove = mocks.handlers.get('items:delete')!
      mocks.notice.mockResolvedValueOnce({ response: 0 })
      await expect(remove(event, [item.id])).resolves.toEqual([])
      expect(repo.get(item.id)).not.toBeNull()
      mocks.notice.mockResolvedValueOnce({ response: 1 })
      await expect(remove(event, [item.id])).resolves.toEqual([item.id])
      expect(repo.get(item.id)).toBeNull()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('requires confirmation before deleting a group with a pinned member', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-pinned-member-delete-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const assetPinOrder = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '005_asset_pin_order.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      const repo = new ItemsRepository(db)
      const group = repo.insertOrBump({ type: 'image', contentHash: 'pinned-member-group', assets: ['one.png', 'two.png'].map((name, position) => ({
        position, storage: 'linked', path: join(root, name), original_name: name, mime: null,
        size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
      })) })
      repo.setAssetPinned(group.id, group.assets![0]!.id, true)
      const window = new BrowserWindow()
      registerIpc(db, window, new ClipboardCapture(db, window), () => 0n)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const remove = mocks.handlers.get('items:delete')!
      mocks.notice.mockResolvedValueOnce({ response: 0 })
      await expect(remove(event, [group.id])).resolves.toEqual([])
      expect(repo.get(group.id)).not.toBeNull()
      mocks.notice.mockResolvedValueOnce({ response: 1 })
      await expect(remove(event, [group.id])).resolves.toEqual([group.id])
      expect(repo.get(group.id)).toBeNull()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('uses the plain-text default without applying it to image items', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-plain-default-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      mocks.writeText.mockClear()
      mocks.writeImage.mockClear()
      mocks.empty = false
      const repo = new ItemsRepository(db)
      const text = repo.insertOrBump({ type: 'text', content: 'example', html: '<b>example</b>', contentHash: 'text-one' })
      const path = join(root, 'example.png')
      writeFileSync(path, 'synthetic image')
      const image = repo.insertOrBump({ type: 'image', contentHash: 'image-one', assets: [{
        position: 0, storage: 'managed', path, original_name: 'example.png', mime: null,
        size_bytes: 15, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      const window = new BrowserWindow()
      registerIpc(db, window, new ClipboardCapture(db, window), () => 1n, () => {}, () => () => {},
        () => {}, () => {}, () => ({ ...defaultPreferences, pastePlain: true, autoClose: false }))
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      await expect(mocks.handlers.get('items:paste')!(event, text.id)).resolves.toBe(true)
      expect(mocks.writeText).toHaveBeenCalledWith('example', undefined)
      await expect(mocks.handlers.get('items:paste')!(event, image.id)).resolves.toBe(true)
      expect(mocks.writeImage).toHaveBeenCalledOnce()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
