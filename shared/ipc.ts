import type { Item, ItemInput, ItemType } from './types'

export const ipcChannels = {
  itemsList: 'items:list',
  itemsGet: 'items:get',
  itemsUpdate: 'items:update',
  itemsPin: 'items:pin',
  itemsDelete: 'items:delete',
  itemsRestore: 'items:restore',
  itemsClear: 'items:clear',
  itemsChanged: 'items:changed',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  dockHide: 'dock:hide'
} as const

export interface WhelfApi {
  listItems: (query: { type: ItemType | null; limit?: number; offset?: number }) => Promise<Item[]>
  getItem: (id: number) => Promise<Item | null>
  updateItem: (id: number, changes: Partial<ItemInput>) => Promise<Item | null>
  pinItem: (id: number, pinned: boolean) => Promise<Item | null>
  deleteItems: (ids: number[]) => Promise<number[]>
  restoreItems: (ids: number[]) => Promise<void>
  clearItems: (type: ItemType | null) => Promise<number[]>
  searchItems: (query: string, type: ItemType | null) => Promise<Item[]>
  getSettings: () => Promise<Record<string, string>>
  setSetting: (key: string, value: string) => Promise<void>
  hideDock: () => Promise<void>
  copyItem: (id: number) => Promise<boolean>
  pasteItem: (id: number) => Promise<boolean>
  onItemsChanged: (callback: () => void) => () => void
}
