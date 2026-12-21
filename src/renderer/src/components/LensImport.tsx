import { useEffect, useState } from 'react'
import type { KubeconfigPreview } from '@shared/api'
import { errorText, kube } from '../util'

type Found = { path: string; file: string; preview?: KubeconfigPreview; error?: string; imported?: string }

const hostOf = (url?: string) => {
  try {
    return url ? new URL(url).host : ''
  } catch {
    return url ?? ''
  }
}

/** Lista os kubeconfigs que o Lens guardou neste computador e importa os escolhidos. */
export function LensImport({ onClose, onImported }: { onClose(): void; onImported(count: number): void }) {
  const [items, setItems] = useState<Found[]>()
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    kube()
      .findLensKubeconfigs()
      .then(setItems)
      .catch((e) => (setError(errorText(e)), setItems([])))
  }, [])

  const defaultLabel = (f: Found) => {
    const c = f.preview?.contexts[0]
    return c ? `${c.name} (${hostOf(c.server)})` : f.file
  }

  const toggle = (f: Found) => {
    const next = { ...picked }
    if (f.path in next) delete next[f.path]
    else next[f.path] = defaultLabel(f)
    setPicked(next)
  }

  const submit = async () => {
    setSaving(true)
    setError(undefined)
    let count = 0
    try {
      for (const [path, label] of Object.entries(picked)) {
        await kube().importLensKubeconfig(path, label)
        count++
      }
      onImported(count)
    } catch (err) {
      setError(`${count ? `${count} importado(s). ` : ''}${errorText(err)}`)
    } finally {
      setSaving(false)
    }
  }

  const usable = (items ?? []).filter((f) => f.preview)
  const broken = (items ?? []).filter((f) => !f.preview)

  return (
    <div className="modal-backdrop">
      <div className="modal import-modal" role="dialog" aria-label="Importar do Lens">
        <div className="import-head">
          <h3>Importar clusters do Lens</h3>
          <button type="button" className="icon" onClick={onClose} title="Fechar">
            ✕
          </button>
        </div>
        <p>
          Kubeconfigs que o Lens guardou neste computador. Escolha os que quer trazer: o K8sVision guarda uma cópia própria e não altera os
          arquivos do Lens.
        </p>
        <div className="lens-list">
          {!items && <div className="muted pad">Procurando…</div>}
          {items && usable.length === 0 && <div className="muted pad">Nenhum kubeconfig do Lens encontrado.</div>}
          {usable.map((f) => {
            const on = f.path in picked
            return (
              <div key={f.path} className={`lens-item ${on ? 'on' : ''}`}>
                <label className="lens-main">
                  <input type="checkbox" checked={on} onChange={() => toggle(f)} disabled={!!f.imported} />
                  <div>
                    <div>
                      <strong>{f.preview!.contexts.map((c) => c.name).join(', ')}</strong>
                      {f.imported && <span className="chip">já importado como "{f.imported}"</span>}
                    </div>
                    <div className="muted small mono">{[...new Set(f.preview!.contexts.map((c) => c.server))].join(', ')}</div>
                    <div className="muted small">autenticação: {[...new Set(f.preview!.contexts.map((c) => c.auth))].join(', ')}</div>
                  </div>
                </label>
                {on && (
                  <input
                    className="lens-label"
                    value={picked[f.path]}
                    onChange={(e) => setPicked({ ...picked, [f.path]: e.target.value })}
                    title="Nome do grupo na barra lateral"
                  />
                )}
              </div>
            )
          })}
          {broken.length > 0 && <div className="muted small pad-x">{broken.length} arquivo(s) do Lens não puderam ser lidos e foram ignorados.</div>}
        </div>
        {error && <div className="error-box flush">{error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="primary" disabled={!Object.keys(picked).length || saving} onClick={submit}>
            {saving ? 'Importando…' : `Importar ${Object.keys(picked).length || ''}`}
          </button>
        </div>
      </div>
    </div>
  )
}
