import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Clipboard, Expand, ExternalLink, FileOutput, FolderOpen, Image, MessageSquare, Trash2, X } from 'lucide-react'
import type { StackAsset, StackDetails } from '../shared/types'
import { fileIcon, fileTypeLabel } from './file-icon'

export function StackPanel({ itemId, kind = 'image', side, version, onClose, onError, onRemoved, onChanged, onFocusInput, onNativeDrag, onPreview }: {
  itemId: number
  kind?: 'image' | 'file'
  side: boolean
  version: number
  onClose: () => void
  onError: (reason: unknown) => void
  onRemoved: (token: string, count: number) => void
  onChanged: () => void
  onFocusInput: () => void
  onNativeDrag: (token: string) => void
  onPreview: (assetId: number) => void
}) {
  const [stack, setStack] = useState<StackDetails | null>(null)
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<{ asset: StackAsset; x: number; y: number } | null>(null)
  const [comment, setComment] = useState<{ asset: StackAsset; value: string } | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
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
    if (!menu || !menuRef.current || !panel.current) return
    const element = menuRef.current
    element.style.left = `${Math.max(4, Math.min(menu.x, panel.current.clientWidth - element.offsetWidth - 4))}px`
    element.style.top = `${Math.max(4, Math.min(menu.y, panel.current.clientHeight - element.offsetHeight - 4))}px`
  }, [menu])
  useEffect(() => {
    if (!menu) return
    const dismiss = (event: PointerEvent): void => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenu(null)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [menu])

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
  const dragIds = (assetId: number): number[] => selected.has(assetId) ? [...selected] : [assetId]
  const heading = kind === 'image' ? stack?.comment?.trim() || 'Image stack' : 'File group'
  return <section ref={panel} className="stack-panel" aria-label={kind === 'image' ? 'Image stack' : 'File group'}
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
          aria-label="Move out selected" title="Move out selected"><FileOutput size={16} /></button>
        <button className="stack-action" disabled={busy} onClick={() => remove([...selected])}
          aria-label="Delete selected" title="Delete selected"><Trash2 size={16} /></button>
      </>}
      <button className="stack-close" onClick={onClose} aria-label="Close stack" title="Close"><X size={16} /></button>
    </header>
    {message && <span className="stack-status" role="status">{message}</span>}
    <div className="stack-scroll" ref={scroll}>
      <div className="stack-grid-inner" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((row) => <div key={row.key} className="stack-row"
          style={{ height: row.size, transform: `translateY(${row.start}px)` }}>
          {stack?.assets.slice(row.index * columns, row.index * columns + columns).map((asset) => {
            const Icon = kind === 'image' ? Image : fileIcon(asset.name, 1)
            return <article className={`stack-card ${selected.has(asset.id) ? 'checked' : ''}`} key={asset.id}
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
                onNativeDrag(ready.token)
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
                const bounds = panel.current?.getBoundingClientRect()
                if (bounds) setMenu({ asset, x: event.clientX - bounds.left, y: event.clientY - bounds.top })
              }}>
              <input className="stack-select" type="checkbox" aria-label={`Select ${asset.name}`}
                checked={selected.has(asset.id)} disabled={busy} onChange={() => setSelected((previous) => {
                const next = new Set(previous)
                if (next.has(asset.id)) next.delete(asset.id); else next.add(asset.id)
                return next
              })} />
              <div className="stack-card-content">{asset.hasThumbnail
                ? <img src={`whelf://thumbnail/${asset.id}`} alt="" draggable={false} />
                : <Icon size={40} aria-hidden="true" />}</div>
              <div className="stack-card-meta"><span>{kind === 'image' || asset.hasThumbnail ? 'Image' : fileTypeLabel(asset.name, 1)}</span>
                {asset.caption && <span title={asset.caption}>{asset.caption}</span>}</div>
              <strong title={asset.name}>{asset.name}</strong>
            </article>
          })}
        </div>)}
      </div>
    </div>
    {menu && <div ref={menuRef} className="context-menu stack-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
      <button role="menuitem" disabled={busy} onClick={() => { void window.whelf.copyAsset(itemId, menu.asset.id).catch(onError); setMenu(null) }}><Clipboard size={15} />Copy</button>
      <button role="menuitem" disabled={busy} onClick={() => { void window.whelf.openPreviewFile(menu.asset.id).catch(onError); setMenu(null) }}><ExternalLink size={15} />Open</button>
      <button role="menuitem" disabled={busy} onClick={() => { setComment({ asset: menu.asset, value: menu.asset.caption ?? '' }); setMenu(null) }}><MessageSquare size={15} />{menu.asset.caption ? 'Edit comment' : 'Add comment'}</button>
      {menu.asset.hasOrigin && <button role="menuitem" disabled={busy} onClick={() => { void window.whelf.showPreviewFile(menu.asset.id).catch(onError); setMenu(null) }}><FolderOpen size={15} />Show in folder</button>}
      {menu.asset.hasOrigin && <button role="menuitem" disabled={busy} onClick={() => { void window.whelf.copyAssetPath(menu.asset.id).catch(onError); setMenu(null) }}><Clipboard size={15} />Copy path</button>}
      {kind === 'image' && <button role="menuitem" disabled={busy} onClick={() => { onPreview(menu.asset.id); setMenu(null) }}><Expand size={15} />Preview</button>}
      <button role="menuitem" disabled={busy} onClick={() => { moveOut([menu.asset.id]); setMenu(null) }}><FileOutput size={15} />Move out</button>
      <button role="menuitem" className="destructive" disabled={busy} onClick={() => { remove([menu.asset.id]); setMenu(null) }}><Trash2 size={15} />Delete</button>
    </div>}
    {comment && <form className="comment-popover stack-comment" onSubmit={(event) => {
      event.preventDefault()
      if (comment.value.length > 200) return
      const current = comment
      action(async () => { await window.whelf.setStackCaption(itemId, current.asset.id, current.value || null); setComment(null) })
    }}>
      <label>Note <input autoFocus aria-label={`Comment for ${comment.asset.name}`} maxLength={200} value={comment.value}
        onMouseDown={onFocusInput} onChange={(event) => setComment({ ...comment, value: event.target.value })} /></label>
      <div className="comment-help"><span>Search finds it by these words.</span><span>{comment.value.length}/200</span></div>
      <div className="comment-actions"><button type="button" onClick={() => setComment(null)}>Cancel</button>
        <button type="submit" disabled={busy || comment.value.length > 200}>Save</button></div>
    </form>}
  </section>
}
