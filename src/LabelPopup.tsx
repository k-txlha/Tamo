import { useEffect, useState } from 'react'

export function LabelPopup() {
  const query = new URLSearchParams(window.location.search)
  const title = query.get('title') === 'Edit Label' ? 'Edit Label' : 'Add Label'
  const [value, setValue] = useState(query.get('value') ?? '')
  const [error, setError] = useState('')

  useEffect(() => {
    const theme = query.get('theme')
    if (theme === 'system' || theme === 'pitch-black' || theme === 'dark' || theme === 'light') {
      document.documentElement.dataset.theme = theme
    }
    const uiScale = query.get('uiScale')
    if (uiScale === 'compact' || uiScale === 'default' || uiScale === 'large') document.documentElement.dataset.uiScale = uiScale
    const accent = query.get('accent')
    if (accent) document.documentElement.style.setProperty('--accent', accent)

    const dismissOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      window.contextMenu.dismiss().catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : 'Could not close the label editor')
      })
    }
    window.addEventListener('keydown', dismissOnEscape)
    return () => window.removeEventListener('keydown', dismissOnEscape)
  }, [])

  const submit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    window.contextMenu.submitLabel(value).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : 'Could not save the label')
    })
  }

  return <main className="label-popup-window">
    <form className="comment-popover label-popup" role="dialog" aria-labelledby="label-popup-title" onSubmit={submit}>
      <h1 id="label-popup-title">{title}</h1>
      <label>Label <input autoFocus maxLength={200} value={value}
        onChange={(event) => setValue(event.target.value)} /></label>
      <div className="comment-help"><span>Search finds it by these words.</span><span>{value.length}/200</span></div>
      {error && <div role="alert" className="label-popup-error">{error}</div>}
      <div className="comment-actions">
        <button type="button" onClick={() => window.contextMenu.dismiss().catch((reason: unknown) => {
          setError(reason instanceof Error ? reason.message : 'Could not close the label editor')
        })}>Cancel</button>
        <button type="submit">Save</button>
      </div>
    </form>
  </main>
}