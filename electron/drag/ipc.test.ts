import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { openDb } from '../db/connection'
import { ItemsRepository } from '../db/items.repo'
import { DockController } from '../main/dock'
import { registerDragIpc } from './ipc'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  send: vi.fn(),
  startDrag: vi.fn((_options: { files: string[] }) => {}),
  showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: [] as string[] }))
}))

vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = { mainFrame: {}, send: mocks.send, startDrag: mocks.startDrag }
    setIgnoreMouseEvents() {}
    on() {}
  },
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  nativeImage: {
    createFromBuffer: () => ({}),
    createThumbnailFromPath: async () => ({ isEmpty: () => false, toPNG: () => Buffer.from('thumbnail') })
  },
  dialog: { showOpenDialog: mocks.showOpenDialog }, screen: {}, app: {}, clipboard: {}
}))
vi.mock('../native/win32', () => ({}))
vi.mock('../native/fileDrop', () => ({}))

describe('drag IPC', () => {
  it('groups multiple uploads without modifying existing cards and supports mixed file removal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-upload-group-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration])
    try {
      const image = join(root, 'image.png')
      const document = join(root, 'document.txt')
      const another = join(root, 'another.txt')
      writeFileSync(image, 'synthetic image')
      writeFileSync(document, 'synthetic document')
      writeFileSync(another, 'another file')
      const window = new BrowserWindow()
      const repo = new ItemsRepository(db)
      const existing = repo.insertOrBump({ type: 'text', content: 'keep', contentHash: 'keep' })
      registerDragIpc(db, window, new DockController(window, 'top', () => {}, () => {}), root)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [image, document, another] })
      await mocks.handlers.get('ingest:upload')!(event)
      const group = repo.list(null).find((item) => item.type === 'file')!
      expect(group.is_pinned).toBe(1)
      expect(group.assets?.map((asset) => asset.original_name)).toEqual(['image.png', 'document.txt', 'another.txt'])
      expect(repo.get(existing.id)?.content).toBe('keep')
      const removal = repo.removeFileAssets(group.id, [group.assets![0]!.id])
      expect(repo.get(group.id)?.assets?.map((asset) => asset.original_name)).toEqual(['document.txt', 'another.txt'])
      repo.undoImageRemoval(removal)
      expect(repo.get(group.id)?.assets).toHaveLength(3)
      const single = repo.removeFileAssets(group.id, [group.assets![0]!.id, group.assets![1]!.id])
      expect(repo.get(group.id)?.assets?.map((asset) => asset.original_name)).toEqual(['another.txt'])
      repo.undoImageRemoval(single)
      expect(repo.get(group.id)?.assets).toHaveLength(3)
      expect(readFileSync(image, 'utf8')).toBe('synthetic image')
      expect(readFileSync(document, 'utf8')).toBe('synthetic document')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('creates an image stack when every uploaded file is an image', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-upload-images-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration])
    try {
      const paths = [join(root, 'one.png'), join(root, 'two.png')]
      paths.forEach((path, index) => writeFileSync(path, `image ${index}`))
      const window = new BrowserWindow()
      registerDragIpc(db, window, new DockController(window, 'top', () => {}, () => {}), root)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: paths })
      await mocks.handlers.get('ingest:upload')!(event)
      const items = new ItemsRepository(db).list(null)
      expect(items).toHaveLength(1)
      expect(items[0]?.type).toBe('image')
      expect(items[0]?.assets).toHaveLength(2)
      expect(items[0]?.is_pinned).toBe(1)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('invalidates evicted tokens and ignores its own background drop', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drag-ipc-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration])
    try {
      mocks.send.mockClear()
      mocks.startDrag.mockClear()
      const window = new BrowserWindow()
      const dock = new DockController(window, 'top', () => {}, () => {})
      registerDragIpc(db, window, dock, root)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repository = new ItemsRepository(db)
      const tokens: string[] = []
      for (let index = 0; index < 7; index++) {
        const path = join(root, `asset-${index}`)
        writeFileSync(path, `file ${index}`)
        const item = repository.insertOrBump({ type: 'file', contentHash: `item-${index}`, assets: [{
          position: 0, storage: 'managed', path, original_name: `file-${index}.txt`,
          mime: null, size_bytes: 6, sha256: null, width: null, height: null, thumb_path: null, caption: null
        }] })
        const result = await mocks.handlers.get('drag:prepare')!(event, { ids: [item.id], explicit: false }) as { token: string }
        tokens.push(result.token)
      }
      expect(mocks.send).toHaveBeenCalledWith('drag:invalidated', tokens[0])
      expect(() => mocks.handlers.get('drag:start')!(event, tokens[0])).toThrow('Drag is no longer available')
      expect(repository.list(null).every((item) => item.use_count === 0)).toBe(true)
      mocks.handlers.get('drag:start')!(event, tokens[6])
      expect(repository.list(null).filter((item) => item.use_count === 1)).toHaveLength(1)
      const payload = mocks.startDrag.mock.calls[0]?.[0] as { files: string[] }
      await expect(mocks.handlers.get('ingest:files')!(event, {
        files: payload.files.map((path) => ({ path, name: 'file-6.txt', bytes: null })),
        target: null, stack: false
      })).resolves.toBeUndefined()
      expect(repository.list(null)).toHaveLength(7)
      const text = repository.insertOrBump({ type: 'text', content: 'text', contentHash: 'text-use' })
      mocks.handlers.get('drag:text-used')!(event, text.id)
      expect(repository.get(text.id)?.use_count).toBe(1)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('accepts duplicate image drops and a drop onto the same image', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drop-duplicates-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration])
    try {
      const window = new BrowserWindow()
      registerDragIpc(db, window, new DockController(window, 'top', () => {}, () => {}), root)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const path = join(root, 'image.png')
      writeFileSync(path, 'synthetic image')
      const file = { path, name: 'image.png', bytes: null }
      const drop = mocks.handlers.get('ingest:files')!
      await expect(drop(event, { files: [file, file], target: null, stack: true })).resolves.toBeUndefined()
      const items = new ItemsRepository(db).list(null)
      expect(items).toHaveLength(1)
      await expect(drop(event, { files: [file], target: items[0]!.id, stack: false })).resolves.toBeUndefined()
      expect(new ItemsRepository(db).list(null)).toHaveLength(1)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects browser files over the copy limit rather than linking temporary files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drop-limit-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration])
    try {
      const window = new BrowserWindow()
      registerDragIpc(db, window, new DockController(window, 'top', () => {}, () => {}), root,
        () => {}, () => {}, () => 2)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const drop = mocks.handlers.get('ingest:files')!
      await expect(drop(event, { files: [{ path: null, name: 'large.txt', bytes: new Uint8Array(3) }],
        target: null, stack: false })).rejects.toThrow('managed-copy limit')
      await drop(event, { files: [{ path: null, name: 'small.txt', bytes: new Uint8Array([65, 66]) }],
        target: null, stack: false })
      const asset = new ItemsRepository(db).list(null)[0]!.assets![0]!
      expect(asset.storage).toBe('managed')
      expect(readFileSync(asset.path, 'utf8')).toBe('AB')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
