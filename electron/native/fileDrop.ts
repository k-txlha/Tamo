import koffi from 'koffi'
import {
  CloseClipboard,
  GetClipboardData,
  IsClipboardFormatAvailable,
  OpenClipboard,
  DragQueryFileW
} from './win32'

const kernel32 = koffi.load('kernel32.dll')
const GlobalLock = kernel32.func('uintptr_t GlobalLock(uintptr_t hMem)')
const GlobalUnlock = kernel32.func('bool GlobalUnlock(uintptr_t hMem)')
const GlobalAlloc = kernel32.func('uintptr_t GlobalAlloc(uint32 uFlags, size_t dwBytes)')
const GlobalFree = kernel32.func('uintptr_t GlobalFree(uintptr_t hMem)')
const ntdll = koffi.load('ntdll.dll')
const RtlMoveMemory = ntdll.func('void RtlMoveMemory(void *Destination, const void *Source, size_t Length)')
const user32 = koffi.load('user32.dll')
const EmptyClipboard = user32.func('bool EmptyClipboard()')
const SetClipboardData = user32.func('uintptr_t SetClipboardData(uint32 uFormat, uintptr_t hMem)')

export function readFileDropListNative(ownerHwnd: bigint): string[] | null {
  if (!IsClipboardFormatAvailable(15)) return null
  if (!OpenClipboard(ownerHwnd)) throw new Error('Could not open clipboard to read files')
  try {
    const handle = BigInt(GetClipboardData(15))
    if (!handle) throw new Error('Could not read clipboard file list')
    const count = Number(DragQueryFileW(handle, 0xffffffff, null, 0))
    const paths: string[] = []
    for (let index = 0; index < count; index += 1) {
      const length = Number(DragQueryFileW(handle, index, null, 0))
      if (!length) throw new Error('Could not read clipboard file path')
      const buffer = Buffer.alloc((length + 1) * 2)
      const copied = Number(DragQueryFileW(handle, index, buffer, length + 1))
      if (copied !== length) throw new Error('Could not read clipboard file path')
      paths.push(buffer.toString('utf16le', 0, copied * 2))
    }
    return paths
  } finally {
    CloseClipboard()
  }
}

export function buildDropFiles(paths: string[]): Buffer {
  if (!paths.length) throw new Error('At least one file path is required')
  const header = Buffer.alloc(20)
  header.writeUInt32LE(20, 0)
  header.writeUInt32LE(1, 16)
  const list = Buffer.from(`${paths.join('\0')}\0\0`, 'utf16le')
  return Buffer.concat([header, list])
}

export function writeDropFilesNative(ownerHwnd: bigint, paths: string[]): boolean {
  const buffer = buildDropFiles(paths)
  const handle = BigInt(GlobalAlloc(0x0002, buffer.byteLength))
  if (!handle) return false

  const memory = BigInt(GlobalLock(handle))
  if (!memory) {
    GlobalFree(handle)
    return false
  }

  try {
    RtlMoveMemory(memory, koffi.as(buffer, 'void *'), buffer.byteLength)
  } catch (error) {
    GlobalUnlock(handle)
    GlobalFree(handle)
    throw error
  }
  GlobalUnlock(handle)

  if (!OpenClipboard(ownerHwnd)) {
    GlobalFree(handle)
    return false
  }

  let transferred = false
  try {
    if (!EmptyClipboard()) return false
    const result = BigInt(SetClipboardData(15, handle))
    if (!result) return false
    transferred = true
    return true
  } finally {
    CloseClipboard()
    if (!transferred) GlobalFree(handle)
  }
}
