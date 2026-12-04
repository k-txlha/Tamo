import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { classify, isUrl } from '../shared/classify'
import type { Item } from '../shared/types'
import type { Preferences } from '../shared/settings'
import { cleanUrl, colorValues, previewHeading, titleCase } from './preview-utils'
import { retentionLabel } from './retention-label'

export function Preview({ itemId, initialAssetId, initialEditing = false, preferences, onClose, onError, onCopied, onEditingChange, onSaved }: {
  itemId: number
  initialAssetId?: number
  initialEditing?: boolean
  preferences: Preferences | null
  onClose: () => void
  onError: (reason: unknown) => void
  onCopied: () => void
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
  const [index, setIndex] = useState(0)
  const [icon, setIcon] = useState<string | null>(null)
  const draftRef = useRef(draft)
  draftRef.current = draft

  useEffect(() => {
    let active = true
    setItem(null)
    window.whelf.getItem(itemId).then(async (value) => {
      if (!active) return
      if (!value) throw new Error('Item no longer exists')
      const initialIndex = initialAssetId === undefined ? 0 : (value.assets ?? []).findIndex((asset) => asset.id === initialAssetId)
      if (initialIndex < 0) throw new Error('File no longer exists in the group')
      if (initialEditing) {
        if (value.type !== 'text' || value.content === null) throw new Error('Text no longer exists')
        await window.whelf.setEditorActive(true)
        if (!active) { await window.whelf.setEditorActive(false); return }
        setEditing(true)
        onEditingChange(true)
      }
      setItem(value)
      setDraft(value.content ?? '')
      setIndex(initialIndex)
      if (initialEditing) await window.whelf.focusDock()
    }).catch(onError)
    return () => { active = false }
  }, [itemId, initialAssetId, initialEditing, onError, onEditingChange])
  const asset = item?.assets?.[index]
  useEffect(() => {
    let active = true
    setIcon(null)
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

  const copy = (text: string): void => { void window.whelf.copyPreviewText(text).then(onCopied).catch(onError) }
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
  const heading = previewHeading(item, asset, editing, (item?.assets?.length ?? 0) > 1)

  return <section className={`preview ${editing ? 'editing' : ''}`} aria-label={editing ? 'Editor' : 'Preview'}
    onMouseEnter={() => window.whelf.setDockInteractive(true).catch(onError)}
    onMouseLeave={() => window.whelf.setDockInteractive(false).catch(onError)}>
    <header className="preview-header">
      <strong title={heading}>{heading}</strong>
      {!editing && expires && <small>{expires}</small>}
      {!editing && item && item.type !== 'image' && item.type !== 'file' && item.content !== null &&
        <button onClick={beginEdit}>Edit</button>}
      <button className="preview-close" onClick={close} aria-label="Close preview" title="Close"><X size="1rem" /></button>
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
      {item.type === 'image' && asset && <div className="image-preview-frame">
        <div className="image-preview" key={asset.id}>
          <img src={`whelf://asset/${asset.id}`} alt={asset.original_name}
            onError={() => onError(new Error('Could not load image preview'))} />
        </div>
        {item.assets && item.assets.length > 1 && <>
          <button className="image-nav previous" disabled={index === 0} onClick={() => next(-1)}
            aria-label="Previous image" title="Previous image"><ChevronLeft size="1.25rem" /></button>
          <button className="image-nav next" disabled={index === item.assets.length - 1} onClick={() => next(1)}
            aria-label="Next image" title="Next image"><ChevronRight size="1.25rem" /></button>
        </>}
      </div>}
      {item.type === 'file' && asset && <>
        {icon && <img className="file-preview-icon" src={icon} alt="" />}
        <strong>{asset.original_name}</strong><span>{asset.size_bytes} bytes</span>
        {(asset.storage === 'linked' || asset.original_path) && <span className="file-path">{asset.storage === 'linked' ? asset.path : asset.original_path}</span>}
        <div className="preview-actions">
          <button onClick={() => window.whelf.openPreviewFile(asset.id).catch(onError)}>Open</button>
          {(asset.storage === 'linked' || asset.original_path) && <button onClick={() => window.whelf.showPreviewFile(asset.id).catch(onError)}>Show in folder</button>}
        </div>
      </>}
      {item.type === 'file' && item.assets && item.assets.length > 1 && <div className="preview-actions">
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
