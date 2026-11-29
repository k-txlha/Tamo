import { contextBridge, ipcRenderer } from 'electron'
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
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSetting: (key, value) => ipcRenderer.invoke('settings:set', { key, value }),
  hideDock: () => ipcRenderer.invoke('dock:hide'),
  copyItem: (id) => ipcRenderer.invoke('items:copy', id),
  pasteItem: (id) => ipcRenderer.invoke('items:paste', id),
  onItemsChanged: (callback) => {
    const listener = () => callback()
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
