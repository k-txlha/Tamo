import koffi from 'koffi'
import { hwndOf } from '../../electron/native/win32'
import type { BrowserWindow } from 'electron'

export type FlagName = 'exclude' | 'history' | 'ignore'

const user32 = koffi.load('user32.dll')
const kernel32 = koffi.load('kernel32.dll')
const open = user32.func('bool OpenClipboard(uintptr_t owner)')
const close = user32.func('bool CloseClipboard()')
const empty = user32.func('bool EmptyClipboard()')
const setData = user32.func('uintptr_t SetClipboardData(uint32 format, uintptr_t memory)')
const register = user32.func('uint32 RegisterClipboardFormatW(const wchar_t *name)')
const alloc = kernel32.func('uintptr_t GlobalAlloc(uint32 flags, size_t size)')
const lock = kernel32.func('uintptr_t GlobalLock(uintptr_t handle)')
const unlock = kernel32.func('bool GlobalUnlock(uintptr_t handle)')
const free = kernel32.func('uintptr_t GlobalFree(uintptr_t handle)')
const moveMemory = koffi.load('ntdll.dll').func('void RtlMoveMemory(void *destination, const void *source, size_t length)')

function setFormat(format: number, bytes: Buffer): void {
  const handle = BigInt(alloc(2, bytes.length))
  if (!handle) throw new Error('Could not allocate clipboard data')
  let transferred = false
  try {
    const pointer = BigInt(lock(handle))
    if (!pointer) throw new Error('Could not lock clipboard data')
    try {
      moveMemory(pointer, koffi.as(bytes, 'void *'), bytes.length)
    } finally {
      unlock(handle)
    }
    if (!setData(format, handle)) throw new Error('Could not set clipboard data')
    transferred = true
  } finally {
    if (!transferred) free(handle)
  }
}

export function writeFlaggedTestText(window: BrowserWindow, flag: FlagName): void {
  const names: Record<FlagName, string> = {
    exclude: 'ExcludeClipboardContentFromMonitorProcessing',
    history: 'CanIncludeInClipboardHistory',
    ignore: 'Clipboard Viewer Ignore'
  }
  const format = Number(register(names[flag]))
  if (!format) throw new Error('Could not register privacy format')
  if (!open(hwndOf(window))) throw new Error('Could not open clipboard')
  try {
    if (!empty()) throw new Error('Could not empty clipboard')
    setFormat(format, Buffer.alloc(4))
    setFormat(13, Buffer.from('Whelf privacy diagnostic\0', 'utf16le'))
  } finally {
    close()
  }
}
