import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-arabic'
import './index.css'
import './i18n'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import App from './app/App'
import { startQueryCache } from './app/queryClient'
import { applyAppearance, watchSystemMode } from './app/theme'

// Service worker: caches the app shell so the PWA opens offline. Updates apply on next load.
registerSW({ immediate: true })

// Saved accent colour and light/dark mode, applied before the first paint.
applyAppearance()
watchSystemMode()

// Data saved for offline use is restored before the first render (so the till opens offline).
void startQueryCache().finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
)
