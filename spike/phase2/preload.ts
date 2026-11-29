import '../../electron/preload/index'
import { contextBridge, ipcRenderer } from 'electron'
import type { FlagName } from './privacy-test'

contextBridge.exposeInMainWorld('phase2', {
  copyFlagged: (flag: FlagName): Promise<void> => ipcRenderer.invoke('diagnostic:flagged', flag)
})
