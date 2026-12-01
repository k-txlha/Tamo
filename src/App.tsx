import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Braces, Check, Clipboard, File, Image, Link, Palette, Pin, Plus, Search, Settings as SettingsIcon, Trash2, Type, X } from 'lucide-react'
import type { DockStatus, ItemCard, ItemType } from '../shared/types'
import type { SettingsInfo } from '../shared/settings'
import { StackPanel } from './StackPanel'
import { Settings } from './Settings'
import { fileIcon, fileTypeLabel } from './file-icon'
import { colorValues } from './preview-utils'
import { cardPrimaryAction } from './card-actions'
import { selectionMergeMode } from './selection-actions'
import type { ContextMenuIcon, ContextMenuOption } from '../shared/ipc'
const Preview = lazy(() => import('./Preview').then((module) => ({ default: module.Preview })))

const categories = [
  { type: null, label: 'All items', icon: Clipboard },
  { type: 'text', label: 'Text', icon: Type },
  { type: 'url', label: 'Links', icon: Link },
  { type: 'image', label: 'Images', icon: Image },
  { type: 'color', label: 'Colors', icon: Palette },
  { type: 'file', label: 'Files', icon: File }
] as const

function useHorizontalWheel(ref: React.RefObject<HTMLElement | null>, enabled: boolean): void {
  useEffect(() => {
    const element = ref.current
    if (!element || !enabled) return
    const wheel = (event: WheelEvent): void => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || element.scrollWidth <= element.clientWidth) return
      event.preventDefault()
      element.scrollBy({ left: event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? element.clientWidth : 1) })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [ref, enabled])
}

function relativeTime(timestamp: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`
  return `${Math.floor(minutes / 1440)}d`
}

function CardContent({ item }: { item: ItemCard }) {
  if (item.type === 'image') {
    return <div className={`image-content ${item.assetCount > 1 ? 'image-stack' : ''}`}>
      {item.assetCount > 1 && item.thumbnailAssetIds.length > 1
        ? <div className="stack-thumbnails">{item.thumbnailAssetIds.map((id) =>
          <img key={id} draggable={false} loading="lazy" src={`whelf://thumbnail/${id}`} alt="" />)}</div>
        : item.thumbnailAssetId
        ? <img draggable={false} loading="lazy" src={`whelf://thumbnail/${item.thumbnailAssetId}`} alt={item.title || 'Copied image'} />
        : <Image size={32} aria-hidden="true" />}
      {item.assetCount > 1 && <span className="stack-count">{item.assetCount} images</span>}
      {item.width !== null && item.height !== null && <span className="image-size">{item.width} × {item.height}</span>}
    </div>
  }
  if (item.type === 'file') {
    const Icon = fileIcon(item.filename, item.assetCount)
    return <div className="file-content"><Icon size={72} aria-hidden="true" /></div>
  }
  if (item.type === 'color') {
    const color = item.preview?.trim() || ''
    return <div className="color-content" style={{ backgroundColor: CSS.supports('color', color) ? color : '#333' }}><span>{color}</span></div>
  }
  if (item.type === 'url') {
    let domain = ''
    let title = item.preview || ''
    const candidate = /^www\./i.test(title) ? `https://${title}` : title
    if (URL.canParse(candidate)) {
      const url = new URL(candidate)
      domain = url.hostname
      title = (url.pathname.split('/').filter(Boolean).pop() || '').replaceAll(/[-_]/g, ' ').replaceAll('%20', ' ')
    }
    return <div className="url-content">{domain && <span>{domain}</span>}{title && <strong>{title}</strong>}</div>
  }
  return <div className="text-content">{item.preview}</div>
}

function ItemCardView({ item, selected, checked, disabled, isNew, side, action, onPaste, onSelect, onPrepare, onDrag, onDragEnd, onPin, onMenu, onReorder }: {
  item: ItemCard; selected: boolean; checked: boolean; disabled: boolean; isNew: boolean
  side: boolean
  onPaste: (event: React.MouseEvent) => void; onSelect: () => void
  onPrepare: () => void; onDrag: (event: React.DragEvent) => void
  onDragEnd: () => void
  onPin: () => void
  onMenu: (event: React.MouseEvent) => void
  onReorder: (source: number, after: boolean) => void
  action?: 'copy' | 'paste'
}) {
  const label = item.type === 'url' ? 'Link' : item.type[0]!.toUpperCase() + item.type.slice(1)
  const primaryAction = cardPrimaryAction(item)
  const fileName = item.title || item.filename || 'File'
  const fileType = item.type === 'file' ? fileTypeLabel(item.filename, item.assetCount) : null
  const showFileType = item.assetCount <= 1 || fileType !== fileName
  return <div className={`card ${selected ? 'selected' : ''} ${checked ? 'checked' : ''} ${isNew ? 'new' : ''}`}
    role="option" aria-selected={selected} data-item-id={item.id} data-item-type={item.type}
    title={item.type === 'image' || item.type === 'file' ? 'Alt-drag onto another card to combine' : undefined}
    draggable={!disabled} onMouseEnter={onPrepare} onMouseDown={onPrepare} onDragStart={onDrag} onDragEnd={onDragEnd}
    onContextMenu={onMenu}
    onDragOver={(event) => {
      if (item.isPinned && event.dataTransfer.types.includes('application/x-whelf-pin')) {
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'move'
      }
    }}
    onDrop={(event) => {
      const source = Number(event.dataTransfer.getData('application/x-whelf-pin'))
      if (!item.isPinned || !Number.isSafeInteger(source) || source < 1) return
      event.preventDefault()
      event.stopPropagation()
      const bounds = event.currentTarget.getBoundingClientRect()
      onReorder(source, side
        ? event.clientY > bounds.top + bounds.height / 2
        : event.clientX > bounds.left + bounds.width / 2)
    }}>
    <button className="card-main" disabled={disabled} onClick={onPaste}
      aria-label={`${primaryAction === 'open-group' ? 'Open group' : action === 'copy' ? 'Copy' : 'Paste'} ${item.title || item.filename || label}`}>
      <CardContent item={item} />
      {item.type === 'file'
        ? <div className="file-footer">
          {(showFileType || item.comment) && <div className="file-meta">{showFileType && <span className="type-file">{fileType}</span>}{item.comment && <span className="file-comment" title={item.comment}>{item.comment}</span>}</div>}
          <div className="file-name-row"><strong title={fileName}>{fileName}</strong><time>{relativeTime(item.lastUsedAt)}</time></div>
        </div>
        : <div className="card-footer"><span className={`type-label type-${item.type}`}>{item.type === 'url' ? item.comment : item.comment || item.title || item.language || label}</span><time>{relativeTime(item.lastUsedAt)}</time></div>}
    </button>
    <button className="select-action" disabled={disabled} aria-label={`${checked ? 'Unselect' : 'Select'} ${label}`}
      aria-pressed={checked} title="Select for multi-item drag; Alt-drag to combine" onClick={onSelect}>{checked && <Check size={12} />}</button>
    <button className={`pin-action ${item.isPinned ? 'pinned' : ''}`} disabled={disabled} title={item.isPinned ? 'Unpin' : 'Pin'}
      aria-label={item.isPinned ? 'Unpin item' : 'Pin item'} onClick={onPin}><Pin size={14} /></button>
    {item.isPinned && <button className="pin-handle" title="Drag to reorder pinned items" aria-label="Drag to reorder pinned item"
      draggable onDragStart={(event) => {
        event.stopPropagation()
        event.dataTransfer.setData('application/x-whelf-pin', String(item.id))
        event.dataTransfer.effectAllowed = 'move'
      }}>⋮⋮</button>}
    {item.storage && <span className="storage-badge">{item.storage === 'managed' ? 'Saved copy' : item.storage === 'linked' ? 'Linked' : 'Mixed storage'}</span>}
  </div>
}

export function App() {
  const [status, setStatus] = useState<DockStatus>({ position: 'top', state: 'hidden', mode: 'keyboard' })
  const [visible, setVisible] = useState(false)
  const [type, setType] = useState<ItemType | null>(null)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [version, setVersion] = useState(0)
  const [items, setItems] = useState<ItemCard[]>([])
  const [total, setTotal] = useState(0)
  const [selected, setSelected] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const [railScrolled, setRailScrolled] = useState(false)
  const [newestId, setNewestId] = useState<number | null>(null)
  const [selection, setSelection] = useState<Set<number>>(() => new Set())
  const [anchorId, setAnchorId] = useState<number | null>(null)
  const [stackId, setStackId] = useState<number | null>(null)
  const [groupId, setGroupId] = useState<number | null>(null)
  const [previewId, setPreviewId] = useState<number | null>(null)
  const [previewEditing, setPreviewEditing] = useState(false)
  const [previewAssetId, setPreviewAssetId] = useState<number | undefined>()
  const [previewKey, setPreviewKey] = useState(0)
  const [editing, setEditing] = useState(false)
  const [settingsInfo, setSettingsInfo] = useState<SettingsInfo | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [comment, setComment] = useState<{ id: number; value: string; x: number; y: number } | null>(null)
  const [menu, setMenu] = useState<{ item: ItemCard; x: number; y: number; selectedIds: number[] } | null>(null)
  const [undo, setUndo] = useState<
    { kind: 'items'; ids: number[]; label: string } | { kind: 'stack'; token: string; label: string } | null
  >(null)
  const [dropActive, setDropActive] = useState(false)
  const [dragNotice, setDragNotice] = useState('')
  const [progress, setProgress] = useState<{ index: number; count: number; copied: number; total: number } | null>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const categoriesRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const commentRef = useRef<HTMLInputElement>(null)
  const commentPopoverRef = useRef<HTMLFormElement>(null)
  const generation = useRef(0)
  const pending = useRef(false)
  const itemsRef = useRef<ItemCard[]>([])
  const totalRef = useRef(0)
  const animateNext = useRef<number | null>(null)
  const newItemTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dragCache = useRef(new Map<string, { token: string; text: string | null; url: string | null }>())
  const preparing = useRef(new Map<string, { explicit: boolean }>())
  const dragVersion = useRef(0)
  const nativeDrag = useRef(false)
  const nativeDragTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nativeDragSequence = useRef(0)
  const mergeDrag = useRef<number[] | null>(null)
  const overlayWasOpen = useRef(false)
  const side = status.position !== 'top'
  const canUseItems = search === debouncedSearch && !loading
  const mergeMode = selectionMergeMode(type, selection.size,
    items.filter((item) => selection.has(item.id)).map((item) => item.type))

  const reportError = useCallback((reason: unknown) => {
    setError(reason instanceof Error ? reason.message : 'Something went wrong')
  }, [])
  const refresh = useCallback(() => setVersion((value) => value + 1), [])
  const closeStack = useCallback(() => setStackId(null), [])
  const closeGroup = useCallback(() => setGroupId(null), [])
  const openGroup = useCallback((item: ItemCard) => {
    if (cardPrimaryAction(item) !== 'open-group') return
    setMenu(null)
    if (item.type === 'image') {
      setGroupId(null)
      setStackId(item.id)
    } else if (item.type === 'file') {
      setStackId(null)
      setGroupId(item.id)
    }
  }, [])
  const ungroupItem = useCallback((item: ItemCard) => {
    if (item.type !== 'image' && item.type !== 'file') return
    setMenu(null)
    const work = async (): Promise<void> => {
      const group = item.type === 'image'
        ? await window.whelf.getStack(item.id)
        : await window.whelf.getFileGroup(item.id)
      if (!group || group.assets.length < 2) throw new Error('Group no longer exists')
      const assetIds = group.assets.map((asset) => asset.id)
      if (item.type === 'image') await window.whelf.splitStack(item.id, assetIds)
      else await window.whelf.splitFileGroup(item.id, assetIds)
    }
    void work().catch(reportError)
  }, [reportError])
  const closePreview = useCallback(() => {
    setPreviewId(null)
    window.whelf.setPreviewVisible(false).catch(reportError)
  }, [reportError])
  const openPreview = useCallback((id: number, assetId?: number) => {
    setMenu(null)
    void window.whelf.setPreviewVisible(true).then(() => { setPreviewEditing(false); setPreviewAssetId(assetId); setPreviewId(id) }).catch(reportError)
  }, [reportError])
  const openEditor = useCallback((id: number) => {
    setMenu(null)
    void window.whelf.setPreviewVisible(true).then(() => {
      setPreviewAssetId(undefined)
      setPreviewEditing(true)
      setPreviewId(id)
    }).catch(reportError)
  }, [reportError])
  const previewSaved = useCallback((id: number) => {
    setPreviewEditing(false)
    setPreviewId(id)
    setPreviewKey((value) => value + 1)
    refresh()
  }, [refresh])
  const focusInput = useCallback(() => {
    if (status.mode === 'mouse') window.whelf.focusDock().catch(reportError)
  }, [reportError, status.mode])

  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(null), 8000)
    return () => clearTimeout(timer)
  }, [undo])
  useLayoutEffect(() => {
    for (const [element, position] of [[commentPopoverRef.current, comment]] as const) {
      const parent = element?.parentElement
      if (!element || !parent || !position) continue
      element.style.left = `${Math.max(4, Math.min(position.x, parent.clientWidth - element.offsetWidth - 4))}px`
      element.style.top = `${Math.max(4, Math.min(position.y, parent.clientHeight - element.offsetHeight - 4))}px`
    }
  }, [menu, comment])
  useEffect(() => {
    if (menu || comment) {
      overlayWasOpen.current = true
    } else if (overlayWasOpen.current) {
      overlayWasOpen.current = false
      if (!document.querySelector('.dock-shell:hover')) window.whelf.setDockInteractive(false).catch(reportError)
    }
  }, [menu, comment, reportError])
  useEffect(() => {
    setSelection(new Set())
    setAnchorId(null)
  }, [type, debouncedSearch])
  useEffect(() => {
    if (!comment) return
    const focus = (): void => commentRef.current?.focus()
    if (status.mode === 'mouse') void window.whelf.focusDock().then(focus).catch(reportError)
    else focus()
  }, [comment?.id, reportError, status.mode])

  useEffect(() => {
    const unsubscribe = window.whelf.onDockStatus(setStatus)
    window.whelf.getDockStatus().then(setStatus).catch(reportError)
    return unsubscribe
  }, [reportError])
  useEffect(() => {
    const update = (): void => { window.whelf.getPreferences().then(setSettingsInfo).catch(reportError) }
    update()
    return window.whelf.onPreferencesChanged(update)
  }, [reportError])
  useEffect(() => {
    if (!settingsInfo) return
    const root = document.documentElement
    root.dataset.theme = settingsInfo.preferences.theme
    if (settingsInfo.preferences.accent) root.style.setProperty('--accent', settingsInfo.preferences.accent)
    else root.style.removeProperty('--accent')
  }, [settingsInfo])
  useEffect(() => {
    const unsubscribe = window.whelf.onItemsChanged((itemId) => {
      animateNext.current = itemId
      dragCache.current.clear()
      dragVersion.current += 1
      setVersion((value) => value + 1)
    })
    return () => {
      unsubscribe()
      if (newItemTimer.current) clearTimeout(newItemTimer.current)
      if (nativeDragTimer.current) clearTimeout(nativeDragTimer.current)
    }
  }, [])
  useEffect(() => window.whelf.onIngestProgress(setProgress), [])
  useEffect(() => window.whelf.onDragInvalidated((token) => {
    for (const [key, value] of dragCache.current) {
      if (value.token === token) dragCache.current.delete(key)
    }
  }), [])
  useEffect(() => {
    const preventNavigation = (event: DragEvent) => event.preventDefault()
    window.addEventListener('dragover', preventNavigation)
    window.addEventListener('drop', preventNavigation)
    return () => {
      window.removeEventListener('dragover', preventNavigation)
      window.removeEventListener('drop', preventNavigation)
    }
  }, [])
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 150)
    return () => clearTimeout(timer)
  }, [search])
  useEffect(() => {
    if (status.state === 'opening') {
      if (settingsInfo?.preferences.reopenAll) {
        setType(null)
        setSearch('')
      }
      setVisible(false)
      const frame = requestAnimationFrame(() => requestAnimationFrame(() => setVisible(true)))
      if (status.mode === 'keyboard') setTimeout(() => searchRef.current?.focus(), 0)
      return () => cancelAnimationFrame(frame)
    }
    if (status.state === 'closing' || status.state === 'hidden' || status.state === 'indicator') {
      setVisible(false)
      setMenu(null)
      setComment(null)
    }
  }, [status.state, status.mode, settingsInfo?.preferences.reopenAll])

  const fetchPage = useCallback((offset: number, currentGeneration: number) => {
    if (pending.current) return
    pending.current = true
    setLoading(true)
    window.whelf.listCards({ type, search: debouncedSearch, limit: 50, offset }).then((page) => {
      if (generation.current !== currentGeneration) return
      const next = offset === 0 ? page.items : [...itemsRef.current, ...page.items]
      itemsRef.current = next
      totalRef.current = page.total
      setItems(next)
      setTotal(page.total)
      if (offset === 0 && animateNext.current !== null) {
        const changedId = animateNext.current
        animateNext.current = null
        if (next.some((item) => item.id === changedId)) {
          setNewestId(changedId)
          if (newItemTimer.current) clearTimeout(newItemTimer.current)
          newItemTimer.current = setTimeout(() => setNewestId(null), 220)
        }
      }
    }).catch((reason: unknown) => {
      if (generation.current === currentGeneration) reportError(reason)
    }).finally(() => {
      if (generation.current === currentGeneration) {
        pending.current = false
        setLoading(false)
      }
    })
  }, [type, debouncedSearch, reportError])

  useEffect(() => {
    generation.current += 1
    pending.current = false
    itemsRef.current = []
    totalRef.current = 0
    setItems([])
    setTotal(0)
    setSelected(0)
    railRef.current?.scrollTo({ left: 0, top: 0 })
    setRailScrolled(false)
    fetchPage(0, generation.current)
    return () => { generation.current += 1 }
  }, [fetchPage, version])

  const virtualizer = useVirtualizer({
    count: items.length + (items.length < total ? 1 : 0),
    getScrollElement: () => railRef.current,
    horizontal: !side,
    estimateSize: () => side ? 180 : 240,
    overscan: 3
  })
  const virtualItems = virtualizer.getVirtualItems()
  useEffect(() => {
    virtualizer.measure()
    railRef.current?.scrollTo({ left: 0, top: 0 })
    setScrolled(false)
    setRailScrolled(false)
  }, [side, virtualizer])
  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1]
    if (last && last.index >= items.length - 1 && items.length < total && !loading && !error) {
      fetchPage(items.length, generation.current)
    }
  }, [virtualItems, items.length, total, loading, error, fetchPage])
  useHorizontalWheel(railRef, !side)
  useHorizontalWheel(categoriesRef, true)

  const paste = useCallback((item: ItemCard, plain = false) => {
    const action = plain ? window.whelf.pastePlainItem(item.id) : window.whelf.pasteItem(item.id)
    action.catch(reportError)
  }, [reportError])
  const copy = useCallback((item: ItemCard) => {
    window.whelf.copyItem(item.id).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    }).catch(reportError)
  }, [reportError])
  const dragIds = useCallback((item: ItemCard) => selection.has(item.id) ? [...selection].sort((a, b) => a - b) : [item.id], [selection])
  const prepareIds = useCallback((ids: number[], explicit = false) => {
    const key = ids.join(',')
    if (dragCache.current.has(key)) return
    const pending = preparing.current.get(key)
    if (pending) {
      if (explicit) pending.explicit = true
      return
    }
    const request = { explicit }
    preparing.current.set(key, request)
    const version = dragVersion.current
    const run = async (): Promise<void> => {
      let value = await window.whelf.prepareDrag(ids, explicit)
      if (value.needsAction && request.explicit) value = await window.whelf.prepareDrag(ids, true)
      if (!value.needsAction && dragVersion.current === version) {
        dragCache.current.set(key, value)
        if (request.explicit) setDragNotice('Ready to drag. Please try again.')
      } else if (request.explicit) {
        setDragNotice('')
        setError('Items changed while preparing the drag; please try again')
      }
    }
    void run().catch((reason: unknown) => {
      if (request.explicit) setDragNotice('')
      reportError(reason)
    }).finally(() => preparing.current.delete(key))
  }, [reportError])
  const prepare = useCallback((item: ItemCard) => prepareIds(dragIds(item)), [dragIds, prepareIds])
  useEffect(() => {
    if (selection.size < 2) return
    const timer = setTimeout(() => prepareIds([...selection].sort((a, b) => a - b)), 200)
    return () => clearTimeout(timer)
  }, [selection, prepareIds, version])
  const toggleSelection = useCallback((id: number) => {
    setSelection((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setAnchorId(id)
  }, [])
  const selectRange = useCallback((id: number) => {
    const anchor = anchorId ?? id
    const currentGeneration = generation.current
    window.whelf.listCardIds({ type, search: debouncedSearch }).then((ids) => {
      if (currentGeneration !== generation.current) return
      const start = ids.indexOf(anchor)
      const end = ids.indexOf(id)
      if (start < 0 || end < 0) throw new Error('Selection changed; try again')
      setSelection((current) => new Set([...current, ...ids.slice(Math.min(start, end), Math.max(start, end) + 1)]))
      setAnchorId(anchor)
    }).catch(reportError)
  }, [anchorId, debouncedSearch, reportError, type])
  const removeItems = useCallback((ids: number[]) => {
    if (!ids.length) return
    window.whelf.deleteItems(ids).then((removed) => {
      if (!removed.length) return
      setSelection((previous) => new Set([...previous].filter((id) => !removed.includes(id))))
      setUndo({ kind: 'items', ids: removed, label: `Deleted ${removed.length} item${removed.length === 1 ? '' : 's'}.` })
      refresh()
    }).catch(reportError)
  }, [refresh, reportError])
  const clearItems = useCallback(() => {
    window.whelf.clearItems(type).then((removed) => {
      if (!removed.length) {
        setError('There are no unpinned items to clear')
        return
      }
      setSelection(new Set())
      setUndo({ kind: 'items', ids: removed, label: `Cleared ${removed.length} item${removed.length === 1 ? '' : 's'}.` })
      refresh()
    }).catch(reportError)
  }, [refresh, reportError, type])
  const undoAction = useCallback(() => {
    if (!undo) return
    const work = undo.kind === 'items'
      ? window.whelf.restoreItems(undo.ids).then((result) => {
        if (result.conflicts.length) setError(`${result.conflicts.length} item(s) were not restored because newer copies exist`)
        else if (result.unavailable.length) setError(`${result.unavailable.length} item(s) are no longer available to restore`)
      })
      : window.whelf.undoStackRemoval(undo.token)
    work.then(() => { setUndo(null); refresh() }).catch(reportError)
  }, [undo, refresh, reportError])
  const showComment = useCallback((item: ItemCard) => {
    setMenu(null)
    const card = document.querySelector<HTMLElement>(`[data-item-id="${item.id}"]`)?.getBoundingClientRect()
    setComment({ id: item.id, value: item.comment ?? '', x: card?.left ?? 14, y: card?.bottom ?? 14 })
  }, [])
  useEffect(() => {
    if (!menu) return
    const options: ContextMenuOption[] = []
    const add = (id: string, label: string, icon: ContextMenuIcon, destructive = false): void => {
      options.push({ id, label, icon, ...(destructive ? { destructive: true } : {}) })
    }
    if (menu.selectedIds.length > 1 && menu.selectedIds.includes(menu.item.id)) {
      add('copy-selected', `Copy selected (${menu.selectedIds.length})`, 'clipboard')
      add('delete-selected', 'Delete selected', 'trash', true)
      add('unselect-all', 'Unselect all', 'x')
    }
    if (cardPrimaryAction(menu.item) !== 'open-group') add('copy', 'Copy', 'clipboard')
    if (menu.item.type === 'text') add('edit', 'Edit', 'pencil')
    if (menu.item.type === 'color') add('copy-rgb', 'Copy RGB', 'clipboard')
    if (menu.item.type === 'text' || menu.item.type === 'url' ||
      ((menu.item.type === 'file' || menu.item.type === 'image') && menu.item.assetCount === 1)) {
      add('open', 'Open', 'external-link')
    }
    add('comment', menu.item.comment ? 'Edit comment' : 'Add comment', 'message')
    if ((menu.item.type === 'file' || menu.item.type === 'image') && menu.item.assetCount === 1 && menu.item.hasOrigin) {
      add('show-folder', 'Show in folder', 'folder-open')
      add('copy-path', 'Copy path', 'clipboard')
    }
    if (menu.item.type !== 'file' && menu.item.type !== 'color') add('preview', 'Preview', 'expand')
    if (cardPrimaryAction(menu.item) === 'open-group') {
      add('open-group', 'Open group', menu.item.type === 'image' ? 'image' : 'file')
      add('ungroup', 'Ungroup', 'file-output')
    }
    add('delete', 'Delete', 'trash', true)

    let active = true
    void window.whelf.showContextMenu({
      options,
      screenX: menu.x,
      screenY: menu.y,
      theme: settingsInfo?.preferences.theme ?? 'pitch-black',
      accent: settingsInfo?.preferences.accent ?? null
    }).then((action) => {
      if (!active || !action) return
      const item = menu.item
      setMenu(null)
      switch (action) {
        case 'copy-selected':
          void window.whelf.copyItems(menu.selectedIds).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1200)
          }).catch(reportError)
          break
        case 'delete-selected': removeItems(menu.selectedIds); break
        case 'unselect-all': setSelection(new Set()); break
        case 'copy': copy(item); break
        case 'edit': openEditor(item.id); break
        case 'copy-rgb':
          void window.whelf.getItem(item.id).then((value) => {
            if (!value || value.type !== 'color' || !value.content) throw new Error('Color no longer exists')
            const color = colorValues(value.content.trim())
            if (!color) throw new Error('Color cannot be converted')
            return window.whelf.copyPreviewText(color.rgb)
          }).catch(reportError)
          break
        case 'open':
          if (item.type === 'text') {
            if (typeof window.whelf.openText !== 'function') {
              reportError(new Error('Text Open requires a full restart. Quit Whelf from the system tray, then start it again.'))
            } else void window.whelf.openText(item.id).catch(reportError)
          } else if (item.type === 'url') void window.whelf.openPreviewUrl(item.id).catch(reportError)
          else if (item.type === 'file' || item.type === 'image') {
            void window.whelf.getItem(item.id).then((value) => {
              if (!value || value.assets?.length !== 1) throw new Error('This item does not contain a single file')
              return window.whelf.openPreviewFile(value.assets[0]!.id)
            }).catch(reportError)
          }
          break
        case 'comment': showComment(item); break
        case 'show-folder': void window.whelf.showItemFile(item.id).catch(reportError); break
        case 'copy-path': void window.whelf.copyItemPath(item.id).catch(reportError); break
        case 'preview': openPreview(item.id); break
        case 'open-group': openGroup(item); break
        case 'ungroup': ungroupItem(item); break
        case 'delete': removeItems([item.id]); break
      }
    }).catch((reason: unknown) => {
      if (active) reportError(reason)
    })
    return () => {
      active = false
      window.whelf.closeContextMenu().catch(reportError)
    }
  }, [menu, settingsInfo, removeItems, copy, openEditor, reportError, showComment, openPreview, openGroup, ungroupItem])
  const saveComment = useCallback(() => {
    if (!comment) return
    window.whelf.updateItem(comment.id, { comment: comment.value || null }).then((result) => {
      if (!result) throw new Error('Item no longer exists')
      setComment(null)
      refresh()
    }).catch(reportError)
  }, [comment, refresh, reportError])
  const pin = useCallback((item: ItemCard) => {
    window.whelf.pinItems([item.id], !item.isPinned).catch(reportError)
  }, [reportError])
  const copySelection = useCallback((ids: number[] = [...selection]) => {
    window.whelf.copyItems(ids).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    }).catch(reportError)
  }, [selection, reportError])
  const mergeSelection = useCallback(() => {
    if (!mergeMode) return
    const ids = [...selection]
    const action = mergeMode === 'image-group'
      ? window.whelf.mergeStack(ids)
      : window.whelf.mergeFileItems(ids[0]!, ids.slice(1))
    action.then(() => {
      setSelection(new Set())
      setAnchorId(null)
    }).catch(reportError)
  }, [mergeMode, selection, reportError])
  const startNativeDrag = useCallback((token: string) => {
    if (nativeDragTimer.current) clearTimeout(nativeDragTimer.current)
    const sequence = ++nativeDragSequence.current
    nativeDrag.current = true
    setDropActive(false)
    window.whelf.startDrag(token).catch((reason: unknown) => {
      if (sequence === nativeDragSequence.current) nativeDrag.current = false
      reportError(reason)
    }).finally(() => {
      if (sequence === nativeDragSequence.current) {
        nativeDragTimer.current = setTimeout(() => { nativeDrag.current = false }, 1000)
      }
    })
  }, [reportError])
  const startDragIds = useCallback((event: React.DragEvent, ids: number[]) => {
    const key = ids.join(',')
    const drag = dragCache.current.get(key)
    if (!drag) {
      event.preventDefault()
      setDragNotice('Preparing drag. Please wait.')
      prepareIds(ids, true)
      return
    }
    setDragNotice('')
    if (drag.text !== null) {
      event.dataTransfer.setData('application/x-whelf-item', 'true')
      event.dataTransfer.setData('text/plain', drag.text)
      if (drag.url) event.dataTransfer.setData('text/uri-list', drag.url)
      event.dataTransfer.effectAllowed = 'copy'
      window.whelf.markTextDragged(ids[0]!).catch(reportError)
    } else {
      event.preventDefault()
      dragCache.current.delete(key)
      startNativeDrag(drag.token)
    }
  }, [prepareIds, reportError, startNativeDrag])
  const startDrag = useCallback((event: React.DragEvent, item: ItemCard) => {
    if (event.altKey && (item.type === 'image' || item.type === 'file')) {
      mergeDrag.current = dragIds(item)
      event.dataTransfer.setData('application/x-whelf-merge', '1')
      event.dataTransfer.effectAllowed = 'move'
      const preview = document.createElement('div')
      preview.className = 'merge-drag-image'
      const source = event.currentTarget.querySelector<HTMLImageElement>('.image-content img')
      const icon = event.currentTarget.querySelector('.image-content svg, .file-content svg')
      if (source?.complete && source.naturalWidth) {
        const canvas = document.createElement('canvas')
        canvas.width = 48
        canvas.height = 48
        const context = canvas.getContext('2d')
        if (context) {
          context.drawImage(source, 0, 0, 48, 48)
          preview.appendChild(canvas)
        }
      }
      if (!preview.hasChildNodes()) {
        if (icon) preview.appendChild(icon.cloneNode(true))
        else preview.textContent = item.type === 'image' ? 'Image' : 'File'
      }
      document.body.appendChild(preview)
      event.dataTransfer.setDragImage(preview, 24, 24)
      requestAnimationFrame(() => preview.remove())
      return
    }
    startDragIds(event, dragIds(item))
  }, [dragIds, startDragIds])
  const handleDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault()
    setDropActive(false)
    if (event.dataTransfer.types.includes('application/x-whelf-pin') ||
      event.dataTransfer.types.includes('application/x-whelf-item')) return
    const targetElement = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-item-id]') : null
    const target = targetElement && (targetElement.dataset.itemType === 'image' || targetElement.dataset.itemType === 'file')
      ? Number(targetElement.dataset.itemId) : null
    if (event.dataTransfer.types.includes('application/x-whelf-merge')) {
      const ids = mergeDrag.current
      mergeDrag.current = null
      if (!ids) { setError('Invalid internal drag'); return }
      if (target === null) return
      window.whelf.mergeFileItems(target, ids).then(() => setSelection(new Set())).catch(reportError)
      return
    }
    const files = Array.from(event.dataTransfer.files)
    let task: Promise<void>
    if (files.length) {
      const internal = nativeDrag.current
      if (internal) nativeDrag.current = false
      task = window.whelf.dropFiles(files, target, event.altKey).then(() => {
        if (internal && target !== null) setSelection(new Set())
      })
    } else {
      const uri = event.dataTransfer.getData('text/uri-list').split(/\r?\n/).find((value) => value && !value.startsWith('#'))
      const text = uri || event.dataTransfer.getData('text/plain')
      if (!text) {
        setError('This drop does not contain a supported file or text')
        return
      }
      task = window.whelf.dropText(text)
    }
    task.catch(reportError).finally(() => setProgress(null))
  }, [reportError])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (previewId !== null) return
      if (settingsOpen) {
        if (event.key === 'Escape') { event.preventDefault(); setSettingsOpen(false) }
        return
      }
      const input = event.target instanceof HTMLInputElement
      if (event.key === 'Escape') {
        event.preventDefault()
        if (comment) setComment(null)
        else if (menu) setMenu(null)
        else if (stackId !== null) setStackId(null)
        else if (groupId !== null) setGroupId(null)
        else if (selection.size) setSelection(new Set())
        else if (input && search) setSearch('')
        else window.whelf.hideDock().catch(reportError)
        return
      }
      if (comment || stackId !== null || groupId !== null) return
      if (event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) return
      if (!input && event.ctrlKey && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        const currentGeneration = generation.current
        window.whelf.listCardIds({ type, search: debouncedSearch }).then((ids) => {
          if (currentGeneration !== generation.current) return
          setSelection(new Set(ids))
          setAnchorId(ids[0] ?? null)
        }).catch(reportError)
        return
      }
      if (!input && event.key === 'Delete') {
        const ids = selection.size ? [...selection] : itemsRef.current[selected] ? [itemsRef.current[selected]!.id] : []
        if (ids.length) { event.preventDefault(); removeItems(ids) }
        return
      }
      if (!input && !event.ctrlKey && !event.altKey && !event.metaKey && itemsRef.current[selected]) {
        const item = itemsRef.current[selected]!
        if (event.key === ' ' && item.type !== 'file' && item.type !== 'color') {
          event.preventDefault()
          openPreview(item.id)
          return
        }
        if (event.key.toLowerCase() === 'c') {
          event.preventDefault()
          showComment(item)
          return
        }
        if (event.key.toLowerCase() === 'p') {
          event.preventDefault()
          pin(item)
          return
        }
      }
      if (event.ctrlKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        if (selection.size) {
          setSelection(new Set())
          setTimeout(() => searchRef.current?.focus(), 0)
        } else searchRef.current?.focus()
        return
      }
      if (event.ctrlKey && /^[1-6]$/.test(event.key)) {
        event.preventDefault()
        setType(categories[Number(event.key) - 1]!.type)
        return
      }
      if (event.altKey && /^[1-9]$/.test(event.key)) {
        const item = itemsRef.current[Number(event.key) - 1]
        if (item && canUseItems) { event.preventDefault(); paste(item) }
        return
      }
      if (event.key === 'Enter' && canUseItems && itemsRef.current[selected]) {
        event.preventDefault()
        const item = itemsRef.current[selected]!
        if (cardPrimaryAction(item) === 'open-group') openGroup(item)
        else paste(item, event.shiftKey)
        return
      }
      if (input && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      const forward = side ? 'ArrowDown' : 'ArrowRight'
      const backward = side ? 'ArrowUp' : 'ArrowLeft'
      if (event.key === forward || event.key === backward || (input && event.key === 'ArrowDown')) {
        event.preventDefault()
        if (input) searchRef.current?.blur()
        const next = input ? 0 : Math.max(0, Math.min(itemsRef.current.length - 1, selected + (event.key === backward ? -1 : 1)))
        setSelected(next)
        virtualizer.scrollToIndex(next, { align: 'auto' })
      } else if (event.ctrlKey && event.key.toLowerCase() === 'c' && !input && canUseItems && itemsRef.current[selected]) {
        event.preventDefault()
        if (selection.size) copySelection()
        else copy(itemsRef.current[selected]!)
      } else if (!input && !event.ctrlKey && !event.altKey && !event.metaKey && event.key.length === 1) {
        searchRef.current?.focus()
        setSearch(event.key)
        event.preventDefault()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canUseItems, comment, copy, copySelection, debouncedSearch, menu, paste, pin, removeItems, reportError,
    search, selected, selection, showComment, side, stackId, groupId, previewId, openPreview, openGroup, type, virtualizer, settingsOpen])

  return <main className={`surface position-${status.position}`}>
    {status.state === 'indicator' && <div className="copy-indicator" aria-hidden="true"><Check size={14} /></div>}
    <div className={`dock-shell ${visible ? 'visible' : ''}`} data-position={status.position}
      onMouseEnter={() => window.whelf.setDockInteractive(true).catch(reportError)}
      onMouseLeave={() => window.whelf.setDockInteractive(false).catch(reportError)}>
      <svg className="flare flare-start" viewBox="0 0 24 24" aria-hidden="true"><path d="M0 0H24V24C24 10.75 13.25 0 0 0Z" /></svg>
      <svg className="flare flare-end" viewBox="0 0 24 24" aria-hidden="true"><path d="M0 0H24C10.75 0 0 10.75 0 24Z" /></svg>
      <section className="dock" data-position={status.position} data-visible={visible} inert={editing || undefined}
        onDragEnter={(event) => {
          if (event.dataTransfer.types.includes('application/x-whelf-pin')) return
          event.preventDefault()
          if (!event.dataTransfer.types.includes('application/x-whelf-item') &&
            !event.dataTransfer.types.includes('application/x-whelf-merge') && !nativeDrag.current) setDropActive(true)
          window.whelf.setDockInteractive(true).catch(reportError)
        }}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = event.dataTransfer.types.includes('application/x-whelf-merge') ? 'move' : 'copy' }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
            setDropActive(false)
            if (status.mode === 'mouse') window.whelf.setDockInteractive(false).catch(reportError)
          }
        }}
        onDrop={handleDrop}
        onTransitionEnd={(event) => {
          if (event.target === event.currentTarget && event.propertyName === 'clip-path' &&
            (status.state === 'opening' || status.state === 'closing')) {
            window.whelf.dockAnimationFinished(status.state).catch(reportError)
          }
        }}>
        <div className="dock-content">
          <header className="header">
            {settingsInfo && (settingsInfo.preferences.pausedUntil === -1 ||
              (settingsInfo.preferences.pausedUntil !== null && settingsInfo.preferences.pausedUntil > Date.now())) &&
              <span className="pause-indicator" role="status">Paused</span>}
            <div className="categories" ref={categoriesRef} role="tablist" aria-label="Item categories">
              {categories.map(({ type: category, label, icon: Icon }) =>
                <button key={label} role="tab" aria-selected={type === category} title={label} aria-label={label}
                  className={type === category ? 'active' : ''} onClick={() => {
                    if (type !== category) {
                      setSelection(new Set())
                      setAnchorId(null)
                      setType(category)
                    }
                  }}>
                  <Icon size={16} />{category === null && <span>All</span>}</button>)}
            </div>
            <div className="search-wrap"><Search size={16} aria-hidden="true" /><input ref={searchRef} value={search}
              maxLength={500} placeholder="Search history..." aria-label="Search history"
              onChange={(event) => setSearch(event.target.value)}
              onMouseDown={() => {
                if (status.mode === 'mouse') window.whelf.focusDock().then(() => searchRef.current?.focus()).catch(reportError)
              }} />
              {search && <button aria-label="Clear search" onClick={() => setSearch('')}><X size={14} /></button>}
              {!search && <kbd className="search-shortcut">Ctrl F</kbd>}
            </div>
            <span className="count" title="Items in this view">{total}</span>
            {selection.size === 0
              ? <button className="clear-action"
                title={type ? `Clear ${categories.find((category) => category.type === type)?.label}` : 'Clear all'}
                onClick={clearItems}><Trash2 size={14} aria-hidden="true" />
                {type ? `Clear ${categories.find((category) => category.type === type)?.label}` : 'Clear'}</button>
              : <div className="selection-toolbar" role="group" aria-label="Selected item actions">
                <span aria-live="polite">{selection.size} selected</span>
                {mergeMode && <button title={mergeMode === 'image-group' ? 'Create image group' : 'Create file group'}
                  aria-label={mergeMode === 'image-group' ? 'Merge selected into image group' : 'Merge selected into file group'}
                  onClick={mergeSelection}>
                  {mergeMode === 'image-group' ? <Image size={14} aria-hidden="true" /> : <File size={14} aria-hidden="true" />}
                  Merge
                </button>}
                <button className="destructive" title="Delete selected items" aria-label="Delete selected items"
                  onClick={() => removeItems([...selection])}><Trash2 size={14} aria-hidden="true" />Delete</button>
                <button title="Clear selection" aria-label="Clear selection"
                  onClick={() => { setSelection(new Set()); setAnchorId(null) }}><X size={14} aria-hidden="true" /></button>
              </div>}
            <button className="upload" title="Upload files" aria-label="Upload files" onClick={() => {
              window.whelf.uploadFiles().catch(reportError).finally(() => setProgress(null))
            }}><Plus size={18} /></button>
            <button className="upload" title="Settings" aria-label="Settings" disabled={!settingsInfo} onClick={() => {
              const open = (): void => setSettingsOpen(true)
              if (status.mode === 'mouse') window.whelf.focusDock().then(open).catch(reportError)
              else open()
            }}><SettingsIcon size={17} /></button>
          </header>
          {error && <div role="alert" className="error">{error}<button onClick={() => { setError(''); setVersion((value) => value + 1) }} title="Retry" aria-label="Dismiss and retry"><X size={14} /></button></div>}
          {copied && <div className="notice"><Check size={14} /> Copied</div>}
          {dragNotice && <div className="notice" role="status">{dragNotice}</div>}
          {undo && <div className="undo-notice" role="status">{undo.label} <button onClick={undoAction}>Undo</button></div>}
          {dropActive && <div className="drop-overlay" aria-hidden="true">Drop to save</div>}
          {progress && <div className="progress" role="status">Saving {progress.index + 1} of {progress.count}: {progress.total ? Math.round(progress.copied * 100 / progress.total) : 100}%</div>}
          <div className={`rail ${railScrolled ? 'has-scrolled' : ''}`} ref={railRef} role="listbox" aria-label="Clipboard history"
            onScroll={(event) => {
              const offset = side ? event.currentTarget.scrollTop : event.currentTarget.scrollLeft
              setRailScrolled(offset > 0)
              setScrolled(offset > 400)
            }}>
            {!loading && total === 0 && <div className="empty"><Braces size={26} /><strong>{search ? 'No matching items' : 'Your shelf is empty'}</strong><span>{search ? 'Try a different search.' : 'Copy something to see it here.'}</span></div>}
            <div className="rail-inner" style={side ? { height: virtualizer.getTotalSize() } : { width: virtualizer.getTotalSize() }}>
              {virtualItems.map((virtual) => {
                const item = items[virtual.index]
                return <div className="virtual-card" key={virtual.key}
                  style={side ? { height: virtual.size, transform: `translateY(${virtual.start}px)` } : { width: virtual.size, transform: `translateX(${virtual.start}px)` }}>
                  {item ? <ItemCardView item={item} selected={selected === virtual.index} checked={selection.has(item.id)}
                    disabled={!canUseItems} isNew={item.id === newestId} side={side}
                    action={settingsInfo?.preferences.clickAction} onPrepare={() => prepare(item)}
                    onDrag={(event) => startDrag(event, item)} onDragEnd={() => { mergeDrag.current = null }} onSelect={() => toggleSelection(item.id)}
                    onPin={() => pin(item)}
                    onReorder={(source, after) => window.whelf.reorderPin(source, item.id, after).catch(reportError)}
                    onMenu={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      setSelected(virtual.index)
                      setMenu({ item, x: event.screenX, y: event.screenY, selectedIds: [...selection] })
                    }}
                    onPaste={(event) => {
                      setSelected(virtual.index)
                      if (event.shiftKey) selectRange(item.id)
                      else if (event.ctrlKey || selection.size) toggleSelection(item.id)
                      else {
                        setAnchorId(item.id)
                        if (cardPrimaryAction(item) === 'open-group') openGroup(item)
                        else if (settingsInfo?.preferences.clickAction === 'copy') copy(item)
                        else paste(item)
                      }
                    }} /> : <div className="loading">Loading…</div>}
                  {item?.isPinned && items[virtual.index + 1] && !items[virtual.index + 1]!.isPinned && <span className="pin-divider" aria-hidden="true" />}
                </div>
              })}
            </div>
          </div>
          {scrolled && <button className="back-start" onClick={() => railRef.current?.scrollTo({ left: 0, top: 0, behavior: 'smooth' })}>Back to start</button>}
          {stackId !== null && <StackPanel itemId={stackId} side={side} version={version} onClose={closeStack}
            onError={reportError} onChanged={refresh} onFocusInput={focusInput} onNativeDrag={startNativeDrag}
            theme={settingsInfo?.preferences.theme} accent={settingsInfo?.preferences.accent}
            onPreview={(assetId) => openPreview(stackId, assetId)}
            onRemoved={(token, count) => setUndo({ kind: 'stack', token, label: `Removed ${count} image${count === 1 ? '' : 's'}.` })} />}
          {groupId !== null && <StackPanel itemId={groupId} kind="file" side={side} version={version} onClose={closeGroup}
            onError={reportError} onChanged={refresh} onFocusInput={focusInput} onNativeDrag={startNativeDrag}
            theme={settingsInfo?.preferences.theme} accent={settingsInfo?.preferences.accent}
            onPreview={(assetId) => openPreview(groupId, assetId)}
            onRemoved={(token, count) => setUndo({ kind: 'stack', token, label: `Removed ${count} file${count === 1 ? '' : 's'}.` })} />}
          {settingsOpen && settingsInfo && <Settings info={settingsInfo} position={status.position} onInfo={setSettingsInfo}
            onClose={() => setSettingsOpen(false)} onError={reportError} />}
        </div>
      </section>
    </div>
    {comment && <form ref={commentPopoverRef} className="comment-popover" style={{ left: comment.x, top: comment.y }}
      onMouseEnter={() => window.whelf.setDockInteractive(true).catch(reportError)}
      onMouseLeave={() => window.whelf.setDockInteractive(false).catch(reportError)}
      onSubmit={(event) => { event.preventDefault(); saveComment() }}>
      <label>Note <input ref={commentRef} maxLength={200} value={comment.value}
        onMouseDown={focusInput} onChange={(event) => setComment({ ...comment, value: event.target.value })} /></label>
      <div className="comment-help"><span>Search finds it by these words.</span><span>{comment.value.length}/200</span></div>
      <div className="comment-actions">
        <button type="button" onClick={() => setComment(null)}>Cancel</button>
        <button type="submit">Save</button>
      </div>
    </form>}
    {previewId !== null && <Suspense fallback={<div className="preview" role="status">Loading preview…</div>}>
      <Preview key={`${previewId}:${previewKey}:${previewAssetId ?? ''}:${previewEditing}`} itemId={previewId} initialAssetId={previewAssetId} initialEditing={previewEditing}
        preferences={settingsInfo?.preferences ?? null}
        onClose={closePreview} onError={reportError} onEditingChange={setEditing} onSaved={previewSaved} />
    </Suspense>}
  </main>
}
