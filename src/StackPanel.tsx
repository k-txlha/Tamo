import { useCallback, useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { FileOutput, Image, Pin, Trash2, X } from 'lucide-react'
import type { DragPreviewBounds, StackAsset, StackDetails } from '../shared/types'
import type { ContextMenuIcon, ContextMenuOption } from '../shared/ipc'
import type { Theme } from '../shared/settings'
import { fileIcon, fileTypeLabel } from './file-icon'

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
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<{ asset: StackAsset; x: number; y: number } | null>(null)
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
  const columns = side ? 2 : 4
  const virtual = useVirtualizer({
    count: Math.ceil((stack?.assets.length ?? 0) / columns),
    getScrollElement: () => scroll.current,
    estimateSize: () => 150,
    overscan: 2
  })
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
      if (!active || !action) return
      const asset = menu.asset
      setMenu(null)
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
  const dragIds = (assetId: number): number[] => selected.has(assetId) ? [...selected] : [assetId]
  const heading = kind === 'image' ? stack?.comment?.trim() || 'Image group' : 'File group'
  return <section className="stack-panel" aria-label={kind === 'image' ? 'Image group' : 'File group'}
    onKeyDown={(event) => {
      if (event.key !== 'Escape') return
      if (comment) { event.stopPropagation(); setComment(null) }
      else if (menu) { event.stopPropagation(); setMenu(null) }
    }}>
    <header className="stack-header">
      <strong title={heading}>{heading}</strong>
      {selected.size > 0 && <>
        <span className="stack-selection-count" aria-live="polite">{selected.size} selected</span>
        <button className="stack-action" disabled={busy} onClick={() => moveOut([...selected])}
          aria-label="Move out selected" title="Move out selected"><FileOutput size="1rem" /></button>
        <button className="stack-action" disabled={busy} onClick={() => remove([...selected])}
          aria-label="Delete selected" title="Delete selected"><Trash2 size="1rem" /></button>
      </>}
      <button className="stack-close" onClick={onClose} aria-label="Close group" title="Close"><X size="1rem" /></button>
    </header>
    {message && <span className="stack-status" role="status">{message}</span>}
    <div className="stack-scroll" ref={scroll}>
      <div className="stack-grid-inner" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((row) => <div key={row.key} className="stack-row"
          style={{ height: row.size, transform: `translateY(${row.start}px)` }}>
          {stack?.assets.slice(row.index * columns, row.index * columns + columns).map((asset) => {
            const Icon = kind === 'image' ? Image : fileIcon(asset.name, 1)
            return <article className={`stack-card ${kind === 'file' ? 'file' : ''} ${selected.has(asset.id) ? 'checked' : ''}`} key={asset.id}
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
              <input className="stack-select" type="checkbox" aria-label={`Select ${asset.name}`}
                checked={selected.has(asset.id)} disabled={busy} onChange={() => setSelected((previous) => {
                const next = new Set(previous)
                if (next.has(asset.id)) next.delete(asset.id); else next.add(asset.id)
                return next
              })} />
              <button type="button" className={`pin-action stack-pin ${asset.isPinned ? 'pinned' : ''}`}
                draggable={false} disabled={busy}
                aria-label={`${asset.isPinned ? 'Unpin' : 'Pin'} ${asset.name}`}
                title={`${asset.isPinned ? 'Unpin' : 'Pin'} member`}
                onMouseDown={(event) => event.stopPropagation()}
                onDragStart={(event) => { event.preventDefault(); event.stopPropagation() }}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  action(() => window.whelf.pinGroupAsset(itemId, asset.id, !asset.isPinned))
                }}><Pin size="0.875rem" fill={asset.isPinned ? 'currentColor' : 'none'} /></button>
              <div className="stack-card-content">{asset.hasThumbnail
                ? <img src={`whelf://thumbnail/${asset.id}`} alt="" draggable={false} />
                : <Icon size="2.5rem" aria-hidden="true" />}</div>
              <div className="stack-card-meta">
                <span>{kind === 'image' || asset.hasThumbnail ? 'Image' : fileTypeLabel(asset.name, 1)}</span>
              </div>
              <strong title={asset.caption || asset.name}>{asset.caption || asset.name}</strong>
            </article>
          })}
        </div>)}
      </div>
    </div>
  </section>
}
