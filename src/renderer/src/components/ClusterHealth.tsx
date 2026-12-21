import { useEffect, useMemo, useState } from 'react'
import type { ClusterCapacity, NodeCapacity } from '@shared/api'
import { errorText, formatBytes, formatCores, kube } from '../util'
import { Icon } from './icons'

export type Level = 'ok' | 'info' | 'warn' | 'error'
export interface Check {
  cat: string
  label: string
  level: Level
  text: string
}
export interface Finding {
  level: Level
  title: string
  detail: string
}

const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : 0)
const fmtPct = (v: number) => `${Math.round(v)}%`
const short = (name: string) => {
  const m = /(\d+)$/.exec(name)
  const parts = name.split(/[-.]/)
  return m ? parts[parts.length - 1] : name.slice(-10)
}

/** Nós que recebem pods comuns: prontos, sem cordon e sem taint NoSchedule (control-plane). */
export const isWorker = (n: NodeCapacity) => n.ready && !n.unschedulable && !n.tainted

export function analyze(cap: ClusterCapacity) {
  const workers = cap.nodes.filter(isWorker)
  const pool = workers.length ? workers : cap.nodes
  const tot = (f: (n: NodeCapacity) => number) => pool.reduce((a, n) => a + f(n), 0)
  const cpu = { alloc: tot((n) => n.cpu.allocatable), req: tot((n) => n.cpu.requests), lim: tot((n) => n.cpu.limits), use: tot((n) => n.cpu.usage ?? 0) }
  const mem = { alloc: tot((n) => n.memory.allocatable), req: tot((n) => n.memory.requests), lim: tot((n) => n.memory.limits), use: tot((n) => n.memory.usage ?? 0) }
  const pods = { alloc: tot((n) => n.pods.allocatable), count: tot((n) => n.pods.count) }
  const r = {
    cpuReq: pct(cpu.req, cpu.alloc),
    cpuUse: pct(cpu.use, cpu.alloc),
    cpuLim: pct(cpu.lim, cpu.alloc),
    memReq: pct(mem.req, mem.alloc),
    memUse: pct(mem.use, mem.alloc),
    memLim: pct(mem.lim, mem.alloc),
    podsPct: pct(pods.count, pods.alloc)
  }

  // Quantos pods "médios" ainda cabem, nó a nó (o que limita primeiro: CPU ou memória).
  const podCount = pool.reduce((a, n) => a + n.pods.count, 0) || 1
  const avgCpu = cpu.req / podCount
  const avgMem = mem.req / podCount
  const headroom = pool.reduce((a, n) => {
    const byCpu = avgCpu > 0 ? (n.cpu.allocatable - n.cpu.requests) / avgCpu : Infinity
    const byMem = avgMem > 0 ? (n.memory.allocatable - n.memory.requests) / avgMem : Infinity
    const byPods = n.pods.allocatable - n.pods.count
    return a + Math.max(0, Math.floor(Math.min(byCpu, byMem, byPods)))
  }, 0)

  // Tolerância à perda do maior nó (N+1): o que está reservado ainda caberia nos demais?
  const biggest = [...pool].sort((a, b) => b.memory.allocatable - a.memory.allocatable)[0]
  const n1 =
    pool.length > 1 && biggest
      ? cpu.req <= cpu.alloc - biggest.cpu.allocatable && mem.req <= mem.alloc - biggest.memory.allocatable
      : false

  const f: Finding[] = []
  const notReady = cap.nodes.filter((n) => !n.ready)
  if (notReady.length) f.push({ level: 'error', title: `${notReady.length} nó(s) fora do ar`, detail: notReady.map((n) => n.name).join(', ') })
  for (const n of cap.nodes.filter((x) => x.pressures.length))
    f.push({ level: 'error', title: `Pressão em ${n.name}`, detail: `${n.pressures.join(', ')}: o kubelet pode despejar pods deste nó.` })
  if (cap.pending.length) {
    const sched = cap.pending.filter((p) => /insufficient|didn't match|untolerated|unschedulable/i.test(p.reason))
    f.push({
      level: sched.length ? 'error' : 'warn',
      title: `${cap.pending.length} pod(s) pendente(s)${sched.length ? `, ${sched.length} sem nó com espaço` : ' (não é falta de capacidade)'}`,
      detail: cap.pending.slice(0, 3).map((p) => `${p.namespace}/${p.name}: ${p.reason}`).join(' · ')
    })
  }
  const reqMax = Math.max(r.cpuReq, r.memReq)
  const scarce = r.cpuReq >= r.memReq ? 'CPU' : 'memória'
  if (reqMax >= 85)
    f.push({ level: 'error', title: 'Sub-dimensionado', detail: `${fmtPct(reqMax)} da ${scarce} alocável já está reservada. Novos pods ou réplicas podem não encontrar nó: adicione nós ou reduza requests.` })
  else if (reqMax >= 70)
    f.push({ level: 'warn', title: 'Margem apertada', detail: `${fmtPct(reqMax)} da ${scarce} alocável está reservada. Planeje capacidade antes de novos deploys.` })
  if (cap.metricsAvailable && Math.max(r.cpuUse, r.memUse) >= 80)
    f.push({ level: 'warn', title: 'Uso real alto', detail: `CPU ${fmtPct(r.cpuUse)} e memória ${fmtPct(r.memUse)} do alocável em uso agora.` })
  if (cap.metricsAvailable && reqMax < 35 && Math.max(r.cpuUse, r.memUse) < 25)
    f.push({ level: 'info', title: 'Superdimensionado', detail: `Só ${fmtPct(reqMax)} reservado e ${fmtPct(Math.max(r.cpuUse, r.memUse))} em uso: há nós ociosos que poderiam ser liberados.` })
  if (cap.metricsAvailable && r.cpuReq - r.cpuUse >= 30)
    f.push({ level: 'info', title: 'Requests de CPU inflados', detail: `Os pods reservam ${fmtPct(r.cpuReq)} da CPU mas usam ${fmtPct(r.cpuUse)}. Ajustar requests libera ${formatCores(cpu.req - cpu.use)} núcleos.` })
  // Memória: nós cujos pods usam mais do que reservam, e pods perto do limit (risco de OOMKill).
  const GiB = 1024 ** 3
  const overNodes = pool
    .filter((n) => n.memory.usage != null && n.memory.usage - n.memory.requests > Math.max(0.5 * GiB, n.memory.requests * 0.1))
    .map((n) => ({ n, over: (n.memory.usage ?? 0) - n.memory.requests }))
    .sort((x, y) => y.over - x.over)
  const overPods = (cap.podMemory ?? []).filter((m) => m.usage - m.request > 256 * 1024 ** 2).sort((x, y) => y.usage - y.request - (x.usage - x.request))
  if (overNodes.length)
    f.push({
      level: 'warn',
      title: `Memória acima do reservado em ${overNodes.length} nó(s)`,
      detail:
        overNodes.map((o) => `${short(o.n.name)}: usa ${formatBytes(o.n.memory.usage)}, reserva ${formatBytes(o.n.memory.requests)} (+${formatBytes(o.over)})`).join(' · ') +
        (overPods.length ? `. Pods que mais passam do request: ${overPods.slice(0, 3).map((m) => `${m.namespace}/${m.name} em ${short(m.node)} (+${formatBytes(m.usage - m.request)})`).join(', ')}` : '') +
        '. O agendador acha que há espaço e pode lotar o nó: suba os requests de memória para perto do uso real.'
    })
  const nearLimit = (cap.podMemory ?? []).filter((m) => m.limit > 0 && m.usage >= m.limit * 0.85).sort((x, y) => y.usage / y.limit - x.usage / x.limit)
  if (nearLimit.length)
    f.push({
      level: nearLimit.some((m) => m.usage >= m.limit * 0.95) ? 'error' : 'warn',
      title: `${nearLimit.length} pod(s) com memória perto do limit`,
      detail: nearLimit
        .slice(0, 4)
        .map((m) => `${m.namespace}/${m.name} em ${short(m.node)}: ${formatBytes(m.usage)} de ${formatBytes(m.limit)} (${fmtPct(pct(m.usage, m.limit))})`)
        .join(' · ') + '. Ao atingir o limit o container é encerrado (OOMKill): aumente o limit ou investigue vazamento.'
    })
  if (cap.metricsAvailable && r.memReq - r.memUse >= 30)
    f.push({ level: 'info', title: 'Requests de memória inflados', detail: `Reservado ${fmtPct(r.memReq)}, em uso ${fmtPct(r.memUse)}: ${formatBytes(mem.req - mem.use)} parados.` })
  if (r.memLim >= 150)
    f.push({ level: 'warn', title: `Overcommit de memória: limits em ${fmtPct(r.memLim)}`, detail: 'Se vários pods usarem o limit ao mesmo tempo, o nó fica sem memória (OOMKill).' })
  if (pool.length > 1 && !n1)
    f.push({ level: 'warn', title: 'Sem tolerância à perda de um nó (N+1)', detail: `Se ${biggest?.name} cair, os pods reservados não cabem nos nós restantes.` })
  const memPcts = pool.map((n) => pct(n.memory.requests, n.memory.allocatable))
  const spread = memPcts.length > 1 ? Math.max(...memPcts) - Math.min(...memPcts) : 0
  if (spread >= 35) {
    const hot = pool[memPcts.indexOf(Math.max(...memPcts))]
    f.push({ level: 'warn', title: 'Nós desequilibrados', detail: `Diferença de ${fmtPct(spread)} na memória reservada entre nós; ${hot.name} é o mais cheio. Considere anti-afinidade ou topology spread.` })
  }
  const cordoned = cap.nodes.filter((n) => n.unschedulable)
  if (cordoned.length) f.push({ level: 'info', title: `${cordoned.length} nó(s) isolado(s) (cordon)`, detail: cordoned.map((n) => n.name).join(', ') })
  if (r.podsPct >= 85) f.push({ level: 'warn', title: 'Perto do limite de pods', detail: `${pods.count} de ${pods.alloc} pods possíveis nos nós de trabalho.` })

  const weight: Record<Level, number> = { error: 25, warn: 10, info: 3, ok: 0 }
  const score = Math.max(0, 100 - f.reduce((a, x) => a + weight[x.level], 0))
  const lost = f.filter((x) => weight[x.level] > 0).map((x) => ({ title: x.title.replace(/:.*$/, '').replace(/ \(.*\)$/, ''), level: x.level, points: weight[x.level] }))
  const verdict: { level: Level; label: string } = f.some((x) => x.level === 'error')
    ? { level: 'error', label: f.find((x) => x.title === 'Sub-dimensionado') ? 'Sub-dimensionado' : 'Precisa de atenção' }
    : f.some((x) => x.level === 'warn')
      ? { level: 'warn', label: 'Saudável, com pontos de atenção' }
      : f.some((x) => x.title === 'Superdimensionado')
        ? { level: 'info', label: 'Superdimensionado' }
        : { level: 'ok', label: 'Saudável' }
  // Verificações objetivas, agrupadas por categoria (usadas pelas formas de validação).
  const rank: Record<Level, number> = { ok: 0, info: 1, warn: 2, error: 3 }
  const has = (re: RegExp) => f.filter((x) => re.test(x.title)).sort((p, q) => rank[q.level] - rank[p.level])[0]
  const chk = (cat: string, label: string, hit: Finding | undefined, okText: string, hitText?: string): Check => ({
    cat,
    label,
    level: hit ? hit.level : 'ok',
    text: hit ? (hitText ?? hit.title) : okText
  })
  const checks: Check[] = [
    chk('Nós', 'Todos os nós prontos', has(/fora do ar/), `${cap.nodes.filter((n) => n.ready).length}/${cap.nodes.length} prontos`),
    chk('Nós', 'Sem pressão de memória/disco', has(/^Pressão/), 'nenhuma pressão'),
    chk('Capacidade', 'Reserva de CPU e memória', has(/Sub-dimensionado|Margem apertada/), `maior reserva ${fmtPct(reqMax)}`),
    chk('Capacidade', 'Uso real dentro do limite', has(/Uso real alto/), cap.metricsAvailable ? `CPU ${fmtPct(r.cpuUse)} · RAM ${fmtPct(r.memUse)}` : 'sem métricas'),
    chk('Capacidade', 'Limite de pods', has(/limite de pods/), `${fmtPct(r.podsPct)} usado`),
    chk('Agendamento', 'Pods agendados', has(/pendente/), 'nenhum pendente'),
    chk('Memória', 'Uso dentro do reservado', has(/Memória acima do reservado/), cap.metricsAvailable ? 'nenhum nó acima' : 'sem métricas', `acima do reservado: ${overNodes.map((o) => `${short(o.n.name)} +${formatBytes(o.over)}`).join(', ')}`),
    chk('Memória', 'Longe do limit', has(/perto do limit|Overcommit/), cap.metricsAvailable ? 'nenhum pod acima de 85%' : 'sem métricas', nearLimit.length ? `perto do limit: ${nearLimit.slice(0, 3).map((m) => `${m.name} (${short(m.node)}, ${fmtPct(pct(m.usage, m.limit))})`).join(', ')}` : undefined),
    chk('Eficiência', 'Reservas sem desperdício', has(/inflados/), 'reservas próximas do uso'),
    chk('Resiliência', 'Aguenta perder 1 nó', has(/N\+1/), 'sim'),
    chk('Resiliência', 'Nós equilibrados', has(/desequilibrados/), 'carga distribuída')
  ]
  if (!f.length) f.push({ level: 'ok', title: 'Nenhum problema encontrado', detail: 'Capacidade, pressão dos nós e agendamento estão dentro do esperado.' })
  return { workers: pool, cpu, mem, pods, r, headroom, n1, findings: f, score, lost, verdict, checks }
}

/** Painel de saúde e capacidade exibido abaixo da tabela de Nós. */
export function ClusterHealth({ refreshKey }: { refreshKey: number }) {
  const [cap, setCap] = useState<ClusterCapacity>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let alive = true
    const load = () =>
      Promise.resolve()
        .then(() => kube().capacity())
        .then((c) => alive && (setCap(c), setError(undefined)))
        .catch((err) => alive && setError(errorText(err)))
    void load()
    const t = setInterval(load, 15_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [refreshKey])
  const a = useMemo(() => (cap ? analyze(cap) : undefined), [cap])

  if (error) return <div className="error-box">{error}</div>
  if (!cap || !a) return <div className="muted pad">Calculando a capacidade do cluster…</div>

  return (
    <div className="health">
      <div className="health-head">
        <h3>Saúde e capacidade</h3>
        <span className="muted small">
          {a.workers.length} nó(s) de trabalho considerados · control-plane e nós isolados ficam fora das contas
          {!cap.metricsAvailable && ' · sem metrics-server: só reservas, sem uso real'}
        </span>
      </div>
      <div className="health-grid">
        <Verdict a={a} />
        <Kpi icon="cpu" label="CPU" alloc={formatCores(a.cpu.alloc)} req={a.r.cpuReq} use={cap.metricsAvailable ? a.r.cpuUse : undefined} lim={a.r.cpuLim} />
        <Kpi icon="memory" label="Memória" alloc={formatBytes(a.mem.alloc)} req={a.r.memReq} use={cap.metricsAvailable ? a.r.memUse : undefined} lim={a.r.memLim} />
        <Kpi icon="workloads" label="Pods" alloc={String(a.pods.alloc)} req={a.r.podsPct} reqLabel={`${a.pods.count} em execução`} />
      </div>
      <div className="health-body">
        <CapacityChart nodes={cap.nodes} metrics={cap.metricsAvailable} />
        <ul className="findings">
          {a.findings.map((x, i) => (
            <li key={i} className={x.level}>
              <span className="f-dot" />
              <div>
                <div className="f-title">{x.title}</div>
                <div className="f-detail">{x.detail}</div>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function ScoreRing({ score, level }: { score: number; level: Level }) {
  const r = 26
  const c = 2 * Math.PI * r
  return (
    <svg width="68" height="68" viewBox="0 0 68 68" className={`score ${level}`} aria-label={`Pontuação ${score} de 100`}>
      <circle cx="34" cy="34" r={r} className="score-track" />
      <circle cx="34" cy="34" r={r} className="score-arc" strokeDasharray={`${(score / 100) * c} ${c}`} transform="rotate(-90 34 34)" />
      <text x="34" y="36" textAnchor="middle" className="score-text">
        {score}
      </text>
      <text x="34" y="49" textAnchor="middle" className="score-of">
        de 100
      </text>
    </svg>
  )
}

/** Cartão de recurso: barra com reservado (requests), uso real e marca de limits (overcommit). */
function Kpi(props: { icon: 'cpu' | 'memory' | 'workloads'; label: string; alloc: string; req: number; use?: number; lim?: number; reqLabel?: string }) {
  const tone = (v: number) => (v >= 85 ? 'error' : v >= 70 ? 'warn' : 'ok')
  return (
    <div className="kpi">
      <div className="kpi-head">
        <Icon name={props.icon} size={15} /> {props.label}
        <span className="muted small">alocável {props.alloc}</span>
      </div>
      <div className="kpi-track">
        <div className={`kpi-req ${tone(props.req)}`} style={{ width: `${Math.min(100, props.req)}%` }} />
        {props.use != null && <div className="kpi-use" style={{ width: `${Math.min(100, props.use)}%` }} />}
        {props.lim != null && props.lim > 0 && <div className="kpi-lim" style={{ left: `${Math.min(100, props.lim)}%` }} title={`Limits: ${fmtPct(props.lim)}`} />}
      </div>
      <div className="kpi-foot small">
        <span>{props.reqLabel ?? `reservado ${fmtPct(props.req)}`}</span>
        {props.use != null && <span>em uso {fmtPct(props.use)}</span>}
        {props.lim != null && <span className={props.lim > 100 ? 'warn' : ''}>limits {fmtPct(props.lim)}</span>}
      </div>
    </div>
  )
}

/**
 * Bolhas: cada nó é uma bolha em memória (horizontal) × CPU (vertical), no uso real ou no
 * reservado (alternável, com animação). O tamanho é o nº de pods. Ao passar o mouse, aparece um
 * cartão com uso e reserva do nó.
 */
function CapacityMap({ nodes, metrics }: { nodes: NodeCapacity[]; metrics: boolean }) {
  const [mode, setMode] = useState<'uso' | 'reserva'>(metrics ? 'uso' : 'reserva')
  const [showCp, setShowCp] = useState(false)
  const [hover, setHover] = useState<string>()
  const list = nodes.filter((n) => showCp || isWorker(n))
  const pts = list.map((n) => {
    const res = { x: pct(n.memory.requests, n.memory.allocatable), y: pct(n.cpu.requests, n.cpu.allocatable) }
    const use =
      n.memory.usage != null && n.cpu.usage != null ? { x: pct(n.memory.usage, n.memory.allocatable), y: pct(n.cpu.usage, n.cpu.allocatable) } : undefined
    const at = mode === 'uso' && use ? use : res
    const other = mode === 'uso' ? res : use
    const level = !n.ready || n.pressures.length ? 'error' : tone(Math.max(at.x, at.y))
    return { n, res, use, at, other, level }
  })
  // Escala automática por eixo: aproxima quando tudo está baixo (ex.: CPU em 5%), até 110%.
  const nice = (v: number) => Math.min(110, Math.max(20, Math.ceil((v * 1.25 + 2) / 20) * 20))
  const topX = nice(Math.max(0, ...pts.map((p) => p.at.x)))
  const topY = nice(Math.max(0, ...pts.map((p) => p.at.y)))
  const top = Math.max(topX, topY)
  const W = 520
  const H = 300
  const P = { l: 44, r: 16, t: 12, b: 36 }
  const x = (v: number) => P.l + (Math.min(topX, v) / topX) * (W - P.l - P.r)
  const y = (v: number) => H - P.b - (Math.min(topY, v) / topY) * (H - P.t - P.b)
  const ticksOf = (tp: number) => (tp > 100 ? [0, 25, 50, 75, 100] : [0, 1, 2, 3, 4].map((i) => (tp / 4) * i))
  const maxPods = Math.max(1, ...list.map((n) => n.pods.count))
  const radius = (n: NodeCapacity) => 11 + Math.sqrt(n.pods.count / maxPods) * 5
  const tag = (name: string) => {
    const m = /([a-z])(\d+)$/i.exec(name)
    return m ? m[1] + m[2] : short(name).slice(-3)
  }
  // Afasta bolhas sobrepostas (sem mudar o valor): a posição exata fica marcada por um ponto.
  const disp = new Map<string, { x: number; y: number }>()
  {
    const b = pts.map((p) => ({ k: p.n.name, x: x(p.at.x), y: y(p.at.y), r: radius(p.n) }))
    for (let it = 0; it < 60; it++)
      for (let i = 0; i < b.length; i++)
        for (let j = i + 1; j < b.length; j++) {
          const dx = b[j].x - b[i].x || 0.01
          const dy = b[j].y - b[i].y || 0.01
          const d = Math.hypot(dx, dy)
          const min = b[i].r + b[j].r + 2
          if (d < min) {
            const push = (min - d) / 2
            b[i].x -= (dx / d) * push
            b[i].y -= (dy / d) * push
            b[j].x += (dx / d) * push
            b[j].y += (dy / d) * push
          }
        }
    for (const q of b) disp.set(q.k, { x: Math.max(P.l + q.r, Math.min(W - P.r - q.r, q.x)), y: Math.max(P.t + q.r, Math.min(H - P.b - q.r, q.y)) })
  }
  const hov = pts.find((p) => p.n.name === hover)
  const zone = (x0: number, x1: number, y0: number, y1: number, cls: string) =>
    x0 < topX && y0 < topY ? <rect x={x(x0)} y={y(Math.min(y1, topY))} width={x(Math.min(x1, topX)) - x(x0)} height={y(y0) - y(Math.min(y1, topY))} className={`zone ${cls}`} /> : null
  return (
    <div className="capmap bare bub">
      <div className="bub-bar">
        <div className="seg">
          <button className={mode === 'uso' ? 'on' : ''} disabled={!metrics} onClick={() => setMode('uso')}>Uso real</button>
          <button className={mode === 'reserva' ? 'on' : ''} onClick={() => setMode('reserva')}>Reservado</button>
        </div>
        <label className="bub-cp">
          <input type="checkbox" checked={showCp} onChange={(e) => setShowCp(e.target.checked)} /> mostrar control-plane
        </label>
        <span className="muted small">tamanho = nº de pods · escala automática: CPU até {topY}%, memória até {topX}%</span>
      </div>
      <div className="bub-stage">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Bolhas de capacidade dos nós">
          {zone(0, 70, 0, 70, 'calm')}
          {zone(70, 110, 0, 110, 'warm')}
          {zone(0, 70, 70, 110, 'warm')}
          {zone(85, 110, 85, 110, 'hot')}
          {ticksOf(topX).map((t) => (
            <g key={'x' + t}>
              <line x1={x(t)} x2={x(t)} y1={y(0)} y2={y(topY)} className="grid" />
              <text x={x(t)} y={H - P.b + 14} textAnchor="middle" className="tick">{t}%</text>
            </g>
          ))}
          {ticksOf(topY).map((t) => (
            <g key={'y' + t}>
              <line x1={x(0)} x2={x(topX)} y1={y(t)} y2={y(t)} className="grid" />
              <text x={P.l - 6} y={y(t) + 4} textAnchor="end" className="tick">{t}%</text>
            </g>
          ))}
          {topX >= 100 && <line x1={x(100)} x2={x(100)} y1={y(0)} y2={y(topY)} className="cap-line" />}
          {topY >= 100 && <line x1={x(0)} x2={x(topX)} y1={y(100)} y2={y(100)} className="cap-line" />}
          <text x={(W + P.l) / 2} y={H - 4} textAnchor="middle" className="axis">
            <tspan className="ax-mem">■</tspan> memória {mode === 'uso' ? 'em uso' : 'reservada'}
          </text>
          <text transform={`translate(12 ${(H - P.b + P.t) / 2}) rotate(-90)`} textAnchor="middle" className="axis">
            CPU {mode === 'uso' ? 'em uso' : 'reservada'}
          </text>
          {pts.map((p) => {
            const d = disp.get(p.n.name)!
            return Math.hypot(d.x - x(p.at.x), d.y - y(p.at.y)) > 3 ? (
              <g key={'pin' + p.n.name} className="pin">
                <line x1={x(p.at.x)} y1={y(p.at.y)} x2={d.x} y2={d.y} />
                <circle cx={x(p.at.x)} cy={y(p.at.y)} r={2} />
              </g>
            ) : null
          })}
          {[...pts]
            .sort((a, b) => radius(b.n) - radius(a.n))
            .map((p) => (
              <g
                key={p.n.name}
                className={`bubble ${p.level} ${isWorker(p.n) ? '' : 'system'} ${hover && hover !== p.n.name ? 'dim' : ''}`}
                style={{ transform: `translate(${disp.get(p.n.name)!.x}px, ${disp.get(p.n.name)!.y}px)` }}
                onMouseEnter={() => setHover(p.n.name)}
                onMouseLeave={() => setHover(undefined)}
              >
                <circle r={radius(p.n)} className="halo" />
                <circle r={radius(p.n)} className="body" />
                <text y="4" textAnchor="middle" className="tag">{tag(p.n.name)}</text>
              </g>
            ))}
        </svg>
        {hov && (
          <div
            className="bub-card"
            style={{
              left: `${(disp.get(hov.n.name)!.x / W) * 100}%`,
              top: `${(disp.get(hov.n.name)!.y / H) * 100}%`,
              transform: `translate(-50%, ${disp.get(hov.n.name)!.y > H / 2 ? 'calc(-100% - 24px)' : '24px'})`
            }}
          >
            <b>{hov.n.name}</b>
            <div><Icon name="cpu" size={12} /> CPU {hov.use ? `uso ${fmtPct(hov.use.y)} · ` : ''}reserva {fmtPct(hov.res.y)} <span className="muted">de {formatCores(hov.n.cpu.allocatable)}</span></div>
            <div><Icon name="memory" size={12} /> RAM {hov.use ? `uso ${fmtPct(hov.use.x)} · ` : ''}reserva {fmtPct(hov.res.x)} <span className="muted">de {formatBytes(hov.n.memory.allocatable)}</span></div>
            <div><Icon name="workloads" size={12} /> {hov.n.pods.count}/{hov.n.pods.allocatable} pods</div>
            {hov.n.pressures.length > 0 && <div className="error">{hov.n.pressures.join(', ')}</div>}
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Visualizações alternativas do mapa de capacidade (em avaliação).
// ---------------------------------------------------------------------------

type ChartId = 'barras' | 'aneis' | 'calor' | 'folga' | 'bolhas'
const CHARTS: [ChartId, string][] = [
  ['barras', 'Barras por nó'],
  ['aneis', 'Anéis'],
  ['calor', 'Mapa de calor'],
  ['folga', 'Folga'],
  ['bolhas', 'Bolhas']
]
const tone = (v: number) => (v >= 85 ? 'error' : v >= 70 ? 'warn' : 'ok')
const sortNodes = (nodes: NodeCapacity[]) =>
  [...nodes].sort((a, b) => Number(isWorker(b)) - Number(isWorker(a)) || a.name.localeCompare(b.name))

function CapacityChart({ nodes, metrics }: { nodes: NodeCapacity[]; metrics: boolean }) {
  const [id, setId] = useState<ChartId>(() => (localStorage.getItem('k8sv.capChart') as ChartId) || 'barras')
  const pick = (v: ChartId) => {
    setId(v)
    localStorage.setItem('k8sv.capChart', v)
  }
  // Em clusters grandes, as vistas por nó mostram os mais carregados primeiro (top N).
  const LIMIT = 10
  const [all, setAll] = useState(false)
  const load = (n: NodeCapacity) =>
    Math.max(
      pct(n.cpu.requests, n.cpu.allocatable),
      pct(n.memory.requests, n.memory.allocatable),
      pct(n.cpu.usage ?? 0, n.cpu.allocatable),
      pct(n.memory.usage ?? 0, n.memory.allocatable)
    ) + (isWorker(n) ? 1000 : 0)
  const ranked = [...nodes].sort((a, b) => load(b) - load(a))
  const shown = all || id === 'bolhas' ? nodes : ranked.slice(0, LIMIT)
  return (
    <div className="capchart">
      <div className="capchart-tabs" role="tablist">
        {CHARTS.map(([v, label]) => (
          <button key={v} role="tab" className={id === v ? 'active' : ''} onClick={() => pick(v)}>
            {label}
          </button>
        ))}
      </div>
      <div className={`capchart-body ${all ? 'scroll' : ''}`}>
        {id === 'barras' && <NodeBars nodes={shown} metrics={metrics} />}
        {id === 'aneis' && <NodeRings nodes={shown} metrics={metrics} />}
        {id === 'calor' && <NodeHeat nodes={shown} metrics={metrics} />}
        {id === 'folga' && <NodeHeadroom nodes={shown} />}
        {id === 'bolhas' && <CapacityMap nodes={nodes} metrics={metrics} />}
      </div>
      {id !== 'bolhas' && nodes.length > LIMIT && (
        <div className="capchart-more">
          {all ? `Mostrando os ${nodes.length} nós` : `Mostrando os ${LIMIT} nós mais carregados de ${nodes.length}`}
          <button className="link" onClick={() => setAll(!all)}>
            {all ? 'mostrar só os mais carregados' : 'mostrar todos'}
          </button>
        </div>
      )}
    </div>
  )
}

/** A: por nó, duas barras (CPU e memória): faixa clara = reservado, faixa sólida = uso, traço = limits. */
function NodeBars({ nodes, metrics }: { nodes: NodeCapacity[]; metrics: boolean }) {
  const Bar = ({ req, use, lim, title }: { req: number; use?: number; lim: number; title: string }) => {
    const peak = Math.max(req, use ?? 0)
    return (
      <div className="nb-track" title={title}>
        <div className={`nb-req ${tone(req)}`} style={{ width: `${Math.min(100, req)}%` }} />
        {use != null && <div className={`nb-use ${tone(use)}`} style={{ width: `${Math.min(100, use)}%` }} />}
        {lim > 0 && <div className="nb-lim" style={{ left: `${Math.min(100, lim)}%` }} />}
        <span className={`nb-val ${tone(peak)}`}>{fmtPct(peak)}</span>
      </div>
    )
  }
  return (
    <div className="nb">
      <div className="capmap-legend">
        <span><i className="lg req" /> reservado</span>
        {metrics && <span><i className="lg use" /> uso real</span>}
        <span><i className="lg lim" /> limits</span>
      </div>
      <div className="nb-grid">
        <span />
        <span className="nb-h"><Icon name="cpu" size={13} /> CPU</span>
        <span className="nb-h"><Icon name="memory" size={13} /> Memória</span>
        <span className="nb-h">Pods</span>
        {sortNodes(nodes).map((n) => {
          const c = { req: pct(n.cpu.requests, n.cpu.allocatable), use: n.cpu.usage != null ? pct(n.cpu.usage, n.cpu.allocatable) : undefined, lim: pct(n.cpu.limits, n.cpu.allocatable) }
          const m = { req: pct(n.memory.requests, n.memory.allocatable), use: n.memory.usage != null ? pct(n.memory.usage, n.memory.allocatable) : undefined, lim: pct(n.memory.limits, n.memory.allocatable) }
          return (
            <div key={n.name} className={`nb-row ${isWorker(n) ? '' : 'system'}`}>
              <span className="nb-name" title={n.name}>
                {short(n.name)}
                {!isWorker(n) && <em>cp</em>}
              </span>
              <Bar {...c} title={`CPU: reservado ${fmtPct(c.req)}${c.use != null ? `, uso ${fmtPct(c.use)}` : ''}, limits ${fmtPct(c.lim)} de ${formatCores(n.cpu.allocatable)}`} />
              <Bar {...m} title={`Memória: reservado ${fmtPct(m.req)}${m.use != null ? `, uso ${fmtPct(m.use)}` : ''}, limits ${fmtPct(m.lim)} de ${formatBytes(n.memory.allocatable)}`} />
              <span className="nb-pods">{n.pods.count}<small>/{n.pods.allocatable}</small></span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** B: um cartão por nó com dois anéis: externo CPU (verde-água), interno memória (azul); arco = uso real, traço = reservado. */
function NodeRings({ nodes, metrics }: { nodes: NodeCapacity[]; metrics: boolean }) {
  const C = 48
  const Ring = ({ r, use, req, cls }: { r: number; use: number; req: number; cls: string }) => {
    const c = 2 * Math.PI * r
    const a = (Math.min(100, req) / 100) * 2 * Math.PI - Math.PI / 2
    return (
      <>
        <circle cx={C} cy={C} r={r} className={`rg-bg ${cls}`} />
        <circle cx={C} cy={C} r={r} className={`rg-arc ${cls} ${tone(use)}`} strokeDasharray={`${(Math.min(100, use) / 100) * c} ${c}`} transform={`rotate(-90 ${C} ${C})`} />
        <line x1={C + (r - 5) * Math.cos(a)} y1={C + (r - 5) * Math.sin(a)} x2={C + (r + 5) * Math.cos(a)} y2={C + (r + 5) * Math.sin(a)} className="rg-mark" />
      </>
    )
  }
  return (
    <div>
      <div className="capmap-legend">
        <span><i className="lg ring-cpu" /> CPU (anel externo)</span>
        <span><i className="lg ring-mem" /> Memória (anel interno)</span>
        <span>{metrics ? 'arco = uso real' : 'arco = reservado'} · traço = reservado</span>
      </div>
      <div className="rings">
        {sortNodes(nodes).map((n) => {
          const cr = pct(n.cpu.requests, n.cpu.allocatable)
          const mr = pct(n.memory.requests, n.memory.allocatable)
          const cu = n.cpu.usage != null ? pct(n.cpu.usage, n.cpu.allocatable) : cr
          const mu = n.memory.usage != null ? pct(n.memory.usage, n.memory.allocatable) : mr
          return (
            <div key={n.name} className={`ring-card ${isWorker(n) ? '' : 'system'}`} title={`${n.name}\nCPU: uso ${fmtPct(cu)}, reservado ${fmtPct(cr)} de ${formatCores(n.cpu.allocatable)}\nMemória: uso ${fmtPct(mu)}, reservado ${fmtPct(mr)} de ${formatBytes(n.memory.allocatable)}\nPods: ${n.pods.count}/${n.pods.allocatable}`}>
              <svg width="96" height="96" viewBox="0 0 96 96">
                <Ring r={42} use={cu} req={cr} cls="cpu" />
                <Ring r={31} use={mu} req={mr} cls="mem" />
                <text x={C} y={C - 2} textAnchor="middle" className={`ring-pct cpu ${tone(cu)}`}>{fmtPct(cu)}</text>
                <text x={C} y={C + 14} textAnchor="middle" className={`ring-pct mem ${tone(mu)}`}>{fmtPct(mu)}</text>
              </svg>
              <div className="ring-name">{short(n.name)}{!isWorker(n) && <em>cp</em>}</div>
              <div className="ring-sub">
                <span className="cpu"><Icon name="cpu" size={12} /> CPU {fmtPct(cu)}</span>
                <span className="mem"><Icon name="memory" size={12} /> RAM {fmtPct(mu)}</span>
              </div>
              <div className="ring-req">reserva {fmtPct(cr)} · {fmtPct(mr)}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** C: tabela de calor: linhas = nós, colunas = métricas; a cor da célula indica o nível. */
function NodeHeat({ nodes, metrics }: { nodes: NodeCapacity[]; metrics: boolean }) {
  const cols: [string, (n: NodeCapacity) => number | undefined][] = [
    ['CPU reservada', (n) => pct(n.cpu.requests, n.cpu.allocatable)],
    ...(metrics ? ([['CPU em uso', (n: NodeCapacity) => (n.cpu.usage != null ? pct(n.cpu.usage, n.cpu.allocatable) : undefined)]] as [string, (n: NodeCapacity) => number | undefined][]) : []),
    ['CPU limits', (n) => pct(n.cpu.limits, n.cpu.allocatable)],
    ['Mem. reservada', (n) => pct(n.memory.requests, n.memory.allocatable)],
    ...(metrics ? ([['Mem. em uso', (n: NodeCapacity) => (n.memory.usage != null ? pct(n.memory.usage, n.memory.allocatable) : undefined)]] as [string, (n: NodeCapacity) => number | undefined][]) : []),
    ['Mem. limits', (n) => pct(n.memory.limits, n.memory.allocatable)],
    ['Pods', (n) => pct(n.pods.count, n.pods.allocatable)]
  ]
  const bg = (v: number) => {
    const k = Math.min(1, v / 100)
    const hue = 150 - Math.min(150, Math.max(0, (v - 20) * 1.9))
    return `hsla(${hue}, 70%, 45%, ${0.15 + k * 0.7})`
  }
  return (
    <div className="heat">
      <table>
        <thead>
          <tr>
            <th />
            {cols.map(([h]) => <th key={h}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {sortNodes(nodes).map((n) => (
            <tr key={n.name} className={isWorker(n) ? '' : 'system'}>
              <td className="heat-name" title={n.name}>{short(n.name)}{!isWorker(n) && <em> cp</em>}</td>
              {cols.map(([h, f]) => {
                const v = f(n)
                return (
                  <td key={h} className="heat-cell" style={v != null ? { background: bg(v) } : undefined}>
                    {v != null ? fmtPct(v) : '—'}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="heat-scale"><span>0%</span><i /><span>100%+</span></div>
    </div>
  )
}

/** D: folga por nó: quanta CPU e memória ainda podem ser reservadas e quantos pods médios cabem. */
function NodeHeadroom({ nodes }: { nodes: NodeCapacity[] }) {
  const workers = nodes.filter(isWorker)
  const pool = workers.length ? workers : nodes
  const totalPods = pool.reduce((a, n) => a + n.pods.count, 0) || 1
  const avgCpu = pool.reduce((a, n) => a + n.cpu.requests, 0) / totalPods
  const avgMem = pool.reduce((a, n) => a + n.memory.requests, 0) / totalPods
  const rows = pool.map((n) => {
    const freeCpu = Math.max(0, n.cpu.allocatable - n.cpu.requests)
    const freeMem = Math.max(0, n.memory.allocatable - n.memory.requests)
    const byCpu = avgCpu > 0 ? freeCpu / avgCpu : Infinity
    const byMem = avgMem > 0 ? freeMem / avgMem : Infinity
    const byPods = n.pods.allocatable - n.pods.count
    const fit = Math.max(0, Math.floor(Math.min(byCpu, byMem, byPods)))
    const limiter = fit === Math.floor(byCpu) ? 'CPU' : fit === Math.floor(byMem) ? 'memória' : 'nº de pods'
    return { n, freeCpu, freeMem, fit, limiter, cpuFree: pct(freeCpu, n.cpu.allocatable), memFree: pct(freeMem, n.memory.allocatable) }
  })
  const maxFit = Math.max(1, ...rows.map((r) => r.fit))
  const total = rows.reduce((a, r) => a + r.fit, 0)
  return (
    <div className="hr">
      <div className="hr-total">
        <b>{total}</b> pods do tamanho médio ({formatCores(avgCpu)} CPU · {formatBytes(avgMem)}) ainda cabem nos nós de trabalho
      </div>
      {rows
        .sort((a, b) => b.fit - a.fit)
        .map((r) => (
          <div key={r.n.name} className="hr-row" title={`Livre para reservar: ${formatCores(r.freeCpu)} CPU (${fmtPct(r.cpuFree)}) · ${formatBytes(r.freeMem)} (${fmtPct(r.memFree)})`}>
            <span className="nb-name">{short(r.n.name)}</span>
            <div className="hr-track">
              <div className={`hr-fill ${r.fit < maxFit * 0.25 ? 'warn' : 'ok'}`} style={{ width: `${(r.fit / maxFit) * 100}%` }} />
            </div>
            <span className="hr-count"><b>+{r.fit}</b> pods</span>
            <span className="hr-lim">limitado por {r.limiter}</span>
            <span className="hr-free"><Icon name="cpu" size={11} /> {formatCores(r.freeCpu)} · <Icon name="memory" size={11} /> {formatBytes(r.freeMem)}</span>
          </div>
        ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Formas de validar a saúde (em avaliação): semáforo, checklist e selo.
// ---------------------------------------------------------------------------

type Analysis = ReturnType<typeof analyze>
type VerdictId = 'semaforo' | 'checklist' | 'selo'
const LEVEL_WORD: Record<Level, string> = { ok: 'OK', info: 'Aviso', warn: 'Atenção', error: 'Crítico' }
const RANK: Record<Level, number> = { ok: 0, info: 1, warn: 2, error: 3 }
const worst = (ls: Level[]) => ls.reduce<Level>((a, b) => (RANK[b] > RANK[a] ? b : a), 'ok')
const MARK: Record<Level, string> = { ok: '✓', info: 'i', warn: '!', error: '✕' }

function Verdict({ a }: { a: Analysis }) {
  const [id, setId] = useState<VerdictId>(() => (localStorage.getItem('k8sv.verdict') as VerdictId) || 'semaforo')
  const pick = (v: VerdictId) => {
    setId(v)
    localStorage.setItem('k8sv.verdict', v)
  }
  const overall = worst(a.checks.map((c) => c.level))
  return (
    <div className={`verdict v2 ${overall}`}>
      <div className="v-head">
        <span className="verdict-kicker">Saúde do cluster</span>
        <div className="v-switch">
          {(['semaforo', 'checklist', 'selo'] as VerdictId[]).map((v) => (
            <button key={v} className={id === v ? 'on' : ''} onClick={() => pick(v)}>
              {v === 'semaforo' ? 'Semáforo' : v === 'checklist' ? 'Checklist' : 'Selo'}
            </button>
          ))}
        </div>
      </div>
      {id === 'semaforo' && <Semaforo a={a} />}
      {id === 'checklist' && <Checklist a={a} />}
      {id === 'selo' && <Selo a={a} overall={overall} />}
      <div className="verdict-facts">
        <span title="Quantos pods com o consumo médio atual ainda cabem nos nós de trabalho.">
          <Icon name="workloads" size={13} /> Espaço para <b>+{a.headroom}</b> pods
        </span>
        <span title="Se o maior nó cair, os pods dele cabem nos outros nós?">
          <Icon name="nodes" size={13} /> Aguenta perder 1 nó: {a.n1 ? <b className="ok">sim</b> : <b className="warn">não</b>}
        </span>
      </div>
    </div>
  )
}

/** A: uma luz por categoria, com a palavra do estado e o motivo. */
function Semaforo({ a }: { a: Analysis }) {
  const cats = [...new Set(a.checks.map((c) => c.cat))]
  return (
    <div className="sem">
      {cats.map((cat) => {
        const items = a.checks.filter((c) => c.cat === cat)
        const lv = worst(items.map((c) => c.level))
        const bad = items.filter((c) => c.level !== 'ok')
        return (
          <div key={cat} className={`sem-item ${lv}`} title={items.map((c) => `${MARK[c.level]} ${c.label}: ${c.text}`).join('\n')}>
            <span className="sem-light" />
            <span className="sem-cat">{cat}</span>
            <span className={`sem-word ${lv}`}>{LEVEL_WORD[lv]}</span>
            <span className="sem-why">{bad.length ? bad.map((c) => c.text).join(' · ') : items[0].text}</span>
          </div>
        )
      })}
    </div>
  )
}

/** B: lista de verificações com aprovado/atenção/falha e o total aprovado. */
function Checklist({ a }: { a: Analysis }) {
  const ok = a.checks.filter((c) => c.level === 'ok').length
  return (
    <div className="ckl">
      <div className="ckl-total">
        <b>{ok}</b> de {a.checks.length} verificações aprovadas
        <span className="ckl-bar">
          {a.checks.map((c, i) => <i key={i} className={c.level} />)}
        </span>
      </div>
      <ul>
        {[...a.checks]
          .sort((x, y) => RANK[y.level] - RANK[x.level])
          .map((c, i) => (
            <li key={i} className={c.level}>
              <span className="ckl-mark">{MARK[c.level]}</span>
              <span className="ckl-label">{c.label}</span>
              <span className="ckl-text">{c.text}</span>
            </li>
          ))}
      </ul>
    </div>
  )
}

/** C: um selo grande com o estado geral e a contagem por gravidade. */
function Selo({ a, overall }: { a: Analysis; overall: Level }) {
  const n = (l: Level) => a.checks.filter((c) => c.level === l).length
  const title = { ok: 'TUDO CERTO', info: 'OK, COM AVISOS', warn: 'ATENÇÃO', error: 'CRÍTICO' }[overall]
  const sub = {
    ok: 'Nenhum problema encontrado nas verificações.',
    info: 'Funciona bem; há oportunidades de ajuste.',
    warn: 'Funciona, mas há riscos que merecem ação.',
    error: 'Há problemas que afetam o cluster agora.'
  }[overall]
  return (
    <div className="selo">
      <div className={`selo-badge ${overall}`}>
        <span className="selo-icon"><b>{MARK[overall]}</b></span>
        <span>{title}</span>
      </div>
      <div className="selo-sub">{sub}</div>
      <div className="selo-counts">
        <span className="error">{n('error')} crítico(s)</span>
        <span className="warn">{n('warn')} atenção</span>
        <span className="info">{n('info')} aviso(s)</span>
        <span className="ok">{n('ok')} ok</span>
      </div>
    </div>
  )
}
