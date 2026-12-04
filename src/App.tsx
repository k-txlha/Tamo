import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Braces, Check, Clipboard, Ellipsis, Expand, File, Image, Link, Palette, Pin, Plus, Search, Settings as SettingsIcon, Trash2, Type, X } from 'lucide-react'
import type { DockStatus, DragPreviewBounds, ItemCard, ItemType } from '../shared/types'
import type { SettingsInfo, Theme } from '../shared/settings'
import { StackPanel } from './StackPanel'
import { Settings } from './Settings'
import { fileIcon, fileTypeLabel } from './file-icon'
import { colorValues } from './preview-utils'
import { cardPrimaryAction } from './card-actions'
import { selectionMergeMode } from './selection-actions'
import { useHorizontalWheel } from './use-horizontal-wheel'
import type { ContextMenuIcon, ContextMenuOption } from '../shared/ipc'
const Preview = lazy(() => import('./Preview').then((module) => ({ default: module.Preview })))

const categories = [
  { type: null, label: 'All Items', icon: Clipboard },
  { type: 'text', label: 'Text', icon: Type },
  { type: 'url', label: 'Links', icon: Link },
  { type: 'image', label: 'Images', icon: Image },
  { type: 'color', label: 'Colors', icon: Palette },
  { type: 'file', label: 'Files', icon: File }
] as const

function relativeTime(timestamp: number): string {
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`
  return `${Math.floor(minutes / 1440)}d`
}

function CardContent({ item }: { item: ItemCard }) {
  const color = useMemo(() => item.type === 'color' && item.preview ? colorValues(item.preview.trim()) : null,
    [item.type, item.preview])
  if (item.type === 'image') {
    return <div className={`image-content ${item.assetCount > 1 ? 'image-stack' : ''}`}>
      {item.assetCount > 1 && item.thumbnailAssetIds.length > 1
        ? <div className="stack-thumbnails">{item.thumbnailAssetIds.map((id) =>
          <img key={id} draggable={false} loading="lazy" src={`whelf://thumbnail/${id}`} alt="" />)}</div>
        : item.thumbnailAssetId
        ? <img draggable={false} loading="lazy" src={`whelf://thumbnail/${item.thumbnailAssetId}`} alt={item.title || 'Copied image'} />
        : <Image size="2rem" aria-hidden="true" />}
      {item.assetCount > 1 && <span className="stack-count">{item.assetCount} images</span>}
      {item.width !== null && item.height !== null && <span className="image-size">{item.width} × {item.height}</span>}
    </div>
  }
  if (item.type === 'file') {
    const Icon = fileIcon(item.filename, item.assetCount)
    return <div className="file-content"><Icon size="4.5rem" aria-hidden="true" /></div>
  }
  if (item.type === 'color') {
    const value = item.preview?.trim() || ''
    return <div className="color-content" style={{ backgroundColor: CSS.supports('color', value) ? value : 'var(--swatch-fallback)' }}><span>{color?.hex || value}</span></div>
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
    return <div className="url-content"><strong>{item.title || title || domain}</strong>{domain && <span>{domain}</span>}</div>
  }
  if (item.language) {
    const parts = (item.preview || '').split(/(\b(?:const|let|var|function|return|class|import|from|export|if|else|for|while|def|async|await|true|false|null|None)\b|\/\/[^\n]*|#[^\n]*)/g)
    return <div className="text-content code-content">{parts.map((part, index) =>
      index % 2 ? <span className="code-highlight" key={index}>{part}</span> : part)}</div>
  }
  return <div className="text-content">{item.preview}</div>
}

function ItemCardView({ item, selected, checked, selectionCount, missing, disabled, isNew, deleting, side, action, onPaste, onSelect, onPrepare, onDrag, onDragEnd, onPin, onPreview, onFocus, onMenu, onReorder }: {
  item: ItemCard; selected: boolean; checked: boolean; disabled: boolean; isNew: boolean; deleting: boolean
  side: boolean; selectionCount: number; missing: boolean
  onPaste: (event: React.MouseEvent) => void; onSelect: () => void
  onPrepare: () => void; onDrag: (event: React.DragEvent) => void
  onDragEnd: () => void
  onPin: () => void; onPreview: () => void; onFocus: () => void
  onMenu: (x: number, y: number) => void
  onReorder: (source: number, after: boolean) => void
  action?: 'copy' | 'paste'
}) {
  const label = item.type === 'text' && item.language ? 'Code'
    : item.type === 'url'
    ? 'Link'
    : item.type === 'color'
      ? 'Color Code'
      : item.type[0]!.toUpperCase() + item.type.slice(1)
  const footerDetail = item.comment || (item.type === 'color'
    ? ''
    : item.language || item.title || (item.type === 'image' ? item.filename || 'Clipboard' : ''))
  const primaryAction = cardPrimaryAction(item)
  const fileName = item.title || item.filename || 'File'
  const fileType = item.type === 'file' ? fileTypeLabel(item.filename, item.assetCount) : null
  const showFileType = item.assetCount <= 1 || fileType !== fileName
  return <div className={`card ${selected ? 'selected' : ''} ${checked ? 'checked' : ''} ${isNew ? 'new' : ''} ${deleting ? 'deleting' : ''}`}
    id={`item-${item.id}`} role="option" aria-selected={selected} data-item-id={item.id} data-item-type={item.type}
    title={item.type === 'image' || item.type === 'file' ? 'Alt-drag onto another card to combine' : undefined}
    draggable={!disabled} onMouseEnter={onPrepare} onMouseDown={onPrepare} onFocusCapture={onFocus} onDragStart={onDrag} onDragEnd={onDragEnd}
    onContextMenu={(event) => {
      event.preventDefault()
      event.stopPropagation()
      onMenu(event.screenX, event.screenY)
    }}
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
          {showFileType && <div className="file-meta"><span className="type-file">{fileType}</span></div>}
          <div className="file-name-row">
            <strong title={item.comment || fileName}>{item.comment || fileName}</strong>
            <time>{relativeTime(item.lastUsedAt)}</time>
          </div>
        </div>
        : <div className="file-footer category-footer">
          <div className="file-meta"><span className={`type-label type-${item.type}`}>{label}</span></div>
          <div className="file-name-row">
            <strong title={footerDetail || undefined}>{footerDetail}</strong>
            <time>{relativeTime(item.lastUsedAt)}</time>
          </div>
        </div>}
    </button>
    <button className="select-action" disabled={disabled} aria-label={`${checked ? 'Unselect' : 'Select'} ${label}`}
      aria-pressed={checked} title="Select for multi-item drag; Alt-drag to combine" onClick={onSelect}>{checked && <Check size="0.75rem" />}</button>
    <div className="card-actions">
      {item.type !== 'file' && <button className="card-action" disabled={disabled} title="Preview" aria-label="Preview item" onClick={onPreview}><Expand size="0.875rem" /></button>}
      <button className="card-action" disabled={disabled} title="More actions" aria-label="More item actions" onClick={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        onMenu(Math.round(window.screenX + bounds.right), Math.round(window.screenY + bounds.bottom))
      }}><Ellipsis size="0.875rem" /></button>
      {item.isPinned && <button className="pin-handle" title="Drag to reorder pinned items" aria-label="Drag to reorder pinned item"
        draggable onDragStart={(event) => {
          event.stopPropagation()
          event.dataTransfer.setData('application/x-whelf-pin', String(item.id))
          event.dataTransfer.effectAllowed = 'move'
        }}>⋮⋮</button>}
      <button className={`pin-action ${item.isPinned ? 'pinned' : ''}`} disabled={disabled} title={item.isPinned ? 'Unpin' : 'Pin'}
        aria-label={item.isPinned ? 'Unpin item' : 'Pin item'} onClick={onPin}><Pin size="0.875rem" /></button>
    </div>
    {item.storage && <span className="storage-badge">{item.storage === 'managed' ? 'Saved copy' : item.storage === 'linked' ? 'Linked' : 'Mixed storage'}</span>}
    {missing && <span className="missing-badge" role="status">File moved or deleted</span>}
    {checked && selectionCount > 1 && <span className="drag-count">{selectionCount} selected</span>}
  </div>
}

export function App() {
  const [status, setStatus] = useState<DockStatus>({ position: 'top', state: 'hidden', mode: 'keyboard', dockExtent: 100 })
  const [visible, setVisible] = useState(false)
  const [type, setType] = useState<ItemType | null>(null)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [version, setVersion] = useState(0)
  const [items, setItems] = useState<ItemCard[]>([])
  const [total, setTotal] = useState(0)
  const [selected, setSelected] = useState(0)
  const [hasActiveCard, setHasActiveCard] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(0)
  const [scrolled, setScrolled] = useState(false)
  const [railScrolled, setRailScrolled] = useState(false)
  const [categoryIndicator, setCategoryIndicator] = useState<{ left: number; width: number } | null>(null)
  const [newestId, setNewestId] = useState<number | null>(null)
  const [deletingIds, setDeletingIds] = useState<Set<number>>(() => new Set())
  const [selection, setSelection] = useState<Set<number>>(() => new Set())
  const [missingIds, setMissingIds] = useState<Set<number>>(() => new Set())
  const [cardExtent, setCardExtent] = useState(240)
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
  const [comment, setComment] = useState<{
    id: number; value: string; title: 'Add Label' | 'Edit Label'; x: number; y: number
    theme: Theme; accent: string | null
  } | null>(null)
  const [menu, setMenu] = useState<{ item: ItemCard; x: number; y: number; selectedIds: number[] } | null>(null)
  const [undo, setUndo] = useState<
    { kind: 'items'; ids: number[]; label: string; duration: number } | { kind: 'stack'; token: string; label: string } | null
  >(null)
  const [dropActive, setDropActive] = useState(false)
  const [dragNotice, setDragNotice] = useState('')
  const [progress, setProgress] = useState<{ index: number; count: number; copied: number; total: number } | null>(null)
  const railRef = useRef<HTMLDivElement>(null)
  const cardSizerRef = useRef<HTMLDivElement>(null)
  const categoriesRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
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
  const deletingRef = useRef(new Set<number>())
  const mergeDrag = useRef<number[] | null>(null)
  const overlayWasOpen = useRef(false)
  const side = status.position !== 'top'
  const paused = settingsInfo?.preferences.pausedUntil === -1 ||
    (settingsInfo?.preferences.pausedUntil !== null && settingsInfo?.preferences.pausedUntil !== undefined &&
      settingsInfo.preferences.pausedUntil > Date.now())
  const canUseItems = search === debouncedSearch && !loading
  const mergeMode = selectionMergeMode(type, selection.size,
    items.filter((item) => selection.has(item.id)).map((item) => item.type))

  const reportError = useCallback((reason: unknown) => {
    setError(reason instanceof Error ? reason.message : 'Something went wrong')
  }, [])
  const showCopied = useCallback(() => setCopied((value) => value + 1), [])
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
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(0), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(null), undo.kind === 'items' ? undo.duration : 8000)
    return () => clearTimeout(timer)
  }, [undo])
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
    root.dataset.uiScale = settingsInfo.preferences.uiScale
    if (settingsInfo.preferences.accent) root.style.setProperty('--accent', settingsInfo.preferences.accent)
    else root.style.removeProperty('--accent')
  }, [settingsInfo])
  useLayoutEffect(() => {
    document.documentElement.style.setProperty('--dock-extent', `${status.dockExtent}%`)
  }, [status.dockExtent])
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
  }, [settingsInfo])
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
          newItemTimer.current = setTimeout(() => setNewestId(null), 200)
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
    setHasActiveCard(false)
    railRef.current?.scrollTo({ left: 0, top: 0 })
    setRailScrolled(false)
    fetchPage(0, generation.current)
    return () => { generation.current += 1 }
  }, [fetchPage, version])

  useLayoutEffect(() => {
    const sizer = cardSizerRef.current
    if (!sizer) return
    const measure = (): void => {
      const bounds = sizer.getBoundingClientRect()
      const extent = side ? bounds.height : bounds.width
      if (extent > 0) setCardExtent(extent)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(sizer)
    return () => observer.disconnect()
  }, [side])

  const virtualizer = useVirtualizer({
    count: items.length + (items.length < total ? 1 : 0),
    getScrollElement: () => railRef.current,
    horizontal: !side,
    estimateSize: () => cardExtent,
    overscan: 3
  })
  const virtualItems = virtualizer.getVirtualItems()
  useLayoutEffect(() => {
    virtualizer.measure()
  }, [cardExtent, virtualizer])
  useEffect(() => {
    virtualizer.measure()
    railRef.current?.scrollTo({ left: 0, top: 0 })
    setScrolled(false)
    setRailScrolled(false)
  }, [side, virtualizer])
  useEffect(() => {
    const clearActiveCard = (): void => setHasActiveCard(false)
    window.addEventListener('blur', clearActiveCard)
    return () => window.removeEventListener('blur', clearActiveCard)
  }, [])
  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1]
    if (last && last.index >= items.length - 1 && items.length < total && !loading && !error) {
      fetchPage(items.length, generation.current)
    }
  }, [virtualItems, items.length, total, loading, error, fetchPage])
  useHorizontalWheel(railRef, !side)
  useHorizontalWheel(categoriesRef, true)
  useLayoutEffect(() => {
    const element = categoriesRef.current
    const active = element?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
    if (!element || !active) return
    const measure = (): void => {
      if (!element.clientWidth || !active.offsetWidth) return
      setCategoryIndicator({
        left: active.offsetLeft / active.offsetWidth * 100,
        width: active.offsetWidth / element.clientWidth * 100
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observer.observe(active)
    return () => observer.disconnect()
  }, [type, side])

  const paste = useCallback((item: ItemCard, plain = false) => {
    const action = plain ? window.whelf.pastePlainItem(item.id) : window.whelf.pasteItem(item.id)
    action.catch(reportError)
  }, [reportError])
  const copy = useCallback((item: ItemCard) => {
    window.whelf.copyItem(item.id).then(showCopied).catch(reportError)
  }, [reportError, showCopied])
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
        setMissingIds((previous) => {
          if (!ids.some((id) => previous.has(id))) return previous
          const next = new Set(previous)
          ids.forEach((id) => next.delete(id))
          return next
        })
        if (request.explicit) setDragNotice('Ready to drag. Please try again.')
      } else if (request.explicit) {
        setDragNotice('')
        setError('Items changed while preparing the drag; please try again')
      }
    }
    void run().catch((reason: unknown) => {
      if (request.explicit) setDragNotice('')
      if (ids.length === 1 && reason instanceof Error && reason.message.includes('File moved or deleted')) {
        setMissingIds((previous) => new Set(previous).add(ids[0]!))
      }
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
    const pendingIds = ids.filter((id) => !deletingRef.current.has(id))
    if (!pendingIds.length) return
    pendingIds.forEach((id) => deletingRef.current.add(id))
    window.whelf.deleteItems(pendingIds).then(async (removed) => {
      if (!removed.length) return
      setDeletingIds((current) => new Set([...current, ...removed]))
      const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 100 : 160
      await new Promise<void>((resolve) => setTimeout(resolve, delay))
      setSelection((previous) => new Set([...previous].filter((id) => !removed.includes(id))))
      setUndo({ kind: 'items', ids: removed, label: 'Deleted', duration: 5000 })
      refresh()
    }).catch(reportError).finally(() => {
      pendingIds.forEach((id) => deletingRef.current.delete(id))
      setDeletingIds((current) => {
        const next = new Set(current)
        pendingIds.forEach((id) => next.delete(id))
        return next
      })
    })
  }, [refresh, reportError])
  const clearItems = useCallback(() => {
    window.whelf.clearItems(type).then((removed) => {
      if (!removed.length) {
        setError('There are no unpinned items to clear')
        return
      }
      setSelection(new Set())
      setUndo({ kind: 'items', ids: removed, label: `Cleared ${removed.length} item${removed.length === 1 ? '' : 's'}.`, duration: 8000 })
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
    work.then(() => { setUndo((current) => current === undo ? null : current); refresh() }).catch(reportError)
  }, [undo, refresh, reportError])
  const showComment = useCallback((item: ItemCard, point?: { x: number; y: number }) => {
    setMenu(null)
    const card = document.querySelector<HTMLElement>(`[data-item-id="${item.id}"]`)?.getBoundingClientRect()
    setComment({
      id: item.id,
      value: item.comment ?? '',
      title: item.comment ? 'Edit Label' : 'Add Label',
      x: point?.x ?? window.screenX + (card?.left ?? 14),
      y: point?.y ?? window.screenY + (card?.bottom ?? 14),
      theme: settingsInfo?.preferences.theme ?? 'pitch-black',
      accent: settingsInfo?.preferences.accent ?? null
    })
  }, [settingsInfo])
  useEffect(() => {
    if (!comment) return
    let active = true
    void window.whelf.showLabelPopup({
      title: comment.title,
      value: comment.value,
      screenX: comment.x,
      screenY: comment.y,
      theme: comment.theme,
      accent: comment.accent
    }).then((value) => {
      if (!active || value === null) return
      return window.whelf.updateItem(comment.id, { comment: value || null }).then((result) => {
        if (!result) throw new Error('Item no longer exists')
        refresh()
      })
    }).catch((reason: unknown) => {
      if (active) reportError(reason)
    }).finally(() => {
      if (active) setComment(null)
    })
    return () => {
      active = false
      window.whelf.closeContextMenu().catch(reportError)
    }
  }, [comment, refresh, reportError])
  useEffect(() => {
    if (!menu) return
    const options: ContextMenuOption[] = []
    const add = (id: string, label: string, icon: ContextMenuIcon, destructive = false, shortcut?: string): void => {
      options.push({ id, label, icon, ...(destructive ? { destructive: true } : {}), ...(shortcut ? { shortcut } : {}) })
    }
    const multipleSelected = menu.selectedIds.length > 1 && menu.selectedIds.includes(menu.item.id)
    if (multipleSelected) {
      add('copy-selected', `Copy selected (${menu.selectedIds.length})`, 'clipboard', false, 'Ctrl+C')
      add('unselect-all', 'Unselect all', 'x')
    }
    if (cardPrimaryAction(menu.item) !== 'open-group') add('copy', 'Copy', 'clipboard', false, menu.selectedIds.length ? undefined : 'Ctrl+C')
    if (menu.item.type === 'text') add('edit', 'Edit', 'pencil')
    if (menu.item.type === 'color') add('copy-rgb', 'Copy RGB', 'clipboard')
    if (menu.item.type === 'text' || menu.item.type === 'url' ||
      ((menu.item.type === 'file' || menu.item.type === 'image') && menu.item.assetCount === 1)) {
      add('open', 'Open', 'external-link')
    }
    add('comment', menu.item.comment ? 'Edit label' : 'Add label', 'message')
    if ((menu.item.type === 'file' || menu.item.type === 'image') && menu.item.assetCount === 1 && menu.item.hasOrigin) {
      add('show-folder', 'Show in folder', 'folder-open')
      add('copy-path', 'Copy path', 'clipboard')
    }
    if (menu.item.type !== 'file' && menu.item.type !== 'color') add('preview', 'Preview', 'expand', false, 'Space')
    if (cardPrimaryAction(menu.item) === 'open-group') {
      add('open-group', 'Open group', menu.item.type === 'image' ? 'image' : 'file')
      add('ungroup', 'Ungroup', 'file-output')
    }
    if (multipleSelected) add('delete-selected', 'Delete selected', 'trash', true, 'Delete')
    add('delete', 'Delete', 'trash', true, menu.selectedIds.length ? undefined : 'Delete')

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
          void window.whelf.copyItems(menu.selectedIds).then(showCopied).catch(reportError)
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
          }).then(showCopied).catch(reportError)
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
        case 'comment': showComment(item, { x: menu.x, y: menu.y }); break
        case 'show-folder': void window.whelf.showItemFile(item.id).catch(reportError); break
        case 'copy-path': void window.whelf.copyItemPath(item.id).then(showCopied).catch(reportError); break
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
  }, [menu, settingsInfo, removeItems, copy, openEditor, reportError, showComment, openPreview, openGroup, ungroupItem, showCopied])
  const pin = useCallback((item: ItemCard) => {
    window.whelf.pinItems([item.id], !item.isPinned).catch(reportError)
  }, [reportError])
  const copySelection = useCallback((ids: number[] = [...selection]) => {
    window.whelf.copyItems(ids).then(showCopied).catch(reportError)
  }, [selection, reportError, showCopied])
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
  const startNativeDrag = useCallback((token: string, preview: DragPreviewBounds) => {
    if (nativeDragTimer.current) clearTimeout(nativeDragTimer.current)
    const sequence = ++nativeDragSequence.current
    nativeDrag.current = true
    setDropActive(false)
    window.whelf.startDrag(token, preview).catch((reason: unknown) => {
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
      const bounds = event.currentTarget.getBoundingClientRect()
      startNativeDrag(drag.token, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height })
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
      const uris = event.dataTransfer.getData('text/uri-list').split(/\r?\n/)
        .filter((value) => value && !value.startsWith('#'))
      const fileUrls = uris.length > 0 && uris.every((uri) => {
        try { return new URL(uri).protocol === 'file:' } catch { return false }
      })
      if (fileUrls) {
        const internal = nativeDrag.current
        if (internal) nativeDrag.current = false
        task = window.whelf.dropFileUrls(uris, target, event.altKey).then(() => {
          if (internal && target !== null) setSelection(new Set())
        })
        task.catch(reportError).finally(() => setProgress(null))
        return
      }
      const text = uris[0] || event.dataTransfer.getData('text/plain')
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
      const input = event.target instanceof HTMLInputElement &&
        !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(event.target.type)
      if (event.key === 'Escape') {
        event.preventDefault()
        if (comment) setComment(null)
        else if (menu) setMenu(null)
        else if (stackId !== null) setStackId(null)
        else if (groupId !== null) setGroupId(null)
        else if (selection.size) setSelection(new Set())
        else if (search) setSearch('')
        else window.whelf.hideDock().catch(reportError)
        return
      }
      if (!input && !comment && !menu && event.ctrlKey && !event.altKey && !event.metaKey &&
        !event.shiftKey && event.key.toLowerCase() === 'z' && undo) {
        event.preventDefault()
        undoAction()
        return
      }
      if (comment || stackId !== null || groupId !== null) return
      const cardMain = event.target instanceof HTMLButtonElement && event.target.classList.contains('card-main')
      if (event.target instanceof HTMLButtonElement && !cardMain && (event.key === 'Enter' || event.key === ' ')) return
      if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey &&
        event.key.toLowerCase() === 'p' && canUseItems && itemsRef.current[selected]) {
        event.preventDefault()
        pin(itemsRef.current[selected]!)
        return
      }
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
        if (cardMain && event.key === ' ') return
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
        railRef.current?.focus()
        const next = input || !hasActiveCard
          ? 0
          : Math.max(0, Math.min(itemsRef.current.length - 1, selected + (event.key === backward ? -1 : 1)))
        setSelected(next)
        setHasActiveCard(true)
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
    hasActiveCard, search, selected, selection, showComment, side, stackId, groupId, previewId, openPreview, openGroup, type, virtualizer, settingsOpen, undo, undoAction])

  return <main className={`surface position-${status.position}`}>
    {status.state === 'indicator' && <div className="copy-indicator" aria-hidden="true"><Check size="0.875rem" /></div>}
    <div className={`dock-shell ${visible ? 'visible' : ''} ${settingsOpen ? 'settings-open' : ''}`} data-position={status.position}
      onMouseEnter={() => window.whelf.setDockInteractive(true).catch(reportError)}
      onMouseLeave={() => window.whelf.setDockInteractive(false).catch(reportError)}>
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
          if (event.target === event.currentTarget && event.propertyName === 'opacity' &&
            (status.state === 'opening' || status.state === 'closing')) {
            window.whelf.dockAnimationFinished(status.state).catch(reportError)
          }
        }}>
        <div className="dock-content">
          <header className={`header ${side ? 'edge-header' : ''} ${selection.size ? 'has-selection' : ''} ${mergeMode ? 'has-merge' : ''} ${paused ? 'is-paused' : ''}`}>
            {paused && <span className="pause-indicator" role="status">Paused</span>}
            <div className="categories" ref={categoriesRef} role="tablist" aria-label="Item categories">
              {categoryIndicator && <span className="category-indicator" aria-hidden="true"
                style={{ width: `${categoryIndicator.width}%`, transform: `translateX(${categoryIndicator.left}%)` }} />}
              {categories.map(({ type: category, label, icon: Icon }) =>
                <button key={label} role="tab" aria-selected={type === category} title={label} aria-label={label}
                  className={type === category ? 'active' : ''} onClick={() => {
                    if (type !== category) {
                      setSelection(new Set())
                      setAnchorId(null)
                      setType(category)
                    }
                  }}>
                  <Icon size="1rem" /></button>)}
            </div>
            <div className="search-wrap"><Search size="1rem" aria-hidden="true" /><input ref={searchRef} value={search}
              maxLength={500} placeholder="Search history..." aria-label="Search history"
              onChange={(event) => setSearch(event.target.value)}
              onMouseDown={() => {
                if (status.mode === 'mouse') window.whelf.focusDock().then(() => searchRef.current?.focus()).catch(reportError)
              }} />
              {search && <button aria-label="Clear search" onClick={() => setSearch('')}><X size="0.875rem" /></button>}
              {!search && <kbd className="search-shortcut">Ctrl F</kbd>}
            </div>
            <span className="count" title={selection.size ? `${selection.size} selected` : 'Items in this view'}
              aria-live={selection.size ? 'polite' : undefined}>{selection.size || total}</span>
            {selection.size === 0
              ? <button className="clear-action"
                title={type ? `Clear ${categories.find((category) => category.type === type)?.label}` : 'Clear all'}
                onClick={clearItems}><Trash2 size="0.875rem" aria-hidden="true" />
                {type ? `Clear ${categories.find((category) => category.type === type)?.label}` : 'Clear'}</button>
              : <div className="selection-toolbar" role="group" aria-label="Selected item actions">
                {mergeMode && <button title={mergeMode === 'image-group' ? 'Create image group' : 'Create file group'}
                  aria-label={mergeMode === 'image-group' ? 'Merge selected into image group' : 'Merge selected into file group'}
                  onClick={mergeSelection}>
                  {mergeMode === 'image-group' ? <Image size="0.875rem" aria-hidden="true" /> : <File size="0.875rem" aria-hidden="true" />}
                </button>}
                <button className="destructive" title="Delete selected items" aria-label="Delete selected items"
                  onClick={() => removeItems([...selection])}><Trash2 size="0.875rem" aria-hidden="true" /></button>
                <button title="Clear selection" aria-label="Clear selection"
                  onClick={() => { setSelection(new Set()); setAnchorId(null) }}><X size="0.875rem" aria-hidden="true" /></button>
              </div>}
            <button className="upload" title="Upload files" aria-label="Upload files" onClick={() => {
              window.whelf.uploadFiles().catch(reportError).finally(() => setProgress(null))
            }}><Plus size="1.125rem" /></button>
            <button className="upload" title="Settings" aria-label="Settings" disabled={!settingsInfo} onClick={() => {
              const open = (): void => setSettingsOpen(true)
              if (status.mode === 'mouse') window.whelf.focusDock().then(open).catch(reportError)
              else open()
            }}><SettingsIcon size="1.0625rem" /></button>
          </header>
          {error && <div role="alert" className="error">{error}<button onClick={() => { setError(''); setVersion((value) => value + 1) }} title="Retry" aria-label="Dismiss and retry"><X size="0.875rem" /></button></div>}
          {dragNotice && <div className="notice" role="status">{dragNotice}</div>}
          {(copied > 0 || undo) && <div className="toast-stack">
            {copied > 0 && <div className="toast" role="status"><Check size="0.875rem" /> Copied</div>}
            {undo && <div className="toast" role="status">{undo.label} · <button onClick={undoAction}>Undo</button></div>}
          </div>}
          {dropActive && <div className="drop-overlay" aria-hidden="true">Drop to keep</div>}
          {progress && <div className="progress" role="status">Saving {progress.index + 1} of {progress.count}: {progress.total ? Math.round(progress.copied * 100 / progress.total) : 100}%</div>}
          <div className={`rail ${railScrolled ? 'has-scrolled' : ''}`} ref={railRef} role="listbox" tabIndex={0}
            aria-label="Clipboard history"
            aria-activedescendant={items[selected] && virtualItems.some((entry) => entry.index === selected) ? `item-${items[selected]!.id}` : undefined}
            onBlur={(event) => {
              const next = event.relatedTarget
              if (!(next instanceof Node) || !event.currentTarget.contains(next)) setHasActiveCard(false)
            }}
            onScroll={(event) => {
              const offset = side ? event.currentTarget.scrollTop : event.currentTarget.scrollLeft
              setRailScrolled(offset > 0)
              setScrolled(offset > 400)
            }}>
            <div className="card-sizer" ref={cardSizerRef} aria-hidden="true" />
            {!loading && total === 0 && <div className="empty"><Braces size="1.625rem" /><strong>{search ? 'No matching items' : 'Your shelf is empty'}</strong><span>{search ? 'Try a different search.' : 'Copy something to see it here.'}</span></div>}
            <div className="rail-inner" style={side ? { height: virtualizer.getTotalSize() } : { width: virtualizer.getTotalSize() }}>
              {virtualItems.map((virtual) => {
                const item = items[virtual.index]
                return <div className="virtual-card" key={virtual.key}
                  style={side ? { height: virtual.size, transform: `translateY(${virtual.start}px)` } : { width: virtual.size, transform: `translateX(${virtual.start}px)` }}>
                  {item ? <ItemCardView item={item} selected={hasActiveCard && selected === virtual.index} checked={selection.has(item.id)}
                    selectionCount={selection.size} missing={missingIds.has(item.id)}
                    disabled={!canUseItems || deletingIds.has(item.id)} isNew={item.id === newestId} deleting={deletingIds.has(item.id)} side={side}
                    action={settingsInfo?.preferences.clickAction} onPrepare={() => prepare(item)}
                    onFocus={() => { setSelected(virtual.index); setHasActiveCard(true) }}
                    onDrag={(event) => startDrag(event, item)} onDragEnd={() => { mergeDrag.current = null }} onSelect={() => toggleSelection(item.id)}
                    onPin={() => pin(item)} onPreview={() => openPreview(item.id)}
                    onReorder={(source, after) => window.whelf.reorderPin(source, item.id, after).catch(reportError)}
                    onMenu={(x, y) => {
                      setSelected(virtual.index)
                      setHasActiveCard(true)
                      setMenu({ item, x, y, selectedIds: [...selection] })
                    }}
                    onPaste={(event) => {
                      setSelected(virtual.index)
                      setHasActiveCard(true)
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
          {scrolled && <button className="back-start" onClick={() => railRef.current?.scrollTo({
            left: 0, top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
          })}>Back to start</button>}
          {stackId !== null && <StackPanel itemId={stackId} side={side} version={version} onClose={closeStack}
            onError={reportError} onCopied={showCopied} onChanged={refresh} onNativeDrag={startNativeDrag}
            theme={settingsInfo?.preferences.theme} accent={settingsInfo?.preferences.accent}
            onPreview={(assetId) => openPreview(stackId, assetId)}
            onRemoved={(token, count) => setUndo({ kind: 'stack', token, label: `Removed ${count} image${count === 1 ? '' : 's'}.` })} />}
          {groupId !== null && <StackPanel itemId={groupId} kind="file" side={side} version={version} onClose={closeGroup}
            onError={reportError} onCopied={showCopied} onChanged={refresh} onNativeDrag={startNativeDrag}
            theme={settingsInfo?.preferences.theme} accent={settingsInfo?.preferences.accent}
            onPreview={(assetId) => openPreview(groupId, assetId)}
            onRemoved={(token, count) => setUndo({ kind: 'stack', token, label: `Removed ${count} file${count === 1 ? '' : 's'}.` })} />}
          {settingsOpen && settingsInfo && <Settings info={settingsInfo} position={status.position} onInfo={setSettingsInfo}
            onClose={() => setSettingsOpen(false)} onError={reportError} />}
        </div>
      </section>
    </div>
    {previewId !== null && <Suspense fallback={<div className="preview" role="status">Loading preview…</div>}>
      <Preview key={`${previewId}:${previewKey}:${previewAssetId ?? ''}:${previewEditing}`} itemId={previewId} initialAssetId={previewAssetId} initialEditing={previewEditing}
        preferences={settingsInfo?.preferences ?? null}
        onClose={closePreview} onError={reportError} onCopied={showCopied} onEditingChange={setEditing} onSaved={previewSaved} />
    </Suspense>}
  </main>
}
