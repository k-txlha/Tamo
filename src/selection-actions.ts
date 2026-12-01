import type { ItemType } from '../shared/types'

export type SelectionMergeMode = 'image-group' | 'file-group'

export function selectionMergeMode(
  category: ItemType | null,
  selectedCount: number,
  selectedTypes: ItemType[]
): SelectionMergeMode | null {
  if (selectedCount < 2) return null
  if (category === 'image') return 'image-group'
  if (category === 'file') return 'file-group'
  if (category !== null || selectedTypes.length !== selectedCount) return null
  if (selectedTypes.every((type) => type === 'image')) return 'image-group'
  if (selectedTypes.every((type) => type === 'image' || type === 'file')) return 'file-group'
  return null
}
