import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppInfo, AppMetrics, JvmSample, Series, Tech } from '@shared/api'
import { errorText, formatBytes, formatCores, kube } from '../util'
import { Icon } from './icons'
import { ConstellationView } from './constellation/ConstellationView'

/** Selo próprio de cada tecnologia: só texto e cor, sem logotipos de terceiros. */
export const TECH: Record<Tech, { label: string; short: string; color: string }> = {
  java: { label: 'Java / JVM', short: 'Jv', color: '#f0883e' },
  python: { label: 'Python', short: 'Py', color: '#4b8bbe' },
  node: { label: 'Node.js', short: 'Nd', color: '#5fa04e' },
  go: { label: 'Go', short: 'Go', color: '#2dbcd8' },
  dotnet: { label: '.NET', short: '.N', color: '#9b6ce0' },
  php: { label: 'PHP', short: 'Ph', color: '#7a86c7' },
  ruby: { label: 'Ruby', short: 'Rb', color: '#e0525a' },
  erlang: { label: 'Erlang / Elixir', short: 'Er', color: '#c25a9a' },
  web: { label: 'Servidor web', short: 'Wb', color: '#3fb68b' },
  database: { label: 'Banco de dados', short: 'DB', color: '#d6a23a' },
  other: { label: 'Não identificada', short: '?', color: '#6b7682' }
}
const ORDER: Tech[] = ['java', 'python', 'node', 'go', 'dotnet', 'php', 'ruby', 'erlang', 'web', 'database', 'other']

const pct = (a = 0, b = 0) => (b > 0 ? (a / b) * 100 : 0)
const keyOf = (a: AppInfo) => `${a.namespace}/${a.kind}/${a.name}`

export function TechBadge({ tech, size = 26 }: { tech: Tech; size?: number }) {
  const t = TECH[tech]
  return (
    <span className="tech-badge" style={{ width: size, height: size, background: `${t.color}22`, color: t.color, borderColor: `${t.color}66`, fontSize: size * 0.42 }} title={t.label}>
      {t.short}
    </span>
  )
}

/**
 * Aplicações do cluster agrupadas por namespace, com a tecnologia detectada
 * (pela imagem, pelos nomes das variáveis e pelo comando) e o consumo atual.
 * Ao abrir uma aplicação, mostra os gráficos da última hora (Prometheus do cluster)
 * e, para Java, heap, GC e threads quando a aplicação expõe essas métricas.
 */
export function Applications({
  namespace,
  nsFilter,
  refreshKey,
  onOpenPod
}: {
  namespace: string
  nsFilter?: string[]
  refreshKey: number
  onOpenPod?(ns: string, name: string): void
}) {
  const [view, setViewState] = useState<'stars' | 'cards'>(() => (localStorage.getItem('k8svision.apps.view') === 'cards' ? 'cards' : 'stars'))
  const setView = (v: 'stars' | 'cards') => {
    setViewState(v)
    localStorage.setItem('k8svision.apps.view', v)
  }
  const [apps, setApps] = useState<AppInfo[]>()
  const [error, setError] = useState<string>()
  const [tech, setTech] = useState<Tech | 'all'>('all')
  const [search, setSearch] = useState('')
  const [hideSystem, setHideSystem] = useState(true)
  const [open, setOpen] = useState<string>()

  useEffect(() => {
    let alive = true
    const load = () =>
      Promise.resolve()
        .then(() => kube().applications())
        .then((a) => alive && (setApps(a), setError(undefined)))
        .catch((e) => alive && setError(errorText(e)))
    void load()
    const t = setInterval(load, 30_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [refreshKey])

  const isSystem = (ns: string) => /^(kube-|cattle-|calico|tigera|metallb|ingress-nginx|cert-manager|longhorn|fleet-|rancher|local-path|lens-|trivy-)/.test(ns) || ns === 'default'
  const scoped = useMemo(
    () =>
      (apps ?? []).filter(
        (a) =>
          (!namespace || a.namespace === namespace) && (!nsFilter || nsFilter.includes(a.namespace)) && (!hideSystem || namespace || nsFilter || !isSystem(a.namespace))
      ),
    [apps, namespace, nsFilter, hideSystem]
  )
  const shown = scoped.filter(
    (a) => (tech === 'all' || a.tech === tech) && (!search || `${a.namespace} ${a.name} ${a.image}`.toLowerCase().includes(search.toLowerCase()))
  )
  const byNs = useMemo(() => {
    const m = new Map<string, AppInfo[]>()
    for (const a of shown) m.set(a.namespace, [...(m.get(a.namespace) ?? []), a])
    return [...m.entries()]
  }, [shown])
  const counts = ORDER.map((t) => [t, scoped.filter((a) => a.tech === t).length] as const).filter(([, n]) => n > 0)
  const selected = apps?.find((a) => keyOf(a) === open)

  const viewSwitch = (
    <div className="seg-switch" role="group" aria-label="Visualização">
      <button className={view === 'cards' ? 'on' : ''} onClick={() => setView('cards')}>
        Cards
      </button>
      <button className={view === 'stars' ? 'on' : ''} onClick={() => setView('stars')}>
        Constelações
      </button>
    </div>
  )

  if (view === 'stars') {
    const nsList = namespace ? [namespace] : nsFilter
    return (
      <div className="apps-stars">
        <div className="apps-stars-bar">
          <Icon name="apps" size={18} />
          <h2>Aplicações</h2>
          {viewSwitch}
          <span className="push" />
          {!nsList && (
            <label className="small">
              <input type="checkbox" checked={hideSystem} onChange={(e) => setHideSystem(e.target.checked)} /> ocultar namespaces do sistema
            </label>
          )}
          <input className="at-search" placeholder="Buscar aplicação ou imagem…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <ConstellationView namespaces={nsList} hideSystem={hideSystem} isSystem={isSystem} search={search} refreshKey={refreshKey} onOpenPod={onOpenPod} />
      </div>
    )
  }

  if (error) return <div className="pad"><div className="error-box">{error}</div></div>
  if (!apps) return <div className="muted pad">Analisando as aplicações do cluster…</div>

  return (
    <div className={`apps ${selected ? 'with-panel' : ''}`}>
      <div className="apps-main">
        <div className="sec-title">
          <Icon name="apps" size={20} />
          <h2>Aplicações</h2>
          {viewSwitch}
          <span className="muted small">
            {scoped.length} aplicações em {new Set(scoped.map((a) => a.namespace)).size} namespaces
          </span>
        </div>

        <div className="ov-card">
          <div className="ov-card-head">
            <span>Tecnologias</span>
            <div className="at-tools">
              {!namespace && !nsFilter && (
                <label className="small">
                  <input type="checkbox" checked={hideSystem} onChange={(e) => setHideSystem(e.target.checked)} /> ocultar namespaces do sistema
                </label>
              )}
              <input className="at-search" placeholder="Buscar aplicação ou imagem…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          </div>
          <div className="tech-bar">
            {counts.map(([t, n]) => (
              <i key={t} style={{ width: `${pct(n, scoped.length)}%`, background: TECH[t].color }} title={`${TECH[t].label}: ${n}`} />
            ))}
          </div>
          <div className="tech-chips">
            <button className={tech === 'all' ? 'on' : ''} onClick={() => setTech('all')}>
              Todas <b>{scoped.length}</b>
            </button>
            {counts.map(([t, n]) => (
              <button key={t} className={tech === t ? 'on' : ''} onClick={() => setTech(tech === t ? 'all' : t)}>
                <TechBadge tech={t} size={18} /> {TECH[t].label} <b>{n}</b>
              </button>
            ))}
          </div>
        </div>

        {byNs.map(([ns, list]) => (
          <div key={ns} className="apps-ns">
            <div className="apps-ns-head">
              <Icon name="namespaces" size={14} /> <b>{ns}</b>
              <span className="muted small">{list.length} aplicações</span>
              <span className="apps-ns-techs">
                {[...new Set(list.map((a) => a.tech))].map((t) => (
                  <TechBadge key={t} tech={t} size={16} />
                ))}
              </span>
            </div>
            <div className="apps-grid">
              {list.map((a) => (
                <AppCard key={keyOf(a)} a={a} active={open === keyOf(a)} onClick={() => setOpen(open === keyOf(a) ? undefined : keyOf(a))} />
              ))}
            </div>
          </div>
        ))}
        {byNs.length === 0 && <div className="muted pad">Nenhuma aplicação com esse filtro.</div>}
      </div>
      {selected && <AppPanel key={keyOf(selected)} a={selected} onClose={() => setOpen(undefined)} />}
    </div>
  )
}

function Meter({ icon, used, req, lim, fmt }: { icon: 'cpu' | 'memory'; used?: number; req: number; lim: number; fmt: (n?: number) => string }) {
  const ref = lim || req
  const p = used != null && ref ? pct(used, ref) : undefined
  const tone = lim && used != null ? (used >= lim * 0.9 ? 'error' : used >= lim * 0.7 || used > req ? 'warn' : 'ok') : 'ok'
  return (
    <div className="app-meter" title={`Uso ${fmt(used)} · reservado ${fmt(req)} · limit ${lim ? fmt(lim) : 'sem limit'}`}>
      <Icon name={icon} size={12} />
      <div className="app-meter-bar">
        <i className={tone} style={{ width: `${Math.min(100, p ?? 0)}%` }} />
        {lim > 0 && req > 0 && <b style={{ left: `${Math.min(100, pct(req, lim))}%` }} />}
      </div>
      <span>{used != null ? fmt(used) : '—'}</span>
    </div>
  )
}

function AppCard({ a, active, onClick }: { a: AppInfo; active: boolean; onClick: () => void }) {
  const tag = /:([^/:@]+)$/.exec(a.image.replace(/@sha256:.*/, ''))?.[1]
  return (
    <button className={`app-card ${active ? 'active' : ''}`} onClick={onClick}>
      <div className="app-card-head">
        <TechBadge tech={a.tech} />
        <div className="app-card-title">
          <b>{a.name}</b>
          <span className="muted small">
            {a.kind} · {a.replicas.ready}/{a.replicas.total} prontos{tag ? ` · ${tag}` : ''}
          </span>
        </div>
      </div>
      <Meter icon="cpu" used={a.cpu.usage} req={a.cpu.request} lim={a.cpu.limit} fmt={formatCores} />
      <Meter icon="memory" used={a.memory.usage} req={a.memory.request} lim={a.memory.limit} fmt={formatBytes} />
      <div className="app-flags">
        {a.oomKilled && <span className="flag error">OOMKilled</span>}
        {a.restarts > 0 && <span className={`flag ${a.restarts > 5 ? 'warn' : ''}`}>{a.restarts} reinícios</span>}
        {a.jvm?.xmx && <span className="flag">heap máx. {formatBytes(a.jvm.xmx)}</span>}
        {a.jvm?.maxRamPct && <span className="flag">heap {a.jvm.maxRamPct}% da RAM</span>}
        {!a.memory.limit && <span className="flag muted">sem limit de memória</span>}
      </div>
    </button>
  )
}

// ---------------------------------------------------------------------------
// Painel da aplicação com os gráficos
// ---------------------------------------------------------------------------

function AppPanel({ a, onClose }: { a: AppInfo; onClose: () => void }) {
  const [m, setM] = useState<AppMetrics>()
  const [err, setErr] = useState<string>()
  // Leituras diretas do pod vão sendo acumuladas aqui enquanto o painel está aberto.
  const live = useRef<{ heapUsed: Series; heapMax: Series; nonHeap: Series; gcTotal: Series; threads: Series }>({ heapUsed: [], heapMax: [], nonHeap: [], gcTotal: [], threads: [] })
  const [, setTick] = useState(0)

  useEffect(() => {
    let alive = true
    const load = () =>
      Promise.resolve()
        .then(() => kube().appMetrics({ namespace: a.namespace, name: a.name, kind: a.kind, tech: a.tech, pods: a.pods, container: a.container }))
        .then((r) => {
          if (!alive) return
          if (r.jvmLive) {
            const L = live.current
            const push = (s: Series, v?: Series) => v?.[0] && s.push(v[0])
            push(L.heapUsed, r.heapUsed)
            push(L.heapMax, r.heapMax)
            push(L.nonHeap, r.nonHeap)
            push(L.gcTotal, r.gc)
            push(L.threads, r.threads)
            setTick((n) => n + 1)
          }
          setM(r)
          setErr(undefined)
        })
        .catch((e) => alive && setErr(errorText(e)))
    void load()
    const t = setInterval(load, 20_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [a.namespace, a.name, a.kind])

  const L = live.current
  const heapUsed = m?.jvmLive ? L.heapUsed : m?.heapUsed
  const heapMax = m?.jvmLive ? L.heapMax : m?.heapMax
  const nonHeap = m?.jvmLive ? L.nonHeap : m?.nonHeap
  const threads = m?.jvmLive ? L.threads : m?.threads
  // GC: fração do tempo em coleta. No modo ao vivo, calcula pela diferença entre leituras do contador.
  const gc: Series | undefined = m?.jvmLive
    ? L.gcTotal.slice(1).map(([t, v], i) => [t, Math.max(0, (v - L.gcTotal[i][1]) / ((t - L.gcTotal[i][0]) / 1000))] as [number, number])
    : m?.gc
  const lastHeap = heapUsed?.at(-1)?.[1]
  const maxHeap = heapMax?.at(-1)?.[1] ?? a.jvm?.xmx
  const isJava = a.tech === 'java'

  return (
    <aside className="app-panel">
      <div className="app-panel-head">
        <TechBadge tech={a.tech} size={32} />
        <div className="app-card-title">
          <b>{a.name}</b>
          <span className="muted small">
            {a.namespace} · {a.kind} · {TECH[a.tech].label}
          </span>
        </div>
        <button className="icon-btn" onClick={onClose} title="Fechar">
          ✕
        </button>
      </div>
      <div className="app-panel-body">
        <div className="app-facts">
          <div><span className="muted">Imagem</span><span className="mono">{a.image}</span></div>
          <div><span className="muted">Pods</span><span>{a.replicas.ready}/{a.replicas.total} prontos · {a.restarts} reinícios{a.oomKilled ? ' · já teve OOMKilled' : ''}</span></div>
          <div><span className="muted">CPU</span><span>uso {formatCores(a.cpu.usage)} · reservado {formatCores(a.cpu.request)} · limit {a.cpu.limit ? formatCores(a.cpu.limit) : 'sem limit'}</span></div>
          <div><span className="muted">Memória</span><span>uso {formatBytes(a.memory.usage)} · reservado {formatBytes(a.memory.request)} · limit {a.memory.limit ? formatBytes(a.memory.limit) : 'sem limit'}</span></div>
          {a.jvm && (
            <div>
              <span className="muted">JVM</span>
              <span>
                {a.jvm.xms ? `-Xms ${formatBytes(a.jvm.xms)} · ` : ''}
                {a.jvm.xmx ? `-Xmx ${formatBytes(a.jvm.xmx)}` : ''}
                {a.jvm.maxRamPct ? `MaxRAMPercentage ${a.jvm.maxRamPct}%` : ''}
              </span>
            </div>
          )}
          {a.evidence.length > 0 && <div><span className="muted">Detectado por</span><span>{a.evidence.join(' · ')}</span></div>}
        </div>
        {isJava && a.jvm?.xmx && a.memory.limit > 0 && a.jvm.xmx > a.memory.limit * 0.8 && (
          <div className="hint warn-hint">
            O heap máximo ({formatBytes(a.jvm.xmx)}) está perto ou acima do limit de memória do contêiner ({formatBytes(a.memory.limit)}). A JVM usa memória além do heap
            (metaspace, threads, buffers), então o pod corre risco de OOMKilled.
          </div>
        )}

        {err && <div className="error-box">{err}</div>}
        {!m && !err && <div className="muted small">Buscando métricas…</div>}
        {m && (
          <>
            <div className="muted small app-source">
              <Icon name="info" size={12} /> Fonte: {m.detail}
            </div>
            {(m.cpu || m.memory) && (
              <>
                <Chart title="CPU (núcleos)" series={[{ name: 'Uso', data: m.cpu, color: '#2dd4bf' }]} fmt={formatCores} limit={a.cpu.limit || undefined} request={a.cpu.request || undefined} />
                <Chart
                  title="Memória (working set)"
                  series={[{ name: 'Uso', data: m.memory, color: '#60a5fa' }]}
                  fmt={formatBytes}
                  limit={a.memory.limit || undefined}
                  request={a.memory.request || undefined}
                />
              </>
            )}
            {isJava && m.jvm && <JvmView samples={m.jvm} limit={a.memory.limit} />}
            {isJava && m.jvmError && (
              <div className="hint warn-hint">
                Não foi possível ler a JVM dentro do pod: {m.jvmError}.
              </div>
            )}
            {isJava && !m.jvm && heapUsed && heapUsed.length > 0 && (
              <>
                <div className="jvm-kpis">
                  <div>
                    <span className="muted small">Heap usado</span>
                    <b>{formatBytes(lastHeap)}</b>
                    {maxHeap ? <span className="muted small">de {formatBytes(maxHeap)} ({Math.round(pct(lastHeap, maxHeap))}%)</span> : null}
                  </div>
                  <div>
                    <span className="muted small">Non-heap</span>
                    <b>{formatBytes(nonHeap?.at(-1)?.[1])}</b>
                  </div>
                  <div>
                    <span className="muted small">Threads</span>
                    <b>{threads?.at(-1)?.[1] ?? '—'}</b>
                  </div>
                  <div>
                    <span className="muted small">Tempo em GC</span>
                    <b>{gc?.length ? `${(gc.at(-1)![1] * 100).toFixed(2)}%` : '—'}</b>
                  </div>
                </div>
                <Chart
                  title="Heap da JVM"
                  series={[
                    { name: 'Usado', data: heapUsed, color: '#f0883e' },
                    { name: 'Non-heap', data: nonHeap, color: '#a78bfa' }
                  ]}
                  fmt={formatBytes}
                  limit={maxHeap}
                  limitLabel="heap máx."
                />
                <Chart title="Tempo em GC (% do tempo)" series={[{ name: 'GC', data: gc?.map(([t, v]) => [t, v * 100]), color: '#f05252' }]} fmt={(n) => `${(n ?? 0).toFixed(2)}%`} />
                <Chart title="Threads vivas" series={[{ name: 'Threads', data: threads, color: '#31c48d' }]} fmt={(n) => String(Math.round(n ?? 0))} />
              </>
            )}
            {m.note && <div className="hint">{m.note}</div>}
            {!m.cpu && !m.memory && !heapUsed?.length && !m.note && (
              <div className="muted small">Sem histórico para esta aplicação. O consumo atual está no resumo acima.</div>
            )}
          </>
        )}
      </div>
    </aside>
  )
}

/** Gráfico de linha simples com linhas de reservado e limit e leitura ao passar o mouse. */
export function Chart({
  title,
  series,
  fmt,
  limit,
  request,
  limitLabel = 'limit'
}: {
  title: string
  series: { name: string; data?: Series; color: string }[]
  fmt: (n?: number) => string
  limit?: number
  request?: number
  limitLabel?: string
}) {
  const [hover, setHover] = useState<number>()
  const list = series.filter((s) => s.data && s.data.length > 0) as { name: string; data: Series; color: string }[]
  if (!list.length) return null
  const W = 520
  const H = 130
  const P = { l: 56, r: 10, t: 10, b: 20 }
  const all = list.flatMap((s) => s.data)
  const t0 = Math.min(...all.map((p) => p[0]))
  const t1 = Math.max(...all.map((p) => p[0]), t0 + 60_000)
  const top = Math.max(...all.map((p) => p[1]), limit ?? 0, request ?? 0) * 1.1 || 1
  const x = (t: number) => P.l + ((t - t0) / (t1 - t0)) * (W - P.l - P.r)
  const y = (v: number) => H - P.b - (v / top) * (H - P.t - P.b)
  const path = (d: Series) => d.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('')
  const clock = (t: number) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  const ref = list[0].data
  const h = hover != null ? ref[hover] : undefined
  return (
    <div className="app-chart">
      <div className="app-chart-head">
        <b>{title}</b>
        <span className="legend inline">
          {list.map((s) => (
            <span key={s.name}>
              <i style={{ background: s.color }} /> {s.name} {fmt(s.data.at(-1)![1])}
            </span>
          ))}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
          const t = t0 + ((((e.clientX - r.left) / r.width) * W - P.l) / (W - P.l - P.r)) * (t1 - t0)
          let best = 0
          ref.forEach((p, i) => Math.abs(p[0] - t) < Math.abs(ref[best][0] - t) && (best = i))
          setHover(best)
        }}
        onMouseLeave={() => setHover(undefined)}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={P.l} x2={W - P.r} y1={y(top * f)} y2={y(top * f)} className="grid" />
            <text x={P.l - 5} y={y(top * f) + 3} textAnchor="end" className="tick">{fmt(top * f)}</text>
          </g>
        ))}
        <text x={P.l} y={H - 5} className="tick">{clock(t0)}</text>
        <text x={W - P.r} y={H - 5} textAnchor="end" className="tick">{clock(t1)}</text>
        {request != null && (
          <g>
            <line x1={P.l} x2={W - P.r} y1={y(request)} y2={y(request)} stroke="#a78bfa" strokeDasharray="4 3" />
            <text x={W - P.r - 2} y={y(request) - 3} textAnchor="end" className="tick">reservado</text>
          </g>
        )}
        {limit != null && (
          <g>
            <line x1={P.l} x2={W - P.r} y1={y(limit)} y2={y(limit)} stroke="#f05252" strokeDasharray="4 3" />
            <text x={W - P.r - 2} y={y(limit) - 3} textAnchor="end" className="tick">{limitLabel}</text>
          </g>
        )}
        {list.map((s) => (
          <g key={s.name}>
            {s.data.length > 1 && <path d={`${path(s.data)}L${x(s.data.at(-1)![0])},${H - P.b}L${x(s.data[0][0])},${H - P.b}Z`} fill={s.color} opacity=".12" />}
            <path d={path(s.data)} fill="none" stroke={s.color} strokeWidth="1.6" />
            {s.data.length === 1 && <circle cx={x(s.data[0][0])} cy={y(s.data[0][1])} r="3" fill={s.color} />}
          </g>
        ))}
        {h && <line x1={x(h[0])} x2={x(h[0])} y1={P.t} y2={H - P.b} className="cross" />}
      </svg>
      {h && (
        <div className="app-chart-tip">
          {clock(h[0])} ·{' '}
          {list.map((s) => {
            const p = s.data.reduce((b, q) => (Math.abs(q[0] - h[0]) < Math.abs(b[0] - h[0]) ? q : b), s.data[0])
            return (
              <span key={s.name}>
                {s.name} {fmt(p[1])}{' '}
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}

const dur = (s: number) => (s >= 86400 ? `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h` : s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}min` : `${Math.floor(s / 60)}min`)

/** Painel da JVM a partir das amostras lidas no pod (os contadores do jstat). */
export function JvmView({ samples, limit }: { samples: JvmSample[]; limit: number }) {
  const last = samples.at(-1)!
  const ser = (f: (s: JvmSample) => number | undefined): Series =>
    samples.filter((s) => f(s) != null).map((s) => [s.t, f(s)!] as [number, number])
  const gcTotal = (s: JvmSample) => s.collectors.reduce((a, c) => a + c.time, 0)
  const gcCount = (s: JvmSample) => s.collectors.reduce((a, c) => a + c.count, 0)
  // Taxas entre leituras seguidas (ignora quando a JVM reiniciou ou trocou de pod).
  const rate = (f: (s: JvmSample) => number, scale: number): Series =>
    samples.slice(1).flatMap((s, i) => {
      const p = samples[i]
      const dt = (s.t - p.t) / 1000
      const dv = f(s) - f(p)
      return s.pod === p.pod && dt > 0 && dv >= 0 ? [[s.t, (dv / dt) * scale] as [number, number]] : []
    })
  const gcPct = rate(gcTotal, 100)
  const gcPerMin = rate(gcCount, 60)
  const heapPct = last.heapMax ? (last.heapUsed / last.heapMax) * 100 : 0
  const totalGcPct = last.uptime ? (gcTotal(last) / last.uptime) * 100 : 0
  return (
    <>
      <div className="jvm-kpis" title={[last.vm ?? 'JVM', last.javaVersion && `Java ${last.javaVersion}`, last.gcPolicy && `GC ${last.gcPolicy}`, `no ar há ${dur(last.uptime)}`, `pod ${last.pod}`].filter(Boolean).join(' · ')}>
        <div title={`de ${formatBytes(last.heapMax)} (${Math.round(heapPct)}%) · alocado ${formatBytes(last.heapCommitted)}`}>
          <span className="muted small">Heap usado</span>
          <b className={heapPct >= 90 ? 'error' : heapPct >= 75 ? 'warn' : ''}>{formatBytes(last.heapUsed)}</b>
        </div>
        <div>
          <span className="muted small">Metaspace</span>
          <b>{formatBytes(last.metaspace)}</b>
        </div>
        <div>
          <span className="muted small">Threads</span>
          <b>{last.threads ?? '—'}</b>
        </div>
        <div title="Desde que a JVM subiu">
          <span className="muted small">Tempo em GC</span>
          <b className={totalGcPct >= 10 ? 'error' : totalGcPct >= 3 ? 'warn' : ''}>{totalGcPct.toFixed(2)}%</b>
        </div>
      </div>
      <table className="compact jvm-gc">
        <thead>
          <tr>
            <th>Coletor</th>
            <th className="num">Coletas</th>
            <th className="num">Tempo total</th>
            <th className="num">Média</th>
          </tr>
        </thead>
        <tbody>
          {last.collectors.filter((c) => c.count > 0 || c.time > 0).map((c) => (
            <tr key={c.name}>
              <td>{c.name}</td>
              <td className="num">{c.count}</td>
              <td className="num">{c.time.toFixed(2)} s</td>
              <td className="num">{c.count ? `${((c.time / c.count) * 1000).toFixed(1)} ms` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {limit > 0 && last.heapMax > limit * 0.8 && (
        <div
          className="hint warn-hint"
          title={last.heapFlags ? `Opções de heap da JVM: ${last.heapFlags}` : 'A linha de comando da JVM não tem -Xmx: o máximo foi calculado pela própria JVM.'}
        >
          {Math.abs(last.heapMax - limit) <= limit * 0.01
            ? `O heap máximo (${formatBytes(last.heapMax)}${xmxOf(last.heapFlags)}) é igual ao limit do contêiner (${formatBytes(limit)}): somando metaspace, threads e memória nativa, o pod leva OOMKilled antes de o heap chegar ao máximo.`
            : last.heapMax > limit
            ? `O heap máximo (${formatBytes(last.heapMax)}${xmxOf(last.heapFlags)}) é maior que o limit do contêiner (${formatBytes(limit)}): se o heap crescer, o pod leva OOMKilled antes de a JVM chegar ao máximo.`
            : `O heap máximo (${formatBytes(last.heapMax)}${xmxOf(last.heapFlags)}) está perto do limit do contêiner (${formatBytes(limit)}). Somando metaspace e threads, o pod pode levar OOMKilled.`}
        </div>
      )}
      <Chart
        title="Heap da JVM"
        series={[
          { name: 'Usado', data: ser((s) => s.heapUsed), color: '#f0883e' },
          { name: 'Alocado', data: ser((s) => s.heapCommitted), color: '#60a5fa' }
        ]}
        fmt={formatBytes}
        limit={last.heapMax || undefined}
        limitLabel="máximo (-Xmx)"
      />
      <Chart
        title="Gerações do heap"
        series={[
          { name: 'Jovem', data: ser((s) => s.young), color: '#2dd4bf' },
          { name: 'Antiga', data: ser((s) => s.old), color: '#a78bfa' }
        ]}
        fmt={formatBytes}
      />
      <Chart title="Tempo em GC (% do tempo)" series={[{ name: 'GC', data: gcPct, color: '#f05252' }]} fmt={(n) => `${(n ?? 0).toFixed(2)}%`} />
      <Chart title="Coletas por minuto" series={[{ name: 'Coletas', data: gcPerMin, color: '#e3a008' }]} fmt={(n) => (n ?? 0).toFixed(1)} />
      <Chart title="Threads vivas" series={[{ name: 'Threads', data: ser((s) => s.threads), color: '#31c48d' }]} fmt={(n) => String(Math.round(n ?? 0))} />
      <Chart title="Metaspace" series={[{ name: 'Metaspace', data: ser((s) => s.metaspace), color: '#c084fc' }]} fmt={formatBytes} />
    </>
  )
}

/** ", -Xmx12g" quando a JVM foi iniciada com -Xmx. */
function xmxOf(flags?: string): string {
  const m = /-Xmx\S+/.exec(flags ?? '')
  return m ? `, ${m[0]}` : ''
}
