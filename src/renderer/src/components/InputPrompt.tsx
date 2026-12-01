import { useState } from 'react'
import { guard } from '@renderer/lib/actions'
import { useActiveSessionId, useNotebookStore } from '@renderer/stores/notebook-store'

/** A running cell asked for input(). */
export function InputPrompt({ cellId }: { cellId: string }) {
  const sessionId = useActiveSessionId()
  const request = useNotebookStore((s) => (sessionId ? s.inputRequests[sessionId] : undefined))
  const [value, setValue] = useState('')
  if (!request || !sessionId || request.cellId !== cellId) return null
  return (
    <form
      className="input-prompt"
      onSubmit={(e) => {
        e.preventDefault()
        useNotebookStore.getState().clearInput(sessionId)
        setValue('')
        void guard(window.tundra.sendInputReply(sessionId, value))
      }}
    >
      <label>
        <span>{request.prompt || 'Input'}</span>
        <input
          className="input"
          autoFocus
          type={request.password ? 'password' : 'text'}
          value={value}
          autoComplete="off"
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <button type="submit" className="button primary">
        Send
      </button>
    </form>
  )
}
