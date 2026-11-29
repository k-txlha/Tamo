import { net, protocol } from 'electron'
import type Database from 'better-sqlite3'
import { open, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

function inside(root: string, file: string): boolean {
  const path = relative(root, file)
  return !!path && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

function imageMime(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a') return 'image/gif'
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (bytes.subarray(0, 2).toString('ascii') === 'BM') return 'image/bmp'
  return null
}

export function registerThumbnailProtocol(db: Database.Database, thumbnailDirectory: string): void {
  protocol.handle('whelf', async (request) => {
    const url = new URL(request.url)
    if (request.method !== 'GET' || !['thumbnail', 'asset'].includes(url.hostname) || !/^\/[1-9]\d*$/.test(url.pathname) ||
      url.search || url.hash || url.username || url.password || url.port) {
      return new Response('Not found', { status: 404 })
    }
    const id = Number(url.pathname.slice(1))
    if (!Number.isSafeInteger(id)) return new Response('Not found', { status: 404 })
    if (url.hostname === 'asset') {
      const row = db.prepare(`
        SELECT a.path, a.storage, i.type AS item_type FROM item_assets a JOIN items i ON i.id = a.item_id
        WHERE a.id = ? AND i.deleted_at IS NULL AND i.type IN ('image', 'file')
      `).get(id) as { path: string; storage: 'managed' | 'linked'; item_type: 'image' | 'file' } | undefined
      if (!row) return new Response('Not found', { status: 404 })
      try {
        const file = await realpath(row.path)
        if (row.storage === 'managed') {
          const root = await realpath(join(dirname(thumbnailDirectory), 'assets'))
          if (!inside(root, file)) {
            console.error('Asset rejected: outside managed asset directory')
            return new Response('Not found', { status: 404 })
          }
        }
        if (!(await stat(file)).isFile()) return new Response('Not found', { status: 404 })
        let mime: string | null = 'application/octet-stream'
        if (row.item_type === 'image') {
          const handle = await open(file, 'r')
          try {
            const bytes = Buffer.alloc(12)
            const result = await handle.read(bytes, 0, bytes.length, 0)
            mime = imageMime(bytes.subarray(0, result.bytesRead))
          } finally {
            await handle.close()
          }
        }
        if (!mime) return new Response('Unsupported image', { status: 415 })
        const response = await net.fetch(pathToFileURL(file).href)
        if (!response.ok) return new Response('Asset unavailable', { status: 500 })
        return new Response(response.body, {
          headers: {
            'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
            ...(row.item_type === 'file' ? { 'Content-Disposition': 'attachment' } : {})
          }
        })
      } catch {
        console.error('Image asset could not be loaded')
        return new Response('Asset unavailable', { status: 500 })
      }
    }
    const row = db.prepare(`
      SELECT a.thumb_path FROM item_assets a JOIN items i ON i.id = a.item_id
      WHERE a.id = ? AND i.deleted_at IS NULL AND a.thumb_path IS NOT NULL
    `).get(id) as { thumb_path: string } | undefined
    if (!row) return new Response('Not found', { status: 404 })
    try {
      const root = await realpath(thumbnailDirectory)
      const file = await realpath(row.thumb_path)
      if (!inside(root, file)) {
        console.error('Thumbnail rejected: outside managed thumbnail directory')
        return new Response('Not found', { status: 404 })
      }
      const bytes = await readFile(file)
      return new Response(new Uint8Array(bytes), {
        headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
      })
    } catch {
      console.error('Thumbnail could not be loaded')
      return new Response('Thumbnail unavailable', { status: 500 })
    }
  })
}
