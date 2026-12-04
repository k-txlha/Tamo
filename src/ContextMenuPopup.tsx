import { useEffect, useState } from 'react'
import {
  Clipboard, Expand, ExternalLink, File, FileOutput, FolderOpen, Image, MessageSquare, Pencil, Trash2, X,
  type LucideIcon
} from 'lucide-react'
import type { ContextMenuIcon, ContextMenuOption } from '../shared/ipc'
import type { Theme } from '../shared/settings'

const icons: Record<ContextMenuIcon, LucideIcon> = {
  clipboard: Clipboard,
  trash: Trash2,
  x: X,
  pencil: Pencil,
  'external-link': ExternalLink,
  message: MessageSquare,
  'folder-open': FolderOpen,
  expand: Expand,
  image: Image,
  file: File,
  'file-output': FileOutput
}
const iconNames: ContextMenuIcon[] = [
  'clipboard', 'trash', 'x', 'pencil', 'external-link', 'message',
  'folder-open', 'expand', 'image', 'file', 'file-output'
]
const validIcons = new Set(iconNames)
const themes = new Set<Theme>(['system', 'pitch-black', 'dark', 'light'])

function isOption(value: unknown): value is ContextMenuOption {
  if (!value || typeof value !== 'object') return false
  const option = value as Partial<ContextMenuOption>
  return typeof option.id === 'string' && typeof option.label === 'string' &&
    typeof option.icon === 'string' && validIcons.has(option.icon as ContextMenuIcon) &&
    (option.shortcut === undefined || (typeof option.shortcut === 'string' && option.shortcut.length > 0 && option.shortcut.length <= 32)) &&
    (option.destructive === undefined || typeof option.destructive === 'boolean') &&
    (option.disabled === undefined || typeof option.disabled === 'boolean')
}

function parseOptions(): ContextMenuOption[] {
  const serialized = new URLSearchParams(window.location.search).get('items')
  if (!serialized) throw new Error('Context menu options are missing')
  const parsed: unknown = JSON.parse(serialized)
  if (!Array.isArray(parsed) || !parsed.every(isOption)) throw new Error('Context menu options are invalid')
  return parsed
}

export function ContextMenuPopup() {
  const [options, setOptions] = useState<ContextMenuOption[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    const dismissOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      window.contextMenu.dismiss().catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : 'Could not close the menu')
      })
    }
    window.addEventListener('keydown', dismissOnEscape)
    try {
      const query = new URLSearchParams(window.location.search)
      const theme = query.get('theme')
      if (theme && themes.has(theme as Theme)) document.documentElement.dataset.theme = theme
      const uiScale = query.get('uiScale')
      if (uiScale === 'compact' || uiScale === 'default' || uiScale === 'large') document.documentElement.dataset.uiScale = uiScale
      const accent = query.get('accent')
      if (accent) document.documentElement.style.setProperty('--accent', accent)
      setOptions(parseOptions())
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load menu options')
      window.contextMenu.dismiss().catch((dismissError: unknown) => {
        setError(dismissError instanceof Error ? dismissError.message : 'Could not close the menu')
      })
    }
    return () => window.removeEventListener('keydown', dismissOnEscape)
  }, [])

  useEffect(() => {
    const activateShortcut = (event: KeyboardEvent): void => {
      if (event.altKey || event.metaKey || event.shiftKey) return
      const shortcut = event.ctrlKey && event.key.toLowerCase() === 'c' ? 'Ctrl+C'
        : !event.ctrlKey && event.key === 'Delete' ? 'Delete'
        : !event.ctrlKey && event.key === ' ' ? 'Space' : null
      if (!shortcut) return
      const option = options.find((entry) => entry.shortcut === shortcut && !entry.disabled)
      if (!option) return
      event.preventDefault()
      window.contextMenu.select(option.id).catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : 'Could not run menu action')
      })
    }
    window.addEventListener('keydown', activateShortcut)
    return () => window.removeEventListener('keydown', activateShortcut)
  }, [options])

  return <main className="context-menu-window">
    {error
      ? <div role="alert" className="context-menu context-menu-popup">{error}</div>
      : <div className="context-menu context-menu-popup" role="menu" aria-label="Item options">
        {options.map((option) => {
          const Icon = icons[option.icon]
          return <button key={option.id} role="menuitem" disabled={option.disabled}
            className={option.destructive ? 'destructive' : ''}
            onClick={() => window.contextMenu.select(option.id).catch((reason: unknown) => {
              setError(reason instanceof Error ? reason.message : 'Could not run menu action')
            })}>
            <Icon size="1rem" aria-hidden="true" /><span className="context-menu-label">{option.label}</span>
            {option.shortcut && <kbd className="context-menu-shortcut">{option.shortcut}</kbd>}
          </button>
        })}
      </div>}
  </main>
}
