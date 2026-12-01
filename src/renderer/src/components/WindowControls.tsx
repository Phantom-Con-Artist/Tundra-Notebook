import { useEffect, useState } from 'react'

/** The app draws its own title bar; macOS keeps its native traffic lights. */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    void window.tundra.isMaximized().then(setMaximized)
    return window.tundra.onMaximized(setMaximized)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.maximized = String(maximized)
  }, [maximized])
  if (window.tundra.platform === 'darwin') return null
  return (
    <div className="window-controls">
      <button type="button" aria-label="Minimize" title="Minimize" onClick={() => window.tundra.windowAction('minimize')}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.5h8" /></svg>
      </button>
      <button
        type="button"
        aria-label={maximized ? 'Restore' : 'Maximize'}
        title={maximized ? 'Restore' : 'Maximize'}
        onClick={() => window.tundra.windowAction('maximize')}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          {maximized ? <path d="M4 4V2h6v6H8M2 4h6v6H2z" /> : <path d="M2.5 2.5h7v7h-7z" />}
        </svg>
      </button>
      <button type="button" className="window-close" aria-label="Close window" title="Close" onClick={() => window.tundra.windowAction('close')}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 2.5 7 7m0-7-7 7" /></svg>
      </button>
    </div>
  )
}
