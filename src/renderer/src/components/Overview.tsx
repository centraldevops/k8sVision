import { useEffect, useMemo, useState } from 'react'
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState
} from '@tanstack/react-table'
import type { ClusterCapacity, ClusterOverview, HistorySample, NodeCapacity, WorkloadSummary } from '@shared/api'
import type { KubeObject } from '@shared/resources'
import { age } from '@shared/resources'
import { errorText, formatBytes, formatCores, kube } from '../util'
import { analyze, isWorker, type Level } from './ClusterHealth'
import { Icon, type IconName } from './icons'

/** Objeto que a Visão geral pede para abrir no app (tabela de alertas, nós). */
export interface OpenRef {
  kind: string
  apiVersion?: string
  name: string
  namespace?: string
}

const pct = (a = 0, b = 0) => (b > 0 ? (a / b) * 100 : 0)
const fmtPct = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`
const tone = (v: number): Level => (v >= 85 ? 'error' : v >= 70 ? 'warn' : 'ok')
const C = { use: '#2dd4bf', req: '#a78bfa', lim: '#f59e0b', mem: '#60a5fa', pods: '#c084fc' }

/**
 * Visão geral do cluster: faixa de status, cartões de saúde e recursos, matriz de nós,
 * linha do tempo da última hora (amostrada pelo app), resumo de workloads e alertas.
 * Só mostra dados reais do cluster; o histórico começa quando o app abre o cluster.
 */
export function Overview({ refreshKey, onOpen }: { refreshKey: number; onOpen?: (ref: OpenRef) => void }) {
  const [data, setData] = useState<ClusterOverview>()
  const [cap, setCap] = useState<ClusterCapacity>()
  const [hist, setHist] = useState<HistorySample[]>([])
  const [wl, setWl] = useState<WorkloadSummary>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    let alive = true
    const load = () => {
      void kube()
        .overview()
        .then((d) => alive && (setData(d), setError(undefined)))
        .catch((e) => alive && setError(errorText(e)))
      void Promise.resolve()
        .then(() => kube().capacity())
        .then((c) => alive && setCap(c))
        .catch(() => undefined)
      void Promise.resolve()
        .then(() => kube().history())
        .then((h) => alive && setHist(h))
        .catch(() => undefined)
      void Promise.resolve()
        .then(() => kube().workloads())
        .then((w) => alive && setWl(w))
        .catch(() => undefined)
    }
    load()
    const t = setInterval(load, 15_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [refreshKey])

  const a = useMemo(() => (cap ? analyze(cap) : undefined), [cap])

  if (error) return <div className="pad"><div className="error-box">{error}</div></div>
  if (!data) return <div className="muted pad">Carregando visão geral…</div>

  const masters = cap?.nodes.filter((n) => !isWorker(n)) ?? []
  const workers = cap?.nodes.filter(isWorker) ?? []
  const podsAlloc = cap?.nodes.reduce((s, n) => s + n.pods.allocatable, 0) ?? 0
  const cpuReq = cap?.nodes.reduce((s, n) => s + n.cpu.requests, 0)
  const cpuLim = cap?.nodes.reduce((s, n) => s + n.cpu.limits, 0)
  const memReq = cap?.nodes.reduce((s, n) => s + n.memory.requests, 0)
  const memLim = cap?.nodes.reduce((s, n) => s + n.memory.limits, 0)
  const checksOk = a ? a.checks.filter((c) => c.level === 'ok').length : 0
  const overall: Level = a ? (['error', 'warn', 'info'] as Level[]).find((l) => a.checks.some((c) => c.level === l)) ?? 'ok' : 'ok'
  const alerts = buildAlerts(data, a?.findings ?? [])
  const critical = alerts.filter((x) => x.level === 'error').length
  const warnings = alerts.filter((x) => x.level === 'warn').length

  return (
    <div className="ov">
      <div className="ov-title">
        <h2>Visão geral</h2>
        {data.version && (
          <span className="ov-chip">
            <Icon name="overview" size={13} /> Kubernetes {data.version}
          </span>
        )}
      </div>

      <div className="ov-strip">
        <Strip label="Saúde" value={a ? `${LEVEL_WORD[overall]} · ${checksOk}/${a.checks.length} ok` : '—'} sub="verificações aprovadas" level={overall} />
        <Strip label="Nós" value={`${data.nodes.ready}/${data.nodes.total} prontos`} sub={cap ? `${masters.length} control-plane · ${workers.length} workers` : undefined} />
        <Strip label="Pods" value={`${data.pods.running} em execução`} sub={podsAlloc ? `capacidade ${podsAlloc}` : undefined} />
        <Strip label="Alertas ativos" value={`${critical} críticos · ${warnings} atenção`} level={critical ? 'error' : warnings ? 'warn' : 'ok'} />
        <Strip label="Telemetria" value={data.metricsAvailable ? 'metrics-server' : 'sem métricas'} sub={data.metricsAvailable ? 'amostra a cada 30 s' : 'instale o metrics-server'} level={data.metricsAvailable ? 'ok' : 'warn'} />
        <Strip label="Período" value="Última 1 hora" sub={hist.length ? `coletando desde ${clock(hist[0].t)}` : 'coletando…'} />
      </div>

      <div className="ov-cards">
        <div className="ov-card health-card">
          <div className="ov-card-head">
            <span>Saúde do cluster</span>
            {a && <span className={`badge ${overall}`}>{LEVEL_WORD[overall]}</span>}
          </div>
          {a ? (
            <div className="hc-body">
              <Ring
                size={92}
                stroke={9}
                arcs={[{ value: pct(checksOk, a.checks.length), color: overall === 'ok' ? '#31c48d' : overall === 'error' ? '#f05252' : '#e3a008' }]}
                center={`${checksOk}/${a.checks.length}`}
                sub="ok"
              />
              <div className="hc-groups">
                <div>
                  <b>{masters.length} control-plane</b>
                  <span className={masters.every((n) => n.ready && !n.pressures.length) ? 'ok' : 'error'}>
                    {masters.filter((n) => n.ready && !n.pressures.length).length} saudáveis
                  </span>
                </div>
                <div>
                  <b>{workers.length} workers</b>
                  <span className="ok">{workers.filter((n) => !n.pressures.length).length} prontos</span>
                  {a.findings.some((f) => f.level !== 'ok' && /nó|Memória acima/.test(f.title)) && <span className="warn">com alertas de memória</span>}
                </div>
              </div>
            </div>
          ) : (
            <div className="muted small">Calculando…</div>
          )}
          {a && (
            <div className="hc-foot">
              <span><Icon name="workloads" size={13} /> Espaço para <b>+{a.headroom}</b> pods</span>
              <span><Icon name="nodes" size={13} /> Aguenta perder 1 nó: {a.n1 ? <b className="ok">sim</b> : <b className="warn">não</b>}</span>
            </div>
          )}
        </div>
        <ResourceCard
          title="CPU"
          icon="cpu"
          used={data.cpu.usage}
          req={cpuReq}
          lim={cpuLim}
          alloc={data.cpu.allocatable}
          unit="núcleos"
          format={formatCores}
          spark={hist.map((s) => s.cpu)}
        />
        <ResourceCard
          title="Memória"
          icon="memory"
          used={data.memory.usage}
          req={memReq}
          lim={memLim}
          alloc={data.memory.allocatable}
          format={formatBytes}
          spark={hist.map((s) => s.memory)}
        />
        <PodsCard data={data} alloc={podsAlloc} />
      </div>

      <div className="ov-mid">
        <NodeMatrix masters={masters} workers={workers} hist={hist} onOpen={(name) => onOpen?.({ kind: 'Node', apiVersion: 'v1', name })} />
        <div className="ov-col">
          <Timeline hist={hist} cpuAlloc={data.cpu.allocatable} memAlloc={data.memory.allocatable} metrics={data.metricsAvailable} />
          <Workloads wl={wl} pods={data.pods} />
        </div>
      </div>

      <AlertsTable rows={alerts} onOpen={onOpen} />
    </div>
  )
}

const LEVEL_WORD: Record<Level, string> = { ok: 'Saudável', info: 'Com avisos', warn: 'Atenção', error: 'Crítico' }
const clock = (t: number) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

function Strip({ label, value, sub, badge, level }: { label: string; value: string; sub?: string; badge?: string; level?: Level }) {
  return (
    <div className="strip-item">
      <div className="strip-label">{label}</div>
      <div className={`strip-value ${level && level !== 'ok' ? level : ''}`}>
        {level && <i className={`dot ${level}`} />}
        {value}
        {badge && <span className={`badge ${level}`}>{badge}</span>}
      </div>
      {sub && <div className="strip-sub">{sub}</div>}
    </div>
  )
}

/** Anel(éis) concêntricos: cada arco é uma fração de 0 a 100. */
function Ring({ size, stroke, arcs, center, sub }: { size: number; stroke: number; arcs: { value: number; color: string }[]; center?: string; sub?: string }) {
  const c = size / 2
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="ring">
      {arcs.map((arc, i) => {
        const r = c - stroke / 2 - i * (stroke + 3)
        const len = 2 * Math.PI * r
        return (
          <g key={i}>
            <circle cx={c} cy={c} r={r} className="ring-track" strokeWidth={stroke} />
            <circle
              cx={c}
              cy={c}
              r={r}
              fill="none"
              stroke={arc.color}
              strokeWidth={stroke}
              strokeLinecap="round"
              strokeDasharray={`${(Math.min(100, Math.max(0, arc.value)) / 100) * len} ${len}`}
              transform={`rotate(-90 ${c} ${c})`}
              className="ring-arc"
            />
          </g>
        )
      })}
      {center && (
        <text x={c} y={c + (sub ? 1 : 5)} textAnchor="middle" className="ring-center">
          {center}
        </text>
      )}
      {sub && (
        <text x={c} y={c + 15} textAnchor="middle" className="ring-sub">
          {sub}
        </text>
      )}
    </svg>
  )
}

/** Minigráfico de linha com área. */
function Spark({ values, color, w = 120, h = 28, max }: { values: number[]; color: string; w?: number; h?: number; max?: number }) {
  if (values.length < 2) return <svg width={w} height={h} className="spark empty" />
  const top = max ?? (Math.max(...values) * 1.15 || 1)
  const lo = max != null ? 0 : Math.min(...values) * 0.85
  const x = (i: number) => (i / (values.length - 1)) * w
  const y = (v: number) => h - 2 - ((v - lo) / (top - lo || 1)) * (h - 4)
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="spark">
      <path d={`${line}L${w},${h}L0,${h}Z`} fill={color} opacity=".15" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" />
    </svg>
  )
}

function ResourceCard(props: {
  title: string
  icon: IconName
  used?: number
  req?: number
  lim?: number
  alloc: number
  format: (n?: number) => string
  unit?: string
  spark: number[]
}) {
  const u = pct(props.used, props.alloc)
  return (
    <div className="ov-card">
      <div className="ov-card-head">
        <span>
          <Icon name={props.icon} size={14} /> {props.title}: {props.used != null ? props.format(props.used) : '—'} / {props.format(props.alloc)} {props.unit ?? ''}
        </span>
        <b className={tone(u)}>{props.used != null ? fmtPct(u) : ''}</b>
      </div>
      <div className="ov-bar">
        <i style={{ width: `${Math.min(100, u)}%`, background: C.use }} />
      </div>
      <div className="rc-body">
        <Ring
          size={92}
          stroke={7}
          arcs={[
            { value: u, color: C.use },
            { value: pct(props.req, props.alloc), color: C.req },
            { value: pct(props.lim, props.alloc), color: C.lim }
          ]}
        />
        <ul className="legend">
          <li><i style={{ background: C.use }} /> Uso <b>{props.used != null ? props.format(props.used) : '—'}</b></li>
          <li><i style={{ background: C.req }} /> Reservado <b>{props.format(props.req)}</b> <small>{fmtPct(pct(props.req, props.alloc))}</small></li>
          <li><i style={{ background: C.lim }} /> Limits <b>{props.format(props.lim)}</b> <small>{fmtPct(pct(props.lim, props.alloc))}</small></li>
          <li><i className="alloc" /> Alocável <b>{props.format(props.alloc)}</b></li>
        </ul>
      </div>
      <div className="rc-spark">
        <span className="muted small">uso na última hora</span>
        <Spark values={props.spark} color={C.use} w={150} />
      </div>
    </div>
  )
}

function PodsCard({ data, alloc }: { data: ClusterOverview; alloc: number }) {
  const total = data.pods.total
  const run = pct(data.pods.running, alloc)
  return (
    <div className="ov-card">
      <div className="ov-card-head">
        <span>
          <Icon name="workloads" size={14} /> Pods: {data.pods.running} / {alloc || '—'} de capacidade
        </span>
        <b className={tone(run)}>{alloc ? fmtPct(run) : ''}</b>
      </div>
      <div className="ov-bar">
        <i style={{ width: `${Math.min(100, run)}%`, background: C.pods }} />
      </div>
      <div className="rc-body">
        <Ring
          size={92}
          stroke={9}
          arcs={[{ value: pct(data.pods.running, total), color: '#31c48d' }]}
          center={String(data.pods.running)}
          sub={`de ${total}`}
        />
        <ul className="legend">
          <li><i style={{ background: '#31c48d' }} /> Em execução <b>{data.pods.running}</b></li>
          <li><i style={{ background: '#e3a008' }} /> Pendentes <b>{data.pods.pending}</b></li>
          <li><i style={{ background: '#f05252' }} /> Com falha <b>{data.pods.failed}</b></li>
          <li><i className="alloc" /> Outros (concluídos) <b>{Math.max(0, total - data.pods.running - data.pods.pending - data.pods.failed)}</b></li>
        </ul>
      </div>
    </div>
  )
}

/** Matriz de nós agrupada: control-plane e workers, com uso atual e minigráfico de memória. */
function NodeMatrix({ masters, workers, hist, onOpen }: { masters: NodeCapacity[]; workers: NodeCapacity[]; hist: HistorySample[]; onOpen: (name: string) => void }) {
  const group = (title: string, list: NodeCapacity[]) =>
    list.length > 0 && (
      <div className="nm-group">
        <div className="nm-title">
          {title} <span className="muted">({list.length})</span>
        </div>
        <div className="nm-grid">
          {list.map((n) => {
            const cpu = n.cpu.usage != null ? pct(n.cpu.usage, n.cpu.allocatable) : undefined
            const mem = n.memory.usage != null ? pct(n.memory.usage, n.memory.allocatable) : undefined
            const memOver = n.memory.usage != null && n.memory.usage > n.memory.requests * 1.1 && isWorker(n)
            const state: Level = !n.ready || n.pressures.length ? 'error' : n.unschedulable ? 'info' : tone(Math.max(cpu ?? 0, mem ?? 0)) !== 'ok' ? tone(Math.max(cpu ?? 0, mem ?? 0)) : 'ok'
            const word = !n.ready ? 'Fora do ar' : n.pressures.length ? n.pressures[0] : n.unschedulable ? 'Isolado' : state === 'ok' ? 'Pronto' : 'Carregado'
            const series = hist.map((s) => pct(s.nodes[n.name]?.memory, n.memory.allocatable))
            return (
              <button key={n.name} className={`nm-card ${state}`} onClick={() => onOpen(n.name)} title={`Abrir ${n.name}`}>
                <div className="nm-head">
                  <span className="nm-name">{n.name}</span>
                  <span className={`badge ${state}`}>{word}</span>
                </div>
                <div className="nm-row">
                  <span><Icon name="workloads" size={12} /> {n.pods.count} pods</span>
                  <span><Icon name="cpu" size={12} /> {cpu != null ? fmtPct(cpu) : '—'}</span>
                  <span><Icon name="memory" size={12} /> {mem != null ? fmtPct(mem) : '—'}</span>
                </div>
                <div className="nm-foot">
                  <span className={memOver ? 'warn small' : 'muted small'}>{memOver ? 'RAM acima do reservado' : 'RAM na última hora'}</span>
                  <Spark values={series} color={memOver ? '#e3a008' : C.mem} w={86} h={22} max={100} />
                </div>
              </button>
            )
          })}
        </div>
      </div>
    )
  return (
    <div className="ov-card nm">
      <div className="ov-card-head">
        <span>Matriz de nós ({masters.length + workers.length})</span>
      </div>
      {group('Control-plane', masters)}
      {group('Workers', workers)}
    </div>
  )
}

/** Linha do tempo da última hora: CPU e memória em % do alocável (eixo esquerdo) e pods em execução (direito). */
function Timeline({ hist, cpuAlloc, memAlloc, metrics }: { hist: HistorySample[]; cpuAlloc: number; memAlloc: number; metrics: boolean }) {
  const [hover, setHover] = useState<number>()
  const W = 620
  const H = 220
  const P = { l: 38, r: 38, t: 12, b: 26 }
  const now = Date.now()
  // Janela: a última hora; enquanto o histórico é menor, aproxima no que já foi coletado (mín. 5 min).
  const t0 = Math.max(now - 60 * 60_000, Math.min((hist[0]?.t ?? now) - 15_000, now - 5 * 60_000))
  const cpu = hist.map((s) => pct(s.cpu, cpuAlloc))
  const mem = hist.map((s) => pct(s.memory, memAlloc))
  const pods = hist.map((s) => s.pods ?? 0)
  const top = Math.min(100, Math.max(20, Math.ceil((Math.max(0, ...cpu, ...mem) * 1.25) / 10) * 10))
  const podTop = Math.max(10, Math.ceil((Math.max(0, ...pods) * 1.2) / 10) * 10)
  const x = (t: number) => P.l + ((t - t0) / (now - t0)) * (W - P.l - P.r)
  const y = (v: number) => H - P.b - (Math.min(top, v) / top) * (H - P.t - P.b)
  const yp = (v: number) => H - P.b - (v / podTop) * (H - P.t - P.b)
  const path = (vals: number[], fy: (v: number) => number) => vals.map((v, i) => `${i ? 'L' : 'M'}${x(hist[i].t).toFixed(1)},${fy(v).toFixed(1)}`).join('')
  const area = (vals: number[]) => `${path(vals, y)}L${x(hist[hist.length - 1].t)},${H - P.b}L${x(hist[0].t)},${H - P.b}Z`
  const ticks = Array.from({ length: 6 }, (_, i) => t0 + (i * (now - t0)) / 5)
  const h = hover != null ? hist[hover] : undefined
  return (
    <div className="ov-card tl">
      <div className="ov-card-head">
        <span>Uso de recursos na última hora</span>
        <span className="legend inline">
          <span><i style={{ background: C.use }} /> CPU</span>
          <span><i style={{ background: C.mem }} /> Memória</span>
          <span><i style={{ background: C.pods }} /> Pods</span>
        </span>
      </div>
      {!metrics ? (
        <div className="muted small pad">Sem metrics-server no cluster: não há uso real para mostrar.</div>
      ) : hist.length < 2 ? (
        <div className="muted small pad">Coletando… o app registra uma amostra a cada 30 s desde que abriu o cluster. O gráfico aparece a partir da segunda amostra.</div>
      ) : (
        <div className="tl-stage">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            width="100%"
            onMouseMove={(e) => {
              const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
              const t = t0 + (((e.clientX - r.left) / r.width) * W - P.l) / (W - P.l - P.r) * (now - t0)
              let best = 0
              hist.forEach((s, i) => Math.abs(s.t - t) < Math.abs(hist[best].t - t) && (best = i))
              setHover(best)
            }}
            onMouseLeave={() => setHover(undefined)}
          >
            {[0, 0.25, 0.5, 0.75, 1].map((f) => (
              <g key={f}>
                <line x1={P.l} x2={W - P.r} y1={y(top * f)} y2={y(top * f)} className="grid" />
                <text x={P.l - 6} y={y(top * f) + 3} textAnchor="end" className="tick">{Math.round(top * f)}%</text>
                <text x={W - P.r + 6} y={yp(podTop * f) + 3} className="tick">{Math.round(podTop * f)}</text>
              </g>
            ))}
            {ticks.map((t) => (
              <text key={t} x={x(t)} y={H - 8} textAnchor="middle" className="tick">{clock(t)}</text>
            ))}
            <path d={area(mem)} fill={C.mem} opacity=".14" />
            <path d={path(mem, y)} fill="none" stroke={C.mem} strokeWidth="1.8" />
            <path d={area(cpu)} fill={C.use} opacity=".14" />
            <path d={path(cpu, y)} fill="none" stroke={C.use} strokeWidth="1.8" />
            {pods.some((p) => p > 0) && <path d={path(pods, yp)} fill="none" stroke={C.pods} strokeWidth="1.4" strokeDasharray="4 3" />}
            {h && (
              <g>
                <line x1={x(h.t)} x2={x(h.t)} y1={P.t} y2={H - P.b} className="cross" />
                <circle cx={x(h.t)} cy={y(cpu[hover!])} r="3.5" fill={C.use} />
                <circle cx={x(h.t)} cy={y(mem[hover!])} r="3.5" fill={C.mem} />
              </g>
            )}
            <text transform={`translate(10 ${(H - P.b) / 2}) rotate(-90)`} textAnchor="middle" className="tick">% do alocável</text>
          </svg>
          {h && (
            <div className="tl-tip" style={{ left: `${(x(h.t) / W) * 100}%` }}>
              <b>{clock(h.t)}</b>
              <div><i style={{ background: C.use }} /> CPU {formatCores(h.cpu)} ({fmtPct(cpu[hover!])})</div>
              <div><i style={{ background: C.mem }} /> Memória {formatBytes(h.memory)} ({fmtPct(mem[hover!])})</div>
              {h.pods != null && <div><i style={{ background: C.pods }} /> {h.pods} pods em execução</div>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Workloads({ wl, pods }: { wl?: WorkloadSummary; pods: ClusterOverview['pods'] }) {
  const Item = ({ label, ok, total, extra }: { label: string; ok: number; total: number; extra?: string }) => (
    <div className="wl-item">
      <div className="wl-label">{label}</div>
      <div className="wl-bar">
        <i className="ok" style={{ width: `${pct(ok, total || 1)}%` }} />
        <i className="bad" style={{ width: `${pct(total - ok, total || 1)}%` }} />
      </div>
      <div className="wl-val">
        {ok}/{total} <span className={ok === total ? 'ok' : 'warn'}>{extra ?? (ok === total ? 'OK' : `${total - ok} com problema`)}</span>
      </div>
    </div>
  )
  return (
    <div className="ov-card">
      <div className="ov-card-head">
        <span>Resumo de workloads</span>
      </div>
      {!wl ? (
        <div className="muted small">Carregando…</div>
      ) : (
        <div className="wl">
          <Item label="Deployments" ok={wl.deployments.ready} total={wl.deployments.total} />
          <Item label="StatefulSets" ok={wl.statefulsets.ready} total={wl.statefulsets.total} />
          <Item label="DaemonSets" ok={wl.daemonsets.ready} total={wl.daemonsets.total} />
          <Item label="Pods" ok={pods.running} total={pods.running + pods.pending + pods.failed} extra={`${pods.pending} pendentes · ${pods.failed} com falha`} />
          <div className="wl-item">
            <div className="wl-label">Services</div>
            <div className="wl-bar"><i className="svc" style={{ width: '100%' }} /></div>
            <div className="wl-val">{wl.services}</div>
          </div>
          <div className="wl-item">
            <div className="wl-label">Jobs</div>
            <div className="wl-bar">
              <i className="ok" style={{ width: `${pct(wl.jobs.succeeded, wl.jobs.succeeded + wl.jobs.failed + wl.jobs.active || 1)}%` }} />
              <i className="svc" style={{ width: `${pct(wl.jobs.active, wl.jobs.succeeded + wl.jobs.failed + wl.jobs.active || 1)}%` }} />
              <i className="bad" style={{ width: `${pct(wl.jobs.failed, wl.jobs.succeeded + wl.jobs.failed + wl.jobs.active || 1)}%` }} />
            </div>
            <div className="wl-val">
              {wl.jobs.succeeded} ok · {wl.jobs.active} ativos · <span className={wl.jobs.failed ? 'error' : ''}>{wl.jobs.failed} falharam</span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Alertas e eventos
// ---------------------------------------------------------------------------

interface AlertRow {
  level: Level
  reason: string
  message: string
  object: string
  ref?: OpenRef
  type: 'Evento' | 'Diagnóstico'
  time?: string
  ts: number
}

const CRITICAL_REASONS = /BackOff|Failed|OOM|Evicted|Unhealthy.*Liveness|NodeNotReady|FailedScheduling/i

function buildAlerts(data: ClusterOverview, findings: { level: Level; title: string; detail: string }[]): AlertRow[] {
  const events: AlertRow[] = data.warnings.map((e: KubeObject) => {
    const io = e.involvedObject as { kind?: string; name?: string; namespace?: string; apiVersion?: string } | undefined
    const time = (e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp) as string | undefined
    const reason = String(e.reason ?? 'Warning')
    const message = String(e.message ?? '')
    return {
      level: CRITICAL_REASONS.test(reason) || /ImagePullBackOff|ErrImagePull/.test(message) ? 'error' : 'warn',
      reason: /ImagePullBackOff|ErrImagePull|Failed to pull image/.test(message) && reason === 'Failed' ? 'ImagePullBackOff' : reason,
      message,
      object: `${io?.namespace ? io.namespace + '/' : ''}${io?.name ?? ''}`,
      ref: io?.kind && io.name ? { kind: io.kind, apiVersion: io.apiVersion, name: io.name, namespace: io.namespace } : undefined,
      type: 'Evento',
      time,
      ts: time ? new Date(time).getTime() : 0
    }
  })
  const diag: AlertRow[] = findings
    .filter((f) => f.level !== 'ok')
    .map((f) => ({ level: f.level, reason: 'Diagnóstico', message: `${f.title}: ${f.detail}`, object: 'cluster', type: 'Diagnóstico', ts: Date.now() }))
  return [...diag, ...events]
}

const SEV_WORD: Record<Level, string> = { error: 'Crítico', warn: 'Atenção', info: 'Aviso', ok: 'OK' }
const SEV_RANK: Record<Level, number> = { error: 3, warn: 2, info: 1, ok: 0 }
const col = createColumnHelper<AlertRow>()

function AlertsTable({ rows, onOpen }: { rows: AlertRow[]; onOpen?: (ref: OpenRef) => void }) {
  const [sev, setSev] = useState<Level | 'all'>('all')
  const [search, setSearch] = useState('')
  const [sorting, setSorting] = useState<SortingState>([{ id: 'level', desc: true }])
  const data = useMemo(() => (sev === 'all' ? rows : rows.filter((r) => r.level === sev)), [rows, sev])
  const columns = useMemo(
    () => [
      col.accessor('level', {
        header: 'Severidade',
        sortingFn: (a, b) => SEV_RANK[a.original.level] - SEV_RANK[b.original.level] || a.original.ts - b.original.ts,
        cell: (c) => (
          <span className="sev">
            <span className={`badge ${c.getValue()}`}>{SEV_WORD[c.getValue()]}</span>
            <span className="reason">{c.row.original.reason}</span>
          </span>
        )
      }),
      col.accessor('message', { header: 'Descrição', cell: (c) => <span className="msg" title={c.getValue()}>{c.getValue()}</span> }),
      col.accessor('object', { header: 'Objeto' }),
      col.accessor('type', { header: 'Tipo' }),
      col.accessor('ts', { header: 'Idade', cell: (c) => (c.row.original.time ? age(c.row.original.time) : 'agora') }),
      col.display({
        id: 'actions',
        header: '',
        cell: (c) =>
          c.row.original.ref && onOpen ? (
            <button className="link" onClick={() => onOpen(c.row.original.ref!)}>
              Abrir
            </button>
          ) : null
      })
    ],
    [onOpen]
  )
  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    globalFilterFn: 'includesString'
  })
  const count = (l: Level) => rows.filter((r) => r.level === l).length
  return (
    <div className="ov-card at">
      <div className="ov-card-head">
        <span>Alertas e eventos ativos ({rows.length})</span>
        <div className="at-tools">
          <div className="seg">
            {(['all', 'error', 'warn', 'info'] as const).map((l) => (
              <button key={l} className={sev === l ? 'on' : ''} onClick={() => setSev(l)}>
                {l === 'all' ? `Todos (${rows.length})` : `${SEV_WORD[l]} (${count(l)})`}
              </button>
            ))}
          </div>
          <input className="at-search" placeholder="Buscar…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      <table className="compact at-table">
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((h) => (
                <th key={h.id} onClick={h.column.getToggleSortingHandler()} className={h.column.getCanSort() ? 'sortable' : ''}>
                  {flexRender(h.column.columnDef.header, h.getContext())}
                  {{ asc: ' ▲', desc: ' ▼' }[h.column.getIsSorted() as string] ?? ''}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((r) => (
            <tr key={r.id} className={`sev-${r.original.level}`}>
              {r.getVisibleCells().map((c) => (
                <td key={c.id}>{flexRender(c.column.columnDef.cell, c.getContext())}</td>
              ))}
            </tr>
          ))}
          {table.getRowModel().rows.length === 0 && (
            <tr>
              <td colSpan={6} className="muted center">
                Nenhum alerta. Tudo tranquilo.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
