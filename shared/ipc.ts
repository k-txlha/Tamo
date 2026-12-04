import type { CardsPage, DockPosition, DockStatus, DragPreviewBounds, Item, ItemInput, ItemType, StackDetails } from './types'
import type { Preferences, SettingsInfo, Theme } from './settings'

export type ContextMenuIcon =
  | 'clipboard' | 'trash' | 'x' | 'pencil' | 'external-link' | 'message'
  | 'folder-open' | 'expand' | 'image' | 'file' | 'file-output'

export interface ContextMenuOption {
  id: string
  label: string
  icon: ContextMenuIcon
  shortcut?: string
  destructive?: boolean
  disabled?: boolean
}

export interface ContextMenuRequest {
  options: ContextMenuOption[]
  screenX: number
  screenY: number
  theme: Theme
  accent: string | null
}

export interface LabelPopupRequest {
  title: 'Add Label' | 'Edit Label'
  value: string
  screenX: number
  screenY: number
  theme: Theme
  accent: string | null
}

export interface ContextMenuApi {
  select: (id: string) => Promise<void>
  submitLabel: (value: string) => Promise<void>
  dismiss: () => Promise<void>
}

export const ipcChannels = {
  itemsList: 'items:list',
  itemsGet: 'items:get',
  itemsUpdate: 'items:update',
  itemsPin: 'items:pin',
  itemsDelete: 'items:delete',
  itemsRestore: 'items:restore',
  itemsClear: 'items:clear',
  itemsChanged: 'items:changed',
  dockHide: 'dock:hide'
} as const

export interface WhelfApi {
  listItems: (query: { type: ItemType | null; limit?: number; offset?: number }) => Promise<Item[]>
  getItem: (id: number) => Promise<Item | null>
  updateItem: (id: number, changes: Partial<ItemInput>) => Promise<Item | null>
  pinItem: (id: number, pinned: boolean) => Promise<Item | null>
  deleteItems: (ids: number[]) => Promise<number[]>
  restoreItems: (ids: number[]) => Promise<{ restored: number[]; conflicts: number[]; unavailable: number[] }>
  clearItems: (type: ItemType | null) => Promise<number[]>
  searchItems: (query: string, type: ItemType | null) => Promise<Item[]>
  getPreferences: () => Promise<SettingsInfo>
  setPreferences: (value: Preferences) => Promise<SettingsInfo>
  onPreferencesChanged: (callback: () => void) => () => void
  openDataFolder: () => Promise<void>
  exportBackup: () => Promise<string | null>
  importBackup: () => Promise<{ imported: number; conflicts: number; skippedCode: number } | null>
  hideDock: () => Promise<void>
  showContextMenu: (request: ContextMenuRequest) => Promise<string | null>
  showLabelPopup: (request: LabelPopupRequest) => Promise<string | null>
  closeContextMenu: () => Promise<void>
  copyItem: (id: number) => Promise<boolean>
  copyAsset: (itemId: number, assetId: number) => Promise<void>
  pasteItem: (id: number) => Promise<boolean>
  pastePlainItem: (id: number) => Promise<boolean>
  onItemsChanged: (callback: (itemId: number) => void) => () => void
  listCards: (query: { type: ItemType | null; search: string; limit: number; offset: number }) => Promise<CardsPage>
  getDockStatus: () => Promise<DockStatus>
  setDockPosition: (position: DockPosition) => Promise<void>
  setDockInteractive: (interactive: boolean) => Promise<void>
  focusDock: () => Promise<void>
  dockAnimationFinished: (state: 'opening' | 'closing') => Promise<void>
  onDockStatus: (callback: (status: DockStatus) => void) => () => void
  dropText: (text: string) => Promise<void>
  dropFiles: (files: File[], target: number | null, stack: boolean) => Promise<void>
  dropFileUrls: (urls: string[], target: number | null, stack: boolean) => Promise<void>
  uploadFiles: () => Promise<void>
  prepareDrag: (ids: number[], explicit: boolean, assetIds?: number[]) => Promise<
    { needsAction: true } | { needsAction: false; token: string; text: string | null; url: string | null }
  >
  startDrag: (token: string, preview: DragPreviewBounds) => Promise<void>
  markTextDragged: (id: number) => Promise<void>
  onDragInvalidated: (callback: (token: string) => void) => () => void
  listCardIds: (query: { type: ItemType | null; search: string }) => Promise<number[]>
  pinItems: (ids: number[], pinned: boolean) => Promise<void>
  reorderPin: (id: number, beforeId: number | null, after: boolean) => Promise<void>
  copyItems: (ids: number[]) => Promise<void>
  getStack: (id: number) => Promise<StackDetails | null>
  getFileGroup: (id: number) => Promise<StackDetails | null>
  mergeStack: (ids: number[]) => Promise<void>
  mergeFileItems: (target: number, ids: number[]) => Promise<void>
  setStackCaption: (itemId: number, assetId: number, caption: string | null) => Promise<void>
  pinGroupAsset: (itemId: number, assetId: number, pinned: boolean) => Promise<void>
  reorderGroupPin: (itemId: number, assetId: number, targetId: number, after: boolean) => Promise<void>
  splitStack: (itemId: number, assetIds: number[]) => Promise<number[]>
  splitFileGroup: (itemId: number, assetIds: number[]) => Promise<number[]>
  removeStackImages: (itemId: number, assetIds: number[]) => Promise<string | null>
  removeGroupFiles: (itemId: number, assetIds: number[]) => Promise<string | null>
  undoStackRemoval: (token: string) => Promise<void>
  setPreviewVisible: (visible: boolean) => Promise<void>
  setEditorActive: (active: boolean) => Promise<void>
  saveEditedText: (request: { id: number; expected: string; content: string; asNew: boolean }) => Promise<number | null>
  copyPreviewText: (text: string) => Promise<void>
  openPreviewUrl: (id: number) => Promise<void>
  getFileIcon: (assetId: number) => Promise<string>
  openPreviewFile: (assetId: number) => Promise<void>
  openText: (itemId: number) => Promise<void>
  showPreviewFile: (assetId: number) => Promise<void>
  showItemFile: (itemId: number) => Promise<void>
  copyItemPath: (itemId: number) => Promise<void>
  copyAssetPath: (assetId: number) => Promise<void>
  onIngestProgress: (callback: (progress: { index: number; count: number; copied: number; total: number }) => void) => () => void
}
