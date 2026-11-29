import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { withStorageLock } from '../main/storage-lock'

export const MANAGED_LIMIT = 100 * 1024 * 1024

export function isSafeFilename(name: string): boolean {
  return !!name && name.length <= 255 && basename(name) === name &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
}

export async function copyManagedFile(
  source: string,
  assetsDirectory: string,
  progress: (copied: number, total: number) => void,
  maxBytes = Number.POSITIVE_INFINITY,
  reserve?: (path: string) => void
): Promise<{ path: string; sha256: string; size: number }> {
  const before = await stat(source)
  if (!before.isFile()) throw new Error('Only regular files can be saved as copies')
  await mkdir(assetsDirectory, { recursive: true })
  const temporary = join(assetsDirectory, `.import-${randomUUID()}.tmp`)
  const hash = createHash('sha256')
  let copied = 0
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      copied += chunk.length
      if (copied > maxBytes) {
        callback(new Error('File exceeded the managed copy limit while being copied'))
        return
      }
      hash.update(chunk)
      progress(copied, before.size)
      callback(null, chunk)
    }
  })
  try {
    await pipeline(createReadStream(source), counter, createWriteStream(temporary, { flags: 'wx' }))
    const after = await stat(source)
    if (copied !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error('File changed while it was being copied')
    }
    const sha256 = hash.digest('hex')
    const destination = join(assetsDirectory, sha256)
    await withStorageLock(async () => {
      reserve?.(destination)
      await rename(temporary, destination)
    })
    return { path: destination, sha256, size: copied }
  } catch (error) {
    try {
      await unlink(temporary)
    } catch (cleanupError) {
      if (!(cleanupError instanceof Error && 'code' in cleanupError && cleanupError.code === 'ENOENT')) {
        console.error('Could not remove incomplete managed copy')
      }
    }
    throw error
  }
}
