import { describe, expect, it } from 'vitest'
import { buildDropFiles } from './fileDrop'

describe('buildDropFiles', () => {
  it('writes the DROPFILES header and UTF-16LE path list', () => {
    const buffer = buildDropFiles([
      'C:\\Users\\TALHA\\simple.txt',
      'C:\\Users\\TALHA\\हिन्दी emoji 😀.txt'
    ])

    expect(buffer.readUInt32LE(0)).toBe(20)
    expect(buffer.readUInt32LE(16)).toBe(1)

    const paths = buffer.subarray(20).toString('utf16le')
    expect(paths).toContain('C:\\Users\\TALHA\\simple.txt')
    expect(paths).toContain('C:\\Users\\TALHA\\हिन्दी emoji 😀.txt')
    expect(paths.endsWith('\0\0')).toBe(true)
  })

  it('rejects an empty path list', () => {
    expect(() => buildDropFiles([])).toThrow('At least one file path')
  })
})
