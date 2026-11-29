export class ShortcutManager {
  private active: string | null = null

  constructor(
    private readonly register: (shortcut: string) => boolean,
    private readonly unregister: (shortcut: string) => void
  ) {}

  start(shortcut: string): boolean {
    if (!this.register(shortcut)) return false
    this.active = shortcut
    return true
  }

  prepare(next: string): { commit: () => void; rollback: () => void } {
    if (this.active === next) return { commit: () => {}, rollback: () => {} }
    if (!this.register(next)) throw new Error('This shortcut is already in use')
    const previous = this.active
    let completed = false
    return {
      commit: () => {
        if (completed) return
        completed = true
        if (previous) this.unregister(previous)
        this.active = next
      },
      rollback: () => {
        if (completed) return
        completed = true
        this.unregister(next)
      }
    }
  }
}
