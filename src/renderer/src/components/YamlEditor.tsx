import { useEffect, useState } from 'react'
import Editor from '@monaco-editor/react'
import '../monaco'
import type { ResourceRef } from '@shared/api'
import { errorText, kube } from '../util'
import { useDialog } from './Dialog'

export function YamlEditor({ refObj, onSaved, readOnly }: { refObj: ResourceRef; onSaved(): void; readOnly?: boolean }) {
  const [original, setOriginal] = useState<string>()
  const [text, setText] = useState('')
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const { notify } = useDialog()

  const load = async () => {
    try {
      const y = await kube().getYaml(refObj)
      setOriginal(y)
      setText(y)
      setError(undefined)
    } catch (err) {
      setError(errorText(err))
    }
  }

  useEffect(() => {
    void load()
  }, [refObj.apiVersion, refObj.kind, refObj.namespace, refObj.name])

  const save = async () => {
    setSaving(true)
    try {
      await kube().applyYaml(text)
      notify(`${refObj.kind} ${refObj.name} atualizado`)
      await load()
      onSaved()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  const dirty = original !== undefined && text !== original

  return (
    <div className="yaml">
      <div className="toolbar small">
        {readOnly ? (
          <>
            <button
              onClick={() =>
                navigator.clipboard.writeText(text).then(
                  () => notify('YAML copiado'),
                  () => notify('Não foi possível copiar', 'error')
                )
              }
            >
              Copiar
            </button>
            <button onClick={load}>Recarregar</button>
            <span className="muted">Somente leitura. Para alterar, use Editar.</span>
          </>
        ) : (
          <>
            <button className="primary" disabled={!dirty || saving} onClick={save}>
              {saving ? 'Salvando…' : 'Salvar e aplicar'}
            </button>
            <button disabled={!dirty} onClick={() => setText(original ?? '')}>
              Descartar
            </button>
            <button onClick={load}>Recarregar</button>
            {dirty && <span className="muted">Alterações não salvas</span>}
          </>
        )}
      </div>
      {error && <div className="error-box">{error}</div>}
      {original !== undefined && (
        <div className="editor-host">
          <Editor
            language="yaml"
            theme="kubora"
            value={text}
            onChange={(v) => setText(v ?? '')}
            options={{
              readOnly: !!readOnly,
              minimap: { enabled: false },
              fontSize: 13,
              scrollBeyondLastLine: false,
              tabSize: 2,
              automaticLayout: true
            }}
          />
        </div>
      )}
    </div>
  )
}
