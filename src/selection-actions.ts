import type { ItemType } from '../shared/types'

export type SelectionMergeMode = 'stack' | 'group'

export function selectionMergeMode(
  category: ItemType | null,
  selectedCount: number,
  selectedTypes: ItemType[]
): SelectionMergeMode | null {
  if (selectedCount < 2) return null
  if (category === 'image') return 'stack'
  if (category === 'file') return 'group'
  if (category !== null || selectedTypes.length !== selectedCount) return null
  if (selectedTypes.every((type) => type === 'image')) return 'stack'
  if (selectedTypes.every((type) => type === 'image' || type === 'file')) return 'group'
  return null
}
