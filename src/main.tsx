import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import { ContextMenuPopup } from './ContextMenuPopup'
import { LabelPopup } from './LabelPopup'
import '@fontsource-variable/inter/standard.css'
import './tokens.css'
import './styles.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {new URLSearchParams(window.location.search).has('context-menu')
      ? <ContextMenuPopup />
      : new URLSearchParams(window.location.search).has('label-popup') ? <LabelPopup /> : <App />}
  </React.StrictMode>
)
