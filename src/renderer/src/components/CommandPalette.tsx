import { useEffect, useMemo, useRef, useState } from 'react'

export interface Command {
  id: string
  label: string
  /** Texto à direita (grupo, atalho ou origem). */
  hint?: string
  run(): void
}

/** Paleta de comandos (Ctrl+K ou Ctrl+Shift+P): busca por ações, recursos e clusters. */
export function CommandPalette({ commands, onClose }: { commands: Command[]; onClose(): void }) {
  const [q, setQ] = useState('')
  const [index, setIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const results = useMemo(() => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
    return commands.filter((c) => terms.every((t) => `${c.label} ${c.hint ?? ''}`.toLowerCase().includes(t))).slice(0, 60)
  }, [q, commands])

  useEffect(() => setIndex(0), [q])
  useEffect(() => {
    listRef.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index])

  const pick = (c?: Command) => {
    if (!c) return
    onClose()
    c.run()
  }

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          placeholder="Digite um comando, recurso ou cluster…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setIndex((i) => Math.min(results.length - 1, i + 1)))
            else if (e.key === 'ArrowUp') (e.preventDefault(), setIndex((i) => Math.max(0, i - 1)))
            else if (e.key === 'Enter') pick(results[index])
            else if (e.key === 'Escape') onClose()
          }}
        />
        <div className="palette-list" ref={listRef}>
          {results.map((c, i) => (
            <button key={c.id} className={i === index ? 'active' : ''} onMouseEnter={() => setIndex(i)} onClick={() => pick(c)}>
              <span className="ellipsis">{c.label}</span>
              {c.hint && <span className="muted small">{c.hint}</span>}
            </button>
          ))}
          {results.length === 0 && <div className="muted pad">Nada encontrado</div>}
        </div>
      </div>
    </div>
  )
}
