import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Check, Ellipsis, Expand, FileOutput, Image, Pencil, Square, Trash2, X } from 'lucide-react'
import type { DragPreviewBounds, StackAsset, StackDetails } from '../shared/types'
import type { ContextMenuIcon, ContextMenuOption } from '../shared/ipc'
import type { Theme } from '../shared/settings'
import { fileIcon, fileTypeLabel } from './file-icon'

export function toggleAllStackAssets(selected: ReadonlySet<number>, assetIds: readonly number[]): Set<number> {
  const allSelected = assetIds.length > 0 && assetIds.every((id) => selected.has(id))
  return allSelected ? new Set() : new Set(assetIds)
}

export function StackPanel({ itemId, kind = 'image', side, version, onClose, onError, onCopied, onRemoved, onChanged, onNativeDrag, onPreview, theme = 'pitch-black', accent = null }: {
  itemId: number
  kind?: 'image' | 'file'
  side: boolean
  version: number
  onClose: () => void
  onError: (reason: unknown) => void
  onCopied: () => void
  onRemoved: (token: string, count: number) => void
  onChanged: () => void
  onNativeDrag: (token: string, preview: DragPreviewBounds) => void
  onPreview: (assetId: number) => void
  theme?: Theme
  accent?: string | null
}) {
  const [stack, setStack] = useState<StackDetails | null>(null)
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [mainCardSize, setMainCardSize] = useState<{ width: number; height: number; gap: number } | null>(null)
  const [columns, setColumns] = useState(side ? 1 : 4)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<{ asset: StackAsset; x: number; y: number } | null>(null)
  const [groupLabel, setGroupLabel] = useState<{
    value: string; title: 'Add Label' | 'Edit Label'; x: number; y: number; theme: Theme; accent: string | null
  } | null>(null)
  const [comment, setComment] = useState<{
    asset: StackAsset; value: string; title: 'Add Label' | 'Edit Label'; x: number; y: number
    theme: Theme; accent: string | null
  } | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const cached = useRef<{ key: string; token: string } | null>(null)
  const pending = useRef<{ key: string; explicit: boolean } | null>(null)
  const generation = useRef(0)

  const reload = useCallback(async () => {
    const data = await (kind === 'image' ? window.whelf.getStack(itemId) : window.whelf.getFileGroup(itemId))
    if (!data || data.assets.length < 2) { onClose(); return }
    setStack(data)
    setSelected((previous) => new Set([...previous].filter((id) => data.assets.some((asset) => asset.id === id))))
  }, [itemId, kind, onClose])
  useEffect(() => {
    void reload().catch(onError)
  }, [reload, onError, version])
  useEffect(() => window.whelf.onDragInvalidated((token) => {
    if (cached.current?.token === token) cached.current = null
  }), [])
  useEffect(() => {
    generation.current += 1
    cached.current = null
    setMessage('')
  }, [selected, version])
  useLayoutEffect(() => {
    const scrollElement = scroll.current
    const mainCard = scrollElement?.closest('.dock-content')
      ?.querySelector<HTMLElement>(`.card[data-item-id="${itemId}"]`)
    if (!scrollElement || !mainCard) return
    const measure = (): void => {
      const bounds = getComputedStyle(mainCard)
      const width = parseFloat(bounds.width)
      const height = parseFloat(bounds.height)
      if (width <= 0 || height <= 0) return
      const measuredGap = parseFloat(getComputedStyle(scrollElement).rowGap)
      const gap = Number.isFinite(measuredGap) && measuredGap > 0
        ? measuredGap
        : parseFloat(getComputedStyle(document.documentElement).fontSize) * (side ? 0.5 : 0.75)
      setMainCardSize((previous) => previous &&
        Math.abs(previous.width - width) < 0.5 &&
        Math.abs(previous.height - height) < 0.5 &&
        Math.abs(previous.gap - gap) < 0.5
        ? previous
        : { width, height, gap })
      const nextColumns = side
        ? 1
        : Math.max(1, Math.floor((scrollElement.clientWidth + gap) / (width + gap)))
      setColumns((previous) => previous === nextColumns ? previous : nextColumns)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(mainCard)
    observer.observe(scrollElement)
    return () => observer.disconnect()
  }, [itemId, side, stack?.assets.length])

  const rowExtent = (mainCardSize?.height ?? 144) + (mainCardSize?.gap ?? 6)
  const virtual = useVirtualizer({
    count: Math.ceil((stack?.assets.length ?? 0) / columns),
    getScrollElement: () => scroll.current,
    estimateSize: () => rowExtent,
    overscan: 2
  })
  useLayoutEffect(() => {
    virtual.measure()
  }, [rowExtent, virtual])
  const action = useCallback((work: () => Promise<unknown>) => {
    setBusy(true)
    void work().then(() => { onChanged(); return reload() }).catch(onError).finally(() => setBusy(false))
  }, [onError, onChanged, reload])
  const prepare = useCallback((values: number[], explicit = false) => {
    const assetIds = [...values].sort((a, b) => a - b)
    if (!assetIds.length) return
    const key = assetIds.join(',')
    if (cached.current?.key === key) return
    if (pending.current?.key === key) {
      if (explicit) pending.current.explicit = true
      return
    }
    const request = { key, explicit }
    pending.current = request
    const currentGeneration = generation.current
    const run = async (): Promise<void> => {
      let result = await window.whelf.prepareDrag([itemId], explicit, assetIds)
      if (result.needsAction && request.explicit) result = await window.whelf.prepareDrag([itemId], true, assetIds)
      if (!result.needsAction && currentGeneration === generation.current) {
        cached.current = { key, token: result.token }
        if (request.explicit) setMessage('Ready to drag. Please try again.')
      } else if (request.explicit) {
        setMessage('')
        throw new Error('Selection changed while preparing the drag; please try again')
      }
    }
    void run().catch((error: unknown) => { setMessage(''); onError(error) }).finally(() => {
      if (pending.current === request) pending.current = null
    })
  }, [itemId, onError])
  const moveOut = (assetIds: number[]): void => action(async () => {
    if (kind === 'image') await window.whelf.splitStack(itemId, assetIds)
    else await window.whelf.splitFileGroup(itemId, assetIds)
    setSelected(new Set())
  })
  const remove = (assetIds: number[]): void => {
    setBusy(true)
    const removal = kind === 'image'
      ? window.whelf.removeStackImages(itemId, assetIds)
      : window.whelf.removeGroupFiles(itemId, assetIds)
    void removal.then((token) => {
      if (!token) return
      onRemoved(token, assetIds.length)
      setSelected(new Set())
      return reload()
    }).catch(onError).finally(() => setBusy(false))
  }
  useEffect(() => {
    if (!menu) return
    const options: ContextMenuOption[] = []
    const add = (id: string, label: string, icon: ContextMenuIcon, destructive = false, shortcut?: string): void => {
      options.push({ id, label, icon, disabled: busy, ...(destructive ? { destructive: true } : {}), ...(shortcut ? { shortcut } : {}) })
    }
    add('copy', 'Copy', 'clipboard', false, 'Ctrl+C')
    add('open', 'Open', 'external-link')
    add('comment', menu.asset.caption ? 'Edit label' : 'Add label', 'message')
    if (menu.asset.hasOrigin) {
      add('show-folder', 'Show in folder', 'folder-open')
      add('copy-path', 'Copy path', 'clipboard')
    }
    if (kind === 'image') add('preview', 'Preview', 'expand', false, 'Space')
    add('move-out', 'Move out', 'file-output')
    add('delete', 'Delete', 'trash', true, 'Delete')

    let active = true
    void window.whelf.showContextMenu({
      options,
      screenX: menu.x,
      screenY: menu.y,
      theme,
      accent
    }).then((action) => {
      if (!active) return
      const asset = menu.asset
      setMenu(null)
      if (!action) return
      switch (action) {
        case 'copy': void window.whelf.copyAsset(itemId, asset.id).then(onCopied).catch(onError); break
        case 'open': void window.whelf.openPreviewFile(asset.id).catch(onError); break
        case 'comment':
          setComment({
            asset,
            value: asset.caption ?? '',
            title: asset.caption ? 'Edit Label' : 'Add Label',
            x: menu.x,
            y: menu.y,
            theme,
            accent
          })
          break
        case 'show-folder': void window.whelf.showPreviewFile(asset.id).catch(onError); break
        case 'copy-path': void window.whelf.copyAssetPath(asset.id).then(onCopied).catch(onError); break
        case 'preview': onPreview(asset.id); break
        case 'move-out': moveOut([asset.id]); break
        case 'delete': remove([asset.id]); break
      }
    }).catch(onError)
    return () => {
      active = false
      window.whelf.closeContextMenu().catch(onError)
    }
  }, [menu, busy, kind, itemId, onError, onCopied, onPreview, theme, accent])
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
      action(async () => {
        await window.whelf.setStackCaption(itemId, comment.asset.id, value || null)
      })
    }).catch((reason: unknown) => {
      if (active) onError(reason)
    }).finally(() => {
      if (active) setComment(null)
    })
    return () => {
      active = false
      window.whelf.closeContextMenu().catch(onError)
    }
  }, [comment, action, itemId, onError])
  useEffect(() => {
    if (!groupLabel) return
    let active = true
    void window.whelf.showLabelPopup({
      title: groupLabel.title,
      value: groupLabel.value,
      screenX: groupLabel.x,
      screenY: groupLabel.y,
      theme: groupLabel.theme,
      accent: groupLabel.accent
    }).then((value) => {
      if (!active || value === null) return
      action(async () => {
        const updated = await window.whelf.updateItem(itemId, { comment: value || null })
        if (!updated) throw new Error('Group no longer exists')
      })
    }).catch((reason: unknown) => {
      if (active) onError(reason)
    }).finally(() => {
      if (active) setGroupLabel(null)
    })
    return () => {
      active = false
      window.whelf.closeContextMenu().catch(onError)
    }
  }, [groupLabel, action, itemId, onError])
  const dragIds = (assetId: number): number[] => selected.has(assetId) ? [...selected] : [assetId]
  const assetIds = stack?.assets.map((asset) => asset.id) ?? []
  const allSelected = assetIds.length > 0 && assetIds.every((id) => selected.has(id))
  const heading = stack?.comment?.trim() || (kind === 'image' ? 'Image group' : 'File group')
  return <section className="stack-panel" aria-label={kind === 'image' ? 'Image group' : 'File group'}
    onKeyDown={(event) => {
      if (event.key !== 'Escape') return
      if (comment) { event.stopPropagation(); setComment(null) }
      else if (menu) { event.stopPropagation(); setMenu(null) }
      else if (groupLabel) { event.stopPropagation(); setGroupLabel(null) }
    }}>
    <header className={`stack-header ${selected.size ? 'has-selection' : ''}`}>
      <strong title={heading}>{heading}</strong>
      <button className="stack-action stack-label" disabled={busy || !stack || !!groupLabel} onClick={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        setGroupLabel({
          title: stack?.comment?.trim() ? 'Edit Label' : 'Add Label',
          value: stack?.comment ?? '',
          x: Math.round(window.screenX + bounds.right),
          y: Math.round(window.screenY + bounds.bottom),
          theme,
          accent
        })
      }} aria-label="Edit group label" title={stack?.comment?.trim() ? 'Edit label' : 'Add label'}>
        <Pencil size="0.875rem" />
      </button>
      <button className="stack-action stack-select-all" disabled={busy || !stack} onClick={() => {
        setSelected((previous) => toggleAllStackAssets(previous, assetIds))
      }} aria-label={allSelected ? 'Unselect all' : 'Select all'} title={allSelected ? 'Unselect all' : 'Select all'}>
        {allSelected ? <Square size="0.875rem" /> : <Check size="0.875rem" />}
      </button>
      {selected.size > 0 && <>
        <span className="count stack-selection-count" aria-live="polite" aria-label={`${selected.size} selected`}
          title={`${selected.size} selected`}>{selected.size}</span>
        <button className="stack-action stack-move" disabled={busy} onClick={() => moveOut([...selected])}
          aria-label="Move out selected" title="Move out selected"><FileOutput size="0.875rem" /></button>
        <button className="stack-action stack-delete destructive" disabled={busy} onClick={() => remove([...selected])}
          aria-label="Delete selected" title="Delete selected"><Trash2 size="0.875rem" /></button>
      </>}
      <button className="stack-close" onClick={onClose} aria-label="Close group" title="Close"><X size="1.0625rem" /></button>
    </header>
    {message && <span className="stack-status" role="status">{message}</span>}
    <div className="stack-scroll" ref={scroll}>
      <div className="stack-grid-inner" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((row) => <div key={row.key} className="stack-row"
          style={{
            height: row.size,
            transform: `translateY(${row.start}px)`,
            ...(mainCardSize ? { gridTemplateColumns: `repeat(${columns}, ${mainCardSize.width}px)` } : {})
          }}>
          {stack?.assets.slice(row.index * columns, row.index * columns + columns).map((asset) => {
            const Icon = kind === 'image' ? Image : fileIcon(asset.name, 1)
            return <article className={`stack-card ${selected.has(asset.id) ? 'checked' : ''}`} key={asset.id}
              style={mainCardSize ? { width: mainCardSize.width, height: mainCardSize.height } : undefined}
              draggable={!busy} onMouseEnter={() => prepare(dragIds(asset.id))}
              onMouseDown={() => prepare(dragIds(asset.id))}
              onDragStart={(event) => {
                event.preventDefault()
                event.stopPropagation()
                const ids = dragIds(asset.id).sort((a, b) => a - b)
                const key = ids.join(',')
                const ready = cached.current
                if (!ready || ready.key !== key) {
                  setMessage('Preparing drag. Please wait.')
                  prepare(ids, true)
                  return
                }
                cached.current = null
                setMessage('')
                const bounds = event.currentTarget.getBoundingClientRect()
                onNativeDrag(ready.token, { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height })
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
                setMenu({ asset, x: event.screenX, y: event.screenY })
              }}>
              <button type="button" className="select-action stack-select" role="checkbox" aria-label={`Select ${asset.name}`}
                aria-checked={selected.has(asset.id)} disabled={busy} onClick={() => setSelected((previous) => {
                  const next = new Set(previous)
                  if (next.has(asset.id)) next.delete(asset.id); else next.add(asset.id)
                  return next
                })}>{selected.has(asset.id) && <Check size="0.75rem" />}</button>
              <div className="card-actions">
                {kind === 'image' && <button type="button" className="card-action" disabled={busy}
                  aria-label={`Preview ${asset.name}`} title="Preview" onClick={() => onPreview(asset.id)}>
                  <Expand size="0.875rem" />
                </button>}
                <button type="button" className="card-action" disabled={busy}
                  aria-label={`More actions for ${asset.name}`} title="More actions" onClick={(event) => {
                    const bounds = event.currentTarget.getBoundingClientRect()
                    setMenu({ asset, x: Math.round(window.screenX + bounds.right), y: Math.round(window.screenY + bounds.bottom) })
                  }}><Ellipsis size="0.875rem" /></button>
              </div>
              <div className={`stack-card-content ${kind === 'image' || asset.hasThumbnail ? 'image-content' : 'file-content'}`}>{asset.hasThumbnail
                ? <img src={`whelf://thumbnail/${asset.id}`} alt="" draggable={false} />
                : <Icon size={kind === 'image' ? '2rem' : '4.5rem'} aria-hidden="true" />}</div>
              <div className="file-footer">
                <div className="file-meta">
                  <span className={kind === 'image' || asset.hasThumbnail ? 'type-label type-image' : 'type-file'}>
                    {kind === 'image' || asset.hasThumbnail ? 'Image' : fileTypeLabel(asset.name, 1)}
                  </span>
                </div>
                <div className="file-name-row">
                  <strong title={asset.caption || asset.name}>{asset.caption || asset.name}</strong>
                </div>
              </div>
            </article>
          })}
        </div>)}
      </div>
    </div>
  </section>
}
