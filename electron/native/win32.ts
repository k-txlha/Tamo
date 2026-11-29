import koffi from 'koffi'
import type { BrowserWindow } from 'electron'

const user32 = koffi.load('user32.dll')
const shell32 = koffi.load('shell32.dll')

export const GetForegroundWindow = user32.func('uintptr_t GetForegroundWindow()')
const GetClipboardOwner = user32.func('uintptr_t GetClipboardOwner()')
const GetWindowThreadProcessId = user32.func('uint32 GetWindowThreadProcessId(uintptr_t hWnd, _Out_ uint32 *processId)')
export const SetForegroundWindow = user32.func('bool SetForegroundWindow(uintptr_t hWnd)')
export const GetClipboardSequenceNumber = user32.func('uint32 GetClipboardSequenceNumber()')
export const GetAsyncKeyState = user32.func('int16 GetAsyncKeyState(int vKey)')
const GetSystemMetrics = user32.func('int GetSystemMetrics(int index)')
const SHQueryUserNotificationState = shell32.func('int32 SHQueryUserNotificationState(_Out_ int32 *state)')
export const RegisterClipboardFormatW = user32.func('uint32 RegisterClipboardFormatW(const wchar_t *lpszFormat)')
export const IsClipboardFormatAvailable = user32.func('bool IsClipboardFormatAvailable(uint32 format)')
export const AddClipboardFormatListener = user32.func('bool AddClipboardFormatListener(uintptr_t hWnd)')
export const RemoveClipboardFormatListener = user32.func('bool RemoveClipboardFormatListener(uintptr_t hWnd)')
export const OpenClipboard = user32.func('bool OpenClipboard(uintptr_t hWndNewOwner)')
export const CloseClipboard = user32.func('bool CloseClipboard()')
export const GetClipboardData = user32.func('uintptr_t GetClipboardData(uint32 uFormat)')
export const DragQueryFileW = shell32.func('uint32 DragQueryFileW(uintptr_t hDrop, uint32 iFile, wchar_t *lpszFile, uint32 cch)')

const GetWindowLongPtr = user32.func('intptr_t GetWindowLongPtrW(uintptr_t hWnd, int nIndex)')
const SetWindowLongPtr = user32.func('intptr_t SetWindowLongPtrW(uintptr_t hWnd, int nIndex, intptr_t value)')
const kernel32 = koffi.load('kernel32.dll')
const GetLastError = kernel32.func('uint32 GetLastError()')
const SetLastError = kernel32.func('void SetLastError(uint32 code)')
const GlobalLock = kernel32.func('uintptr_t GlobalLock(uintptr_t hMem)')
const GlobalUnlock = kernel32.func('bool GlobalUnlock(uintptr_t hMem)')
const GlobalSize = kernel32.func('size_t GlobalSize(uintptr_t hMem)')
const OpenProcess = kernel32.func('uintptr_t OpenProcess(uint32 access, bool inherit, uint32 processId)')
const QueryFullProcessImageNameW = kernel32.func('bool QueryFullProcessImageNameW(uintptr_t process, uint32 flags, _Out_ wchar_t *name, _Inout_ uint32 *size)')
const CloseHandle = kernel32.func('bool CloseHandle(uintptr_t handle)')
const GWL_EXSTYLE = -20
const WS_EX_NOACTIVATE = 0x08000000

export function hwndOf(win: BrowserWindow): bigint {
  return win.getNativeWindowHandle().readBigUInt64LE(0)
}

export function setNoActivate(win: BrowserWindow, enabled: boolean): void {
  const hwnd = hwndOf(win)
  SetLastError(0)
  const style = Number(GetWindowLongPtr(hwnd, GWL_EXSTYLE))
  if (style === 0 && GetLastError() !== 0) throw new Error('Could not read window style')
  SetLastError(0)
  const previous = Number(SetWindowLongPtr(hwnd, GWL_EXSTYLE, enabled ? style | WS_EX_NOACTIVATE : style & ~WS_EX_NOACTIVATE))
  if (previous === 0 && GetLastError() !== 0) throw new Error('Could not update window style')
}

export function isPrimaryMouseButtonDown(): boolean {
  const key = GetSystemMetrics(23) ? 0x02 : 0x01
  return (Number(GetAsyncKeyState(key)) & 0x8000) !== 0
}

export function isFullscreenOrUnavailable(): boolean {
  const state = [0]
  const result = Number(SHQueryUserNotificationState(state))
  if (result < 0) throw new Error('Could not check Windows fullscreen state')
  return state[0] === 1 || state[0] === 2 || state[0] === 3 || state[0] === 4 || state[0] === 7
}

export function readClipboardHistoryFlag(handle: bigint): boolean {
  if (!handle || Number(GlobalSize(handle)) < 4) {
    throw new Error('Could not read clipboard privacy flag')
  }
  const pointer = BigInt(GlobalLock(handle))
  if (!pointer) throw new Error('Could not lock clipboard privacy flag')
  try {
    const value: unknown = koffi.decode(pointer, 'uint32_t')
    if (typeof value !== 'number') throw new Error('Could not decode clipboard privacy flag')
    return value === 0
  } finally {
    GlobalUnlock(handle)
  }
}

export function hasPrivateClipboardFormat(): boolean {
  const formats = [
    'ExcludeClipboardContentFromMonitorProcessing',
    'Clipboard Viewer Ignore',
    'CanIncludeInClipboardHistory'
  ].map((name) => {
    const format = Number(RegisterClipboardFormatW(name))
    if (!format) throw new Error('Could not register a clipboard privacy format')
    return format
  })

  if (IsClipboardFormatAvailable(formats[0]!) || IsClipboardFormatAvailable(formats[1]!)) return true

  const historyFormat = formats[2]!
  if (IsClipboardFormatAvailable(historyFormat)) {
    if (!OpenClipboard(0)) throw new Error('Could not open clipboard to check privacy')
    try {
      const handle = BigInt(GetClipboardData(historyFormat))
      return readClipboardHistoryFlag(handle)
    } finally {
      CloseClipboard()
    }
  }
  return false
}

export function clipboardOwnerPath(): string | null {
  const owner = BigInt(GetClipboardOwner())
  if (!owner) return null
  const processId = [0]
  if (!GetWindowThreadProcessId(owner, processId) || !processId[0]) return null
  const handle = BigInt(OpenProcess(0x1000, false, processId[0]))
  if (!handle) return null
  try {
    const length = [32768]
    const buffer = Buffer.alloc(length[0]! * 2)
    if (!QueryFullProcessImageNameW(handle, 0, buffer, length)) return null
    return buffer.toString('utf16le', 0, length[0]! * 2)
  } finally {
    CloseHandle(handle)
  }
}
