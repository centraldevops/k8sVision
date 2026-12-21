import { useEffect, useMemo, useState } from 'react'
import type { ClusterCapacity, NodeCapacity } from '@shared/api'
import { errorText, formatBytes, formatCores, kube } from '../util'
import { Icon } from './icons'

type Level = 'ok' | 'info' | 'warn' | 'error'
interface Finding {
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
const isWorker = (n: NodeCapacity) => n.ready && !n.unschedulable && !n.tainted

function analyze(cap: ClusterCapacity) {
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
  if (cap.metricsAvailable && r.memUse - r.memReq >= 10)
    f.push({ level: 'warn', title: 'Memória usada acima do reservado', detail: `Os pods usam ${fmtPct(r.memUse)} da memória mas reservam só ${fmtPct(r.memReq)}. O agendador acha que há espaço e pode lotar um nó: risco de OOMKill e despejo. Suba os requests de memória para perto do uso real.` })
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
  const verdict: { level: Level; label: string } = f.some((x) => x.level === 'error')
    ? { level: 'error', label: f.find((x) => x.title === 'Sub-dimensionado') ? 'Sub-dimensionado' : 'Precisa de atenção' }
    : f.some((x) => x.level === 'warn')
      ? { level: 'warn', label: 'Saudável, com pontos de atenção' }
      : f.some((x) => x.title === 'Superdimensionado')
        ? { level: 'info', label: 'Superdimensionado' }
        : { level: 'ok', label: 'Saudável' }
  if (!f.length) f.push({ level: 'ok', title: 'Nenhum problema encontrado', detail: 'Capacidade, pressão dos nós e agendamento estão dentro do esperado.' })
  return { workers: pool, cpu, mem, pods, r, headroom, n1, findings: f, score, verdict }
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
        <div className={`verdict ${a.verdict.level}`}>
          <ScoreRing score={a.score} level={a.verdict.level} />
          <div>
            <div className="verdict-label">{a.verdict.label}</div>
            <div className="muted small">
              Cabem mais <b>~{a.headroom}</b> pods do tamanho médio atual · N+1 {a.n1 ? <b className="ok">ok</b> : <b className="warn">não</b>}
            </div>
          </div>
        </div>
        <Kpi icon="cpu" label="CPU" alloc={formatCores(a.cpu.alloc)} req={a.r.cpuReq} use={cap.metricsAvailable ? a.r.cpuUse : undefined} lim={a.r.cpuLim} />
        <Kpi icon="memory" label="Memória" alloc={formatBytes(a.mem.alloc)} req={a.r.memReq} use={cap.metricsAvailable ? a.r.memUse : undefined} lim={a.r.memLim} />
        <Kpi icon="workloads" label="Pods" alloc={String(a.pods.alloc)} req={a.r.podsPct} reqLabel={`${a.pods.count} em execução`} />
      </div>
      <div className="health-body">
        <CapacityMap nodes={cap.nodes} metrics={cap.metricsAvailable} />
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
      <text x="34" y="39" textAnchor="middle" className="score-text">
        {score}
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
 * Mapa de capacidade: cada nó é um ponto em CPU reservada (vertical) × memória reservada
 * (horizontal). O anel ligado ao ponto marca o uso real: a distância entre os dois é a reserva
 * que não está sendo usada. Os cantos indicam ocioso, saturado e qual recurso aperta primeiro.
 */
function CapacityMap({ nodes, metrics }: { nodes: NodeCapacity[]; metrics: boolean }) {
  const W = 460
  const H = 300
  const P = { l: 46, r: 14, t: 14, b: 38 }
  const x = (v: number) => P.l + (Math.min(110, v) / 110) * (W - P.l - P.r)
  const y = (v: number) => H - P.b - (Math.min(110, v) / 110) * (H - P.t - P.b)
  const ticks = [0, 25, 50, 75, 100]
  const [hover, setHover] = useState<string>()
  const maxPods = Math.max(1, ...nodes.map((n) => n.pods.count))
  // Posiciona os rótulos sem sobreposição: empurra para baixo quem colide com um já colocado.
  const labelY = new Map<string, number>()
  const placed: { x: number; y: number }[] = []
  for (const n of [...nodes].sort((a, b) => pct(b.cpu.requests, b.cpu.allocatable) - pct(a.cpu.requests, a.cpu.allocatable))) {
    const lx = x(pct(n.memory.requests, n.memory.allocatable))
    let ly = y(pct(n.cpu.requests, n.cpu.allocatable)) + 4
    while (placed.some((q) => Math.abs(q.x - lx) < 70 && Math.abs(q.y - ly) < 11)) ly += 11
    placed.push({ x: lx, y: ly })
    labelY.set(n.name, ly)
  }
  return (
    <div className="capmap">
      <div className="capmap-title">
        Mapa de capacidade
        <span className="muted small">● reservado (requests) · ○ uso real · tamanho = nº de pods</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Mapa de capacidade dos nós">
        {/* zonas */}
        <rect x={x(0)} y={y(30)} width={x(30) - x(0)} height={y(0) - y(30)} className="zone idle" />
        <rect x={x(80)} y={y(110)} width={x(110) - x(80)} height={y(80) - y(110)} className="zone hot" />
        <rect x={x(80)} y={y(80)} width={x(110) - x(80)} height={y(0) - y(80)} className="zone warm" />
        <rect x={x(0)} y={y(110)} width={x(80) - x(0)} height={y(80) - y(110)} className="zone warm" />
        <text x={x(2)} y={y(3)} className="zone-label">ocioso</text>
        <text x={x(108)} y={y(106)} textAnchor="end" className="zone-label">saturado</text>
        <text x={x(108)} y={y(3)} textAnchor="end" className="zone-label">memória no limite</text>
        <text x={x(2)} y={y(106)} className="zone-label">CPU no limite</text>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={y(0)} y2={y(110)} className="grid" />
            <line x1={x(0)} x2={x(110)} y1={y(t)} y2={y(t)} className="grid" />
            <text x={x(t)} y={H - P.b + 14} textAnchor="middle" className="tick">{t}%</text>
            <text x={P.l - 6} y={y(t) + 4} textAnchor="end" className="tick">{t}%</text>
          </g>
        ))}
        <line x1={x(100)} x2={x(100)} y1={y(0)} y2={y(110)} className="cap-line" />
        <line x1={x(0)} x2={x(110)} y1={y(100)} y2={y(100)} className="cap-line" />
        <text x={(W + P.l) / 2} y={H - 6} textAnchor="middle" className="axis">memória reservada do nó</text>
        <text transform={`translate(12 ${(H - P.b + P.t) / 2}) rotate(-90)`} textAnchor="middle" className="axis">CPU reservada do nó</text>
        {nodes.map((n) => {
          const rx = pct(n.memory.requests, n.memory.allocatable)
          const ry = pct(n.cpu.requests, n.cpu.allocatable)
          const ux = n.memory.usage != null ? pct(n.memory.usage, n.memory.allocatable) : undefined
          const uy = n.cpu.usage != null ? pct(n.cpu.usage, n.cpu.allocatable) : undefined
          const size = 5 + (n.pods.count / maxPods) * 9
          const level = !n.ready || n.pressures.length ? 'error' : Math.max(rx, ry) >= 85 ? 'error' : Math.max(rx, ry) >= 70 ? 'warn' : 'ok'
          const cls = `node ${level} ${isWorker(n) ? '' : 'system'} ${hover && hover !== n.name ? 'dim' : ''}`
          return (
            <g key={n.name} className={cls} onMouseEnter={() => setHover(n.name)} onMouseLeave={() => setHover(undefined)}>
              <title>
                {`${n.name}${isWorker(n) ? '' : ' (não recebe pods comuns)'}\nCPU: reservado ${fmtPct(ry)}${uy != null ? `, uso ${fmtPct(uy)}` : ''} de ${formatCores(n.cpu.allocatable)}\nMemória: reservado ${fmtPct(rx)}${ux != null ? `, uso ${fmtPct(ux)}` : ''} de ${formatBytes(n.memory.allocatable)}\nPods: ${n.pods.count}/${n.pods.allocatable}${n.pressures.length ? `\nPressão: ${n.pressures.join(', ')}` : ''}`}
              </title>
              {metrics && ux != null && uy != null && (
                <>
                  <line x1={x(rx)} y1={y(ry)} x2={x(ux)} y2={y(uy)} className="gap" />
                  <circle cx={x(ux)} cy={y(uy)} r={4} className="use" />
                </>
              )}
              <circle cx={x(rx)} cy={y(ry)} r={size} className="req" />
              {labelY.get(n.name)! - (y(ry) + 4) > 0 && (
                <line x1={x(rx) + size} y1={y(ry)} x2={x(rx) + 16} y2={labelY.get(n.name)! - 4} className="leader" />
              )}
              <text x={x(rx) + 17 + (labelY.get(n.name)! - (y(ry) + 4) > 0 ? 0 : size - 14)} y={labelY.get(n.name)} className="node-label">
                {short(n.name)}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
