import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  register: vi.fn(),
  available: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  data: vi.fn(),
  lock: vi.fn(),
  unlock: vi.fn(),
  size: vi.fn(),
  decode: vi.fn()
}))

vi.mock('koffi', () => ({
  default: {
    load: () => ({
      func: (signature: string) => {
        const name = signature.match(/([A-Za-z0-9_]+)\(/)?.[1]
        const functions: Record<string, unknown> = {
          RegisterClipboardFormatW: mocks.register,
          IsClipboardFormatAvailable: mocks.available,
          OpenClipboard: mocks.open,
          CloseClipboard: mocks.close,
          GetClipboardData: mocks.data,
          GlobalLock: mocks.lock,
          GlobalUnlock: mocks.unlock,
          GlobalSize: mocks.size
        }
        return functions[name ?? ''] ?? vi.fn()
      }
    }),
    decode: mocks.decode
  }
}))

import { hasPrivateClipboardFormat } from './win32'

describe('clipboard privacy flags', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.register.mockImplementation((name: string) => ({
      ExcludeClipboardContentFromMonitorProcessing: 1,
      'Clipboard Viewer Ignore': 2,
      CanIncludeInClipboardHistory: 3
    })[name])
    mocks.available.mockImplementation((format: number) => format === 3)
    mocks.open.mockReturnValue(true)
    mocks.data.mockReturnValue(100)
    mocks.size.mockReturnValue(4)
    mocks.lock.mockReturnValue(200)
    mocks.decode.mockReturnValue(0)
  })

  it('skips content when an exclusion marker is present', () => {
    mocks.available.mockImplementation((format: number) => format === 1)
    expect(hasPrivateClipboardFormat()).toBe(true)
    expect(mocks.open).not.toHaveBeenCalled()
  })

  it('skips when the history flag is zero and permits nonzero', () => {
    expect(hasPrivateClipboardFormat()).toBe(true)
    mocks.decode.mockReturnValue(1)
    expect(hasPrivateClipboardFormat()).toBe(false)
    expect(mocks.unlock).toHaveBeenCalledTimes(2)
    expect(mocks.close).toHaveBeenCalledTimes(2)
  })

  it('fails closed if the flag cannot be read', () => {
    mocks.open.mockReturnValue(false)
    expect(() => hasPrivateClipboardFormat()).toThrow('Could not open clipboard')
    mocks.open.mockReturnValue(true)
    mocks.size.mockReturnValue(0)
    expect(() => hasPrivateClipboardFormat()).toThrow('Could not read clipboard privacy flag')
    expect(mocks.close).toHaveBeenCalledTimes(1)
  })

  it('fails closed when the decoded flag has an invalid type', () => {
    mocks.decode.mockReturnValue(undefined)
    expect(() => hasPrivateClipboardFormat()).toThrow('Could not decode clipboard privacy flag')
    expect(mocks.unlock).toHaveBeenCalledTimes(1)
    expect(mocks.close).toHaveBeenCalledTimes(1)
  })
})
