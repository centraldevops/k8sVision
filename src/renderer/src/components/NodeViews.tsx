import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { age, phaseTone, podPhase, type KubeObject } from '@shared/resources'
import { errorText, formatBytes, formatCores, kube, parseCpu, parseMemory } from '../util'
import type { NodeMemoryReport, PodMetric } from '@shared/api'
import { useDialog } from './Dialog'

type TopRow = { pod: KubeObject; cpu: number; memory: number }

/**
 * Pods que mais consomem CPU ou memória no nó, pelo metrics-server, com a fatia de cada um
 * no que o nó tem alocável. Atualiza a cada 15 s. Clicar abre o pod.
 */
export function NodeTopPods({ node, onOpenPod }: { node: KubeObject; onOpenPod?(pod: KubeObject): void }) {
  const name = node.metadata.name
  const [rows, setRows] = useState<TopRow[]>()
  const [error, setError] = useState<string>()
  const [by, setBy] = useState<'cpu' | 'memory'>('cpu')
  const [all, setAll] = useState(false)
  const [nodeUse, setNodeUse] = useState<{ cpu: number; memory: number }>()
  const capCpu = parseCpu(node.status?.allocatable?.cpu) ?? 0
  const capMem = parseMemory(node.status?.allocatable?.memory) ?? 0

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const [pods, metrics, nodes] = await Promise.all([kube().podsOnNode(name), kube().podMetrics(), kube().nodeMetrics()])
        const nm = nodes.find((n) => n.name === name)
        const byKey = new Map<string, PodMetric>(metrics.map((m) => [`${m.namespace}/${m.name}`, m]))
        const list = pods
          .map((p) => {
            const m = byKey.get(`${p.metadata.namespace}/${p.metadata.name}`)
            return m ? { pod: p, cpu: m.cpu, memory: m.memory } : null
          })
          .filter((r): r is TopRow => r !== null)
        if (!alive) return
        setRows(list)
        setNodeUse(nm ? { cpu: nm.cpu, memory: nm.memory } : undefined)
        setError(undefined)
      } catch (err) {
        if (alive) setError(errorText(err))
      }
    }
    load()
    const timer = setInterval(load, 15000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [name])

  if (error) return <div className="top-pods muted small">Consumo dos pods indisponível: {error}</div>
  if (!rows) return <div className="top-pods muted small">Carregando consumo dos pods…</div>

  const sorted = [...rows].sort((a, b) => b[by] - a[by])
  const shown = all ? sorted : sorted.slice(0, 10)
  const cap = by === 'cpu' ? capCpu : capMem
  const total = rows.reduce((n, r) => n + r[by], 0)
  const fmt = (r: TopRow) => (by === 'cpu' ? formatCores(r.cpu) : formatBytes(r.memory))

  return (
    <div className="top-pods">
      <div className="top-pods-head">
        <h3>Pods que mais consomem</h3>
        <div className="seg small" role="tablist">
          <button className={by === 'cpu' ? 'on' : ''} onClick={() => setBy('cpu')}>
            CPU
          </button>
          <button className={by === 'memory' ? 'on' : ''} onClick={() => setBy('memory')}>
            Memória
          </button>
        </div>
      </div>
      <div className="muted small">
        {rows.length} pod(s) com métricas · somam {by === 'cpu' ? formatCores(total) : formatBytes(total)}
        {cap > 0 ? ` de ${by === 'cpu' ? formatCores(cap) : formatBytes(cap)} alocáveis (${Math.round((total / cap) * 100)}%)` : ''}
      </div>
      {nodeUse && (
        <div className="outside-pods small">
          {(() => {
            const used = by === 'cpu' ? nodeUse.cpu : nodeUse.memory
            const out = Math.max(0, used - total)
            const f = (n: number) => (by === 'cpu' ? formatCores(n) : formatBytes(n))
            return (
              <>
                Uso do nó <strong>{f(used)}</strong> · pods <strong>{f(total)}</strong> · fora dos pods{' '}
                <strong className={used > 0 && out / used > 0.5 ? 'warn-text' : ''}>
                  {f(out)}
                  {used > 0 ? ` (${Math.round((out / used) * 100)}% do uso)` : ''}
                </strong>
              </>
            )
          })()}
        </div>
      )}
      {rows.length === 0 && <div className="muted small">Sem métricas (o metrics-server está instalado?).</div>}
      <table className="compact clickable top-pods-table">
        <tbody>
          {shown.map((r, i) => {
            const pct = cap > 0 ? (r[by] / cap) * 100 : 0
            return (
              <tr key={r.pod.metadata.uid} onClick={() => onOpenPod?.(r.pod)} title={onOpenPod ? 'Abrir o pod' : undefined}>
                <td className="muted rank">{i + 1}</td>
                <td>
                  <div className="mono ellipsis">{r.pod.metadata.name}</div>
                  <div className="muted small">{r.pod.metadata.namespace}</div>
                </td>
                <td className="top-bar-cell">
                  <div className="top-bar">
                    <span className={pct >= 50 ? 'hot' : pct >= 25 ? 'warm' : ''} style={{ width: `${Math.min(100, Math.max(pct, 1))}%` }} />
                  </div>
                </td>
                <td className="num nowrap">{fmt(r)}</td>
                <td className="num muted nowrap">{cap > 0 ? `${pct < 1 ? pct.toFixed(1) : Math.round(pct)}%` : ''}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {sorted.length > 10 && (
        <button className="link small" onClick={() => setAll(!all)}>
          {all ? 'Mostrar só os 10 maiores' : `Mostrar todos (${sorted.length})`}
        </button>
      )}
      <NodeMemoryInspect node={name} />
    </div>
  )
}

/** Memória do host: processos, serviços e cache. Lida por um pod temporário, só quando a pessoa pede. */
function NodeMemoryInspect({ node }: { node: string }) {
  const dialog = useDialog()
  const [report, setReport] = useState<NodeMemoryReport>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    setReport(undefined)
    setError(undefined)
  }, [node])

  const run = async () => {
    const image = localStorage.getItem(IMAGE_KEY) || 'docker.io/alpine:3.19'
    const ok = await dialog.confirm({
      title: 'Analisar a memória do servidor',
      message:
        `Para ver os processos e serviços do servidor, o K8sVision cria um pod temporário e privilegiado em kube-system, no nó ${node}, ` +
        `com a imagem ${image} (a mesma do Shell do nó). Ele lê /proc/meminfo, a memória de cada processo (só o nome, sem a linha de comando) ` +
        `e de cada serviço, e é apagado logo em seguida.`,
      confirmLabel: 'Analisar'
    })
    if (!ok) return
    setBusy(true)
    setError(undefined)
    try {
      setReport(await kube().inspectNodeMemory(node, image))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="node-mem">
      <div className="top-pods-head">
        <h3>Memória do servidor</h3>
        <button className="small" disabled={busy} onClick={run}>
          {busy ? 'Analisando…' : report ? 'Analisar de novo' : 'Ver o que usa memória fora dos pods'}
        </button>
      </div>
      {error && <div className="error-box flush small">{error}</div>}
      {report && <NodeMemoryView report={report} />}
    </div>
  )
}

export function NodeMemoryView({ report }: { report: NodeMemoryReport }) {
  const m = report.meminfo
  const total = m.MemTotal ?? 0
  const free = m.MemFree ?? 0
  const shmem = m.Shmem ?? 0
  const cache = Math.max(0, (m.Cached ?? 0) + (m.Buffers ?? 0) - shmem)
  const kernel = (m.Slab ?? 0) + (m.KernelStack ?? 0) + (m.PageTables ?? 0) + (m.VmallocUsed ?? 0)
  const huge = (m.HugePages_Total ?? 0) * (m.Hugepagesize ?? 0)
  const apps = m.AnonPages ?? Math.max(0, total - free - cache - shmem - kernel)
  const other = Math.max(0, total - free - cache - shmem - kernel - apps - huge)
  const parts = [
    { label: 'Processos (memória própria)', bytes: apps, cls: 'p-apps' },
    { label: 'Cache de arquivos', bytes: cache, cls: 'p-cache', hint: 'o sistema libera quando precisa' },
    { label: 'Memória compartilhada (tmpfs/shm)', bytes: shmem, cls: 'p-shm' },
    { label: 'Kernel (slab, tabelas, pilhas)', bytes: kernel, cls: 'p-kernel' },
    ...(huge > 0 ? [{ label: 'HugePages reservadas', bytes: huge, cls: 'p-huge' }] : []),
    ...(other > 64 * 1024 * 1024 ? [{ label: 'Outros', bytes: other, cls: 'p-other' }] : []),
    { label: 'Livre', bytes: free, cls: 'p-free' }
  ]
  const services = report.cgroups.filter((c) => /\.(service|scope)$/.test(c.path)).slice(0, 10)
  const slices = report.cgroups.filter((c) => /\.slice$/.test(c.path) || !c.path.includes('/'))
  return (
    <div className="node-mem-view">
      <div className="muted small">
        Lido em {new Date(report.at).toLocaleTimeString('pt-BR')} · {formatBytes(total)} no servidor · disponível {formatBytes(m.MemAvailable ?? 0)}
      </div>
      <div className="mem-stack" aria-label="Divisão da memória do servidor">
        {parts.map((p) => (
          <span key={p.label} className={p.cls} style={{ width: `${total ? (p.bytes / total) * 100 : 0}%` }} title={`${p.label}: ${formatBytes(p.bytes)}`} />
        ))}
      </div>
      <ul className="mem-legend small">
        {parts.map((p) => (
          <li key={p.label}>
            <i className={p.cls} /> {p.label}: <strong>{formatBytes(p.bytes)}</strong>
            {total ? ` (${Math.round((p.bytes / total) * 100)}%)` : ''}
            {'hint' in p && p.hint ? <span className="muted"> · {p.hint}</span> : null}
          </li>
        ))}
      </ul>
      <div className="node-mem-cols">
        <div>
          <h4>Processos que mais usam memória</h4>
          <table className="compact">
            <tbody>
              {report.byName.slice(0, 12).map((g) => (
                <tr key={g.name}>
                  <td className="mono">{g.name}</td>
                  <td className="muted small">{g.count > 1 ? `${g.count} processos` : ''}</td>
                  <td className="num nowrap">{formatBytes(g.rss)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <h4>Por grupo do sistema (cgroup)</h4>
          <table className="compact">
            <tbody>
              {slices.slice(0, 6).map((c) => (
                <tr key={c.path}>
                  <td className="mono">{c.path}</td>
                  <td className="num nowrap">{formatBytes(c.bytes)}</td>
                </tr>
              ))}
              {services.map((c) => (
                <tr key={c.path}>
                  <td className="mono small">{c.path}</td>
                  <td className="num nowrap">{formatBytes(c.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted small">kubepods é a memória dos pods; system.slice são os serviços do servidor. Os números de cgroup incluem cache.</div>
        </div>
      </div>
    </div>
  )
}

/** Pods agendados no nó, de todos os namespaces. Clicar abre o pod. */
export function NodePods({ node, onOpenPod }: { node: string; onOpenPod?(pod: KubeObject): void }) {
  const [pods, setPods] = useState<KubeObject[]>()
  const [error, setError] = useState<string>()
  const [filter, setFilter] = useState('')

  useEffect(() => {
    let alive = true
    const load = () =>
      kube()
        .podsOnNode(node)
        .then((items) => {
          if (!alive) return
          items.sort((a, b) => `${a.metadata.namespace}/${a.metadata.name}`.localeCompare(`${b.metadata.namespace}/${b.metadata.name}`))
          setPods(items)
          setError(undefined)
        })
        .catch((err) => alive && setError(errorText(err)))
    load()
    const timer = setInterval(load, 5000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [node])

  if (error) return <div className="error-box flush">{error}</div>
  if (!pods) return <div className="muted">Carregando pods do nó…</div>

  const q = filter.trim().toLowerCase()
  const visible = q ? pods.filter((p) => `${p.metadata.namespace}/${p.metadata.name}`.toLowerCase().includes(q)) : pods
  const running = pods.filter((p) => podPhase(p) === 'Running').length

  return (
    <div className="node-pods">
      <div className="toolbar small flush">
        <span className="muted nowrap">
          {pods.length} pod(s) neste nó · {running} em execução
        </span>
        <input className="search" placeholder="Filtrar pods…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <table className="compact clickable">
        <thead>
          <tr>
            <th>Nome</th>
            <th>Namespace</th>
            <th>Prontos</th>
            <th>Reinícios</th>
            <th>Status</th>
            <th>Idade</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((p) => {
            const cs = p.status?.containerStatuses ?? []
            const phase = podPhase(p)
            return (
              <tr key={p.metadata.uid} onClick={() => onOpenPod?.(p)} title={onOpenPod ? 'Abrir o pod' : undefined}>
                <td className="mono">{p.metadata.name}</td>
                <td>{p.metadata.namespace}</td>
                <td>
                  {cs.filter((c: any) => c.ready).length}/{p.spec?.containers?.length ?? 0}
                </td>
                <td>{cs.reduce((n: number, c: any) => n + (c.restartCount ?? 0), 0)}</td>
                <td className={phaseTone(phase) ?? ''}>{phase}</td>
                <td>{age(p.metadata.creationTimestamp)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const IMAGE_KEY = 'k8svision.nodeShellImage'

/**
 * Shell no host do nó. Antes de conectar, explica e pede confirmação: o app cria um pod
 * privilegiado em kube-system, preso ao nó, e o apaga quando a sessão termina.
 */
export function NodeShellView({ node }: { node: string }) {
  const dialog = useDialog()
  const [image, setImage] = useState(() => localStorage.getItem(IMAGE_KEY) || 'docker.io/alpine:3.19')
  const [session, setSession] = useState(0)

  const start = async () => {
    const ok = await dialog.confirm({
      title: `Abrir shell no nó ${node}?`,
      message:
        `O K8sVision vai criar um pod privilegiado em kube-system, preso a este nó, com acesso ao host (hostPID, hostNetwork e nsenter). ` +
        `Você terá acesso de root ao nó. O pod é apagado quando a sessão terminar. Imagem: ${image}.`,
      confirmLabel: 'Criar pod e conectar',
      danger: true
    })
    if (!ok) return
    localStorage.setItem(IMAGE_KEY, image)
    setSession((s) => s + 1)
  }

  if (session === 0) {
    return (
      <div className="node-shell-start">
        <p>
          Abre um terminal no sistema do nó <strong>{node}</strong>, como root.
        </p>
        <p className="muted small">
          Para isso, o K8sVision cria um pod temporário e privilegiado em <span className="mono">kube-system</span>, preso a este nó. O pod é
          apagado quando você fecha a sessão (e, por segurança, se encerra sozinho em 4 horas). Você precisa de permissão para criar pods
          privilegiados.
        </p>
        <label className="field">
          <span>
            Imagem do pod (precisa ter <span className="mono">nsenter</span>)
          </span>
          <input value={image} onChange={(e) => setImage(e.target.value)} placeholder="docker.io/alpine:3.19" />
        </label>
        <p className="muted small">Se o cluster não acessa a internet, use uma imagem do registro interno, por exemplo um busybox ou alpine espelhado.</p>
        <div>
          <button className="primary" disabled={!image.trim()} onClick={start}>
            Abrir shell no nó
          </button>
        </div>
      </div>
    )
  }
  return <NodeTerminal key={session} node={node} image={image.trim()} onReconnect={start} />
}

function NodeTerminal({ node, image, onReconnect }: { node: string; image: string; onReconnect(): void }) {
  const hostRef = useRef<HTMLDivElement>(null)
  // O andamento (criar pod, aguardar) aparece na barra, não no terminal: o terminal abre direto no shell.
  const [status, setStatus] = useState('Preparando o acesso ao nó…')

  useEffect(() => {
    const term = new Terminal({ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 13, cursorBlink: true, theme: { background: '#0b1015' } })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(hostRef.current!)
    fit.fit()

    const sessionId = crypto.randomUUID()
    let id: string | undefined = sessionId
    let alive = true
    const offData = kube().onExecData((sid, chunk) => {
      if (sid !== id) return
      setStatus('')
      term.write(chunk)
    })
    const offExit = kube().onExecExit((sid, reason) => {
      if (sid !== id) return
      term.writeln(`\r\n\x1b[90m[sessão encerrada${reason ? `: ${reason}` : ''}; o pod auxiliar foi apagado]\x1b[0m`)
      id = undefined
      setStatus('Sessão encerrada')
    })
    const input = term.onData((d) => id && kube().writeExec(id, d))
    const resize = term.onResize(({ cols, rows }) => id && kube().resizeExec(id, cols, rows))
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(hostRef.current!)

    // Pequena espera antes de criar o pod: se a tela for montada e desmontada em seguida
    // (como o React faz em modo de desenvolvimento), nenhum pod é criado à toa.
    let started = false
    const startTimer = setTimeout(() => {
      started = true
      kube()
        .startNodeShell({ id: sessionId, node, image, cols: term.cols, rows: term.rows })
        .then(() => alive && term.focus())
        .catch((err) => {
          id = undefined
          if (alive) setStatus('Falhou')
          if (alive) term.writeln(`\r\n\x1b[31m${errorText(err)}\x1b[0m`)
        })
    }, 150)

    return () => {
      alive = false
      observer.disconnect()
      input.dispose()
      resize.dispose()
      offData()
      offExit()
      clearTimeout(startTimer)
      // Fecha a sessão e apaga o pod, mesmo se ainda estiver iniciando.
      if (started) void kube().stopExec(sessionId)
      term.dispose()
    }
  }, [node, image])

  return (
    <div className="shell">
      <div className="toolbar small">
        <span className="muted">
          Nó <strong>{node}</strong> · imagem <span className="mono">{image}</span>
        </span>
        {status && <span className="muted">{status}</span>}
        <button onClick={onReconnect}>Nova sessão</button>
      </div>
      <div ref={hostRef} className="term-host" />
    </div>
  )
}
