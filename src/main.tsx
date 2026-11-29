import React from 'react'
import ReactDOM from 'react-dom/client'
import './styles.css'

function App() {
  return (
    <main className="foundation">
      <div className="mark" aria-hidden="true">W</div>
      <h1>Whelf</h1>
      <p>Foundation ready</p>
    </main>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
