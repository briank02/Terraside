import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.tsx'
import './index.css'

async function start() {
  if (import.meta.env.PROD && !localStorage.getItem('legacyPreferencesMigrated')) {
    try {
      const legacy = await window.api.readLegacyPreferences()
      if (legacy) {
        for (const [key, value] of legacy) {
          if (localStorage.getItem(key) === null) localStorage.setItem(key, value)
        }
        localStorage.setItem('legacyPreferencesMigrated', 'true')
      }
    } catch (error) {
      console.error('Could not migrate saved preferences', error)
    }
  }

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

void start()
