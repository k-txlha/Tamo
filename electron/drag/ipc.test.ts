import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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
  capturePage: vi.fn(async (_bounds: { x: number; y: number; width: number; height: number }) => mocks.dragPreview),
  dragPreview: {
    isEmpty: () => false,
    getSize: () => ({ width: 240, height: 180 }),
    toBitmap: () => Buffer.alloc(240 * 180 * 4, 255),
    resize: vi.fn(() => mocks.resizedPreview)
  },
  resizedPreview: {
    isEmpty: () => false,
    getSize: () => ({ width: 80, height: 60 }),
    toBitmap: () => Buffer.alloc(80 * 60 * 4, 255)
  },
  roundedPreview: { isEmpty: () => false },
  roundedPixels: null as Buffer | null,
  fileIcon: { isEmpty: () => false },
  fallbackIcon: {},
  getFileIcon: vi.fn(async () => mocks.fileIcon),
  showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: [] as string[] }))
}))

vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = { mainFrame: {}, send: mocks.send, startDrag: mocks.startDrag, capturePage: mocks.capturePage }
    setIgnoreMouseEvents() {}
    on() {}
  },
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  nativeImage: {
    createFromBuffer: (pixels: Buffer) => {
      mocks.roundedPixels = pixels
      return mocks.roundedPreview
    },
    createThumbnailFromPath: async () => ({ isEmpty: () => false, toPNG: () => Buffer.from('thumbnail') })
  },
  dialog: { showOpenDialog: mocks.showOpenDialog }, screen: {}, app: { getFileIcon: mocks.getFileIcon }, clipboard: {}
}))
vi.mock('../native/win32', () => ({}))
vi.mock('../native/fileDrop', () => ({}))

const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
const assetPinOrder = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '005_asset_pin_order.sql'), 'utf8')

describe('drag IPC', () => {
  it('groups multiple uploads without modifying existing cards and supports mixed file removal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-upload-group-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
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
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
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
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      mocks.send.mockClear()
      mocks.startDrag.mockClear()
      mocks.capturePage.mockClear()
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
      const bounds = { x: 30, y: 20, width: 180, height: 140 }
      await expect(mocks.handlers.get('drag:start')!(event, { token: tokens[0], preview: bounds }))
        .rejects.toThrow('Drag is no longer available')
      expect(repository.list(null).every((item) => item.use_count === 0)).toBe(true)
      await mocks.handlers.get('drag:start')!(event, { token: tokens[6], preview: bounds })
      expect(repository.list(null).filter((item) => item.use_count === 1)).toHaveLength(1)
      const payload = mocks.startDrag.mock.calls[0]?.[0] as { files: string[] }
      expect(mocks.capturePage).toHaveBeenCalledWith(bounds)
      expect(mocks.dragPreview.resize).toHaveBeenCalledWith({ width: 80, height: 60 })
      expect(mocks.getFileIcon).toHaveBeenCalledWith(payload.files[0], { size: 'large' })
      expect(mocks.startDrag.mock.calls[0]?.[0]).toMatchObject({ icon: mocks.roundedPreview })
      expect(mocks.roundedPixels).not.toBeNull()
      expect(mocks.roundedPixels?.[(0 * 80 + 0) * 4 + 3]).toBe(0)
      expect(mocks.roundedPixels?.[(30 * 80 + 40) * 4 + 3]).toBe(255)
      await expect(mocks.handlers.get('ingest:files')!(event, {
        files: payload.files.map((path) => ({ path, name: 'file-6.txt', bytes: null })),
        target: null, stack: false
      })).resolves.toBeUndefined()
      expect(repository.list(null)).toHaveLength(7)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        mocks.getFileIcon.mockRejectedValueOnce(new Error('Shell icon unavailable'))
        const fallback = await mocks.handlers.get('drag:prepare')!(event, {
          ids: [repository.list(null)[0]!.id], explicit: false
        }) as { token: string }
        await mocks.handlers.get('drag:start')!(event, { token: fallback.token })
        expect(mocks.startDrag.mock.calls[1]?.[0]).toMatchObject({ icon: mocks.fallbackIcon })
        expect(warn).toHaveBeenCalledWith('Could not load a file icon for native dragging; using a generic icon')
      } finally {
        warn.mockRestore()
      }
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
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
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

  it('combines an internal mixed selection onto a file card without changing linked originals', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drag-combine-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      mocks.startDrag.mockClear()
      const window = new BrowserWindow()
      registerDragIpc(db, window, new DockController(window, 'top', () => {}, () => {}), root)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repository = new ItemsRepository(db)
      const make = (name: string, type: 'image' | 'file') => {
        const path = join(root, name)
        writeFileSync(path, name)
        return repository.insertOrBump({ type, contentHash: name, assets: [{
          position: 0, storage: 'linked', path, original_name: name, mime: null,
          size_bytes: name.length, sha256: null, width: null, height: null, thumb_path: null, caption: null
        }] })
      }
      const image = make('image.png', 'image')
      const file = make('file.txt', 'file')
      const target = make('target.txt', 'file')
      repository.pin(image.id, true)
      const prepared = await mocks.handlers.get('drag:prepare')!(event, { ids: [image.id, file.id], explicit: false }) as { token: string }
      let dropped: Promise<unknown> | undefined
      mocks.startDrag.mockImplementationOnce(({ files }) => {
        dropped = mocks.handlers.get('ingest:files')!(event, {
          files: [...files].reverse().map((path) => ({ path, name: path.endsWith('image.png') ? 'image.png' : 'file.txt', bytes: null })),
          target: target.id, stack: false
        }) as Promise<unknown>
      })
      await mocks.handlers.get('drag:start')!(event, { token: prepared.token })
      expect(dropped).toBeDefined()
      await dropped
      expect(repository.list(null)).toHaveLength(1)
      expect(repository.get(target.id)).toMatchObject({ type: 'file', is_pinned: 1 })
      expect(repository.get(target.id)?.assets).toHaveLength(3)
      expect(readFileSync(join(root, 'image.png'), 'utf8')).toBe('image.png')
      expect(readFileSync(join(root, 'file.txt'), 'utf8')).toBe('file.txt')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('imports an external file dropped over a file card without grouping it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-external-file-drop-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const window = new BrowserWindow()
      registerDragIpc(db, window, new DockController(window, 'top', () => {}, () => {}), root)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const target = repo.insertOrBump({ type: 'file', contentHash: 'target', assets: [{
        position: 0, storage: 'linked', path: join(root, 'target.txt'), original_name: 'target.txt',
        mime: null, size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      const path = join(root, 'external.txt')
      writeFileSync(path, 'external')
      await mocks.handlers.get('ingest:files')!(event, {
        files: [{ path, name: 'external.txt', bytes: null }], target: target.id, stack: false
      })
      expect(repo.list(null)).toHaveLength(2)
      expect(repo.get(target.id)?.assets).toHaveLength(1)
      expect(readFileSync(path, 'utf8')).toBe('external')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('imports non-image drops over an image card as individual file items', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drop-file-over-image-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const window = new BrowserWindow()
      registerDragIpc(db, window, new DockController(window, 'top', () => {}, () => {}), root)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const image = repo.insertOrBump({ type: 'image', contentHash: 'target-image', assets: [{
        position: 0, storage: 'linked', path: join(root, 'target.png'), original_name: 'target.png',
        mime: null, size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      const paths = [join(root, 'external.txt'), join(root, 'external.pdf')]
      paths.forEach((path) => writeFileSync(path, path))
      const drop = mocks.handlers.get('ingest:files')!
      await drop(event, {
        files: [{ path: paths[0], name: 'external.txt', bytes: null }], target: image.id, stack: false
      })
      await drop(event, {
        files: [{ path: paths[1], name: 'external.pdf', bytes: null }], target: image.id, stack: true
      })
      const items = repo.list(null)
      expect(items).toHaveLength(3)
      expect(repo.get(image.id)?.assets).toHaveLength(1)
      expect(items.filter((item) => item.type === 'file').map((item) => item.assets?.[0]?.original_name).sort())
        .toEqual(['external.pdf', 'external.txt'])
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('ingests local file URLs from external drag sources as file items', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drop-file-url-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
    try {
      const window = new BrowserWindow()
      registerDragIpc(db, window, new DockController(window, 'top', () => {}, () => {}), root)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const path = join(root, 'code-file.txt')
      writeFileSync(path, 'file from the workspace')
      await mocks.handlers.get('ingest:file-urls')!(event, {
        urls: [pathToFileURL(path).href], target: null, stack: false
      })
      const item = repo.list(null)[0]!
      expect(item.type).toBe('file')
      expect(item.assets?.[0]?.original_name).toBe('code-file.txt')
      expect(item.assets?.[0]?.storage).toBe('managed')
      expect(readFileSync(item.assets![0]!.path, 'utf8')).toBe('file from the workspace')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('splits a dragged file-group member when dropped over an image card', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drop-group-member-over-image-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins, assetPinOrder])
    try {
      mocks.startDrag.mockClear()
      const window = new BrowserWindow()
      registerDragIpc(db, window, new DockController(window, 'top', () => {}, () => {}), root)
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame }
      const repo = new ItemsRepository(db)
      const paths = [join(root, 'one.txt'), join(root, 'two.txt')]
      paths.forEach((path) => writeFileSync(path, path))
      const group = repo.insertOrBump({
        type: 'file', title: '2 files', contentHash: 'file-group',
        assets: paths.map((path, position) => ({
          position, storage: 'linked', path, original_name: path.split(/[\\/]/).pop()!,
          mime: null, size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
        }))
      })
      const image = repo.insertOrBump({ type: 'image', contentHash: 'target-image', assets: [{
        position: 0, storage: 'linked', path: join(root, 'target.png'), original_name: 'target.png',
        mime: null, size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }] })
      const asset = group.assets![0]!
      const prepared = await mocks.handlers.get('drag:prepare')!(event, {
        ids: [group.id], assetIds: [asset.id], explicit: false
      }) as { token: string }
      let dropped: Promise<unknown> | undefined
      mocks.startDrag.mockImplementationOnce(({ files }) => {
        dropped = mocks.handlers.get('ingest:files')!(event, {
          files: files.map((path) => ({ path, name: 'one.txt', bytes: null })),
          target: image.id, stack: false
        }) as Promise<unknown>
      })
      await mocks.handlers.get('drag:start')!(event, { token: prepared.token })
      expect(dropped).toBeDefined()
      await dropped
      expect(repo.get(group.id)?.assets?.map((value) => value.original_name)).toEqual(['two.txt'])
      expect(repo.get(image.id)?.assets).toHaveLength(1)
      expect(repo.list(null).filter((item) => item.type === 'file').map((item) => item.assets?.[0]?.original_name))
        .toContain('one.txt')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects browser files over the copy limit rather than linking temporary files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-drop-limit-'))
    const migration = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '001_init.sql'), 'utf8')
    const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
    const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
    const db = openDb(join(root, 'whelf.db'), [migration, removeCode, originalPaths, assetPins])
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
      expect(asset.original_path).toBeNull()
      expect(readFileSync(asset.path, 'utf8')).toBe('AB')
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
