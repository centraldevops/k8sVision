/**
 * Seletor de namespaces do topo: marque quantos quiser. Nenhum marcado = todos os namespaces.
 * Digitar no campo filtra a lista; Enter marca o primeiro resultado.
 */
import { useEffect, useMemo, useRef, useState } from 'react'

interface Props {
  namespaces: string[]
  selected: string[]
  onChange(next: string[]): void
}

export function NamespacePicker({ namespaces, selected, onChange }: Props) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])
  useEffect(() => {
    if (open) input.current?.focus()
    else setQ('')
  }, [open])

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    const list = t ? namespaces.filter((n) => n.toLowerCase().includes(t)) : namespaces
    // Os marcados primeiro, para ficarem à vista.
    return [...list.filter((n) => selected.includes(n)), ...list.filter((n) => !selected.includes(n))]
  }, [namespaces, selected, q])

  const toggle = (n: string) => onChange(selected.includes(n) ? selected.filter((x) => x !== n) : [...selected, n])
  const summary = selected.length === 0 ? 'Todos os namespaces' : selected[0]

  return (
    <div className="ns-multi" ref={box}>
      <span className="ns-label">Namespace</span>
      <button className={`ns-trigger ${open ? 'open' : ''}`} onClick={() => setOpen(!open)} title={selected.length ? selected.join('\n') : 'Todos os namespaces'}>
        <span className="ellipsis">{summary}</span>
        {selected.length > 1 && <span className="ns-more">+{selected.length - 1}</span>}
        <span className="ns-caret">▾</span>
      </button>
      {open && (
        <div className="ns-pop">
          <input
            ref={input}
            className="search"
            placeholder="Buscar namespace…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && shown[0]) {
                toggle(shown[0])
                setQ('')
              }
            }}
          />
          <div className="ns-list">
            {!q && (
              <label className="ns-item all">
                <input type="checkbox" checked={selected.length === 0} onChange={() => onChange([])} />
                Todos os namespaces
              </label>
            )}
            {shown.map((n) => (
              <label key={n} className={`ns-item ${selected.includes(n) ? 'on' : ''}`}>
                <input type="checkbox" checked={selected.includes(n)} onChange={() => toggle(n)} />
                <span className="ellipsis">{n}</span>
              </label>
            ))}
            {shown.length === 0 && <div className="muted small ns-empty">Nenhum namespace com “{q}”</div>}
          </div>
          <div className="ns-foot">
            <span className="muted small">{selected.length ? `${selected.length} marcado${selected.length > 1 ? 's' : ''}` : 'Mostrando todos'}</span>
            <button className="linkish small" disabled={!selected.length} onClick={() => onChange([])}>
              Limpar
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
