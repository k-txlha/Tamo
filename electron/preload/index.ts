import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { WhelfApi } from '../../shared/ipc'

const whelf: WhelfApi = {
  listItems: (query) => ipcRenderer.invoke('items:list', query),
  getItem: (id) => ipcRenderer.invoke('items:get', id),
  updateItem: (id, changes) => ipcRenderer.invoke('items:update', { id, changes }),
  pinItem: (id, pinned) => ipcRenderer.invoke('items:pin', { id, pinned }),
  deleteItems: (ids) => ipcRenderer.invoke('items:delete', ids),
  restoreItems: (ids) => ipcRenderer.invoke('items:restore', ids),
  clearItems: (type) => ipcRenderer.invoke('items:clear', type),
  searchItems: (query, type) => ipcRenderer.invoke('items:search', { query, type }),
  getPreferences: () => ipcRenderer.invoke('preferences:get'),
  setPreferences: (value) => ipcRenderer.invoke('preferences:set', value),
  onPreferencesChanged: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('preferences:changed', listener)
    return () => ipcRenderer.removeListener('preferences:changed', listener)
  },
  openDataFolder: () => ipcRenderer.invoke('preferences:open-data'),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
  hideDock: () => ipcRenderer.invoke('dock:hide'),
  showContextMenu: (request) => ipcRenderer.invoke('context-menu:show', request),
  showLabelPopup: (request) => ipcRenderer.invoke('label-popup:show', request),
  closeContextMenu: () => ipcRenderer.invoke('context-menu:close'),
  copyItem: (id) => ipcRenderer.invoke('items:copy', id),
  copyAsset: (itemId, assetId) => ipcRenderer.invoke('items:copy-asset', { itemId, assetId }),
  pasteItem: (id) => ipcRenderer.invoke('items:paste', id),
  pastePlainItem: (id) => ipcRenderer.invoke('items:paste-plain', id),
  listCards: (query) => ipcRenderer.invoke('cards:list', query),
  getDockStatus: () => ipcRenderer.invoke('dock:status'),
  setDockPosition: (position) => ipcRenderer.invoke('dock:position', position),
  setDockInteractive: (interactive) => ipcRenderer.invoke('dock:interactive', interactive),
  focusDock: () => ipcRenderer.invoke('dock:focus'),
  dockAnimationFinished: (state) => ipcRenderer.invoke('dock:animation-finished', state),
  dropText: (text) => ipcRenderer.invoke('ingest:text', text),
  dropFiles: async (files, target, stack) => {
    let total = 0
    const data = await Promise.all(files.map(async (file) => {
      const path = webUtils.getPathForFile(file)
      if (path) return { path, name: file.name, bytes: null }
      total += file.size
      if (total > 100 * 1024 * 1024) throw new Error('Dropped browser files exceed the size limit')
      return { path: null, name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }
    }))
    await ipcRenderer.invoke('ingest:files', { files: data, target, stack })
  },
  dropFileUrls: (urls, target, stack) => ipcRenderer.invoke('ingest:file-urls', { urls, target, stack }),
  uploadFiles: () => ipcRenderer.invoke('ingest:upload'),
  prepareDrag: (ids, explicit, assetIds) => ipcRenderer.invoke('drag:prepare', { ids, explicit, assetIds }),
  startDrag: (token, preview) => ipcRenderer.invoke('drag:start', { token, preview }),
  markTextDragged: (id) => ipcRenderer.invoke('drag:text-used', id),
  listCardIds: (query) => ipcRenderer.invoke('cards:all-ids', query),
  pinItems: (ids, pinned) => ipcRenderer.invoke('items:pin-many', { ids, pinned }),
  reorderPin: (id, beforeId, after) => ipcRenderer.invoke('items:reorder-pin', { id, beforeId, after }),
  copyItems: (ids) => ipcRenderer.invoke('items:copy-many', ids),
  getStack: (id) => ipcRenderer.invoke('stack:get', id),
  getFileGroup: (id) => ipcRenderer.invoke('group:get', id),
  mergeStack: (ids) => ipcRenderer.invoke('stack:merge', ids),
  mergeFileItems: (target, ids) => ipcRenderer.invoke('group:merge', { target, ids }),
  setStackCaption: (itemId, assetId, caption) => ipcRenderer.invoke('stack:caption', { itemId, assetId, caption }),
  pinGroupAsset: (itemId, assetId, pinned) => ipcRenderer.invoke('group:pin-asset', { itemId, assetId, pinned }),
  reorderGroupPin: (itemId, assetId, targetId, after) => ipcRenderer.invoke('group:reorder-pin', { itemId, assetId, targetId, after }),
  splitStack: (itemId, assetIds) => ipcRenderer.invoke('stack:split', { itemId, assetIds }),
  splitFileGroup: (itemId, assetIds) => ipcRenderer.invoke('group:split', { itemId, assetIds }),
  removeStackImages: (itemId, assetIds) => ipcRenderer.invoke('stack:remove', { itemId, assetIds }),
  removeGroupFiles: (itemId, assetIds) => ipcRenderer.invoke('group:remove', { itemId, assetIds }),
  undoStackRemoval: (token) => ipcRenderer.invoke('stack:undo-remove', token),
  setPreviewVisible: (visible) => ipcRenderer.invoke('preview:visible', visible),
  setEditorActive: (active) => ipcRenderer.invoke('editor:active', active),
  saveEditedText: (request) => ipcRenderer.invoke('editor:save', request),
  copyPreviewText: (text) => ipcRenderer.invoke('preview:copy-text', text),
  openPreviewUrl: (id) => ipcRenderer.invoke('preview:open-url', id),
  getFileIcon: (assetId) => ipcRenderer.invoke('preview:file-icon', assetId),
  openPreviewFile: (assetId) => ipcRenderer.invoke('preview:open-file', assetId),
  openText: (itemId) => ipcRenderer.invoke('preview:open-text', itemId),
  showPreviewFile: (assetId) => ipcRenderer.invoke('preview:show-file', assetId),
  showItemFile: (itemId) => ipcRenderer.invoke('preview:show-item-file', itemId),
  copyItemPath: (itemId) => ipcRenderer.invoke('preview:copy-item-path', itemId),
  copyAssetPath: (assetId) => ipcRenderer.invoke('preview:copy-asset-path', assetId),
  onDragInvalidated: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, token: string) => callback(token)
    ipcRenderer.on('drag:invalidated', listener)
    return () => ipcRenderer.removeListener('drag:invalidated', listener)
  },
  onIngestProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: { index: number; count: number; copied: number; total: number }) => callback(progress)
    ipcRenderer.on('ingest:progress', listener)
    return () => ipcRenderer.removeListener('ingest:progress', listener)
  },
  onDockStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: import('../../shared/types').DockStatus) => callback(status)
    ipcRenderer.on('dock:state', listener)
    return () => ipcRenderer.removeListener('dock:state', listener)
  },
  onItemsChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, itemId: number) => callback(itemId)
    ipcRenderer.on('items:changed', listener)
    return () => ipcRenderer.removeListener('items:changed', listener)
  }
}

contextBridge.exposeInMainWorld('whelf', whelf)

declare global {
  interface Window {
    whelf: WhelfApi
  }
}
