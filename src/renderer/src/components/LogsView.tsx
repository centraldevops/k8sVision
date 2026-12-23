import { useEffect, useMemo, useRef, useState } from 'react'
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
    return q ? lines.filter((l) => l.toLowerCase().includes(q)) : lines
  }, [lines, filter])

  useEffect(() => {
    if (follow && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
  }, [visible, follow])

  const download = () => {
    const blob = new Blob([lines.join('\n')], { type: 'text/plain' })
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
        {visible.join('\n')}
      </pre>
    </div>
  )
}
