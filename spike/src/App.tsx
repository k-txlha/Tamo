import { useEffect, useRef, useState } from 'react'

function App() {
  const [dropped, setDropped] = useState('')
  const [dragText, setDragText] = useState('Whelf text from a spike')
  const [filePaths, setFilePaths] = useState<string[]>([])
  const dockRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = dockRef.current
    if (!el) return

    const onEnter = () => void window.whelf.interactive(true)
    const onLeave = () => void window.whelf.interactive(false)
    el.addEventListener('mouseenter', onEnter)
    el.addEventListener('mouseleave', onLeave)

    return () => {
      el.removeEventListener('mouseenter', onEnter)
      el.removeEventListener('mouseleave', onLeave)
    }
  }, [])

  const onDragStartText = (event: React.DragEvent<HTMLButtonElement>) => {
    event.dataTransfer.setData('text/plain', dragText)
    event.dataTransfer.effectAllowed = 'copy'
  }

  const onNativeDrag = () => {
    window.whelf.startDragFiles(
      filePaths.length ? filePaths : ['Whelf first native file', 'Whelf second native file']
    )
  }

  const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const files = Array.from(event.dataTransfer.files)
    if (files.length) {
      void window.whelf.dropFiles(files).then((paths) => setDropped(paths.join('\n')))
      return
    }
    const text = event.dataTransfer.getData('text/plain')
    if (text) setDropped(text)
  }

  return (
    <main
      className="dock"
      ref={dockRef}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      <div className="header">
        <strong>Whelf</strong>
        <button type="button" onClick={() => window.whelf.close()}>
          Close
        </button>
      </div>

      <section className="controls">
        <label>
          Text
          <input value={dragText} onChange={(event) => setDragText(event.target.value)} />
        </label>
        <button type="button" draggable onDragStart={onDragStartText} onDoubleClick={() => void window.whelf.pasteText(dragText)}>
          HTML5 drag text
        </button>
        <button type="button" onClick={onNativeDrag}>
          Start native file drag
        </button>
        <button type="button" onClick={() => void window.whelf.pasteText(dragText)}>
          Paste text
        </button>
      </section>

      <section className="drop">
        <strong>Drop files or text here</strong>
        {dropped && <pre>{dropped}</pre>}
        {filePaths.length > 0 && <pre>{filePaths.join('\n')}</pre>}
      </section>
    </main>
  )
}

export default App
