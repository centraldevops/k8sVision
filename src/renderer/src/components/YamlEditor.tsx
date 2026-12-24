import { useEffect, useRef, useState } from 'react'
import Editor, { type OnMount } from '@monaco-editor/react'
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
  const editorRef = useRef<Parameters<OnMount>[0]>(null)
  const runFind = (replace: boolean) => {
    const ed = editorRef.current
    if (!ed) return
    ed.focus()
    void ed.getAction(replace ? 'editor.action.startFindReplaceAction' : 'actions.find')?.run()
  }
  const findButtons = (
    <span className="toolbar-right">
      <button title="Localizar (Ctrl+F)" onClick={() => runFind(false)}>
        Localizar
      </button>
      {!readOnly && (
        <button title="Localizar e substituir (Ctrl+H)" onClick={() => runFind(true)}>
          Substituir
        </button>
      )}
    </span>
  )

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
        {findButtons}
      </div>
      {error && <div className="error-box">{error}</div>}
      {original !== undefined && (
        <div className="editor-host">
          <Editor
            language="yaml"
            theme="kubora"
            value={text}
            onChange={(v) => setText(v ?? '')}
            onMount={(ed) => {
              editorRef.current = ed
            }}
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
