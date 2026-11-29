import { useCallback, useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { StackAsset, StackDetails } from '../shared/types'

function Caption({ asset, onSave, onFocusInput }: {
  asset: StackAsset; onSave: (value: string) => void; onFocusInput: () => void
}) {
  const [value, setValue] = useState(asset.caption ?? '')
  useEffect(() => setValue(asset.caption ?? ''), [asset.caption])
  return <form className="stack-caption" onSubmit={(event) => { event.preventDefault(); onSave(value) }}>
    <input aria-label={`Caption for ${asset.name}`} value={value} onMouseDown={onFocusInput}
      onChange={(event) => setValue(event.target.value)} placeholder="Caption" />
    <button type="submit" disabled={value === (asset.caption ?? '')}>Save</button>
  </form>
}

export function StackPanel({ itemId, kind = 'image', version, onClose, onError, onRemoved, onChanged, onFocusInput, onNativeDrag }: {
  itemId: number
  kind?: 'image' | 'file'
  version: number
  onClose: () => void
  onError: (reason: unknown) => void
  onRemoved: (token: string, count: number) => void
  onChanged: () => void
  onFocusInput: () => void
  onNativeDrag: (token: string) => void
}) {
  const [stack, setStack] = useState<StackDetails | null>(null)
  const [title, setTitle] = useState('')
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const cached = useRef<{ key: string; token: string } | null>(null)
  const pending = useRef<{ key: string; explicit: boolean } | null>(null)
  const generation = useRef(0)
  const titleDirty = useRef(false)

  const reload = useCallback(async () => {
    const data = await (kind === 'image' ? window.whelf.getStack(itemId) : window.whelf.getFileGroup(itemId))
    if (!data || (kind === 'file' && data.assets.length < 2)) { onClose(); return }
    setStack(data)
    if (!titleDirty.current) setTitle(data.title ?? '')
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

  const virtual = useVirtualizer({
    count: Math.ceil((stack?.assets.length ?? 0) / 4),
    getScrollElement: () => scroll.current,
    estimateSize: () => 132,
    overscan: 2
  })
  const action = useCallback((work: () => Promise<unknown>) => {
    setBusy(true)
    void work().then(() => { onChanged(); return reload() }).catch(onError).finally(() => setBusy(false))
  }, [onError, onChanged, reload])
  const prepare = useCallback((explicit = false) => {
    const assetIds = [...selected].sort((a, b) => a - b)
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
  }, [itemId, onError, selected])

  const reorder = (assetId: number, direction: -1 | 1): void => {
    if (!stack) return
    const ids = stack.assets.map((asset) => asset.id)
    const index = ids.indexOf(assetId)
    const next = index + direction
    if (index < 0 || next < 0 || next >= ids.length) return
    ;[ids[index], ids[next]] = [ids[next]!, ids[index]!]
    action(() => window.whelf.reorderStack(itemId, ids))
  }
  const selectedIds = [...selected]
  return <section className="stack-panel" aria-label={kind === 'image' ? 'Image stack' : 'File group'}>
    <header className="stack-header">
      <strong>{kind === 'image' ? 'Image stack' : 'File group'}</strong>
      {kind === 'image' && <form onSubmit={(event) => {
        event.preventDefault()
        action(async () => {
          const item = await window.whelf.updateItem(itemId, { title })
          if (!item) throw new Error('Image stack no longer exists')
          titleDirty.current = false
        })
      }}>
        <input aria-label="Stack name" value={title} onMouseDown={onFocusInput}
          onChange={(event) => { titleDirty.current = true; setTitle(event.target.value) }} placeholder="Stack name" />
        <button type="submit" disabled={busy || title === (stack?.title ?? '')}>Save name</button>
      </form>}
      <button onClick={onClose}>Close</button>
    </header>
    <div className="stack-actions">
      <span>{selected.size} selected</span>
      <button disabled={!stack?.assets.length} onClick={() => setSelected(new Set(stack?.assets.map((asset) => asset.id)))}>Select all</button>
      {kind === 'image' && <button disabled={!selected.size || busy} onClick={() => action(async () => {
        await window.whelf.splitStack(itemId, selectedIds)
        setSelected(new Set())
      })}>Move out</button>}
      {kind === 'image' && <button disabled={!stack || stack.assets.length < 2 || busy} onClick={() => action(async () => {
        await window.whelf.splitStack(itemId, stack!.assets.map((asset) => asset.id))
        onClose()
      })}>Ungroup</button>}
      <button disabled={!selected.size || busy} onClick={() => {
        setBusy(true)
        const removal = kind === 'image'
          ? window.whelf.removeStackImages(itemId, selectedIds)
          : window.whelf.removeGroupFiles(itemId, selectedIds)
        void removal.then((token) => {
          if (!token) return
          onRemoved(token, selectedIds.length)
          setSelected(new Set())
          return reload()
        }).catch(onError).finally(() => setBusy(false))
      }}>Remove</button>
      <button disabled={!selected.size || busy} draggable={selected.size > 0 && !busy}
        onMouseEnter={() => prepare()} onMouseDown={() => prepare()}
        onDragStart={(event) => {
          event.preventDefault()
          const key = [...selected].sort((a, b) => a - b).join(',')
          const ready = cached.current
          if (!ready || ready.key !== key) {
            setMessage('Preparing drag. Please wait.')
            prepare(true)
            return
          }
          cached.current = null
          setMessage('')
          onNativeDrag(ready.token)
        }}>Drag selected</button>
      {message && <span role="status">{message}</span>}
    </div>
    <div className="stack-scroll" ref={scroll}>
      <div className="stack-grid-inner" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((row) => <div key={row.key} className="stack-row"
          style={{ height: row.size, transform: `translateY(${row.start}px)` }}>
          {stack?.assets.slice(row.index * 4, row.index * 4 + 4).map((asset) => <article className="stack-image" key={asset.id}>
            <label>
              <input type="checkbox" checked={selected.has(asset.id)} onChange={() => setSelected((previous) => {
                const next = new Set(previous)
                if (next.has(asset.id)) next.delete(asset.id); else next.add(asset.id)
                return next
              })} />
              {asset.hasThumbnail && <img src={`whelf://thumbnail/${asset.id}`} alt="" draggable={false} />}
              <span title={asset.name}>{asset.name}</span>
            </label>
            {kind === 'image' && <Caption asset={asset} onFocusInput={onFocusInput}
              onSave={(value) => action(() => window.whelf.setStackCaption(itemId, asset.id, value || null))} />
            }
            {kind === 'image' && <div className="stack-order">
              <button disabled={busy || stack.assets[0]?.id === asset.id} onClick={() => reorder(asset.id, -1)} aria-label={`Move ${asset.name} earlier`}>←</button>
              <button disabled={busy || stack.assets.at(-1)?.id === asset.id} onClick={() => reorder(asset.id, 1)} aria-label={`Move ${asset.name} later`}>→</button>
            </div>}
          </article>)}
        </div>)}
      </div>
    </div>
  </section>
}
