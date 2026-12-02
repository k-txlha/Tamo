import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { BrowserWindow } from 'electron'
import { defaultPreferences, type Preferences } from '../../shared/settings'

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  privateFormat: vi.fn(),
  sequence: vi.fn(),
  files: vi.fn(),
  insert: vi.fn(),
  owner: vi.fn(),
  stat: vi.fn(),
  lstat: vi.fn(),
  mkdir: vi.fn(),
  open: vi.fn(),
  readFile: vi.fn(),
  unlink: vi.fn(),
  writeFile: vi.fn(),
  thumbnail: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => 'C:\\whelf-test' },
  clipboard: { read: mocks.read },
  nativeImage: { createThumbnailFromPath: mocks.thumbnail }
}))
vi.mock('node:fs/promises', () => ({
  stat: mocks.stat,
  lstat: mocks.lstat,
  mkdir: mocks.mkdir,
  open: mocks.open,
  readFile: mocks.readFile,
  unlink: mocks.unlink,
  writeFile: mocks.writeFile
}))
vi.mock('../db/items.repo', () => ({
  ItemsRepository: class {
    insertOrBump = mocks.insert
  }
}))
vi.mock('../native/fileDrop', () => ({ readFileDropListNative: mocks.files }))
vi.mock('../native/win32', () => ({
  GetClipboardSequenceNumber: mocks.sequence,
  hasPrivateClipboardFormat: mocks.privateFormat,
  clipboardOwnerPath: mocks.owner,
  hwndOf: () => 1n
}))

import { ClipboardCapture, normalizedText, sha256 } from './capture'

describe('clipboard capture', () => {
  let preferences: Preferences
  beforeEach(() => {
    vi.resetAllMocks()
    preferences = { ...defaultPreferences }
    mocks.sequence.mockReturnValue(10)
    mocks.privateFormat.mockReturnValue(false)
    mocks.files.mockReturnValue(null)
    mocks.insert.mockReturnValue({ id: 1 })
    mocks.stat.mockResolvedValue({ isFile: () => true, size: 12 })
    mocks.lstat.mockImplementation((path: string) => {
      if (path.endsWith('\\assets') || path.endsWith('\\thumbs')) {
        return Promise.resolve({ isDirectory: () => true, isSymbolicLink: () => false })
      }
      return Promise.reject(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    })
    mocks.mkdir.mockResolvedValue(undefined)
    mocks.writeFile.mockResolvedValue(undefined)
    mocks.open.mockResolvedValue({ writeFile: mocks.writeFile, close: vi.fn().mockResolvedValue(undefined) })
    mocks.unlink.mockResolvedValue(undefined)
    mocks.thumbnail.mockResolvedValue({ isEmpty: () => false, toPNG: () => Buffer.from('thumbnail') })
  })

  function capture(): ClipboardCapture {
    const db = {} as Database.Database
    Object.assign(db, { prepare: () => ({ all: () => [] }) })
    return new ClipboardCapture(db, {} as BrowserWindow, () => preferences)
  }

  function clipboardText(text: string): void {
    mocks.read.mockResolvedValue([{
      types: ['text/plain'],
      getType: () => Promise.resolve(new Blob([text]))
    }])
  }

  it('does not read private or unverifiable clipboard content', async () => {
    mocks.privateFormat.mockReturnValue(true)
    await expect(capture().capture()).resolves.toBeNull()
    expect(mocks.read).not.toHaveBeenCalled()
    expect(mocks.files).not.toHaveBeenCalled()

    mocks.privateFormat.mockImplementation(() => { throw new Error('privacy check failed') })
    await expect(capture().capture()).rejects.toThrow('privacy check failed')
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('does not capture while any pause reason remains', async () => {
    const subject = capture()
    subject.setPaused('user', true)
    subject.setPaused('lock', true)
    subject.setPaused('lock', false)
    await expect(subject.capture()).resolves.toBeNull()
    expect(mocks.privateFormat).not.toHaveBeenCalled()
  })

  it('skips excluded sources and fails closed if the source cannot be identified', async () => {
    preferences.excludedApps = ['notepad.exe']
    mocks.owner.mockReturnValue('C:\\Windows\\notepad.exe')
    await expect(capture().capture()).resolves.toBeNull()
    expect(mocks.read).not.toHaveBeenCalled()

    mocks.owner.mockReturnValue(null)
    await expect(capture().capture()).rejects.toThrow('Could not identify clipboard source')
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('respects timed and indefinite capture pauses', async () => {
    clipboardText('example')
    preferences.pausedUntil = -1
    await expect(capture().capture()).resolves.toBeNull()
    preferences.pausedUntil = Date.now() + 60_000
    await expect(capture().capture()).resolves.toBeNull()
    preferences.pausedUntil = Date.now() - 1
    await capture().capture()
    expect(mocks.insert).toHaveBeenCalledOnce()
  })

  it('does not capture empty, whitespace-only, or null-character text', async () => {
    for (const text of ['', ' \t\r\n ', '\0', '\0 \n']) {
      clipboardText(text)
      await expect(capture().capture()).resolves.toBeNull()
    }
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('skips recognizable secrets without logging or storing them', async () => {
    clipboardText('password=example12345')
    await expect(capture().capture()).resolves.toBeNull()
    expect(mocks.insert).not.toHaveBeenCalled()
    preferences.skipSecrets = false
    await capture().capture()
    expect(mocks.insert).toHaveBeenCalledOnce()
  })

  it('does not store content if privacy changes while it is being read', async () => {
    mocks.read.mockResolvedValue([{
      types: ['text/plain'],
      getType: () => {
        preferences.pausedUntil = -1
        return Promise.resolve(new Blob(['example']))
      }
    }])
    await expect(capture().capture()).rejects.toThrow('Privacy settings changed during capture')
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('removes an incomplete thumbnail if capture is paused during a file write', async () => {
    mocks.files.mockReturnValue(['C:\\example.png'])
    mocks.writeFile.mockImplementation(async () => { preferences.pausedUntil = -1 })
    await expect(capture().capture()).rejects.toThrow('Privacy settings changed')
    expect(mocks.unlink).toHaveBeenCalledOnce()
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('restores a previous thumbnail when capture is paused during an overwrite', async () => {
    mocks.files.mockReturnValue(['C:\\example.png'])
    mocks.lstat.mockImplementation((path: string) => Promise.resolve(path.endsWith('\\thumbs')
      ? { isDirectory: () => true, isSymbolicLink: () => false }
      : { isFile: () => true, isSymbolicLink: () => false, size: 3 }))
    mocks.readFile.mockResolvedValue(Buffer.from('old'))
    mocks.writeFile.mockImplementation(async () => { preferences.pausedUntil = -1 })
    await expect(capture().capture()).rejects.toThrow('Privacy settings changed')
    expect(mocks.writeFile).toHaveBeenLastCalledWith(expect.any(String), Buffer.from('old'))
    expect(mocks.unlink).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('refuses to write through a symlinked thumbnail directory', async () => {
    mocks.files.mockReturnValue(['C:\\example.png'])
    mocks.lstat.mockResolvedValue({ isDirectory: () => true, isSymbolicLink: () => true })
    await expect(capture().capture()).rejects.toThrow('Unsafe clipboard storage directory')
    expect(mocks.writeFile).not.toHaveBeenCalled()
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('honors image and file capture controls', async () => {
    preferences.captureFiles = false
    mocks.files.mockReturnValue(['C:\\example.txt'])
    await expect(capture().capture()).resolves.toBeNull()
    preferences.captureFiles = true
    preferences.captureImages = false
    mocks.files.mockReturnValue(['C:\\example.png'])
    await expect(capture().capture()).resolves.toBeNull()
    mocks.files.mockReturnValue(null)
    mocks.read.mockResolvedValue([{ types: ['image/png'] }])
    await expect(capture().capture()).resolves.toBeNull()
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('preserves original text and suppresses Whelf writes', async () => {
    const text = 'first\r\nsecond'
    clipboardText(text)
    const subject = capture()
    subject.suppress(`text:${sha256(Buffer.from(normalizedText(text), 'utf8'))}`)
    await expect(subject.capture()).resolves.toBeNull()
    expect(mocks.insert).not.toHaveBeenCalled()

    const other = capture()
    await other.capture()
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ content: text }))
  })

  it('discards clipboard contents when the sequence changes during reading', async () => {
    clipboardText('example')
    mocks.sequence.mockReturnValueOnce(10).mockReturnValueOnce(10).mockReturnValue(11)
    await expect(capture().capture()).rejects.toThrow('Clipboard changed during capture')
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('prefers text when an image is also available', async () => {
    mocks.read.mockResolvedValue([{
      types: ['text/plain', 'image/png'],
      getType: (type: string) => {
        if (type !== 'text/plain') throw new Error('Unexpected image read')
        return Promise.resolve(new Blob(['text']))
      }
    }])
    await capture().capture()
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ type: 'text', content: 'text' }))
  })

  it('stores rich text alongside its plain text', async () => {
    mocks.read.mockResolvedValue([{
      types: ['text/plain', 'text/html'],
      getType: (type: string) => Promise.resolve(new Blob([type === 'text/html' ? '<b>text</b>' : 'text']))
    }])
    await capture().capture()
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ content: 'text', html: '<b>text</b>' }))
  })

  it('suppresses an outgoing file group', async () => {
    const paths = ['C:\\synthetic-one.txt', 'C:\\synthetic-two.txt']
    mocks.files.mockReturnValue(paths)
    const subject = capture()
    subject.suppress(`file:${sha256(Buffer.from(paths.join('\0'), 'utf8'))}`)
    await expect(subject.capture()).resolves.toBeNull()
    expect(mocks.insert).not.toHaveBeenCalled()
  })

  it('creates thumbnails and distinct identities for image stacks', async () => {
    mocks.files.mockReturnValue(['C:\\one.png', 'C:\\two.jpg'])
    const subject = capture()
    await subject.capture()
    await subject.capture()
    const first = mocks.insert.mock.calls[0]![0]
    const second = mocks.insert.mock.calls[1]![0]
    expect(first.contentHash).toMatch(/^stack:/)
    expect(second.contentHash).not.toBe(first.contentHash)
    expect(first.assets).toHaveLength(2)
    expect(first.assets.every((asset: { thumb_path: string | null }) => asset.thumb_path)).toBe(true)
    expect(mocks.thumbnail).toHaveBeenCalledTimes(4)
  })
})
