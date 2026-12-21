import { useEffect, useRef, useState } from 'react'
import Editor from '@monaco-editor/react'
import '../monaco'
import type { KubeconfigPreview } from '@shared/api'
import { errorText, kube } from '../util'

export interface ImportRequest {
  mode: 'paste' | 'file'
  text: string
  label: string
  origin?: string
}

interface Props {
  request: ImportRequest
  onClose(): void
  onImported(result: { added: number; activated?: string; warnings: string[]; label: string }): void
}

const PLACEHOLDER = `# Cole aqui o conteúdo do kubeconfig, por exemplo:
# apiVersion: v1
# kind: Config
# clusters:
# - name: meu-cluster
#   cluster:
#     server: https://10.0.0.1:6443
#     certificate-authority-data: LS0tLS1CRUdJTi...
# users:
# - name: admin
#   user:
#     client-certificate-data: LS0tLS1CRUdJTi...
#     client-key-data: LS0tLS1CRUdJTi...
# contexts:
# - name: admin@meu-cluster
#   context: { cluster: meu-cluster, user: admin }
# current-context: admin@meu-cluster
`

/** Diálogo "Adicionar clusters": editor YAML com validação ao vivo e prévia dos contextos. */
export function ImportKubeconfig({ request, onClose, onImported }: Props) {
  const [text, setText] = useState(request.text)
  const [label, setLabel] = useState(request.label)
  const [labelTouched, setLabelTouched] = useState(!!request.label)
  const [origin, setOrigin] = useState(request.origin)
  const [preview, setPreview] = useState<KubeconfigPreview>()
  const [error, setError] = useState<string>()
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const seq = useRef(0)

  const isPlaceholder = !text.trim()

  // Valida no processo principal (mesmo código da importação) a cada pausa na digitação.
  useEffect(() => {
    const n = ++seq.current
    if (isPlaceholder) {
      setPreview(undefined)
      setError(undefined)
      return
    }
    setChecking(true)
    const t = setTimeout(() => {
      kube()
        .inspectKubeconfig(text)
        .then((p) => {
          if (n !== seq.current) return
          setPreview(p)
          setError(undefined)
          if (!labelTouched) setLabel(p.contexts[0]?.cluster ?? '')
        })
        .catch((err) => {
          if (n !== seq.current) return
          setPreview(undefined)
          setError(errorText(err))
        })
        .finally(() => n === seq.current && setChecking(false))
    }, 350)
    return () => clearTimeout(t)
  }, [text])

  const pickFile = async () => {
    try {
      const f = await kube().pickKubeconfigFile()
      if (!f) return
      setText(f.text)
      setOrigin(f.path)
      if (!labelTouched) setLabel(f.name)
    } catch (err) {
      setError(errorText(err))
    }
  }

  const pasteClipboard = async () => {
    try {
      const clip = await navigator.clipboard.readText()
      if (clip.trim()) setText(clip)
      else setError('A área de transferência está vazia.')
    } catch {
      setError('Não consegui ler a área de transferência. Clique no editor e use Ctrl+V.')
    }
  }

  const submit = async () => {
    setSaving(true)
    try {
      const finalLabel = label.trim() || preview?.contexts[0]?.cluster || 'Kubeconfig importado'
      const res = await kube().importKubeconfig(text, { label: finalLabel, origin })
      onImported({ ...res, label: finalLabel })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal import-modal" role="dialog" aria-label="Adicionar clusters">
        <div className="import-head">
          <h3>{request.mode === 'file' ? 'Adicionar kubeconfig de um arquivo' : 'Adicionar kubeconfig colando o texto'}</h3>
          <button type="button" className="icon" onClick={onClose} title="Fechar">
            ✕
          </button>
        </div>
        <p>
          Os clusters ficam guardados no armazenamento do K8sVision. O arquivo <span className="mono">~/.kube/config</span> não é alterado.
        </p>
        <div className="import-row">
          <label className="grow">
            <span className="field-label">Nome do grupo na barra lateral</span>
            <input
              value={label}
              placeholder="ex.: Produção"
              onChange={(e) => {
                setLabel(e.target.value)
                setLabelTouched(true)
              }}
            />
          </label>
          {request.mode === 'file' ? (
            <button type="button" onClick={pickFile}>
              {origin ? 'Escolher outro arquivo…' : 'Escolher arquivo…'}
            </button>
          ) : (
            <button type="button" onClick={pasteClipboard}>
              Colar da área de transferência
            </button>
          )}
        </div>
        {origin && <div className="muted small mono ellipsis" title={origin}>{origin}</div>}
        <div className="import-editor">
          {!text && <pre className="import-placeholder">{PLACEHOLDER}</pre>}
          <Editor
            language="yaml"
            theme="kubora"
            value={text}
            onChange={(v) => setText(v ?? '')}
            onMount={(editor) => {
              if (request.mode === 'paste' && !request.text) editor.focus()
            }}
            options={{
              minimap: { enabled: false },
              fontSize: 12,
              scrollBeyondLastLine: false,
              tabSize: 2,
              automaticLayout: true,
              wordWrap: 'on',
              renderValidationDecorations: 'off'
            }}
          />
        </div>
        <div className="import-status">
          {isPlaceholder ? (
            <span className="muted">Aguardando o conteúdo do kubeconfig.</span>
          ) : checking && !preview && !error ? (
            <span className="muted">Validando…</span>
          ) : error ? (
            <div className="error-box flush">{error}</div>
          ) : preview ? (
            <>
              <div className="ok">
                ✓ {preview.contexts.length} contexto(s) encontrado(s){checking ? ' · validando…' : ''}
              </div>
              <ul className="import-list">
                {preview.contexts.map((c) => (
                  <li key={c.name}>
                    <strong>{c.name}</strong>
                    {c.name === preview.currentContext && <span className="chip">atual</span>}
                    <span className="muted"> · {c.server ?? 'sem server'} · autenticação: {c.auth}</span>
                  </li>
                ))}
              </ul>
              {preview.warnings.map((w) => (
                <div key={w} className="warn small">
                  ⚠ {w}
                </div>
              ))}
            </>
          ) : null}
        </div>
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="primary" disabled={!preview || !!error || saving || checking} onClick={submit}>
            {saving ? 'Adicionando…' : 'Adicionar clusters'}
          </button>
        </div>
      </div>
    </div>
  )
}
