import type { Terminal } from '@xterm/xterm'

/**
 * Copiar e colar nos terminais (xterm). O app não tem menu Editar, então os atalhos do sistema
 * não chegam ao terminal: aqui eles são tratados à mão.
 * - Ctrl+C com texto selecionado, ou Ctrl+Shift+C: copia (sem seleção, Ctrl+C segue como interrupção)
 * - Ctrl+V, Ctrl+Shift+V ou Shift+Insert: cola
 * - Botão direito: copia a seleção; sem seleção, cola
 */
export function attachClipboard(term: Terminal, el: HTMLElement): () => void {
  const copy = (): boolean => {
    const text = term.getSelection()
    if (!text) return false
    void navigator.clipboard.writeText(text)
    term.clearSelection()
    return true
  }
  const paste = () =>
    void navigator.clipboard
      .readText()
      .then((text) => text && term.paste(text))
      .catch(() => undefined)

  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true
    const key = e.key.toLowerCase()
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey
    if (ctrl && key === 'c' && (e.shiftKey || term.hasSelection())) {
      copy()
      e.preventDefault()
      return false
    }
    if ((ctrl && key === 'v') || (e.shiftKey && key === 'insert')) {
      paste()
      e.preventDefault()
      return false
    }
    return true
  })
  const onContext = (e: MouseEvent) => {
    e.preventDefault()
    if (!copy()) paste()
    term.focus()
  }
  el.addEventListener('contextmenu', onContext)
  return () => el.removeEventListener('contextmenu', onContext)
}
