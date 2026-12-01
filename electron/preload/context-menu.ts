import { contextBridge, ipcRenderer } from 'electron'
import type { ContextMenuApi } from '../../shared/ipc'

const contextMenu: ContextMenuApi = {
  select: (id) => ipcRenderer.invoke('context-menu:select', id),
  submitLabel: (value) => ipcRenderer.invoke('label-popup:submit', value),
  dismiss: () => ipcRenderer.invoke('context-menu:dismiss')
}

contextBridge.exposeInMainWorld('contextMenu', contextMenu)

declare global {
  interface Window {
    contextMenu: ContextMenuApi
  }
}
