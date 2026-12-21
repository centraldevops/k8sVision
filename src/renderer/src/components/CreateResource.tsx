import { useState } from 'react'
import Editor from '@monaco-editor/react'
import '../monaco'
import { fillTemplate, templateFor, TEMPLATES } from '../templates'
import { errorText, kube } from '../util'

interface Props {
  /** Tipo sugerido (o da tabela aberta), para começar pelo modelo certo. */
  kind?: string
  namespaces: string[]
  namespace: string
  onClose(): void
  onCreated(created: string[]): void
}

/** Diálogo "Novo recurso": modelo + editor YAML. Aceita vários documentos separados por ---. */
export function CreateResource({ kind, namespaces, namespace, onClose, onCreated }: Props) {
  const [ns, setNs] = useState(namespace || 'default')
  const [templateId, setTemplateId] = useState(templateFor(kind).id)
  const [text, setText] = useState(() => fillTemplate(templateFor(kind), namespace || 'default'))
  const [touched, setTouched] = useState(false)
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)

  const pickTemplate = (id: string) => {
    if (touched && !window.confirm('Trocar o modelo descarta o que você editou. Continuar?')) return
    const t = TEMPLATES.find((x) => x.id === id)!
    setTemplateId(id)
    setText(fillTemplate(t, ns))
    setTouched(false)
    setError(undefined)
  }

  const pickNs = (value: string) => {
    setNs(value)
    // Enquanto o modelo não foi editado, acompanha o namespace escolhido.
    if (!touched) setText(fillTemplate(TEMPLATES.find((x) => x.id === templateId)!, value))
  }

  const submit = async () => {
    setSaving(true)
    setError(undefined)
    try {
      const res = await kube().createYaml(text, ns)
      onCreated(res.created)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal import-modal" role="dialog" aria-label="Novo recurso">
        <div className="import-head">
          <h3>Novo recurso</h3>
          <button type="button" className="icon" onClick={onClose} title="Fechar">
            ✕
          </button>
        </div>
        <div className="import-row">
          <label className="grow">
            <span className="field-label">Modelo</span>
            <select value={templateId} onChange={(e) => pickTemplate(e.target.value)}>
              {TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label className="grow">
            <span className="field-label">Namespace padrão</span>
            <select value={ns} onChange={(e) => pickNs(e.target.value)}>
              {[...new Set(['default', ...namespaces, ns])].sort().map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        </div>
        <p className="small">
          Edite o YAML e clique em Criar. Dá para criar vários recursos de uma vez separando-os com <span className="mono">---</span>.
          Recursos sem namespace usam o namespace padrão acima.
        </p>
        <div className="import-editor">
          <Editor
            language="yaml"
            theme="kubora"
            value={text}
            onChange={(v) => {
              setText(v ?? '')
              setTouched(true)
            }}
            onMount={(editor) => editor.focus()}
            options={{ minimap: { enabled: false }, fontSize: 12, scrollBeyondLastLine: false, tabSize: 2, automaticLayout: true }}
          />
        </div>
        {error && <div className="error-box flush">{error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="primary" disabled={!text.trim() || saving} onClick={submit}>
            {saving ? 'Criando…' : 'Criar'}
          </button>
        </div>
      </div>
    </div>
  )
}
