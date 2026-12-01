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
const themes = new Set<Theme>(['pitch-black', 'dark', 'light'])

function isOption(value: unknown): value is ContextMenuOption {
  if (!value || typeof value !== 'object') return false
  const option = value as Partial<ContextMenuOption>
  return typeof option.id === 'string' && typeof option.label === 'string' &&
    typeof option.icon === 'string' && validIcons.has(option.icon as ContextMenuIcon) &&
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

  return <main className="context-menu-window">
    {error
      ? <div role="alert" className="context-menu context-menu-popup">{error}</div>
      : <div className="context-menu context-menu-popup" role="menu" aria-label="Item options">
        {options.map((option, index) => {
          const Icon = icons[option.icon]
          return <button key={option.id} role="menuitem" autoFocus={index === 0} disabled={option.disabled}
            className={option.destructive ? 'destructive' : ''}
            onClick={() => window.contextMenu.select(option.id).catch((reason: unknown) => {
              setError(reason instanceof Error ? reason.message : 'Could not run menu action')
            })}>
            <Icon size={15} aria-hidden="true" />{option.label}
          </button>
        })}
      </div>}
  </main>
}
