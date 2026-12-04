import { describe, expect, it } from 'vitest'
import { toggleAllStackAssets } from './StackPanel'

describe('group asset selection', () => {
  it('selects every asset from an empty or partial selection', () => {
    expect(toggleAllStackAssets(new Set(), [1, 2])).toEqual(new Set([1, 2]))
    expect(toggleAllStackAssets(new Set([1]), [1, 2])).toEqual(new Set([1, 2]))
  })

  it('unselects every asset when all are selected', () => {
    expect(toggleAllStackAssets(new Set([1, 2]), [1, 2])).toEqual(new Set())
  })
})
