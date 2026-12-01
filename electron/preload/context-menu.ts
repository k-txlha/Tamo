import { contextBridge, ipcRenderer } from 'electron'
import type { ContextMenuApi } from '../../shared/ipc'

const contextMenu: ContextMenuApi = {
  select: (id) => ipcRenderer.invoke('context-menu:select', id),
  dismiss: () => ipcRenderer.invoke('context-menu:dismiss')
}

contextBridge.exposeInMainWorld('contextMenu', contextMenu)

declare global {
  interface Window {
    contextMenu: ContextMenuApi
  }
}
