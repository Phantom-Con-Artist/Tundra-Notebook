import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource-variable/ysabeau-office/wght.css'
import '@fontsource-variable/ysabeau-office/wght-italic.css'
import '@fontsource/commit-mono/400.css'
import '@fontsource/commit-mono/400-italic.css'
import '@fontsource/commit-mono/500.css'
import App from './App'
import { restoreSizes } from './lib/panel-size'
import './index.css'

document.documentElement.dataset.platform = window.tundra.platform

restoreSizes()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
