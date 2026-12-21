import { useEffect, useState } from 'react'
import { errorText, kube } from '../util'

type State = Awaited<ReturnType<ReturnType<typeof kube>['getSystemKubeconfig']>>

/** Preferência: ler ou não o kubeconfig do sistema (~/.kube/config). Desligado por padrão. */
export function ClusterPrefs({ onChanged }: { onChanged?: () => void }) {
  const [state, setState] = useState<State>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const load = () =>
    kube()
      .getSystemKubeconfig()
      .then(setState)
      .catch((err) => setError(errorText(err)))
  useEffect(() => {
    void load()
  }, [])
  const toggle = async () => {
    if (!state) return
    setBusy(true)
    setError(undefined)
    try {
      await kube().setSystemKubeconfig(!state.enabled)
      await load()
      onChanged?.()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="prefs">
      <h2>Clusters</h2>
      <section>
        <div className="prefs-head">
          <h3>Kubeconfig deste computador</h3>
          {state && (
            <button className={`switch ${state.enabled ? 'on' : ''}`} onClick={() => void toggle()} disabled={busy} aria-pressed={state.enabled} title={state.enabled ? 'Desligar' : 'Ligar'}>
              <span />
            </button>
          )}
        </div>
        <p className="muted">
          Por padrão o K8sVision começa vazio e mostra só os clusters que você importa. Ligue esta opção para listar também os clusters do
          kubeconfig padrão do computador (o mesmo usado pelo kubectl e pelo Lens), no grupo “Sistema”.
        </p>
        {state && (
          <ul className="muted small">
            {state.paths.map((p) => (
              <li key={p.path}>
                <code>{p.path}</code> {p.exists ? '' : '(não existe neste computador)'}
              </li>
            ))}
          </ul>
        )}
        {error && <div className="error-box">{error}</div>}
      </section>
    </div>
  )
}
