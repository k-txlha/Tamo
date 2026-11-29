import { describe, expect, it, vi } from 'vitest'
import { ShortcutManager } from './shortcuts'

describe('shortcut changes', () => {
  it('keeps the previous shortcut until a new binding is committed', () => {
    const register = vi.fn((shortcut: string) => shortcut !== 'Alt+V')
    const unregister = vi.fn()
    const manager = new ShortcutManager(register, unregister)
    expect(manager.start('Alt+Space')).toBe(true)
    expect(() => manager.prepare('Alt+V')).toThrow('already in use')
    expect(unregister).not.toHaveBeenCalled()
    const attempt = manager.prepare('Ctrl+Shift+Space')
    expect(unregister).not.toHaveBeenCalled()
    attempt.rollback()
    expect(unregister).toHaveBeenCalledWith('Ctrl+Shift+Space')
    const committed = manager.prepare('Ctrl+Shift+Space')
    committed.commit()
    expect(unregister).toHaveBeenCalledWith('Alt+Space')
  })
})
