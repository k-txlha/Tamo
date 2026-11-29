import type { BrowserWindow } from 'electron'
import { AddClipboardFormatListener, GetClipboardSequenceNumber, RemoveClipboardFormatListener, hwndOf } from '../native/win32'
import { ClipboardCapture } from './capture'

const WM_CLIPBOARDUPDATE = 0x031d

export function watchClipboard(
  window: BrowserWindow,
  capture: ClipboardCapture,
  onCaptured: (item: import('../../shared/types').Item | null) => void
): () => void {
  let lastSequence = GetClipboardSequenceNumber()
  let timer: NodeJS.Timeout | undefined
  let queue = Promise.resolve()

  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const sequence = GetClipboardSequenceNumber()
      if (sequence === lastSequence) return
      lastSequence = sequence
      queue = queue
        .then(async () => {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              const item = await capture.capture()
              onCaptured(item)
              return
            } catch (error) {
              if (attempt === 2) throw error
              await new Promise((resolve) => setTimeout(resolve, 80))
            }
          }
        })
        .catch(() => {
          console.error('Clipboard capture failed after retries; content was not logged.')
        })
    }, 80)
  }

  if (!AddClipboardFormatListener(hwndOf(window))) {
    throw new Error('Could not register clipboard change listener')
  }
  window.hookWindowMessage(WM_CLIPBOARDUPDATE, schedule)
  const safetyNet = setInterval(schedule, 2000)

  return () => {
    clearTimeout(timer)
    clearInterval(safetyNet)
    window.unhookWindowMessage(WM_CLIPBOARDUPDATE)
    if (!RemoveClipboardFormatListener(hwndOf(window))) {
      console.error('Could not remove clipboard change listener')
    }
  }
}
