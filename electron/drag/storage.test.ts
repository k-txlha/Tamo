import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyManagedFile, isSafeFilename } from './storage'

describe('managed file storage', () => {
  it('copies without modifying the source and deduplicates identical files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-managed-'))
    try {
      const source = join(root, 'first.txt')
      const second = join(root, 'second.txt')
      writeFileSync(source, 'sample data')
      writeFileSync(second, 'sample data')
      const progress: number[] = []
      const a = await copyManagedFile(source, join(root, 'assets'), (copied) => progress.push(copied))
      const b = await copyManagedFile(second, join(root, 'assets'), () => {})
      expect(a.path).toBe(b.path)
      expect(a.sha256).toBe(b.sha256)
      expect(readFileSync(source, 'utf8')).toBe('sample data')
      expect(readFileSync(a.path, 'utf8')).toBe('sample data')
      expect(readdirSync(join(root, 'assets'))).toEqual([a.sha256])
      expect(progress.at(-1)).toBe(11)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('cleans an incomplete copy when the size limit is exceeded', async () => {
    const root = mkdtempSync(join(tmpdir(), 'whelf-managed-limit-'))
    try {
      const source = join(root, 'sample.txt')
      writeFileSync(source, 'sample data')
      await expect(copyManagedFile(source, join(root, 'assets'), () => {}, 4)).rejects.toThrow('copy limit')
      expect(readdirSync(join(root, 'assets'))).toEqual([])
      expect(readFileSync(source, 'utf8')).toBe('sample data')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects unsafe Windows filenames', () => {
    expect(isSafeFilename('image.png')).toBe(true)
    for (const name of ['../file', 'file:stream', 'CON.txt', 'trailing.', 'a\\b']) {
      expect(isSafeFilename(name)).toBe(false)
    }
  })
})
