import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'

interface DialogState {
  title: string
  message?: string
  input?: { value: string; type?: string }
  confirmLabel: string
  danger?: boolean
  resolve: (value: string | boolean | null) => void
}

interface DialogApi {
  confirm(opts: { title: string; message?: string; confirmLabel?: string; danger?: boolean }): Promise<boolean>
  prompt(opts: { title: string; message?: string; value?: string; type?: string; confirmLabel?: string }): Promise<string | null>
  notify(text: string, kind?: 'info' | 'error'): void
}

const Ctx = createContext<DialogApi | null>(null)

export function useDialog(): DialogApi {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('DialogProvider ausente')
  return ctx
}

export function DialogProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DialogState | null>(null)
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'info' | 'error' }[]>([])

  const confirm = useCallback<DialogApi['confirm']>(
    (o) =>
      new Promise((resolve) =>
        setState({ title: o.title, message: o.message, confirmLabel: o.confirmLabel ?? 'Confirmar', danger: o.danger, resolve: (v) => resolve(v === true) })
      ),
    []
  )

  const prompt = useCallback<DialogApi['prompt']>(
    (o) =>
      new Promise((resolve) =>
        setState({
          title: o.title,
          message: o.message,
          input: { value: o.value ?? '', type: o.type },
          confirmLabel: o.confirmLabel ?? 'OK',
          resolve: (v) => resolve(typeof v === 'string' ? v : null)
        })
      ),
    []
  )

  const notify = useCallback<DialogApi['notify']>((text, kind = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, text, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 4000)
  }, [])

  const close = (value: string | boolean | null) => {
    state?.resolve(value)
    setState(null)
  }

  return (
    <Ctx.Provider value={{ confirm, prompt, notify }}>
      {children}
      {state && (
        <div className="modal-backdrop" onMouseDown={() => close(null)}>
          <form
            className="modal"
            onMouseDown={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault()
              close(state.input ? state.input.value : true)
            }}
          >
            <h3>{state.title}</h3>
            {state.message && <p style={{ whiteSpace: 'pre-wrap' }}>{state.message}</p>}
            {state.input && (
              <input
                autoFocus
                type={state.input.type ?? 'text'}
                value={state.input.value}
                onChange={(e) => setState({ ...state, input: { ...state.input!, value: e.target.value } })}
              />
            )}
            <div className="modal-actions">
              <button type="button" onClick={() => close(null)}>
                Cancelar
              </button>
              <button type="submit" className={state.danger ? 'danger' : 'primary'} autoFocus={!state.input}>
                {state.confirmLabel}
              </button>
            </div>
          </form>
        </div>
      )}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  )
}
