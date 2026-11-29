import { contextBridge, ipcRenderer, webUtils } from 'electron'

const whelf = {
  openKeyboard: () => ipcRenderer.invoke('spike:openKeyboard'),
  close: () => ipcRenderer.invoke('spike:close'),
  interactive: (interactive: boolean) => ipcRenderer.invoke('spike:interactive', interactive),
  pasteText: (text: string) => ipcRenderer.invoke('spike:pasteText', text),
  copyText: (text: string) => ipcRenderer.invoke('spike:copyText', text),
  startDragText: (text: string) => ipcRenderer.send('spike:startDragText', text),
  startDragFiles: (ids: string[]) => ipcRenderer.send('spike:startDragFiles', ids),
  dropFiles: (files: File[]) =>
    ipcRenderer.invoke(
      'spike:dropFiles',
      files.map((file) => webUtils.getPathForFile(file))
    )
}

contextBridge.exposeInMainWorld('whelf', whelf)

declare global {
  interface Window {
    whelf: typeof whelf
  }
}
