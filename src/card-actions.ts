import type { ItemCard } from '../shared/types'

export type CardPrimaryAction = 'open-group' | 'paste'

export function cardPrimaryAction(item: Pick<ItemCard, 'type' | 'assetCount'>): CardPrimaryAction {
  return item.assetCount > 1 && (item.type === 'image' || item.type === 'file') ? 'open-group' : 'paste'
}
