import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { classify, isUrl } from '../shared/classify'
import type { Item, ItemAsset } from '../shared/types'
import type { Preferences } from '../shared/settings'
import { cleanUrl, rgbToHsl, titleCase } from './preview-utils'
import { retentionLabel } from './retention-label'

function colorValues(value: string): { hex: string; rgb: string; hsl: string } | null {
  if (!CSS.supports('color', value)) return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Color conversion is unavailable')
  context.fillStyle = value
  context.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
  if (r === undefined || g === undefined || b === undefined || a === undefined) throw new Error('Could not read color')
  const alpha = Math.round(a / 255 * 1000) / 1000
  const hex = `#${[r, g, b, ...(a === 255 ? [] : [a])].map((part) => part.toString(16).padStart(2, '0')).join('')}`.toUpperCase()
  const [h, s, l] = rgbToHsl(r, g, b)
  return {
    hex,
    rgb: a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`,
    hsl: a === 255 ? `hsl(${h}, ${s}%, ${l}%)` : `hsla(${h}, ${s}%, ${l}%, ${alpha})`
  }
}

export function Preview({ itemId, preferences, onClose, onError, onEditingChange, onSaved }: {
  itemId: number
  preferences: Preferences | null
  onClose: () => void
  onError: (reason: unknown) => void
  onEditingChange: (editing: boolean) => void
  onSaved: (id: number) => void
}) {
  const [item, setItem] = useState<Item | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [confirm, setConfirm] = useState<'discard' | 'url' | null>(null)
  const [pendingNew, setPendingNew] = useState(false)
  const [saving, setSaving] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [index, setIndex] = useState(0)
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [icon, setIcon] = useState<string | null>(null)
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)
  const draftRef = useRef(draft)
  draftRef.current = draft

  useEffect(() => {
    let active = true
    setItem(null)
    window.whelf.getItem(itemId).then((value) => {
      if (!active) return
      if (!value) throw new Error('Item no longer exists')
      setItem(value)
      setDraft(value.content ?? '')
      setIndex(0)
      setSelected(new Set())
    }).catch(onError)
    return () => { active = false }
  }, [itemId, onError])
  const asset = item?.assets?.[index]
  useEffect(() => {
    let active = true
    setIcon(null)
    setDimensions(null)
    if (item?.type === 'file' && asset) {
      window.whelf.getFileIcon(asset.id).then((value) => { if (active) setIcon(value) }).catch(onError)
    }
    return () => { active = false }
  }, [item?.type, asset?.id, onError])
  const colors = useMemo(() => item?.type === 'color' && item.content ? colorValues(item.content.trim()) : null, [item])
  const dirty = item?.content !== draft
  const expires = item && preferences ? retentionLabel(item, preferences) : null

  const finishEdit = useCallback(async () => {
    await window.whelf.setEditorActive(false)
    setEditing(false)
    onEditingChange(false)
    setConfirm(null)
  }, [onEditingChange])
  const close = useCallback(() => {
    if (editing && dirty) { setConfirm('discard'); return }
    if (editing) void finishEdit().then(onClose).catch(onError)
    else onClose()
  }, [editing, dirty, finishEdit, onClose, onError])
  const changeDraft = useCallback((value: string) => {
    if (value === draftRef.current) return
    setHistory((previous) => [...previous.slice(-99), draftRef.current])
    draftRef.current = value
    setDraft(value)
  }, [])
  const save = useCallback(async (asNew: boolean, skipWarning = false) => {
    if (!item || item.content === null || saving) return
    if (!skipWarning && item.type === 'url' && !isUrl(draft)) {
      setPendingNew(asNew)
      setConfirm('url')
      return
    }
    setSaving(true)
    try {
      const id = await window.whelf.saveEditedText({ id: item.id, expected: item.content, content: draft, asNew })
      if (id === null) return
      await finishEdit()
      onSaved(id)
    } catch (error) {
      onError(error)
    } finally {
      setSaving(false)
    }
  }, [item, draft, saving, finishEdit, onSaved, onError])
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (confirm) setConfirm(null)
        else close()
      } else if (editing && event.ctrlKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void save(event.shiftKey)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [editing, confirm, close, save])

  const copy = (text: string): void => { void window.whelf.copyPreviewText(text).catch(onError) }
  const beginEdit = (): void => {
    void window.whelf.setEditorActive(true).then(() => {
      setHistory([])
      setEditing(true)
      onEditingChange(true)
      return window.whelf.focusDock()
    }).catch(onError)
  }
  const transform = (operation: () => string): void => {
    try { changeDraft(operation()) } catch (error) { onError(error) }
  }
  const next = (direction: number): void => setIndex((previous) =>
    Math.max(0, Math.min((item?.assets?.length ?? 1) - 1, previous + direction)))

  return <section className={`preview ${editing ? 'editing' : ''}`} aria-label={editing ? 'Editor' : 'Preview'}
    onMouseEnter={() => window.whelf.setDockInteractive(true).catch(onError)}
    onMouseLeave={() => window.whelf.setDockInteractive(false).catch(onError)}>
    <header className="preview-header">
      <strong>{editing ? 'Edit' : 'Preview'} {item?.type ?? ''}</strong>
      {!editing && expires && <small>{expires}</small>}
      {!editing && item && item.type !== 'image' && item.type !== 'file' && item.content !== null &&
        <button onClick={beginEdit}>Edit</button>}
      <button onClick={close}>Close</button>
    </header>
    {editing && item ? <>
      <div className="editor-tools">
        <button onClick={() => transform(() => draft.trim())}>Trim</button>
        <button onClick={() => transform(() => draft.toUpperCase())}>UPPER</button>
        <button onClick={() => transform(() => draft.toLowerCase())}>lower</button>
        <button onClick={() => transform(() => titleCase(draft))}>Title Case</button>
        <button onClick={() => transform(() => JSON.stringify(JSON.parse(draft), null, 2))}>Format JSON</button>
        <button onClick={() => transform(() => cleanUrl(draft))}>Clean URL</button>
        <button disabled={!history.length} onClick={() => {
          const previous = history.at(-1)
          if (previous === undefined) return
          setHistory((values) => values.slice(0, -1))
          draftRef.current = previous
          setDraft(previous)
        }}>Undo</button>
      </div>
      <textarea aria-label="Editor content" value={draft} onChange={(event) => changeDraft(event.target.value)} />
      <div className="editor-actions">
        <button disabled={saving} onClick={() => void save(false)}>Save</button>
        <button disabled={saving} onClick={() => void save(true)}>Save as new</button>
        <button onClick={() => copy(draft)}>Copy</button>
        <button onClick={close}>Cancel</button>
      </div>
    </> : item && <div className="preview-body">
      {item.type === 'text' && <><pre className="preview-text">{item.content}</pre>
        <small>{item.content?.trim() ? item.content.trim().split(/\s+/).length : 0} words · {item.content?.length ?? 0} characters</small></>}
      {item.type === 'url' && item.content && <UrlPreview value={item.content} onOpen={() => window.whelf.openPreviewUrl(item.id).catch(onError)}
        onCopy={() => { try { copy(cleanUrl(item.content!)) } catch (error) { onError(error) } }} />}
      {item.type === 'color' && item.content && <>
        <div className="preview-color" style={{ backgroundColor: item.content }} />
        {colors ? <div className="color-values">{(['hex', 'rgb', 'hsl'] as const).map((format) =>
          <button key={format} onClick={() => copy(colors[format])}>{format.toUpperCase()}: {colors[format]}</button>)}</div>
          : <p>Color cannot be converted by this browser.</p>}
      </>}
      {item.type === 'image' && asset && <>
        {item.assets && item.assets.length > 1 && <PreviewStack assets={item.assets} selected={selected}
          onSelect={(id) => setSelected((previous) => {
            const next = new Set(previous)
            if (next.has(id)) next.delete(id); else next.add(id)
            return next
          })} onView={setIndex} />}
        <div className="image-preview"><img src={`whelf://asset/${asset.id}`} alt={asset.original_name}
          style={{ transform: `scale(${zoom})` }} onLoad={(event) => setDimensions({
            width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight
          })} onError={() => onError(new Error('Could not load image preview'))} /></div>
        <div className="preview-actions">
          <button onClick={() => setZoom(1)}>Fit</button>
          <button onClick={() => setZoom((value) => Math.max(.25, value - .25))}>−</button>
          <button onClick={() => setZoom((value) => Math.min(4, value + .25))}>+</button>
          <span>{dimensions ? `${dimensions.width} × ${dimensions.height}` : ''} · {asset.size_bytes} bytes</span>
        </div>
      </>}
      {item.type === 'file' && asset && <>
        {icon && <img className="file-preview-icon" src={icon} alt="" />}
        <strong>{asset.original_name}</strong><span>{asset.size_bytes} bytes</span>
        <span className="file-path">{asset.path}</span>
        <div className="preview-actions">
          <button onClick={() => window.whelf.openPreviewFile(asset.id).catch(onError)}>Open</button>
          <button onClick={() => window.whelf.showPreviewFile(asset.id).catch(onError)}>Show in folder</button>
        </div>
      </>}
      {item.assets && item.assets.length > 1 && <div className="preview-actions">
        <button disabled={index === 0} onClick={() => next(-1)}>Previous</button>
        <span>{index + 1} / {item.assets.length}</span>
        <button disabled={index === item.assets.length - 1} onClick={() => next(1)}>Next</button>
      </div>}
    </div>}
    {confirm && <div className="preview-confirm" role="dialog" aria-modal="true">
      {confirm === 'discard' ? <>
        <strong>Discard unsaved changes?</strong>
        <button onClick={() => setConfirm(null)}>Keep editing</button>
        <button onClick={() => void finishEdit().then(onClose).catch(onError)}>Discard</button>
      </> : <>
        <strong>This is not a valid URL. Save it as {classify(draft)}?</strong>
        <button onClick={() => setConfirm(null)}>Keep editing</button>
        <button onClick={() => { setConfirm(null); void save(pendingNew, true) }}>Save</button>
      </>}
    </div>}
  </section>
}

function PreviewStack({ assets, selected, onSelect, onView }: {
  assets: ItemAsset[]; selected: Set<number>; onSelect: (id: number) => void; onView: (index: number) => void
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const virtual = useVirtualizer({
    count: Math.ceil(assets.length / 4), getScrollElement: () => scroll.current,
    estimateSize: () => 50, overscan: 2
  })
  return <div className="preview-stack" ref={scroll}>
    <div className="preview-stack-inner" style={{ height: virtual.getTotalSize() }}>
      {virtual.getVirtualItems().map((row) => <div className="preview-stack-row" key={row.key}
        style={{ height: row.size, transform: `translateY(${row.start}px)` }}>
        {assets.slice(row.index * 4, row.index * 4 + 4).map((asset, offset) => <label key={asset.id}>
          <input type="checkbox" checked={selected.has(asset.id)} onChange={() => onSelect(asset.id)} />
          <button onClick={() => onView(row.index * 4 + offset)} aria-label={`View ${asset.original_name}`}>
            {asset.thumb_path && <img src={`whelf://thumbnail/${asset.id}`} alt="" />}
            <span>{asset.original_name}</span>
          </button>
        </label>)}
      </div>)}
    </div>
  </div>
}

function UrlPreview({ value, onOpen, onCopy }: { value: string; onOpen: () => void; onCopy: () => void }) {
  let url: URL | null = null
  try { url = new URL(value.startsWith('www.') ? `https://${value}` : value) } catch { url = null }
  return <>
    <strong>{url?.hostname ?? 'Invalid URL'}</strong>
    <span>{url?.pathname ?? ''}</span>
    <pre className="preview-text">{value}</pre>
    <div className="preview-actions"><button onClick={onOpen}>Open</button><button onClick={onCopy}>Copy clean link</button></div>
  </>
}
