import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/schibsted-grotesk'
import './prefs'
import './styles.css'
import { App } from './App'
import { checkCapabilities } from './capabilities'
import { registerServiceWorker } from './offline'
import { getPrefs, setPrefs } from './prefs'
import { fullEngine } from './services'
import { UnsupportedBrowser } from './UnsupportedBrowser'

const missing = checkCapabilities()

if (missing.length > 0) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <UnsupportedBrowser missing={missing} />
    </StrictMode>,
  )
} else {
  // The browser may have cleared the downloaded engine: fall back to the standard one rather than fail.
  if (getPrefs().engine === 'accurate') {
    void (fullEngine?.installed() ?? Promise.resolve(false)).then(
      (ok) => ok || setPrefs({ engine: 'standard' }),
    )
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )

  registerServiceWorker()
}
