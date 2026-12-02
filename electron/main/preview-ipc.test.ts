import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { ClipboardCapture } from '../clipboard/capture'
import { openDb } from '../db/connection'
import { ItemsRepository } from '../db/items.repo'
import { DockController } from './dock'
import { registerPreviewIpc } from './preview-ipc'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  openPath: vi.fn(async (_path: string) => ''),
  openExternal: vi.fn(async (_url: string) => {}),
  showItem: vi.fn(),
  writeText: vi.fn(async (_text: string) => {}),
  userData: '',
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
  shell: { openPath: mocks.openPath, openExternal: mocks.openExternal, showItemInFolder: mocks.showItem },
  app: { getPath: () => mocks.userData }, clipboard: {}, nativeImage: {}, screen: {}
}))
vi.mock('../native/win32', () => ({}))
vi.mock('../clipboard/write', () => ({ writeText: mocks.writeText }))

describe('preview IPC', () => {
  it('reveals recorded origins and opens managed files and text through temporary copies', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-preview-open-'))
    const migrations = ['001_init.sql', '002_remove_code_items.sql', '003_original_paths.sql', '004_asset_pins.sql']
      .map((name) => readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', name), 'utf8'))
    const db = openDb(join(root, 'whelf.db'), migrations)
    try {
      mocks.userData = root
      mocks.openPath.mockClear()
      mocks.showItem.mockClear()
      const source = join(root, 'original.pdf')
      const managed = join(root, 'hash')
      writeFileSync(source, 'original')
      writeFileSync(managed, 'managed')
      const repo = new ItemsRepository(db)
      const file = repo.insertOrBump({ type: 'file', contentHash: 'managed', assets: [{
        position: 0, storage: 'managed', path: managed, original_path: source, original_name: 'original.pdf',
        mime: null, size_bytes: 7, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      const old = repo.insertOrBump({ type: 'file', contentHash: 'old', assets: [{
        position: 0, storage: 'managed', path: managed, original_name: 'old.txt',
        mime: null, size_bytes: 7, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      const text = repo.insertOrBump({ type: 'text', content: 'hello', contentHash: 'text' })
      const window = new BrowserWindow()
      registerPreviewIpc(db, window, new DockController(window, 'top', () => {}, () => {}),
        new ClipboardCapture(db, window), () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      await mocks.handlers.get('preview:show-item-file')!(event, file.id)
      expect(mocks.showItem).toHaveBeenCalledWith(source)
      await expect(mocks.handlers.get('preview:show-item-file')!(event, old.id)).rejects.toThrow('location is unavailable')
      await mocks.handlers.get('preview:open-file')!(event, file.assets![0]!.id)
      const stagedFile = mocks.openPath.mock.calls.at(-1)![0]
      expect(stagedFile.endsWith('original.pdf')).toBe(true)
      expect(readFileSync(stagedFile, 'utf8')).toBe('managed')
      await mocks.handlers.get('preview:open-text')!(event, text.id)
      const stagedText = mocks.openPath.mock.calls.at(-1)![0]
      expect(stagedText.endsWith('.txt')).toBe(true)
      expect(readFileSync(stagedText, 'utf8')).toBe('hello')
      writeFileSync(stagedText, 'external edit')
      expect(repo.get(text.id)?.content).toBe('hello')
      expect(readFileSync(source, 'utf8')).toBe('original')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('only shows and copies paths for a single-file item', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-item-path-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const path = join(root, 'file.txt')
      writeFileSync(path, 'original')
      const asset = {
        position: 0, storage: 'linked' as const, path, original_name: 'file.txt',
        mime: null, size_bytes: 8, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }
      const repo = new ItemsRepository(db)
      const one = repo.insertOrBump({ type: 'file', contentHash: 'one', assets: [asset] })
      const group = repo.insertOrBump({ type: 'file', contentHash: 'group', assets: [asset, { ...asset, position: 1 }] })
      const window = new BrowserWindow()
      const capture = new ClipboardCapture(db, window)
      const suppress = vi.spyOn(capture, 'suppress')
      registerPreviewIpc(db, window, new DockController(window, 'top', () => {}, () => {}), capture, () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      await mocks.handlers.get('preview:show-item-file')!(event, one.id)
      await mocks.handlers.get('preview:copy-item-path')!(event, one.id)
      expect(mocks.showItem).toHaveBeenCalledWith(path)
      expect(mocks.writeText).toHaveBeenCalledWith(path)
      expect(suppress).toHaveBeenCalledWith(expect.stringMatching(/^text:/))
      await expect(mocks.handlers.get('preview:copy-item-path')!(event, group.id)).rejects.toThrow('single file')
      await mocks.handlers.get('preview:copy-asset-path')!(event, group.assets![0]!.id)
      expect(mocks.writeText).toHaveBeenCalledWith(path)
      await expect(mocks.handlers.get('preview:copy-asset-path')!(event, -1)).rejects.toThrow('Invalid asset id')
      await expect(mocks.handlers.get('preview:copy-asset-path')!({ sender: {}, senderFrame: {} }, group.assets![0]!.id)).rejects.toThrow('Invalid IPC sender')
      await expect(mocks.handlers.get('preview:show-item-file')!({ sender: {}, senderFrame: {} }, one.id)).rejects.toThrow('Invalid IPC sender')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('asks before merging an edit and preserves the draft when cancelled', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-preview-ipc-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const window = new BrowserWindow()
      const repo = new ItemsRepository(db)
      const source = repo.insertOrBump({ type: 'text', content: 'old', contentHash: 'old' })
      const target = repo.insertOrBump({ type: 'text', content: 'new',
        contentHash: `text:${createHash('sha256').update('new').digest('hex')}` })
      const controller = new DockController(window, 'top', () => {}, () => {})
      const preview = registerPreviewIpc(db, window, controller, new ClipboardCapture(db, window), () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const active = mocks.handlers.get('editor:active')!
      active(event, true)
      expect(preview.editing()).toBe(true)
      const save = mocks.handlers.get('editor:save')!
      const payload = { id: source.id, expected: 'old', content: 'new', asNew: false }
      mocks.response = 0
      expect(await save(event, payload)).toBeNull()
      expect(repo.get(source.id)?.content).toBe('old')
      mocks.response = 1
      expect(await save(event, payload)).toBe(target.id)
      active(event, false)
      expect(preview.editing()).toBe(false)
      await expect(save({ sender: {}, senderFrame: {} }, payload)).rejects.toThrow('Invalid IPC sender')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('confirms opening scripts and rejects non-HTTP external links', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-preview-shell-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      mocks.openPath.mockClear()
      mocks.openExternal.mockClear()
      const window = new BrowserWindow()
      const repo = new ItemsRepository(db)
      const path = join(root, 'example.cmd')
      writeFileSync(path, 'test')
      const file = repo.insertOrBump({ type: 'file', contentHash: 'script', assets: [{
        position: 0, storage: 'linked', path, original_name: 'example.cmd',
        mime: null, size_bytes: 4, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      const url = repo.insertOrBump({ type: 'url', content: 'ftp://example.com', contentHash: 'ftp' })
      registerPreviewIpc(db, window, new DockController(window, 'top', () => {}, () => {}),
        new ClipboardCapture(db, window), () => {})
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const open = mocks.handlers.get('preview:open-file')!
      mocks.response = 0
      await open(event, file.assets![0]!.id)
      expect(mocks.openPath).not.toHaveBeenCalled()
      mocks.response = 1
      await open(event, file.assets![0]!.id)
      expect(mocks.openPath).toHaveBeenCalledWith(path)
      await expect(mocks.handlers.get('preview:open-url')!(event, url.id)).rejects.toThrow('Only HTTP and HTTPS')
      expect(mocks.openExternal).not.toHaveBeenCalled()
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
