import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './styles/tokens.css'
import './styles/components.css'
import './styles/screens.css'
import App from './App.jsx'
import { registerOfflineAppShell } from './pwa/registerServiceWorker.js'

registerOfflineAppShell()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
