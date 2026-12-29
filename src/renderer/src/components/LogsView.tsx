import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { KubeObject } from '@shared/resources'
import { errorText, kube } from '../util'

const MAX_LINES = 10000

export function containersOf(pod: KubeObject): string[] {
  return [...(pod.spec?.initContainers ?? []), ...(pod.spec?.containers ?? [])].map((c: any) => c.name)
}

export function LogsView({ pod, container: chosen, onContainer }: { pod: KubeObject; container?: string; onContainer?(c: string): void }) {
  const containers = containersOf(pod)
  const [container, setOwn] = useState<string>(chosen ?? pod.spec?.containers?.[0]?.name ?? containers[0])
  useEffect(() => {
    if (chosen && chosen !== container) setOwn(chosen)
  }, [chosen])
  const setContainer = (c: string) => (setOwn(c), onContainer?.(c))
  const [previous, setPrevious] = useState(false)
  const [timestamps, setTimestamps] = useState(false)
  const [follow, setFollow] = useState(true)
  const [filter, setFilter] = useState('')
  const [lines, setLines] = useState<string[]>([])
  const [status, setStatus] = useState<string>('Conectando…')
  const boxRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    // O id é criado aqui para que as primeiras linhas, que chegam antes da resposta, já sejam aceitas.
    const id = crypto.randomUUID()
    let partial = ''
    let alive = true
    setLines([])
    setStatus('Conectando…')
    const offData = kube().onLogs((sid, chunk) => {
      if (sid !== id) return
      const parts = (partial + chunk).split('\n')
      partial = parts.pop() ?? ''
      setLines((prev) => {
        const next = prev.concat(parts)
        return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next
      })
    })
    const offEnd = kube().onLogsEnd((sid, err) => {
      if (sid !== id) return
      if (partial) setLines((prev) => [...prev, partial])
      setStatus(err ? `Erro: ${err}` : 'Stream encerrado')
    })
    kube()
      .startLogs({ id, namespace: pod.metadata.namespace!, pod: pod.metadata.name, container, previous, timestamps })
      .then(() => alive && setStatus(previous ? 'Logs da execução anterior' : 'Ao vivo'))
      .catch((err) => alive && setStatus(`Erro: ${errorText(err)}`))
    return () => {
      alive = false
      offData()
      offEnd()
      void kube().stopLogs(id)
    }
  }, [pod.metadata.namespace, pod.metadata.name, container, previous, timestamps])

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? lines.filter((l) => stripAnsi(l).toLowerCase().includes(q)) : lines
  }, [lines, filter])

  useEffect(() => {
    if (follow && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
  }, [visible, follow])

  const download = () => {
    const blob = new Blob([lines.map(stripAnsi).join('\n')], { type: 'text/plain' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `${pod.metadata.name}-${container}.log`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <div className="logs">
      <div className="toolbar small">
        <select value={container} onChange={(e) => setContainer(e.target.value)}>
          {containers.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={previous} onChange={(e) => setPrevious(e.target.checked)} /> Anterior
        </label>
        <label>
          <input type="checkbox" checked={timestamps} onChange={(e) => setTimestamps(e.target.checked)} /> Horários
        </label>
        <label>
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Seguir
        </label>
        <input className="search" placeholder="Buscar nos logs…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button onClick={() => setLines([])}>Limpar</button>
        <button onClick={download}>Baixar</button>
        <span className="muted">{status}</span>
      </div>
      <pre ref={boxRef} className="log-box">
        {visible.map((l, i) => (
          <AnsiLine key={i} text={l} />
        ))}
      </pre>
    </div>
  )
}

/** Códigos de cor e estilo do terminal (ANSI/SGR) e outras sequências de escape. */
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g
export const stripAnsi = (s: string) => s.replace(ANSI_RE, '')

const ANSI_COLORS = ['#6b7280', '#f87171', '#4ade80', '#facc15', '#60a5fa', '#c084fc', '#22d3ee', '#e5e7eb']
const ANSI_BRIGHT = ['#9ca3af', '#fca5a5', '#86efac', '#fde047', '#93c5fd', '#d8b4fe', '#67e8f9', '#ffffff']

/** Uma linha de log com as cores do terminal aplicadas (os códigos não aparecem como texto). */
function AnsiLine({ text }: { text: string }) {
  if (!text.includes('\x1b')) return <>{text + '\n'}</>
  const out: ReactNode[] = []
  let style: { color?: string; fontWeight?: number; opacity?: number } = {}
  let last = 0
  let k = 0
  const push = (t: string) => t && out.push(Object.keys(style).length ? <span key={k++} style={{ ...style }}>{t}</span> : t)
  for (const m of text.matchAll(ANSI_RE)) {
    push(text.slice(last, m.index))
    last = m.index! + m[0].length
    if (!m[0].endsWith('m')) continue
    const codes = m[0].slice(2, -1).split(';').map((c) => Number(c || 0))
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]
      if (c === 0) style = {}
      else if (c === 1) style = { ...style, fontWeight: 700 }
      else if (c === 2) style = { ...style, opacity: 0.7 }
      else if (c === 22) style = { ...style, fontWeight: undefined, opacity: undefined }
      else if (c >= 30 && c <= 37) style = { ...style, color: ANSI_COLORS[c - 30] }
      else if (c >= 90 && c <= 97) style = { ...style, color: ANSI_BRIGHT[c - 90] }
      else if (c === 39) style = { ...style, color: undefined }
      else if ((c === 38 || c === 48) && codes[i + 1] === 5) i += 2
      else if ((c === 38 || c === 48) && codes[i + 1] === 2) i += 4
    }
    style = Object.fromEntries(Object.entries(style).filter(([, v]) => v !== undefined))
  }
  push(text.slice(last))
  out.push('\n')
  return <>{out}</>
}
