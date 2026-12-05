import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { ClipboardCapture } from '../clipboard/capture'
import { openDb } from '../db/connection'
import { ItemsRepository } from '../db/items.repo'
import { DockController } from './dock'
import { registerOrganizeIpc } from './organize-ipc'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  text: vi.fn(async (_value: string) => {}),
  files: vi.fn((_hwnd: bigint, _paths: string[]) => true),
  response: 0
}))
vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = { mainFrame: {}, send: vi.fn() }
    setIgnoreMouseEvents() {}
    on() {}
  },
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  dialog: { showMessageBox: async () => ({ response: mocks.response }) },
  app: {}, clipboard: {}, nativeImage: {}, screen: {}
}))
vi.mock('../native/win32', () => ({ hwndOf: () => 1n }))
vi.mock('../native/fileDrop', () => ({ writeDropFilesNative: mocks.files }))
vi.mock('../clipboard/write', () => ({ writeText: mocks.text }))

const assetPinOrder = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '005_asset_pin_order.sql'), 'utf8')

describe('organization IPC', () => {
  it('reorders pinned group members without changing the underlying file order', () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-group-pin-order-'))
    const migrations = ['001_init.sql', '002_remove_code_items.sql', '003_original_paths.sql', '004_asset_pins.sql', '005_asset_pin_order.sql']
      .map((name) => readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', name), 'utf8'))
    const db = openDb(join(root, 'whelf.db'), migrations)
    try {
      const window = new BrowserWindow()
      registerOrganizeIpc(db, window, new DockController(window, 'top', () => {}, () => {}),
        new ClipboardCapture(db, window), root, () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const group = repo.insertOrBump({ type: 'file', contentHash: 'group-order', assets:
        ['a.txt', 'b.txt', 'c.txt'].map((name, position) => ({
          position, storage: 'linked', path: join(root, name), original_name: name, mime: null,
          size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
        })) })
      const [a, b, c] = group.assets!
      repo.setAssetPinned(group.id, a!.id, true)
      repo.setAssetPinned(group.id, c!.id, true)
      const reorder = mocks.handlers.get('group:reorder-pin')!
      const get = mocks.handlers.get('group:get')!
      expect(() => reorder(event, { itemId: group.id, assetId: b!.id, targetId: a!.id, after: false }))
        .toThrow('Invalid pinned group member')
      expect(() => reorder(event, { itemId: group.id, assetId: a!.id, targetId: 999, after: false }))
        .toThrow('Invalid pinned group member')
      expect(() => reorder({ sender: {}, senderFrame: {} }, { itemId: group.id, assetId: a!.id, targetId: c!.id, after: true }))
        .toThrow('Invalid IPC sender')
      reorder(event, { itemId: group.id, assetId: a!.id, targetId: c!.id, after: true })
      expect(get(event, group.id)).toMatchObject({ assets: [{ name: 'c.txt' }, { name: 'a.txt' }, { name: 'b.txt' }] })
      expect(repo.get(group.id)?.assets?.map((asset) => asset.original_name)).toEqual(['a.txt', 'b.txt', 'c.txt'])
      const reopened = openDb(join(root, 'whelf.db'), migrations)
      try {
        expect(new ItemsRepository(reopened).get(group.id)?.assets?.map((asset) => asset.pin_order)).toEqual([2, null, 0])
      } finally {
        reopened.close()
      }
      const removal = repo.removeFileAssets(group.id, [b!.id])
      repo.undoImageRemoval(removal)
      expect(get(event, group.id)).toMatchObject({ assets: [{ name: 'c.txt' }, { name: 'a.txt' }, { name: 'b.txt' }] })
      reorder(event, { itemId: group.id, assetId: a!.id, targetId: c!.id, after: false })
      expect(get(event, group.id)).toMatchObject({ assets: [{ name: 'a.txt' }, { name: 'c.txt' }, { name: 'b.txt' }] })
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns the stack comment for its header without exposing asset paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-stack-header-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      const window = new BrowserWindow()
      registerOrganizeIpc(db, window, new DockController(window, 'top', () => {}, () => {}),
        new ClipboardCapture(db, window), root, () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const stack = repo.insertOrBump({ type: 'image', title: 'Old name', comment: 'My photos', contentHash: 'stack', assets:
        ['a.png', 'b.png'].map((name, position) => ({
          position, storage: 'linked', path: join(root, name), original_name: name, mime: null,
          size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
        })) })
      const getStack = mocks.handlers.get('stack:get')!
      expect(getStack(event, stack.id)).toMatchObject({
        title: 'Old name', comment: 'My photos',
        assets: [{ name: 'a.png' }, { name: 'b.png' }]
      })
      const result = getStack(event, stack.id) as { assets: Array<Record<string, unknown>> }
      expect(result.assets[0]).not.toHaveProperty('path')
      const pinAsset = mocks.handlers.get('group:pin-asset')!
      expect(() => pinAsset(event, { itemId: stack.id, assetId: result.assets[0]!.id, pinned: 'yes' }))
        .toThrow('Invalid member pin request')
      pinAsset(event, { itemId: stack.id, assetId: result.assets[1]!.id, pinned: true })
      expect(getStack(event, stack.id)).toMatchObject({
        assets: [{ name: 'b.png', isPinned: true }, { name: 'a.png', isPinned: false }]
      })
      pinAsset(event, { itemId: stack.id, assetId: result.assets[0]!.id, pinned: true })
      expect(getStack(event, stack.id)).toMatchObject({
        assets: [{ name: 'a.png', isPinned: true }, { name: 'b.png', isPinned: true }]
      })
      pinAsset(event, { itemId: stack.id, assetId: result.assets[1]!.id, pinned: false })
      expect(getStack(event, stack.id)).toMatchObject({
        assets: [{ name: 'a.png', isPinned: true }, { name: 'b.png', isPinned: false }]
      })
      repo.update(stack.id, { comment: null })
      expect(getStack(event, stack.id)).toMatchObject({ comment: null })
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('validates file-group comments and moving members out', () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-group-member-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      const window = new BrowserWindow()
      registerOrganizeIpc(db, window, new DockController(window, 'top', () => {}, () => {}),
        new ClipboardCapture(db, window), root, () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const group = repo.insertOrBump({ type: 'file', title: '3 files', contentHash: 'group', assets:
        ['a.txt', 'b.txt', 'c.txt'].map((name, position) => ({
          position, storage: 'linked', path: join(root, name), original_name: name, mime: null,
          size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
        })) })
      const member = group.assets![0]!.id
      const caption = mocks.handlers.get('stack:caption')!
      expect(() => caption(event, { itemId: group.id, assetId: 999, caption: 'note' })).toThrow('File not found in group')
      caption(event, { itemId: group.id, assetId: member, caption: 'file note' })
      const split = mocks.handlers.get('group:split')!
      expect(() => split({ sender: {}, senderFrame: {} }, { itemId: group.id, assetIds: [member] })).toThrow('Invalid IPC sender')
      expect(() => split(event, { itemId: group.id, assetIds: [member, member] })).toThrow('Invalid item selection')
      const moved = split(event, { itemId: group.id, assetIds: [member] }) as number[]
      expect(repo.get(moved[0]!)?.comment).toBe('file note')
      expect(repo.get(group.id)?.assets).toHaveLength(2)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('validates and merges internal image/file drags without changing linked originals', () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-merge-ipc-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const window = new BrowserWindow()
      registerOrganizeIpc(db, window, new DockController(window, 'top', () => {}, () => {}),
        new ClipboardCapture(db, window), root, () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const make = (name: string, type: 'image' | 'file') => {
        const path = join(root, name)
        writeFileSync(path, name)
        return repo.insertOrBump({ type, contentHash: name, assets: [{
          position: 0, storage: 'linked', path, original_name: name, mime: null,
          size_bytes: name.length, sha256: null, width: null, height: null, thumb_path: null, caption: null
        }] })
      }
      const source = make('image.png', 'image')
      const target = make('document.txt', 'file')
      repo.pin(source.id, true)
      const merge = mocks.handlers.get('group:merge')!
      expect(() => merge({ sender: {}, senderFrame: {} }, { target: target.id, ids: [source.id] })).toThrow('Invalid IPC sender')
      expect(() => merge(event, { target: target.id, ids: [source.id, source.id] })).toThrow('Invalid item selection')
      expect(() => merge(event, { target: 999, ids: [source.id] })).toThrow('Invalid drop target')
      merge(event, { target: target.id, ids: [source.id] })
      expect(repo.get(target.id)).toMatchObject({ type: 'file', is_pinned: 1 })
      expect(repo.get(target.id)?.assets).toHaveLength(2)
      expect(repo.get(source.id)).toBeNull()
      expect(readFileSync(join(root, 'image.png'), 'utf8')).toBe('image.png')
      expect(readFileSync(join(root, 'document.txt'), 'utf8')).toBe('document.txt')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('copies text selections as text and mixed selections as named files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-organize-ipc-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      mocks.text.mockClear()
      mocks.files.mockClear()
      const window = new BrowserWindow()
      const capture = new ClipboardCapture(db, window)
      const suppress = vi.spyOn(capture, 'suppress')
      registerOrganizeIpc(db, window, new DockController(window, 'top', () => {}, () => {}), capture, root, () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const first = repo.insertOrBump({ type: 'text', content: 'first', contentHash: 'first' })
      const second = repo.insertOrBump({ type: 'text', content: 'second', contentHash: 'second' })
      const path = join(root, 'original.txt')
      writeFileSync(path, 'original file')
      const file = repo.insertOrBump({ type: 'file', contentHash: 'file', assets: [{
        position: 0, storage: 'linked', path, original_name: 'original.txt', mime: null,
        size_bytes: 13, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      const copy = mocks.handlers.get('items:copy-many')!
      await copy(event, [first.id, second.id])
      expect(mocks.text).toHaveBeenCalledWith('first\nsecond')
      expect(suppress).toHaveBeenCalledWith(expect.stringMatching(/^text:/))
      await copy(event, [first.id, file.id])
      const paths = mocks.files.mock.calls[0]![1]
      expect(readFileSync(paths[0]!, 'utf8')).toBe('first')
      expect(paths[1]).toBe(path)
      expect(readFileSync(path, 'utf8')).toBe('original file')
      expect(suppress).toHaveBeenCalledWith(expect.stringMatching(/^file:/))
      expect(() => mocks.handlers.get('stack:get')!({ sender: {}, senderFrame: {} }, first.id)).toThrow('Invalid IPC sender')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('requires confirmation before removing images from a pinned stack', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-pinned-stack-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      const window = new BrowserWindow()
      registerOrganizeIpc(db, window, new DockController(window, 'top', () => {}, () => {}),
        new ClipboardCapture(db, window), root, () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const image = repo.insertOrBump({ type: 'image', contentHash: 'image', assets: [{
        position: 0, storage: 'linked', path: join(root, 'image.png'), original_name: 'image.png',
        mime: null, size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      repo.pin(image.id, true)
      mocks.response = 0
      const remove = mocks.handlers.get('stack:remove')!
      expect(await remove(event, { itemId: image.id, assetIds: [image.assets![0]!.id] })).toBeNull()
      expect(repo.get(image.id)?.assets).toHaveLength(1)
      mocks.response = 1
      const token = await remove(event, { itemId: image.id, assetIds: [image.assets![0]!.id] })
      expect(typeof token).toBe('string')
      expect(repo.get(image.id)).toBeNull()
      await mocks.handlers.get('stack:undo-remove')!(event, token)
      expect(repo.get(image.id)?.assets).toHaveLength(1)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('confirms pinned file removal and undoes it without changing linked originals', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-pinned-group-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      const window = new BrowserWindow()
      registerOrganizeIpc(db, window, new DockController(window, 'top', () => {}, () => {}),
        new ClipboardCapture(db, window), root, () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const paths = [join(root, 'one.txt'), join(root, 'two.txt')]
      for (const path of paths) writeFileSync(path, 'original')
      const group = repo.insertOrBump({ type: 'file', contentHash: 'group', assets: paths.map((path, position) => ({
        position, storage: 'linked', path, original_name: `${position}.txt`,
        mime: null, size_bytes: 8, sha256: null, width: null, height: null, thumb_path: null, caption: null
      })) })
      repo.pin(group.id, true)
      const remove = mocks.handlers.get('group:remove')!
      const request = { itemId: group.id, assetIds: [group.assets![0]!.id] }
      mocks.response = 0
      expect(await remove(event, request)).toBeNull()
      expect(repo.get(group.id)?.assets).toHaveLength(2)
      mocks.response = 1
      const token = await remove(event, request)
      expect(repo.get(group.id)?.assets).toHaveLength(1)
      await mocks.handlers.get('stack:undo-remove')!(event, token)
      expect(repo.get(group.id)?.assets).toHaveLength(2)
      expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual(['original', 'original'])
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
