import { describe, expect, it } from 'vitest'
import { selectionMergeMode } from './selection-actions'

describe('selection merge actions', () => {
  it('creates image groups and file groups in their own categories', () => {
    expect(selectionMergeMode('image', 2, [])).toBe('image-group')
    expect(selectionMergeMode('file', 2, [])).toBe('file-group')
  })

  it('offers compatible merges in All only when every selected type is known', () => {
    expect(selectionMergeMode(null, 2, ['image', 'image'])).toBe('image-group')
    expect(selectionMergeMode(null, 2, ['file', 'file'])).toBe('file-group')
    expect(selectionMergeMode(null, 2, ['image', 'file'])).toBe('file-group')
    expect(selectionMergeMode(null, 3, ['file', 'image'])).toBeNull()
    expect(selectionMergeMode(null, 2, ['text', 'image'])).toBeNull()
  })

  it('does not offer merge for unsupported categories or a single item', () => {
    expect(selectionMergeMode('text', 2, ['text', 'text'])).toBeNull()
    expect(selectionMergeMode('url', 2, ['url', 'url'])).toBeNull()
    expect(selectionMergeMode('color', 2, ['color', 'color'])).toBeNull()
    expect(selectionMergeMode('image', 1, ['image'])).toBeNull()
  })
})
