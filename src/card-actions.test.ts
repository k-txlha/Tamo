import { describe, expect, it } from 'vitest'
import { cardPrimaryAction } from './card-actions'

describe('card primary action', () => {
  it('opens multi-image and multi-file groups', () => {
    expect(cardPrimaryAction({ type: 'image', assetCount: 2 })).toBe('open-group')
    expect(cardPrimaryAction({ type: 'file', assetCount: 3 })).toBe('open-group')
  })

  it('keeps individual and non-file cards on their paste action', () => {
    expect(cardPrimaryAction({ type: 'image', assetCount: 1 })).toBe('paste')
    expect(cardPrimaryAction({ type: 'file', assetCount: 1 })).toBe('paste')
    expect(cardPrimaryAction({ type: 'text', assetCount: 0 })).toBe('paste')
  })
})
