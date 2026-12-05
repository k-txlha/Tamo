export type ItemType = 'text' | 'url' | 'color' | 'image' | 'file'
export type ItemSource = 'clipboard' | 'drop' | 'upload' | 'manual'
export type DockPosition = 'top' | 'left' | 'right'
export type DockMode = 'keyboard' | 'mouse'
export type DockState = 'opening' | 'open' | 'closing' | 'hidden' | 'indicator'

export interface DockStatus {
  position: DockPosition
  state: DockState
  mode: DockMode
  dockExtent: number
}

export interface DragPreviewBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface ItemCard {
  id: number
  type: ItemType
  title: string | null
  comment: string | null
  preview: string | null
  language: string | null
  isPinned: boolean
  lastUsedAt: number
  assetCount: number
  filename: string | null
  thumbnailAssetId: number | null
  thumbnailAssetIds: number[]
  hasOrigin: boolean
  width: number | null
  height: number | null
  sizeBytes: number | null
  storage: 'managed' | 'linked' | 'mixed' | null
}

export interface CardsPage {
  items: ItemCard[]
  total: number
}

export interface StackAsset {
  id: number
  name: string
  caption: string | null
  isPinned: boolean
  hasThumbnail: boolean
  hasOrigin: boolean
}

export interface StackDetails {
  id: number
  title: string | null
  comment: string | null
  isPinned: boolean
  assets: StackAsset[]
}

export interface ItemAsset {
  id: number
  item_id: number
  position: number
  storage: 'managed' | 'linked'
  path: string
  original_path?: string | null
  original_name: string
  mime: string | null
  size_bytes: number
  sha256: string | null
  width: number | null
  height: number | null
  thumb_path: string | null
  caption: string | null
  is_pinned?: number
  pin_order?: number | null
}

export interface Item {
  id: number
  type: ItemType
  title: string | null
  content: string | null
  html: string | null
  comment: string | null
  language: string | null
  content_hash: string
  source: ItemSource
  is_pinned: number
  pin_order: number | null
  is_sensitive: number
  use_count: number
  created_at: number
  updated_at: number
  last_used_at: number
  deleted_at: number | null
  assets?: ItemAsset[]
}

export interface ItemInput {
  type: ItemType
  title?: string | null
  content?: string | null
  html?: string | null
  comment?: string | null
  language?: string | null
  contentHash: string
  source?: ItemSource
  isSensitive?: boolean
  assets?: Omit<ItemAsset, 'id' | 'item_id'>[]
}
