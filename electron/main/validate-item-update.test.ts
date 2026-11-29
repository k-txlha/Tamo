import { describe, expect, it } from 'vitest'
import { validateItemUpdate } from './validate-item-update'

describe('item update validation', () => {
  it('accepts supported, typed changes', () => {
    const changes = { type: 'text', content: 'example', isSensitive: false }
    expect(validateItemUpdate(changes)).toEqual(changes)
  })

  it.each([
    { type: 'unknown' },
    { content: 3 },
    { contentHash: '' },
    { isSensitive: 'false' },
    { assets: [] },
    []
  ])('rejects invalid changes', (changes) => {
    expect(() => validateItemUpdate(changes)).toThrow()
  })
})
