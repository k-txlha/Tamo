import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'
import { openDb } from './connection'
import { ItemsRepository } from './items.repo'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'whelf-db-'))
  const databasePath = join(dir, 'whelf.db')
  const migration = readFileSync(join(process.cwd(), 'electron/db/migrations/001_init.sql'), 'utf8')
  const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')
  const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')
  const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
  const assetPinOrder = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '005_asset_pin_order.sql'), 'utf8')
  const db = openDb(databasePath, [migration, removeCode, originalPaths, assetPins, assetPinOrder])
  return {
    dir,
    db,
    repository: new ItemsRepository(db),
    cleanup: () => {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

describe('ItemsRepository', () => {
  it('fills a missing origin on deduplication without replacing a known origin', () => {
    const context = setup()
    try {
      const asset = {
        position: 0, storage: 'managed' as const, path: join(context.dir, 'copy'), original_name: 'file.txt',
        mime: null, size_bytes: 1, sha256: 'same', width: null, height: null, thumb_path: null, caption: null
      }
      const item = context.repository.insertOrBump({ type: 'file', contentHash: 'same', assets: [asset] })
      const first = join(context.dir, 'first.txt')
      const second = join(context.dir, 'second.txt')
      context.repository.insertOrBump({ type: 'file', contentHash: 'same', assets: [{ ...asset, original_path: first }] })
      context.repository.insertOrBump({ type: 'file', contentHash: 'same', assets: [{ ...asset, original_path: second }] })
      expect(context.repository.get(item.id)?.assets?.[0]?.original_path).toBe(first)
    } finally {
      context.cleanup()
    }
  })
  it('saves edited text with a new classification and immediately indexes it without old HTML', () => {
    const context = setup()
    try {
      const item = context.repository.insertOrBump({
        type: 'text', content: 'old', html: '<b>old</b>', contentHash: 'old'
      })
      const saved = context.repository.saveEditedText(item.id, 'old', 'https://example.com/new', false, null)
      expect(saved.type).toBe('url')
      expect(saved.html).toBeNull()
      expect(context.repository.search('example.com', null).map((value) => value.id)).toContain(item.id)
      expect(() => context.repository.saveEditedText(item.id, 'old', 'draft', false, null)).toThrow('changed while editing')
    } finally {
      context.cleanup()
    }
  })

  it('requires explicit merge and retains comments and pin state on duplicate edits', () => {
    const context = setup()
    try {
      const source = context.repository.insertOrBump({ type: 'text', content: 'old', comment: 'source', contentHash: 'old' })
      const targetHash = `text:${createHash('sha256').update('new').digest('hex')}`
      const target = context.repository.insertOrBump({
        type: 'text', content: 'new', html: '<b>new</b>', comment: 'target', contentHash: targetHash
      })
      context.repository.pin(source.id, true)
      expect(context.repository.editedTextConflict(source.id, 'new', false)).toBe(target.id)
      expect(() => context.repository.saveEditedText(source.id, 'old', 'new', false, null)).toThrow('matching item changed')
      const merged = context.repository.saveEditedText(source.id, 'old', 'new', false, target.id)
      expect(merged.comment).toBe('target\nsource')
      expect(merged.is_pinned).toBe(1)
      expect(merged.html).toBeNull()
      expect(context.repository.get(source.id)).toBeNull()
      expect(context.repository.search('new', null).map((value) => value.id)).toContain(target.id)
    } finally {
      context.cleanup()
    }
  })

  it('rejects overlong merged comments without changing either card', () => {
    const context = setup()
    try {
      const source = context.repository.insertOrBump({ type: 'text', content: 'old', comment: 'a'.repeat(150), contentHash: 'old' })
      const hash = `text:${createHash('sha256').update('new').digest('hex')}`
      const target = context.repository.insertOrBump({ type: 'text', content: 'new', comment: 'b'.repeat(100), contentHash: hash })
      expect(() => context.repository.saveEditedText(source.id, 'old', 'new', false, target.id)).toThrow('Combined comments exceed 200')
      expect(context.repository.get(source.id)?.content).toBe('old')
      expect(context.repository.get(target.id)?.comment).toBe('b'.repeat(100))
    } finally {
      context.cleanup()
    }
  })

  it('creates a new edited card without altering the source and rejects an identical duplicate', () => {
    const context = setup()
    try {
      const hash = `text:${createHash('sha256').update('original').digest('hex')}`
      const source = context.repository.insertOrBump({
        type: 'text', content: 'original', html: '<b>original</b>', contentHash: hash
      })
      const saved = context.repository.saveEditedText(source.id, 'original', 'new content', true, null)
      expect(saved.id).not.toBe(source.id)
      expect(context.repository.get(source.id)?.html).toBe('<b>original</b>')
      expect(context.repository.search('new content', null).map((value) => value.id)).toContain(saved.id)
      expect(() => context.repository.saveEditedText(source.id, 'original', 'original', true, source.id))
        .toThrow('original item')
      expect(context.repository.get(source.id)?.html).toBe('<b>original</b>')
    } finally {
      context.cleanup()
    }
  })

  it('removes and restores exactly the selected file-group members', () => {
    const context = setup()
    try {
      const paths = [join(context.dir, 'one.txt'), join(context.dir, 'two.txt'), join(context.dir, 'three.txt')]
      const assets = paths.map((path, position) => ({
        position, storage: 'linked' as const, path, original_name: `${position}.txt`,
        mime: null, size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }))
      const hash = (values: string[]) => `file:${createHash('sha256').update(values.join('\0')).digest('hex')}`
      const group = context.repository.insertOrBump({ type: 'file', title: '3 files', contentHash: hash(paths), assets })
      context.repository.setAssetPinned(group.id, group.assets![1]!.id, true)
      const originalAssets = context.repository.get(group.id)!.assets!
      const removal = context.repository.removeFileAssets(group.id, [originalAssets[1]!.id])
      expect(context.repository.get(group.id)!.assets!.map((asset) => asset.path)).toEqual([paths[0], paths[2]])
      expect(context.repository.get(group.id)!.content_hash).toBe(hash([paths[0]!, paths[2]!]))
      context.repository.undoImageRemoval(removal)
      expect(context.repository.get(group.id)!.assets).toEqual(originalAssets)
      expect(context.repository.get(group.id)!.assets?.[1]?.is_pinned).toBe(1)
    } finally {
      context.cleanup()
    }
  })

  it('rejects file removal when the remaining group already exists', () => {
    const context = setup()
    try {
      const paths = ['first.txt', 'second.txt'].map((name) => join(context.dir, name))
      const assets = paths.map((path, position) => ({
        position, storage: 'linked' as const, path, original_name: `${position}.txt`,
        mime: null, size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }))
      const hash = (values: string[]) => `file:${createHash('sha256').update(values.join('\0')).digest('hex')}`
      const group = context.repository.insertOrBump({ type: 'file', contentHash: hash(paths), assets })
      context.repository.insertOrBump({ type: 'file', contentHash: hash([paths[0]!]), assets: [assets[0]!] })
      const before = context.repository.get(group.id)!
      expect(() => context.repository.removeFileAssets(group.id, [before.assets![1]!.id])).toThrow('matching file group')
      expect(context.repository.get(group.id)).toEqual(before)
    } finally {
      context.cleanup()
    }
  })

  it('moves file members into separate pinned cards and preserves their comments', () => {
    const context = setup()
    try {
      const assets = ['one.txt', 'two.txt', 'three.txt'].map((name, position) => ({
        position, storage: 'linked' as const, path: join(context.dir, name), original_name: name,
        mime: null, size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }))
      const group = context.repository.insertOrBump({ type: 'file', title: '3 files', contentHash: 'group', assets })
      context.repository.pin(group.id, true)
      const ids = group.assets!.map((asset) => asset.id)
      context.repository.setAssetCaption(group.id, ids[1]!, 'member note')
      const [moved] = context.repository.splitFiles(group.id, [ids[1]!])
      expect(context.repository.get(moved!)?.comment).toBe('member note')
      expect(context.repository.get(moved!)?.is_pinned).toBe(1)
      expect(context.repository.get(group.id)?.assets?.map((asset) => asset.id)).toEqual([ids[0], ids[2]])
      const remainder = context.repository.get(group.id)!
      const all = context.repository.splitFiles(group.id, remainder.assets!.map((asset) => asset.id))
      expect(all).toHaveLength(2)
      expect(context.repository.get(group.id)).toBeNull()
      expect(all.map((id) => context.repository.get(id)?.is_pinned)).toEqual([1, 1])
      expect(new Set([moved!, ...all].map((id) => context.repository.get(id)?.pin_order)).size).toBe(3)
    } finally {
      context.cleanup()
    }
  })

  it('pins group members independently and carries their pin when moved out', () => {
    const context = setup()
    try {
      const assets = ['one.txt', 'two.txt'].map((name, position) => ({
        position, storage: 'linked' as const, path: join(context.dir, name), original_name: name,
        mime: null, size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }))
      const group = context.repository.insertOrBump({ type: 'file', contentHash: 'member-pin-group', assets })
      const [pinnedAsset, otherAsset] = group.assets!
      context.repository.setAssetPinned(group.id, pinnedAsset!.id, true)
      expect(context.repository.get(group.id)?.assets?.map((asset) => asset.is_pinned)).toEqual([1, 0])

      context.repository.insertOrBump({ type: 'text', content: 'temporary', contentHash: 'member-pin-temp' })
      expect(context.repository.clear(null)).toEqual([expect.any(Number)])
      expect(context.repository.get(group.id)).not.toBeNull()

      const [moved] = context.repository.splitFiles(group.id, [pinnedAsset!.id])
      expect(context.repository.get(moved!)?.is_pinned).toBe(1)
      expect(context.repository.get(group.id)?.assets?.[0]?.id).toBe(otherAsset!.id)
    } finally {
      context.cleanup()
    }
  })

  it('rolls back a file split when a destination already exists', () => {
    const context = setup()
    try {
      const assets = ['one.txt', 'two.txt', 'three.txt'].map((name, position) => ({
        position, storage: 'linked' as const, path: join(context.dir, name), original_name: name,
        mime: null, size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null, caption: null
      }))
      const hash = `file:${createHash('sha256').update(assets[1]!.path).digest('hex')}`
      context.repository.insertOrBump({ type: 'file', contentHash: hash, assets: [assets[1]!] })
      const group = context.repository.insertOrBump({ type: 'file', contentHash: 'group', assets })
      expect(() => context.repository.splitFiles(group.id, [group.assets![1]!.id])).toThrow('matching file already exists')
      expect(context.repository.get(group.id)).toEqual(group)
    } finally {
      context.cleanup()
    }
  })

  it('preserves a named group and rejects an overlong comment without changing its members', () => {
    const context = setup()
    try {
      const assets = ['one.txt', 'two.txt'].map((name, position) => ({
        position, storage: 'linked' as const, path: join(context.dir, name), original_name: name,
        mime: null, size_bytes: 0, sha256: null, width: null, height: null, thumb_path: null,
        caption: position === 0 ? 'a'.repeat(150) : null
      }))
      const group = context.repository.insertOrBump({
        type: 'file', title: 'My group', comment: 'b'.repeat(100), contentHash: 'group', assets
      })
      const ids = group.assets!.map((asset) => asset.id)
      expect(() => context.repository.splitFiles(group.id, ids)).toThrow('Combined comments exceed 200')
      expect(context.repository.get(group.id)).toEqual(group)
      context.repository.setAssetCaption(group.id, ids[0]!, 'note')
      const result = context.repository.splitFiles(group.id, ids)
      expect(context.repository.get(result[0]!)?.title).toBe('My group')
      expect(context.repository.get(result[0]!)?.comment).toBe(`note\n${'b'.repeat(100)}`)
    } finally {
      context.cleanup()
    }
  })

  it('inserts once and bumps duplicates', () => {
    const context = setup()
    try {
      const first = context.repository.insertOrBump({
        type: 'text',
        content: 'Hello Whelf',
        contentHash: 'text-hello'
      })

      const second = context.repository.insertOrBump({
        type: 'text',
        content: 'Hello Whelf',
        contentHash: 'text-hello'
      })

      expect(second.id).toBe(first.id)
      expect(second.use_count).toBe(1)
      expect(context.repository.list(null)).toHaveLength(1)
    } finally {
      context.cleanup()
    }
  })

  it('clear never removes pinned items', () => {
    const context = setup()
    try {
      const pinned = context.repository.insertOrBump({
        type: 'text',
        content: 'Pinned',
        contentHash: 'text-pinned'
      })

      context.repository.pin(pinned.id, true)
      context.repository.insertOrBump({
        type: 'text',
        content: 'Temporary',
        contentHash: 'text-temp'
      })

      const cleared = context.repository.clear(null)
      expect(cleared).toEqual([expect.any(Number)])
      expect(context.repository.get(pinned.id)).not.toBeNull()
      expect(context.repository.list(null)).toHaveLength(1)
    } finally {
      context.cleanup()
    }
  })

  it('clears only the requested category and undoes exactly that action', () => {
    const context = setup()
    try {
      const pinned = context.repository.insertOrBump({ type: 'image', contentHash: 'clear-pinned' })
      const image = context.repository.insertOrBump({ type: 'image', contentHash: 'clear-image' })
      const text = context.repository.insertOrBump({ type: 'text', content: 'kept', contentHash: 'clear-text' })
      context.repository.pin(pinned.id, true)
      const removed = context.repository.clear('image')
      expect(removed).toEqual([image.id])
      expect(context.repository.get(pinned.id)).not.toBeNull()
      expect(context.repository.get(text.id)).not.toBeNull()
      expect(context.repository.restore(removed)).toEqual({ restored: [image.id], conflicts: [], unavailable: [] })
      expect(context.repository.list(null)).toHaveLength(3)
    } finally {
      context.cleanup()
    }
  })

  it('searches content and persists after reopening', () => {
    const context = setup()
    try {
      context.repository.insertOrBump({
        type: 'text',
        title: 'TypeScript sample',
        content: 'const answer = 42',
        language: 'typescript',
        contentHash: 'code-typescript'
      })

      expect(context.repository.search('script', null)).toHaveLength(1)
      context.db.close()

      const migration = readFileSync(join(process.cwd(), 'electron/db/migrations/001_init.sql'), 'utf8')

      const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')

      const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')

      const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
      const assetPinOrder = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '005_asset_pin_order.sql'), 'utf8')
      const reopened = openDb(context.db.name, [migration, removeCode, originalPaths, assetPins, assetPinOrder])
      try {
        expect(new ItemsRepository(reopened).search('answer', null)).toHaveLength(1)
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(join(context.db.name, '..'), { recursive: true, force: true })
    }
  })

  it('pages and searches card previews without exposing asset paths', () => {
    const context = setup()
    try {
      for (let index = 0; index < 105; index += 1) {
        context.repository.insertOrBump({
          type: 'text',
          content: `Example ${index} ${'x'.repeat(600)}`,
          contentHash: `page-${index}`
        })
      }
      const first = context.repository.listCards(null, '', 50, 0)
      const second = context.repository.listCards(null, '', 50, 50)
      expect(first.total).toBe(105)
      expect(first.items).toHaveLength(50)
      expect(second.items).toHaveLength(50)
      expect(context.repository.listCards(null, '', 50, 100).items).toHaveLength(5)
      expect(first.items[0]?.preview).toHaveLength(500)
      expect(first.items[0]).not.toHaveProperty('assets')
      expect(context.repository.listCards('text', 'Example 42', 50, 0).total).toBe(1)
      expect(context.repository.listCards('image', '', 50, 0).total).toBe(0)
    } finally {
      context.cleanup()
    }
  })

  it('merges image cards without removing their original asset references', () => {
    const context = setup()
    try {
      const asset = (path: string) => ({
        position: 0, storage: 'linked' as const, path, original_name: path,
        mime: null, size_bytes: 1, sha256: null, width: null, height: null,
        thumb_path: null, caption: null
      })
      const first = context.repository.insertOrBump({ type: 'image', contentHash: 'first', assets: [asset('first.png')] })
      const second = context.repository.insertOrBump({ type: 'image', contentHash: 'second', assets: [asset('second.png')] })
      context.repository.pin(second.id, true)
      const merged = context.repository.mergeImages(first.id, [second.id])
      expect(merged.assets).toHaveLength(2)
      expect(merged.is_pinned).toBe(1)
      expect(context.repository.get(second.id)).toBeNull()
      context.repository.restore([second.id])
      expect(context.repository.get(second.id)?.assets).toHaveLength(1)
    } finally {
      context.cleanup()
    }
  })

  it('combines mixed cards while preserving pins, assets and protected metadata', () => {
    const context = setup()
    try {
      const asset = (path: string, storage: 'managed' | 'linked') => ({
        position: 0, storage, path, original_name: path, mime: null,
        size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: path
      })
      const image = context.repository.insertOrBump({
        type: 'image', title: 'image.png', comment: 'image note', contentHash: 'mixed-image',
        assets: [asset('image.png', 'linked')]
      })
      const file = context.repository.insertOrBump({
        type: 'file', title: 'document.txt', comment: 'file note', contentHash: 'mixed-file',
        source: 'upload', isSensitive: true, assets: [asset('document.txt', 'managed')]
      })
      context.repository.pin(file.id, true)
      const result = context.repository.mergeFileItems(image.id, [file.id])
      expect(result).toMatchObject({
        type: 'file', title: '2 files', comment: 'image note\nfile note', source: 'upload',
        is_pinned: 1, is_sensitive: 1
      })
      expect(result.assets?.map(({ path, storage, caption }) => ({ path, storage, caption }))).toEqual([
        { path: 'image.png', storage: 'linked', caption: 'image.png' },
        { path: 'document.txt', storage: 'managed', caption: 'document.txt' }
      ])
      expect(context.repository.get(file.id)).toBeNull()
      expect(context.repository.listCards('file', 'document', 50, 0).total).toBe(1)
    } finally {
      context.cleanup()
    }
  })

  it('rejects conflicting file metadata without modifying either card', () => {
    const context = setup()
    try {
      const asset = (path: string) => ({
        position: 0, storage: 'linked' as const, path, original_name: path, mime: null,
        size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
      })
      const first = context.repository.insertOrBump({ type: 'file', title: 'Custom one', contentHash: 'file-one', assets: [asset('one.txt')] })
      const second = context.repository.insertOrBump({ type: 'file', title: 'Custom two', contentHash: 'file-two', assets: [asset('two.txt')] })
      expect(() => context.repository.mergeFileItems(first.id, [second.id])).toThrow('different custom names')
      expect(context.repository.get(first.id)).toEqual(first)
      expect(context.repository.get(second.id)).toEqual(second)
    } finally {
      context.cleanup()
    }
  })

  it('restores only deleted IDs that do not conflict with a newer item', () => {
    const context = setup()
    try {
      const old = context.repository.insertOrBump({ type: 'text', content: 'old', contentHash: 'same' })
      const other = context.repository.insertOrBump({ type: 'text', content: 'other', contentHash: 'other' })
      context.repository.delete([old.id, other.id])
      const newer = context.repository.insertOrBump({ type: 'text', content: 'new', contentHash: 'same' })
      expect(context.repository.restore([old.id, other.id])).toEqual({ restored: [other.id], conflicts: [old.id], unavailable: [] })
      expect(context.repository.get(old.id)).toBeNull()
      expect(context.repository.get(other.id)).not.toBeNull()
      expect(context.repository.get(newer.id)?.content).toBe('new')
    } finally {
      context.cleanup()
    }
  })

  it('combines stack comments without losing over-limit comments and allows clearing a comment', () => {
    const context = setup()
    try {
      const asset = (path: string) => ({
        position: 0, storage: 'linked' as const, path, original_name: path, mime: null,
        size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
      })
      const first = context.repository.insertOrBump({ type: 'image', contentHash: 'comment-a', comment: 'First', assets: [asset('a.png')] })
      const second = context.repository.insertOrBump({ type: 'image', contentHash: 'comment-b', comment: 'Second', assets: [asset('b.png')] })
      expect(context.repository.mergeImages(first.id, [second.id]).comment).toBe('First\nSecond')
      expect(context.repository.update(first.id, { comment: null })?.comment).toBeNull()
      const third = context.repository.insertOrBump({ type: 'image', contentHash: 'comment-c', comment: 'x'.repeat(200), assets: [asset('c.png')] })
      context.repository.update(first.id, { comment: 'kept' })
      expect(() => context.repository.mergeImages(first.id, [third.id])).toThrow('Combined comments exceed 200')
      expect(context.repository.get(third.id)?.comment).toBe('x'.repeat(200))
      expect(context.repository.get(first.id)?.assets).toHaveLength(2)
    } finally {
      context.cleanup()
    }
  })

  it('reorders pinned items without changing their pinned status', () => {
    const context = setup()
    try {
      const a = context.repository.insertOrBump({ type: 'text', contentHash: 'pin-a' })
      const b = context.repository.insertOrBump({ type: 'text', contentHash: 'pin-b' })
      const c = context.repository.insertOrBump({ type: 'text', contentHash: 'pin-c' })
      for (const item of [a, b, c]) context.repository.pin(item.id, true)
      context.repository.reorderPin(c.id, a.id)
      expect(context.repository.list(null).map((item) => item.id)).toEqual([c.id, a.id, b.id])
      expect(() => context.repository.reorderPin(c.id, 999)).toThrow('Invalid pinned item')
    } finally {
      context.cleanup()
    }
  })

  it('splits images transactionally and retains captions, pinning and normal hashes', () => {
    const context = setup()
    try {
      const asset = (path: string, caption: string | null) => ({
        position: 0, storage: 'linked' as const, path, original_name: path, mime: null,
        size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption
      })
      const hash = (path: string) => `image:${createHash('sha256').update(path).digest('hex')}`
      const a = context.repository.insertOrBump({ type: 'image', contentHash: hash('a.png'), isSensitive: true, assets: [asset('a.png', 'A')] })
      const b = context.repository.insertOrBump({ type: 'image', contentHash: hash('b.png'), assets: [asset('b.png', 'B')] })
      context.repository.pin(a.id, true)
      const stack = context.repository.mergeImages(a.id, [b.id])
      const moved = context.repository.splitImages(stack.id, [stack.assets![1]!.id])
      expect(context.repository.get(stack.id)?.content_hash).toBe(hash('a.png'))
      expect(context.repository.get(moved[0]!)?.assets?.[0]?.caption).toBe('B')
      expect(context.repository.get(moved[0]!)?.comment).toBe('B')
      expect(context.repository.get(moved[0]!)?.is_pinned).toBe(1)
      expect(context.repository.get(moved[0]!)?.is_sensitive).toBe(1)
      expect(context.repository.get(stack.id)?.assets?.[0]?.caption).toBe('A')
      expect(context.repository.get(stack.id)?.comment).toBe('A')
    } finally {
      context.cleanup()
    }
  })

  it('rejects conflicting captions without partially splitting the stack', () => {
    const context = setup()
    try {
      const asset = (path: string, caption: string) => ({
        position: 0, storage: 'linked' as const, path, original_name: path, mime: null,
        size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption
      })
      const hash = (path: string) => `image:${createHash('sha256').update(path).digest('hex')}`
      const first = context.repository.insertOrBump({ type: 'image', contentHash: hash('a.png'), assets: [asset('a.png', 'A')] })
      const second = context.repository.insertOrBump({ type: 'image', contentHash: hash('b.png'), assets: [asset('b.png', 'B')] })
      const stack = context.repository.mergeImages(first.id, [second.id])
      context.repository.insertOrBump({ type: 'image', contentHash: hash('b.png'), assets: [asset('b.png', 'Different')] })
      expect(() => context.repository.splitImages(stack.id, [stack.assets![1]!.id])).toThrow('different captions')
      expect(context.repository.get(stack.id)?.assets).toHaveLength(2)
    } finally {
      context.cleanup()
    }
  })

  it('undoes image removal back into its original stack and protects intervening edits', () => {
    const context = setup()
    try {
      const asset = (path: string) => ({
        position: 0, storage: 'linked' as const, path, original_name: path, mime: null,
        size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: path
      })
      const hash = (path: string) => `image:${createHash('sha256').update(path).digest('hex')}`
      const first = context.repository.insertOrBump({ type: 'image', contentHash: hash('a.png'), assets: [asset('a.png')] })
      const second = context.repository.insertOrBump({ type: 'image', contentHash: hash('b.png'), assets: [asset('b.png')] })
      const stack = context.repository.mergeImages(first.id, [second.id])
      const before = stack.assets!.map((entry) => entry.id)
      const removal = context.repository.removeImageAssets(stack.id, [before[1]!])
      expect(context.repository.get(stack.id)?.assets).toHaveLength(1)
      context.repository.undoImageRemoval(removal)
      expect(context.repository.get(stack.id)?.assets?.map((entry) => entry.id)).toEqual(before)
      const next = context.repository.removeImageAssets(stack.id, [before[1]!])
      context.repository.update(stack.id, { comment: 'Changed since deletion' })
      expect(() => context.repository.undoImageRemoval(next)).toThrow('stack changed')
      expect(context.repository.get(stack.id)?.comment).toBe('Changed since deletion')
    } finally {
      context.cleanup()
    }
  })

  it('moves only selected images into a different stack', () => {
    const context = setup()
    try {
      const asset = (path: string) => ({
        position: 0, storage: 'linked' as const, path, original_name: path, mime: null,
        size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
      })
      const hash = (path: string) => `image:${createHash('sha256').update(path).digest('hex')}`
      const a = context.repository.insertOrBump({ type: 'image', contentHash: hash('a.png'), assets: [asset('a.png')] })
      const b = context.repository.insertOrBump({ type: 'image', contentHash: hash('b.png'), assets: [asset('b.png')] })
      const c = context.repository.insertOrBump({ type: 'image', contentHash: hash('c.png'), assets: [asset('c.png')] })
      const source = context.repository.mergeImages(a.id, [b.id])
      const chosen = source.assets![1]!.id
      context.repository.moveImagesToStack(source.id, c.id, [chosen])
      expect(context.repository.get(source.id)?.assets?.map((entry) => entry.path)).toEqual(['a.png'])
      expect(context.repository.get(source.id)?.content_hash).toBe(hash('a.png'))
      expect(context.repository.get(c.id)?.assets?.map((entry) => entry.path)).toEqual(['c.png', 'b.png'])
    } finally {
      context.cleanup()
    }
  })

  it('refuses to merge different custom image names without changing either card', () => {
    const context = setup()
    try {
      const asset = (path: string) => ({
        position: 0, storage: 'linked' as const, path, original_name: path, mime: null,
        size_bytes: 1, sha256: null, width: null, height: null, thumb_path: null, caption: null
      })
      const first = context.repository.insertOrBump({ type: 'image', title: 'Family', contentHash: 'named-a', assets: [asset('a.png')] })
      const second = context.repository.insertOrBump({ type: 'image', title: 'Travel', contentHash: 'named-b', assets: [asset('b.png')] })
      expect(() => context.repository.mergeImages(first.id, [second.id])).toThrow('different custom names')
      expect(context.repository.get(first.id)?.title).toBe('Family')
      expect(context.repository.get(second.id)?.title).toBe('Travel')
    } finally {
      context.cleanup()
    }
  })
})

describe('database compatibility', () => {
  it.each([0, 1, 7])('rejects an incompatible version %i database without changing it', (version) => {
    const dir = mkdtempSync(join(tmpdir(), 'whelf-incompatible-'))
    const path = join(dir, 'whelf.db')
    try {
      const original = new Database(path)
      original.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, contentHash TEXT)')
      original.prepare('INSERT INTO items (contentHash) VALUES (?)').run('preserved')
      original.pragma(`user_version = ${version}`)
      original.close()

      const migration = readFileSync(join(process.cwd(), 'electron/db/migrations/001_init.sql'), 'utf8')

      const removeCode = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '002_remove_code_items.sql'), 'utf8')

      const originalPaths = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '003_original_paths.sql'), 'utf8')

      const assetPins = readFileSync(join(process.cwd(), 'electron', 'db', 'migrations', '004_asset_pins.sql'), 'utf8')
      expect(() => openDb(path, [migration, removeCode, originalPaths, assetPins])).toThrow(
        version === 0 ? 'Unversioned database' : version === 1 ? 'Incompatible database schema' : 'Incompatible database version'
      )

      const reopened = new Database(path, { readonly: true })
      try {
        expect(reopened.pragma('user_version', { simple: true })).toBe(version)
        expect(reopened.prepare('SELECT contentHash FROM items').get()).toEqual({ contentHash: 'preserved' })
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
