import { resolve } from 'node:path'

let tail = Promise.resolve()
const reserved = new Map<string, number>()

function key(path: string): string {
  return resolve(path).toLowerCase()
}

export function reserveStoragePath(path: string): () => void {
  const name = key(path)
  reserved.set(name, (reserved.get(name) ?? 0) + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    const count = reserved.get(name)
    if (count === undefined) throw new Error('Storage reservation was lost')
    if (count === 1) reserved.delete(name)
    else reserved.set(name, count - 1)
  }
}

export function isStoragePathReserved(path: string): boolean {
  return reserved.has(key(path))
}

export async function withStorageLock<T>(work: () => Promise<T>): Promise<T> {
  const previous = tail
  let release: () => void = () => {}
  tail = new Promise<void>((resolve) => { release = resolve })
  await previous
  try {
    return await work()
  } finally {
    release()
  }
}
