// Textos do editor em português; precisa vir antes do Monaco.
import 'monaco-editor/nls/lang/pt-br'
import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/languages/definitions/yaml/register'
// editor.api não traz as contribuições: a busca (Ctrl+F / Ctrl+H) precisa ser importada,
// junto com a fonte de ícones (codicon) que os botões da caixa de busca usam.
import 'monaco-editor/editor/contrib/find/browser/findController'
import 'monaco-editor/features/codicon/register'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'

// Monaco empacotado localmente (sem CDN), para funcionar offline.
self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
loader.config({ monaco })

monaco.editor.defineTheme('kubora', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: { 'editor.background': '#0b1015' }
})
