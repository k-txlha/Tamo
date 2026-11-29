import koffi from 'koffi'
import { GetAsyncKeyState, GetForegroundWindow, SetForegroundWindow } from './win32'

const user32 = koffi.load('user32.dll')
const keybdEvent = user32.func(
  'void keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, uintptr_t dwExtraInfo)'
)

const VK_SHIFT = 0x10
const VK_CONTROL = 0x11
const VK_MENU = 0x12
const VK_V = 0x56
const KEYUP = 0x0002

export async function pasteInto(target: bigint): Promise<boolean> {
  SetForegroundWindow(target)
  for (let attempt = 0; attempt < 20; attempt += 1) {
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
