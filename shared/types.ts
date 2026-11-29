export type ItemType = 'text' | 'url' | 'code' | 'color' | 'image' | 'file'
export type ItemSource = 'clipboard' | 'drop' | 'upload' | 'manual'

export interface ItemAsset {
  id: number
  item_id: number
  position: number
  storage: 'managed' | 'linked'
  path: string
  original_name: string
  mime: string | null
  size_bytes: number
  sha256: string | null
  width: number | null
  height: number | null
  thumb_path: string | null
  caption: string | null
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
