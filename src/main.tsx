import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { initializeAppearance } from './components/AppearanceControls'
import './index.css'

initializeAppearance()

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(error => console.warn('No se pudo activar el acceso sin conexión.', error))
  })
}
if (navigator.storage?.persist) {
  void navigator.storage.persist().catch(() => false)
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
