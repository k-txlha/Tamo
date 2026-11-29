import koffi from 'koffi'
import type { BrowserWindow } from 'electron'

const user32 = koffi.load('user32.dll')

export const GetForegroundWindow = user32.func('uintptr_t GetForegroundWindow()')
export const SetForegroundWindow = user32.func('bool SetForegroundWindow(uintptr_t hWnd)')
export const GetAsyncKeyState = user32.func('int16 GetAsyncKeyState(int vKey)')

const GetWindowLongPtr = user32.func('intptr_t GetWindowLongPtrW(uintptr_t hWnd, int nIndex)')
const SetWindowLongPtr = user32.func('intptr_t SetWindowLongPtrW(uintptr_t hWnd, int nIndex, intptr_t value)')

const keybdEvent = user32.func(
  'void keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, uintptr_t dwExtraInfo)'
)

const GWL_EXSTYLE = -20
const WS_EX_NOACTIVATE = 0x08000000
const VK_SHIFT = 0x10
const VK_CONTROL = 0x11
const VK_MENU = 0x12
const VK_V = 0x56
const KEYUP = 0x0002

export function hwndOf(win: BrowserWindow): bigint {
  return win.getNativeWindowHandle().readBigUInt64LE(0)
}

export function setNoActivate(win: BrowserWindow, enabled: boolean): void {
  const hwnd = hwndOf(win)
  const style = Number(GetWindowLongPtr(hwnd, GWL_EXSTYLE))
  const next = enabled ? style | WS_EX_NOACTIVATE : style & ~WS_EX_NOACTIVATE
  SetWindowLongPtr(hwnd, GWL_EXSTYLE, BigInt(next))
}

export function foregroundHwnd(): bigint {
  return BigInt(GetForegroundWindow())
}

export async function pasteInto(target: bigint): Promise<boolean> {
  SetForegroundWindow(target)

  for (let i = 0; i < 20; i += 1) {
    const ready = BigInt(GetForegroundWindow()) === target
    const modifierHeld = [VK_SHIFT, VK_CONTROL, VK_MENU].some(
      (vk) => (GetAsyncKeyState(vk) & 0x8000) !== 0
    )

    if (ready && !modifierHeld) {
      keybdEvent(VK_CONTROL, 0, 0, 0)
      keybdEvent(VK_V, 0, 0, 0)
      keybdEvent(VK_V, 0, KEYUP, 0)
      keybdEvent(VK_CONTROL, 0, KEYUP, 0)
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 15))
  }

  return false
}
