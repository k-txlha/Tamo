import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import type { BrowserWindow } from 'electron'

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  privateFormat: vi.fn(),
  sequence: vi.fn(),
  files: vi.fn(),
  insert: vi.fn(),
  settings: vi.fn(),
  owner: vi.fn(),
  stat: vi.fn(),
  mkdir: vi.fn(),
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
  mkdir: mocks.mkdir,
  writeFile: mocks.writeFile
}))
vi.mock('../db/items.repo', () => ({
  ItemsRepository: class {
    insertOrBump = mocks.insert
    settingsGet = mocks.settings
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
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.sequence.mockReturnValue(10)
    mocks.privateFormat.mockReturnValue(false)
    mocks.files.mockReturnValue(null)
    mocks.insert.mockReturnValue({ id: 1 })
    mocks.settings.mockReturnValue({})
    mocks.stat.mockResolvedValue({ isFile: () => true, size: 12 })
    mocks.mkdir.mockResolvedValue(undefined)
    mocks.writeFile.mockResolvedValue(undefined)
    mocks.thumbnail.mockResolvedValue({ isEmpty: () => false, toPNG: () => Buffer.from('thumbnail') })
  })

  function capture(): ClipboardCapture {
    return new ClipboardCapture({} as Database.Database, {} as BrowserWindow)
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
    mocks.settings.mockReturnValue({ excludedApps: '["notepad.exe"]' })
    mocks.owner.mockReturnValue('C:\\Windows\\notepad.exe')
    await expect(capture().capture()).resolves.toBeNull()
    expect(mocks.read).not.toHaveBeenCalled()

    mocks.owner.mockReturnValue(null)
    await expect(capture().capture()).rejects.toThrow('Could not identify clipboard source')
    expect(mocks.read).not.toHaveBeenCalled()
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
