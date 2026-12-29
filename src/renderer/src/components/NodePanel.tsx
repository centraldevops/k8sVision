import { useEffect, useMemo, useState } from 'react'
import type { HistorySample, NodeMemoryReport, PodMetric, Series } from '@shared/api'
import { age, phaseTone, podPhase, type KubeObject } from '@shared/resources'
import { errorText, formatBytes, formatCores, kube, parseCpu, parseMemory } from '../util'
import { Chart } from './Applications'
import { useDialog } from './Dialog'
import { Icon } from './icons'
import { NodeMemoryView, NodeShellView } from './NodeViews'
import { YamlEditor } from './YamlEditor'

/**
 * Painel completo do nó (abre ao clicar na linha da tabela de Nós): cabeçalho em uma linha com as
 * ações, e abas Resumo, Pods, Métricas, Eventos e Editar. Tudo vem do cluster; o detalhamento da
 * memória fora dos pods só é lido quando a pessoa pede, porque cria um pod temporário no nó.
 */

type Tab = 'resumo' | 'pods' | 'metricas' | 'eventos' | 'yaml' | 'shell'
type Row = { pod: KubeObject; cpu?: number; memory?: number }

const IMAGE_KEY = 'k8svision.nodeShellImage'
const isReady = (n: KubeObject) => (n.status?.conditions ?? []).find((c: any) => c.type === 'Ready')?.status === 'True'
const roles = (n: KubeObject) =>
  Object.keys(n.metadata.labels ?? {})
    .filter((k) => k.startsWith('node-role.kubernetes.io/'))
    .map((k) => k.slice('node-role.kubernetes.io/'.length) || 'node')
const pctText = (v: number, cap: number) => {
  if (!cap) return ''
  const p = (v / cap) * 100
  return p < 0.1 ? `${p.toFixed(2)}%` : p < 1 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`
}

export function NodePanel({
  node,
  onClose,
  onChanged,
  onOpenPod
}: {
  node: KubeObject
  onClose(): void
  onChanged(): void
  onOpenPod?(pod: KubeObject): void
}) {
  const dialog = useDialog()
  const name = node.metadata.name
  const [obj, setObj] = useState(node)
  const [tab, setTab] = useState<Tab>('resumo')
  const [rows, setRows] = useState<Row[]>()
  const [use, setUse] = useState<{ cpu: number; memory: number } | null>()
  const [events, setEvents] = useState<KubeObject[]>()
  const [busy, setBusy] = useState<string>()

  useEffect(() => setObj(node), [node])
  useEffect(() => {
    if (node.metadata.name !== obj.metadata.name) setTab('resumo')
  }, [node.metadata.name])

  // Pods do nó com o consumo de cada um, e o uso do nó: atualiza a cada 15 s.
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const [pods, metrics, nodes] = await Promise.all([
          kube().podsOnNode(name),
          kube().podMetrics().catch(() => [] as PodMetric[]),
          kube().nodeMetrics().catch(() => [])
        ])
        if (!alive) return
        const by = new Map(metrics.map((m) => [`${m.namespace}/${m.name}`, m]))
        setRows(
          pods
            .filter((p) => !['Succeeded', 'Failed'].includes(p.status?.phase))
            .map((p) => {
              const m = by.get(`${p.metadata.namespace}/${p.metadata.name}`)
              return { pod: p, cpu: m?.cpu, memory: m?.memory }
            })
        )
        const nm = nodes.find((n) => n.name === name)
        setUse(nm ? { cpu: nm.cpu, memory: nm.memory } : null)
      } catch {
        if (alive) setRows((r) => r ?? [])
      }
    }
    void load()
    const t = setInterval(load, 15000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [name])

  useEffect(() => {
    let alive = true
    const load = () =>
      kube()
        .eventsFor({ apiVersion: 'v1', kind: 'Node', name })
        .then((e) => alive && setEvents(e))
        .catch(() => alive && setEvents([]))
    load()
    const t = setInterval(load, 30000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [name])

  const refresh = async () => {
    onChanged()
    try {
      setObj(await kube().get({ apiVersion: 'v1', kind: 'Node', name }))
    } catch {
      /* a tabela atualiza sozinha */
    }
  }

  const cordoned = !!obj.spec?.unschedulable
  const cordon = async () => {
    setBusy('cordon')
    try {
      await kube().cordon(name, !cordoned)
      dialog.notify(cordoned ? `Nó ${name} liberado` : `Nó ${name} isolado (cordon)`)
      await refresh()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setBusy(undefined)
    }
  }
  const drain = async () => {
    const ok = await dialog.confirm({
      title: `Esvaziar o nó ${name}?`,
      message:
        'O nó fica isolado (cordon) e os pods dele são removidos para irem a outros nós. Pods de DaemonSet e pods estáticos ficam. PodDisruptionBudgets são respeitados.',
      confirmLabel: 'Esvaziar (drain)',
      danger: true
    })
    if (!ok) return
    setBusy('drain')
    try {
      const r = await kube().drain(name)
      dialog.notify(
        `Drain: ${r.evicted} pod(s) removido(s), ${r.skipped} mantido(s)` + (r.failed.length ? `, ${r.failed.length} falha(s): ${r.failed[0]}` : ''),
        r.failed.length ? 'error' : 'info'
      )
      await refresh()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setBusy(undefined)
    }
  }
  const remove = async () => {
    const ok = await dialog.confirm({
      title: 'Excluir o nó?',
      message: `${name} será removido do cluster. Os pods dele deixam de ser gerenciados até o nó se registrar de novo.`,
      confirmLabel: 'Excluir',
      danger: true
    })
    if (!ok) return
    try {
      await kube().remove({ apiVersion: 'v1', kind: 'Node', name })
      dialog.notify(`${name} excluído`)
      onChanged()
      onClose()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }
  const copy = (text: string, msg: string) =>
    navigator.clipboard.writeText(text).then(
      () => dialog.notify(msg),
      () => dialog.notify('Não foi possível copiar', 'error')
    )

  const ready = isReady(obj)
  const rl = roles(obj)
  const tabs: [Tab, string, number?][] = [
    ['resumo', 'Resumo'],
    ['pods', 'Pods', rows?.length],
    ['metricas', 'Métricas'],
    ['eventos', 'Eventos', events?.length || undefined],
    ['yaml', 'Editar']
  ]

  return (
    <section className="details np">
      <header className="np-head">
        <div className="np-title">
          <span className={`np-dot ${ready ? 'ok' : 'bad'}`} />
          <h2 className="mono" title={name}>
            {name}
          </h2>
          <button className="np-ico" title="Copiar o nome do nó" aria-label="Copiar o nome do nó" onClick={() => copy(name, 'Nome do nó copiado')}>
            <Icon name="copy" size={14} />
          </button>
          <span className={`np-badge ${ready ? 'ok' : 'bad'}`}>{ready ? 'Ready' : 'NotReady'}</span>
          {cordoned && <span className="np-badge warn">SchedulingDisabled</span>}
          {rl.map((r) => (
            <span key={r} className="np-role mono">
              {r}
            </span>
          ))}
        </div>
        <div className="np-actions">
          <button className={cordoned ? 'np-uncordon' : ''} disabled={!!busy} onClick={cordon} title={cordoned ? 'Voltar a receber pods novos' : 'Parar de receber pods novos'}>
            {busy === 'cordon' ? '…' : cordoned ? 'Uncordon' : 'Cordon'}
          </button>
          <button disabled={!!busy} onClick={drain} title="Isolar e remover os pods para outros nós">
            {busy === 'drain' ? 'Esvaziando…' : 'Drain'}
          </button>
          <button className={`np-ico box ${tab === 'shell' ? 'on' : ''}`} onClick={() => setTab('shell')} title="Shell do nó" aria-label="Shell do nó">
            <Icon name="terminal" size={15} />
          </button>
          <span className="np-sep" />
          <button className="np-ico box danger" onClick={remove} title="Excluir o nó" aria-label="Excluir o nó">
            <Icon name="trash" size={15} />
          </button>
          <button className="np-ico" onClick={onClose} title="Fechar" aria-label="Fechar">
            ✕
          </button>
        </div>
      </header>
      <nav className="np-tabs" role="tablist">
        {tabs.map(([id, label, n]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {id === 'yaml' && <Icon name="pencil" size={13} />}
            {label}
            {n != null && <span className="np-count">{n}</span>}
          </button>
        ))}
        {tab === 'shell' && (
          <button role="tab" aria-selected className="on">
            Shell do nó
          </button>
        )}
      </nav>
      <div className="tab-body np-body">
        {tab === 'resumo' && <Resumo node={obj} rows={rows} use={use} onOpenPod={onOpenPod} copy={copy} />}
        {tab === 'pods' && <PodsTab rows={rows} onOpenPod={onOpenPod} />}
        {tab === 'metricas' && <MetricsTab node={obj} />}
        {tab === 'eventos' && <EventsTab events={events} />}
        {tab === 'yaml' && <YamlEditor refObj={{ apiVersion: 'v1', kind: 'Node', name }} onSaved={refresh} />}
        {tab === 'shell' && <NodeShellView node={name} />}
      </div>
    </section>
  )
}

function Resumo({
  node,
  rows,
  use,
  onOpenPod,
  copy
}: {
  node: KubeObject
  rows?: Row[]
  use?: { cpu: number; memory: number } | null
  onOpenPod?(pod: KubeObject): void
  copy(text: string, msg: string): void
}) {
  return (
    <div className="np-stack">
      <MemoryCard node={node} rows={rows} use={use} />
      <TopPods node={node} rows={rows} onOpenPod={onOpenPod} />
      <MetaCard node={node} copy={copy} />
    </div>
  )
}

/** Uso de memória do nó: pods, fora dos pods e livre, numa barra só. */
function MemoryCard({ node, rows, use }: { node: KubeObject; rows?: Row[]; use?: { cpu: number; memory: number } | null }) {
  const cap = parseMemory(node.status?.allocatable?.memory) ?? 0
  const [open, setOpen] = useState(false)
  if (use === undefined || !rows) return <div className="np-card muted small">Carregando memória do nó…</div>
  if (use === null || !cap)
    return (
      <div className="np-card">
        <div className="np-card-head">
          <h3>Uso de memória do nó{cap ? ` (${formatBytes(cap)})` : ''}</h3>
          <span className="muted small">n/d · sem metrics-server</span>
        </div>
      </div>
    )
  const pods = rows.reduce((n, r) => n + (r.memory ?? 0), 0)
  const used = use.memory
  const out = Math.max(0, used - pods)
  const free = Math.max(0, cap - used)
  const w = (v: number) => `${Math.min(100, (v / cap) * 100)}%`
  return (
    <div className="np-card">
      <div className="np-card-head">
        <h3>Uso de memória do nó ({formatBytes(cap)})</h3>
        <span className="mono small">
          <strong>{formatBytes(used)}</strong> usados ({pctText(used, cap)})
        </span>
      </div>
      <div className="np-stackbar" aria-label="Divisão da memória do nó">
        <span className="pods" style={{ width: w(pods) }} title={`Pods: ${formatBytes(pods)}`} />
        <span className="out" style={{ width: w(out) }} title={`Fora dos pods: ${formatBytes(out)}`} />
      </div>
      <div className="np-legend">
        <span>
          <i className="pods" /> Pods <strong>{formatBytes(pods)}</strong>
        </span>
        <span>
          <i className="out" /> Fora dos pods <strong>{formatBytes(out)}</strong>
        </span>
        <span>
          <i className="free" /> Livre <strong>{formatBytes(free)}</strong>
        </span>
        <button className="np-out-btn" onClick={() => setOpen(!open)} aria-expanded={open}>
          Detalhamento fora dos pods ({formatBytes(out)}) {open ? '▲' : '▼'}
        </button>
      </div>
      {open && <OutsidePods node={node.metadata.name} />}
    </div>
  )
}

/** O que usa memória fora dos pods: cache, kernel e serviços do servidor, lidos por um pod temporário. */
function OutsidePods({ node }: { node: string }) {
  const dialog = useDialog()
  const [report, setReport] = useState<NodeMemoryReport>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [full, setFull] = useState(false)
  const run = async () => {
    const image = localStorage.getItem(IMAGE_KEY) || 'docker.io/alpine:3.19'
    const ok = await dialog.confirm({
      title: 'Analisar a memória do servidor',
      message:
        `Para ver o que usa memória fora dos pods, o K8sVision cria um pod temporário e privilegiado em kube-system, no nó ${node}, ` +
        `com a imagem ${image} (a mesma do Shell do nó). Ele lê /proc/meminfo e a memória de cada serviço e processo (só o nome), e é apagado em seguida.`,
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
  if (!report)
    return (
      <div className="np-out">
        <div className="muted small">A leitura cria um pod temporário no nó e pede confirmação antes.</div>
        <button className="small" disabled={busy} onClick={run}>
          {busy ? 'Analisando…' : 'Analisar agora'}
        </button>
        {error && <div className="error-box flush small">{error}</div>}
      </div>
    )
  const m = report.meminfo
  const cache = Math.max(0, (m.Cached ?? 0) + (m.Buffers ?? 0) - (m.Shmem ?? 0))
  const kernel = (m.Slab ?? 0) + (m.KernelStack ?? 0) + (m.PageTables ?? 0)
  const services = report.cgroups
    .filter((c) => /\.service$/.test(c.path))
    .map((c) => ({ label: c.path.split('/').pop()!.replace(/\.service$/, ''), bytes: c.bytes }))
    .slice(0, 6)
  const items = [{ label: 'Cache de arquivos (page cache)', bytes: cache }, ...services, { label: 'Kernel / slab / buffers', bytes: kernel }]
    .filter((i) => i.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes)
  const max = Math.max(...items.map((i) => i.bytes), 1)
  return (
    <div className="np-out">
      {items.map((i) => (
        <div key={i.label} className="np-out-row">
          <span className="mono ellipsis">{i.label}</span>
          <span className="np-minibar">
            <span style={{ width: `${(i.bytes / max) * 100}%` }} />
          </span>
          <span className="mono num">{formatBytes(i.bytes)}</span>
        </div>
      ))}
      <div className="muted small">
        Lido às {new Date(report.at).toLocaleTimeString('pt-BR')}. Valores de serviço vêm do cgroup e incluem cache.{' '}
        <button className="link small" disabled={busy} onClick={run}>
          {busy ? 'Analisando…' : 'Ler de novo'}
        </button>{' '}
        ·{' '}
        <button className="link small" onClick={() => setFull(!full)}>
          {full ? 'Ocultar detalhes' : 'Ver processos e cgroups'}
        </button>
      </div>
      {full && <NodeMemoryView report={report} />}
    </div>
  )
}

function TopPods({ node, rows, onOpenPod }: { node: KubeObject; rows?: Row[]; onOpenPod?(pod: KubeObject): void }) {
  const [by, setBy] = useState<'cpu' | 'memory'>('memory')
  const [all, setAll] = useState(false)
  const cap = by === 'cpu' ? (parseCpu(node.status?.allocatable?.cpu) ?? 0) : (parseMemory(node.status?.allocatable?.memory) ?? 0)
  const withM = (rows ?? []).filter((r) => r[by] != null)
  const sorted = [...withM].sort((a, b) => (b[by] ?? 0) - (a[by] ?? 0))
  const shown = all ? sorted : sorted.slice(0, 10)
  const max = sorted[0]?.[by] ?? 1
  const fmt = (v?: number) => (by === 'cpu' ? formatCores(v) : formatBytes(v))
  return (
    <div className="np-card">
      <div className="np-card-head">
        <h3>Pods que mais consomem</h3>
        <div className="np-toggle" role="tablist">
          <button className={by === 'cpu' ? 'on cpu' : ''} onClick={() => setBy('cpu')}>
            CPU
          </button>
          <button className={by === 'memory' ? 'on mem' : ''} onClick={() => setBy('memory')}>
            Memória
          </button>
        </div>
      </div>
      {!rows && <div className="muted small">Carregando…</div>}
      {rows && withM.length === 0 && <div className="muted small">Sem métricas dos pods (o metrics-server está instalado?).</div>}
      <div className="np-top">
        {shown.map((r, i) => (
          <button key={r.pod.metadata.uid} className="np-top-row" onClick={() => onOpenPod?.(r.pod)} title="Abrir o pod">
            <span className="rank mono">{i + 1}</span>
            <span className="name">
              <span className="mono ellipsis">{r.pod.metadata.name}</span>
              <span className="np-ns mono">{r.pod.metadata.namespace}</span>
            </span>
            <span className="np-minibar">
              <span className={by === 'cpu' ? 'cpu' : ''} style={{ width: `${Math.max(2, ((r[by] ?? 0) / max) * 100)}%` }} />
            </span>
            <span className="mono num val">{fmt(r[by])}</span>
            <span className="mono num muted pc">{pctText(r[by] ?? 0, cap)}</span>
          </button>
        ))}
      </div>
      {sorted.length > 10 && (
        <button className="link small" onClick={() => setAll(!all)}>
          {all ? 'Mostrar só os 10 maiores' : `Mostrar todos (${sorted.length})`}
        </button>
      )}
    </div>
  )
}

function MetaCard({ node, copy }: { node: KubeObject; copy(text: string, msg: string): void }) {
  const [open, setOpen] = useState(false)
  const [expand, setExpand] = useState(false)
  const m = node.metadata
  const ni = node.status?.nodeInfo ?? {}
  const labels = Object.entries(m.labels ?? {})
  const ann = Object.entries(m.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration')
  const ip = (node.status?.addresses ?? []).find((a: any) => a.type === 'InternalIP')?.address
  const taints = (node.spec?.taints ?? []).map((t: any) => `${t.key}${t.value ? `=${t.value}` : ''}:${t.effect}`)
  return (
    <div className="np-card np-meta">
      <button className="np-collapse" onClick={() => setOpen(!open)} aria-expanded={open}>
        <h3>Metadados e anotações</h3>
        <span className="muted">{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <div className="np-meta-body">
          <div className="np-kv2">
            <div>
              <div className="k">Criado</div>
              <div className="v mono">
                {m.creationTimestamp ? new Date(m.creationTimestamp).toLocaleString('pt-BR') : '—'} · {age(m.creationTimestamp)}
              </div>
            </div>
            <div>
              <div className="k">UID</div>
              <div className="v mono np-copyline">
                <span className="ellipsis">{m.uid}</span>
                <button className="np-ico" title="Copiar o UID" aria-label="Copiar o UID" onClick={() => copy(m.uid ?? '', 'UID copiado')}>
                  <Icon name="copy" size={13} />
                </button>
              </div>
            </div>
            <div>
              <div className="k">IP interno</div>
              <div className="v mono">{ip ?? '—'}</div>
            </div>
            <div>
              <div className="k">Kubelet</div>
              <div className="v mono">{ni.kubeletVersion ?? '—'}</div>
            </div>
            <div>
              <div className="k">Sistema</div>
              <div className="v mono">{ni.osImage ?? '—'}</div>
            </div>
            <div>
              <div className="k">Kernel · runtime</div>
              <div className="v mono">
                {ni.kernelVersion ?? '—'} · {ni.containerRuntimeVersion ?? '—'}
              </div>
            </div>
          </div>
          {taints.length > 0 && (
            <div>
              <div className="k">Taints</div>
              <div className="np-chips">
                {taints.map((t: string) => (
                  <span key={t} className="np-chip mono warn">
                    {t}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div>
            <div className="k">Condições</div>
            <div className="np-chips">
              {(node.status?.conditions ?? []).map((c: any) => {
                const cls = c.type === 'Ready' ? (c.status === 'True' ? 'ready' : 'bad') : c.status === 'True' ? 'bad' : 'off'
                return (
                  <span key={c.type} className={`np-chip ${cls}`} title={`${c.status}${c.message ? ` · ${c.message}` : ''}`}>
                    {c.type}
                  </span>
                )
              })}
            </div>
          </div>
          <div>
            <div className="k">Labels ({labels.length})</div>
            <div className="np-chips">
              {labels.map(([k, v]) => (
                <span key={k} className="np-chip mono" title={`${k}=${v}`}>
                  {k}={v}
                </span>
              ))}
            </div>
          </div>
          <div>
            <div className="np-ann-head">
              <span className="k">Annotations ({ann.length})</span>
              {ann.length > 0 && (
                <button className="link small" onClick={() => setExpand(!expand)}>
                  {expand ? 'Recolher' : 'Expandir'}
                </button>
              )}
            </div>
            {ann.map(([k, v]) => (
              <div key={k} className="np-ann">
                <div className="np-ann-key">
                  <span className="mono ellipsis">{k}</span>
                  <button className="link small" onClick={() => copy(v, 'Annotation copiada')}>
                    Copiar
                  </button>
                </div>
                <div className={`np-ann-val mono ${expand ? 'open' : ''}`}>{v}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function PodsTab({ rows, onOpenPod }: { rows?: Row[]; onOpenPod?(pod: KubeObject): void }) {
  const [q, setQ] = useState('')
  if (!rows) return <div className="muted">Carregando pods do nó…</div>
  const ql = q.trim().toLowerCase()
  const list = [...rows]
    .filter((r) => !ql || `${r.pod.metadata.namespace}/${r.pod.metadata.name}`.toLowerCase().includes(ql))
    .sort((a, b) => `${a.pod.metadata.namespace}/${a.pod.metadata.name}`.localeCompare(`${b.pod.metadata.namespace}/${b.pod.metadata.name}`))
  return (
    <div className="np-stack">
      <input className="search np-search" placeholder="Filtrar por nome ou namespace…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="np-card np-list">
        {list.map((r) => {
          const ph = podPhase(r.pod)
          const t = phaseTone(ph)
          return (
            <button key={r.pod.metadata.uid} className="np-pod" onClick={() => onOpenPod?.(r.pod)} title="Abrir o pod">
              <span className="np-pod-main">
                <span className="mono ellipsis">{r.pod.metadata.name}</span>
                <span className="muted mono small">
                  {r.pod.metadata.namespace} · CPU {r.cpu != null ? formatCores(r.cpu) : 'n/d'} · MEM {r.memory != null ? formatBytes(r.memory) : 'n/d'}
                </span>
              </span>
              <span className={`np-ph ${t ?? ''}`}>{ph}</span>
            </button>
          )
        })}
        {list.length === 0 && <div className="muted small pad">{rows.length ? 'Nenhum pod com esse filtro.' : 'Nenhum pod neste nó.'}</div>}
      </div>
    </div>
  )
}

/** CPU e memória do nó na última hora, pelo histórico que o app coleta a cada 30 s. */
function MetricsTab({ node }: { node: KubeObject }) {
  const name = node.metadata.name
  const [hist, setHist] = useState<HistorySample[]>()
  useEffect(() => {
    let alive = true
    const load = () =>
      kube()
        .history()
        .then((h) => alive && setHist(h))
        .catch(() => alive && setHist([]))
    load()
    const t = setInterval(load, 30000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [name])
  const cpuCap = parseCpu(node.status?.allocatable?.cpu) ?? 0
  const memCap = parseMemory(node.status?.allocatable?.memory) ?? 0
  const series = useMemo(() => {
    const pts = (hist ?? []).filter((s) => s.nodes[name])
    return {
      cpu: pts.map((s) => [s.t, s.nodes[name].cpu]) as Series,
      mem: pts.map((s) => [s.t, s.nodes[name].memory]) as Series
    }
  }, [hist, name])
  if (!hist) return <div className="muted">Carregando…</div>
  if (series.cpu.length < 2)
    return (
      <div className="np-card muted small">
        Ainda não há histórico suficiente. O K8sVision guarda uma amostra a cada 30 s desde que abriu este cluster, até 1 hora. Sem metrics-server, não há
        amostras.
      </div>
    )
  const last = (s: Series) => s[s.length - 1]?.[1]
  return (
    <div className="np-stack">
      <div className="np-card">
        <div className="np-card-head">
          <h3>CPU (última 1h)</h3>
          <span className="mono small np-c-cpu">
            {pctText(last(series.cpu) ?? 0, cpuCap)} · {formatCores(last(series.cpu))} / {formatCores(cpuCap)}
          </span>
        </div>
        <Chart title="" series={[{ name: 'CPU', data: series.cpu, color: '#14b8a6' }]} fmt={formatCores} />
      </div>
      <div className="np-card">
        <div className="np-card-head">
          <h3>Memória (última 1h)</h3>
          <span className="mono small np-c-mem">
            {pctText(last(series.mem) ?? 0, memCap)} · {formatBytes(last(series.mem))} / {formatBytes(memCap)}
          </span>
        </div>
        <Chart title="" series={[{ name: 'Memória', data: series.mem, color: '#f59e0b' }]} fmt={formatBytes} />
      </div>
    </div>
  )
}

function EventsTab({ events }: { events?: KubeObject[] }) {
  if (!events) return <div className="muted">Carregando…</div>
  if (events.length === 0) return <div className="np-card muted small">Nenhum evento do nó. O cluster guarda eventos por cerca de 1 hora; para guardar por mais tempo, ligue o histórico de eventos em Preferências.</div>
  return (
    <div className="np-card np-list">
      {events.map((e: any) => (
        <div key={e.metadata.uid} className={`np-ev ${e.type === 'Warning' ? 'warn' : ''}`}>
          <div className="np-ev-head">
            <span className="np-ev-tag">
              {e.type} · {e.reason}
              {e.count > 1 ? ` ×${e.count}` : ''}
            </span>
            {e.k8svisionSaved && (
              <span className="ev-saved" title="Este evento já saiu do cluster; o K8sVision guardou quando ele aconteceu">
                guardado
              </span>
            )}
            <span className="mono muted small">{age(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp)}</span>
          </div>
          <div className="np-ev-msg">{e.message}</div>
        </div>
      ))}
    </div>
  )
}
