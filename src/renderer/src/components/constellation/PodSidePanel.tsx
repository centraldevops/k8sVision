/**
 * Barra lateral do pod nas Constelações, aberta por "Clique para detalhes" no card da bolha.
 * Fica sobre o lado direito do desenho, que continua visível e vivo ao lado.
 *
 * Abas:
 *  - Detalhes: uso atual de CPU e memória contra o limit, histórico (Prometheus quando existe;
 *    senão, as leituras do metrics-server acumuladas desde que a barra abriu), requests/limits e
 *    os dados do pod.
 *  - Describe, Logs, Terminal e Eventos: os mesmos do app, para este pod.
 *  - Segurança: vulnerabilidades das imagens deste pod pelo Trivy Operator, se instalado.
 *  - JVM: heap, GC, threads e metaspace lidos dentro do pod (contadores do jstat) quando o
 *    contêiner principal é Java.
 *  - DB: conexões de banco que a aplicação usa, lidas das variáveis de ambiente e ConfigMaps.
 *    Usuário e senha nunca aparecem; valores vindos de Secret não são lidos, só a referência.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppMetrics, EventLogConfig, PodTcpResult, SecurityData, Series } from '@shared/api'
import { age, type KubeObject } from '@shared/resources'
import { detect } from '@shared/tech'
import { errorText, formatBytes, formatCores, kube } from '../../util'
import { useDialog } from '../Dialog'
import { Icon } from '../icons'
import { LogsView } from '../LogsView'
import { ShellView } from '../ShellView'
import { Chart, JvmView, TechBadge } from '../Applications'
import { COLORS, fmtCpu, fmtMem, levelOf, statusText, usage, type Mode } from './colors'
import { DescribeBody } from './DescribeModal'
import type { PodPoint } from './usePodMetrics'

type Tab = 'details' | 'describe' | 'logs' | 'shell' | 'events' | 'security' | 'jvm' | 'db'

export interface OomInfo {
  pct: number
  growth?: number
}

interface Props {
  pod?: PodPoint
  /** Chave do pod aberto, para avisar quando ele some do cluster. */
  podKey: string
  mode: Mode
  oom?: OomInfo
  metricsError?: string
  onClose(): void
  onOpenFull?(): void
}

const SIDECAR = /^(istio-proxy|linkerd-proxy|envoy|vault-agent|.*-sidecar)$/
export const mainOf = (p: KubeObject): any => {
  const cs: any[] = p.spec?.containers ?? []
  return cs.find((c) => !SIDECAR.test(c.name)) ?? cs[0]
}

export function PodSidePanel({ pod, podKey, mode, oom, metricsError, onClose, onOpenFull }: Props) {
  const [tab, setTab] = useState<Tab>('details')
  const [obj, setObj] = useState<KubeObject>()
  const [objErr, setObjErr] = useState<string>()
  const [events, setEvents] = useState<KubeObject[]>()
  const dialog = useDialog()
  const [ns, name] = podKey.split('/')
  const ref = useMemo(() => ({ apiVersion: 'v1', kind: 'Pod', name, namespace: ns }), [ns, name])

  // Objeto completo e eventos: ao abrir e a cada 20 s.
  useEffect(() => {
    let alive = true
    setObj(undefined)
    setEvents(undefined)
    setObjErr(undefined)
    const load = () => {
      kube()
        .get(ref)
        .then((o) => alive && (setObj(o), setObjErr(undefined)))
        .catch((e) => alive && setObjErr(errorText(e)))
      kube()
        .eventsFor(ref)
        .then((e) => alive && setEvents(e))
        .catch(() => alive && setEvents([]))
    }
    load()
    const t = setInterval(load, 20_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [ref])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Esc dentro do terminal fica com o terminal.
      if ((e.target as Element)?.closest?.('.xterm')) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const main = obj ? mainOf(obj) : undefined
  const tech = useMemo(() => (main ? detect(main, name.replace(/-[a-z0-9]+-[a-z0-9]{5}$|-[0-9]+$/, '')) : undefined), [main, name])
  const owner = obj?.metadata.ownerReferences?.[0]
  const lv = pod ? levelOf(pod, mode) : 'unknown'
  const color = COLORS[lv].fill
  const warnEvents = events?.filter((e) => e.type === 'Warning').length ?? 0

  const copy = () =>
    navigator.clipboard.writeText(name).then(
      () => dialog.notify('Nome copiado'),
      () => dialog.notify('Não foi possível copiar', 'error')
    )
  const remove = async (restart: boolean) => {
    const ok = await dialog.confirm(
      restart
        ? {
            title: 'Reiniciar o pod?',
            message: owner
              ? `O pod ${name} será excluído e o ${owner.kind} ${owner.name} cria outro no lugar. Os contêineres param durante a troca.`
              : 'Este pod não tem controlador (Deployment, StatefulSet…). Se for excluído, ninguém cria outro no lugar.',
            confirmLabel: owner ? 'Reiniciar' : 'Excluir mesmo assim',
            danger: !owner
          }
        : { title: 'Remover o pod?', message: `${ns}/${name} será excluído do cluster.`, confirmLabel: 'Remover', danger: true }
    )
    if (!ok) return
    try {
      await kube().remove(ref)
      dialog.notify(restart ? 'Pod excluído; o controlador cria outro' : 'Pod removido')
      onClose()
    } catch (e) {
      dialog.notify(errorText(e), 'error')
    }
  }

  const TABS: { id: Tab; label: string; icon: Parameters<typeof Icon>[0]['name']; badge?: string }[] = [
    { id: 'details', label: 'Detalhes', icon: 'chart' },
    { id: 'describe', label: 'Describe', icon: 'info' },
    { id: 'logs', label: 'Logs', icon: 'logs' },
    { id: 'events', label: 'Eventos', icon: 'events', badge: events ? String(events.length) : undefined },
    { id: 'security', label: 'Segurança', icon: 'shield' },
    { id: 'jvm', label: 'JVM', icon: 'java' },
    { id: 'db', label: 'DB', icon: 'storage' }
  ]
  // JVM só aparece quando o pod roda Java; as outras abas ficam sempre à vista.
  const mainTabs = TABS.filter((t) => t.id !== 'jvm' || tech?.tech === 'java' || tab === 'jvm')

  return (
    <aside className="cs-side cs-ui" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <header className="cs-side-head">
        <div className="cs-side-top">
          <span className="cs-side-kicker">Pod selecionado</span>
          <span className="push" />
          <button className="icon-btn" title="Copiar o nome" onClick={copy}>
            <Icon name="copy" size={15} />
          </button>
          <button className={`icon-btn ${tab === 'shell' ? 'on' : ''}`} title="Terminal do pod" onClick={() => setTab('shell')} disabled={!obj}>
            <Icon name="terminal" size={15} />
          </button>
          {onOpenFull && (
            <button className="icon-btn" title="Editar (abre o pod no painel completo)" onClick={onOpenFull}>
              <Icon name="pencil" size={15} />
            </button>
          )}
          <button className="icon-btn" title="Reiniciar o pod" onClick={() => void remove(true)}>
            <Icon name="restart" size={15} />
          </button>
          <button className="icon-btn danger" title="Remover o pod" onClick={() => void remove(false)}>
            <Icon name="trash" size={15} />
          </button>
          <button className="icon-btn" title="Fechar (Esc)" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="cs-side-name" style={{ color }} title={name}>
          {tech && <TechBadge tech={tech.tech} size={22} />}
          <span className="ellipsis">{name}</span>
        </div>
        <div className="muted small">{ns}</div>
        <div className="cs-side-chips">
          <span className={`cs-chip lv-c-${lv}`}>● {pod ? statusText(pod, mode) : 'pod não encontrado'}</span>
          {oom && (
            <span className={`cs-chip ${oom.pct >= 0.95 ? 'lv-c-crit' : 'lv-c-warn'}`} title="Risco de OOMKill pela memória em relação ao limit">
              ⚠ OOM {oom.pct >= 0.95 ? 'alto' : oom.pct >= 0.85 ? 'médio' : 'baixo'} · {Math.round(oom.pct * 100)}%
              {oom.growth !== undefined && oom.growth >= 0.25 ? ` ↗ +${Math.round(oom.growth * 100)}%` : ''}
            </span>
          )}
          {warnEvents > 0 && <span className="cs-chip lv-c-warn">{warnEvents} evento(s) de alerta</span>}
        </div>
      </header>

      <nav className="cs-side-tabs" role="tablist">
        {mainTabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)} title={t.label}>
            <Icon name={t.icon} size={13} /> <span className={`cs-tab-l ${t.label.length <= 3 ? 'keep' : ''}`}>{t.label}</span>
            {t.badge && <span className="cs-tab-n">{t.badge}</span>}
          </button>
        ))}
      </nav>

      <div className={`cs-side-body tab-${tab}`}>
        {!pod && <div className="hint warn-hint">Este pod não aparece mais na lista do cluster (pode ter sido recriado com outro nome).</div>}
        {objErr && <div className="error-box">{objErr}</div>}
        {tab === 'details' && <DetailsTab pod={pod} obj={obj} main={main} metricsError={metricsError} />}
        {tab === 'describe' && <DescribeBody ns={ns} name={name} />}
        {tab === 'logs' && (obj ? <LogsView pod={obj} container={main?.name} /> : <Loading />)}
        {tab === 'shell' && (obj ? <ShellView pod={obj} container={main?.name} /> : <Loading />)}
        {tab === 'events' && <EventsTab events={events} />}
        {tab === 'security' && <SecurityTab obj={obj} />}
        {tab === 'jvm' && <JvmTab obj={obj} main={main} tech={tech} />}
        {tab === 'db' && <DbTab obj={obj} />}
      </div>
    </aside>
  )
}

const Loading = () => <div className="muted small">Carregando…</div>

// ---------------------------------------------------------------------------
// Detalhes
// ---------------------------------------------------------------------------

function Gauge({ icon, label, used, lim, req, f }: { icon: 'cpu' | 'memory'; label: string; used?: number; lim?: number; req?: number; f: (n?: number) => string }) {
  const ref = lim ?? req
  const pct = used !== undefined && ref ? used / ref : undefined
  const tone = pct === undefined ? 'unknown' : pct > 0.85 ? 'crit' : pct >= 0.6 ? 'warn' : 'ok'
  return (
    <div className="cs-gauge">
      <div className="cs-gauge-l">
        <Icon name={icon} size={13} /> {label}
      </div>
      <div className="cs-gauge-row">
        <b className={`lv-t-${tone}`}>{used === undefined ? 'n/d' : f(used)}</b>
        <span className="muted small">
          {ref ? `/ ${f(ref)}${lim ? '' : ' (request)'}` : 'sem limit nem request'}
          {pct !== undefined ? ` (${Math.round(pct * 100)}%)` : ''}
        </span>
      </div>
      <div className="cs-bar">
        <i className={`lv-b-${tone}`} style={{ width: `${Math.min(100, (pct ?? 0) * 100)}%` }} />
      </div>
    </div>
  )
}

function DetailsTab({ pod, obj, main, metricsError }: { pod?: PodPoint; obj?: KubeObject; main?: any; metricsError?: string }) {
  // Histórico: Prometheus (última hora) quando existir; senão, leituras acumuladas aqui.
  const [hist, setHist] = useState<{ cpu?: Series; memory?: Series; detail: string }>()
  const live = useRef<{ cpu: Series; memory: Series }>({ cpu: [], memory: [] })
  const [, tick] = useState(0)
  const key = pod?.key
  useEffect(() => {
    live.current = { cpu: [], memory: [] }
    setHist(undefined)
    if (!pod) return
    let alive = true
    kube()
      // Só o contêiner principal, o mesmo do card e do limit desenhado no gráfico.
      .podHistory(pod.ns, pod.name, 1, main?.name)
      .then((h) => alive && setHist(h.source === 'prometheus' && (h.cpu?.length || h.memory?.length) ? { cpu: h.cpu, memory: h.memory, detail: h.detail } : { detail: h.detail }))
      .catch(() => alive && setHist({ detail: 'sem Prometheus' }))
    return () => {
      alive = false
    }
  }, [key, main?.name])
  useEffect(() => {
    if (!pod || metricsError) return
    const now = Date.now()
    if (pod.cpu !== undefined) live.current.cpu = [...live.current.cpu, [now, pod.cpu] as [number, number]].slice(-120)
    if (pod.mem !== undefined) live.current.memory = [...live.current.memory, [now, pod.mem] as [number, number]].slice(-120)
    tick((n) => n + 1)
  }, [pod?.cpu, pod?.mem])

  const fromProm = !!(hist?.cpu?.length || hist?.memory?.length)
  const cpuS = fromProm ? hist!.cpu : live.current.cpu
  const memS = fromProm ? hist!.memory : live.current.memory
  const cpuU = pod ? usage(pod, 'cpu').used : undefined
  const memU = pod ? usage(pod, 'memory').used : undefined
  const qos = obj?.status?.qosClass
  const owner = obj?.metadata.ownerReferences?.[0]

  return (
    <>
      <Gauge icon="cpu" label="CPU" used={metricsError ? undefined : cpuU} lim={pod?.cpuLim} req={pod?.cpuReq} f={fmtCpu} />
      <Gauge icon="memory" label="Memória" used={metricsError ? undefined : memU} lim={pod?.memLim} req={pod?.memReq} f={fmtMem} />
      {metricsError && <div className="muted small">Métricas indisponíveis: {metricsError}</div>}

      <h4 className="cs-side-h">Histórico {fromProm ? '(última hora)' : '(desde que a barra abriu)'}</h4>
      <div className="muted small">Fonte: {fromProm ? hist!.detail : 'metrics-server, a cada atualização das Constelações'}</div>
      {(cpuS?.length ?? 0) < 2 && !fromProm ? (
        <div className="muted small cs-side-wait">Juntando leituras… o gráfico aparece a partir da segunda atualização.</div>
      ) : (
        <>
          <Chart title="CPU (núcleos)" series={[{ name: 'Uso', data: cpuS, color: '#2dd4bf' }]} fmt={formatCores} limit={pod?.cpuLim} request={pod?.cpuReq} />
          <Chart title={`Memória (working set${main?.name && (obj?.spec?.containers?.length ?? 0) > 1 ? ` · ${main.name}` : ''})`} series={[{ name: 'Uso', data: memS, color: '#60a5fa' }]} fmt={formatBytes} limit={pod?.memLim} request={pod?.memReq} />
        </>
      )}

      <h4 className="cs-side-h">Recursos do contêiner {main?.name ? `(${main.name})` : ''}</h4>
      <div className="cs-tiles">
        <div><span>CPU request</span><b>{pod?.cpuReq ? fmtCpu(pod.cpuReq) : '—'}</b></div>
        <div><span>CPU limit</span><b>{pod?.cpuLim ? fmtCpu(pod.cpuLim) : '—'}</b></div>
        <div><span>Mem request</span><b>{pod?.memReq ? fmtMem(pod.memReq) : '—'}</b></div>
        <div><span>Mem limit</span><b>{pod?.memLim ? fmtMem(pod.memLim) : '—'}</b></div>
      </div>

      <h4 className="cs-side-h">Pod</h4>
      <dl className="cs-kv">
        <dt>Node</dt>
        <dd>{obj?.spec?.nodeName ?? pod?.node ?? '—'}</dd>
        <dt>IP do pod</dt>
        <dd>{obj?.status?.podIP ?? '—'}</dd>
        <dt>Controlador</dt>
        <dd>{owner ? `${owner.kind} ${owner.name}` : 'nenhum'}</dd>
        <dt>QoS</dt>
        <dd>{qos ?? '—'}</dd>
        <dt>Restarts</dt>
        <dd className={pod?.restarts ? 'warn' : ''}>{pod?.restarts ?? '—'}{pod?.recentRestarts ? ` (${pod.recentRestarts} nas últimas 24 h)` : ''}</dd>
        <dt>Idade</dt>
        <dd>{age(obj?.metadata.creationTimestamp ?? pod?.created)}</dd>
        <dt>Imagem</dt>
        <dd className="wrap">{main?.image ?? pod?.image ?? '—'}</dd>
        {(obj?.spec?.containers?.length ?? 0) > 1 && (
          <>
            <dt>Contêineres</dt>
            <dd className="wrap">{obj!.spec.containers.map((c: any) => c.name).join(', ')}</dd>
          </>
        )}
      </dl>
    </>
  )
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------

function EventsTab({ events }: { events?: KubeObject[] }) {
  const [cfg, setCfg] = useState<EventLogConfig>()
  useEffect(() => {
    kube()
      .eventLogConfig()
      .then(setCfg)
      .catch(() => undefined)
  }, [])
  // Histórico ligado mas sem conseguir gravar na pasta: avisa e aponta para Preferências.
  const note = cfg?.enabled && !cfg.writable && (
    <div className="hint warn-hint small">Não foi possível gravar o histórico de eventos em {cfg.dir}. Escolha outra pasta em Preferências › Histórico de eventos.</div>
  )
  if (!events) return <Loading />
  if (!events.length)
    return (
      <>
        {note}
        <div className="muted small">
          Nenhum evento deste pod. O Kubernetes guarda eventos por cerca de 1 hora.
          {cfg && !cfg.enabled && ' Para guardar por mais tempo, ligue o histórico de eventos em Preferências.'}
        </div>
      </>
    )
  const ts = (e: KubeObject) => Date.parse(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp ?? '') || 0
  return (
    <>
    {note}
    <ul className="cs-events">
      {[...events].sort((a, b) => ts(b) - ts(a)).map((e) => (
        <li key={e.metadata.uid ?? e.metadata.name} className={`${e.type === 'Warning' ? 'warn' : ''} ${e.k8svisionSaved ? 'saved' : ''}`}>
          <div>
            <b>{e.reason}</b>
            {e.count > 1 && <span className="muted small"> ×{e.count}</span>}
            {e.k8svisionSaved && (
              <span className="ev-saved" title="Este evento já saiu do cluster; o K8sVision guardou quando ele aconteceu">
                guardado
              </span>
            )}
            <span className="push" />
            <span className="muted small">há {age(new Date(ts(e)).toISOString())}</span>
          </div>
          <div className="small">{e.message}</div>
        </li>
      ))}
    </ul>
    </>
  )
}

// ---------------------------------------------------------------------------
// Segurança
// ---------------------------------------------------------------------------

let securityCache: { at: number; data: SecurityData } | undefined

function SecurityTab({ obj }: { obj?: KubeObject }) {
  const [data, setData] = useState<SecurityData | undefined>(securityCache && Date.now() - securityCache.at < 120_000 ? securityCache.data : undefined)
  const [err, setErr] = useState<string>()
  useEffect(() => {
    if (data) return
    let alive = true
    kube()
      .security()
      .then((d) => {
        securityCache = { at: Date.now(), data: d }
        alive && setData(d)
      })
      .catch((e) => alive && setErr(errorText(e)))
    return () => {
      alive = false
    }
  }, [])
  if (err) return <div className="error-box">{err}</div>
  if (!data || !obj) return <Loading />
  if (!data.installed)
    return (
      <div className="hint">
        O Trivy Operator não está instalado neste cluster, então não há relatório de vulnerabilidades das imagens. Com ele instalado, esta aba mostra as falhas das imagens deste pod.
      </div>
    )
  const images = new Set([...(obj.spec?.containers ?? []), ...(obj.spec?.initContainers ?? [])].map((c: any) => c.image))
  const scans = data.images.filter((s) => s.namespace === obj.metadata.namespace && [...images].some((i) => s.image === i || s.image.endsWith('/' + i) || i.endsWith(s.image)))
  if (!scans.length) return <div className="muted small">Sem relatório do Trivy para as imagens deste pod ainda.</div>
  const ORDER = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, UNKNOWN: 4 }
  return (
    <>
      {scans.map((s) => (
        <div key={s.container + s.image} className="cs-sec">
          <div className="mono small wrap">{s.container} · {s.image}</div>
          <div className="cs-side-chips">
            <span className="cs-chip lv-c-crit">{s.summary.critical} críticas</span>
            <span className="cs-chip lv-c-warn">{s.summary.high} altas</span>
            <span className="cs-chip">{s.summary.medium} médias</span>
            <span className="cs-chip">{s.summary.low} baixas</span>
          </div>
          <table className="compact">
            <tbody>
              {[...s.vulns]
                .sort((a, b) => ORDER[a.severity] - ORDER[b.severity])
                .slice(0, 15)
                .map((v) => (
                  <tr key={v.id + v.pkg}>
                    <td className={v.severity === 'CRITICAL' ? 'error' : v.severity === 'HIGH' ? 'warn' : ''}>{v.id}</td>
                    <td className="mono">{v.pkg}</td>
                    <td className="muted">{v.fixed ? `corrigida em ${v.fixed}` : 'sem correção'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          {s.vulns.length > 15 && <div className="muted small">+{s.vulns.length - 15} na página Segurança.</div>}
        </div>
      ))}
    </>
  )
}

// ---------------------------------------------------------------------------
// JVM
// ---------------------------------------------------------------------------

export function JvmTab({ obj, main, tech }: { obj?: KubeObject; main?: any; tech?: { tech: string; evidence: string[] } }) {
  const [m, setM] = useState<AppMetrics>()
  const [err, setErr] = useState<string>()
  const isJava = tech?.tech === 'java'
  useEffect(() => {
    if (!obj || !isJava || !main) return
    let alive = true
    const load = () =>
      kube()
        .appMetrics({ namespace: obj.metadata.namespace!, name: obj.metadata.name, kind: 'Pod', tech: 'java', pods: [obj.metadata.name], container: main.name })
        .then((r) => alive && (setM(r), setErr(undefined)))
        .catch((e) => alive && setErr(errorText(e)))
    void load()
    const t = setInterval(load, 20_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [obj?.metadata.uid, isJava, main?.name])
  if (!obj) return <Loading />
  if (!isJava)
    return (
      <div className="hint">
        O contêiner principal não parece rodar Java{tech ? ` (detectado: ${tech.tech}${tech.evidence.length ? `, por ${tech.evidence.join(', ')}` : ''})` : ''}, então não há JVM para ler.
      </div>
    )
  if (err) return <div className="error-box">{err}</div>
  if (!m) return <div className="muted small">Lendo a JVM dentro do pod…</div>
  const lim = obj.spec?.containers?.find((c: any) => c.name === main?.name)?.resources?.limits?.memory
  return (
    <>
      {m.jvm ? <JvmView samples={m.jvm} limit={lim ? parseMem(lim) : 0} /> : null}
      {m.jvmError && <div className="hint warn-hint">Não foi possível ler a JVM dentro do pod: {m.jvmError}.</div>}
      {!m.jvm && m.heapUsed?.length ? (
        <Chart title="Heap da JVM" series={[{ name: 'Usado', data: m.heapUsed, color: '#f0883e' }, { name: 'Non-heap', data: m.nonHeap, color: '#a78bfa' }]} fmt={formatBytes} limit={m.heapMax?.at(-1)?.[1]} limitLabel="heap máx." />
      ) : null}
      {m.note && <div className="hint">{m.note}</div>}
    </>
  )
}

const parseMem = (s: string) => {
  const m = /^([0-9.]+)\s*([KMGTP]i?|[kmgtp])?$/.exec(s)
  if (!m) return 0
  const n = Number(m[1])
  const u = m[2] ?? ''
  const pow = { k: 1, K: 1, M: 2, G: 3, T: 4, P: 5 }[u[0] as 'K'] ?? 0
  return n * (u.endsWith('i') ? 1024 : 1000) ** pow
}

// ---------------------------------------------------------------------------
// DB
// ---------------------------------------------------------------------------

export interface DbConn {
  source: string
  kind: string
  host?: string
  port?: string
  database?: string
  /** Valor em Secret: não é lido. */
  secretRef?: string
}

const DB_NAME = /(DB|DATABASE|DATASOURCE|JDBC|POSTGRES|PG|MYSQL|MARIADB|ORACLE|MONGO|REDIS|SQLSERVER|MSSQL|CASSANDRA|ELASTIC)/i
const DB_FIELD = /(URL|URI|HOST|SERVER|ADDR|ENDPOINT|NAME|PORT|DSN|CONNECTION)/i
const SKIP = /(PASS|PWD|SECRET|TOKEN|KEY|USER|LOGIN|CRED)/i

const KINDS: [RegExp, string][] = [
  [/postgres|postgresql|\bpg/i, 'PostgreSQL'],
  [/mysql|mariadb/i, 'MySQL/MariaDB'],
  [/oracle/i, 'Oracle'],
  [/sqlserver|mssql/i, 'SQL Server'],
  [/mongo/i, 'MongoDB'],
  [/redis/i, 'Redis'],
  [/cassandra/i, 'Cassandra'],
  [/elastic/i, 'Elasticsearch'],
  [/h2:/i, 'H2']
]
const kindOf = (s: string) => KINDS.find(([r]) => r.test(s))?.[1] ?? 'Banco'

/** Lê host, porta e banco de uma URL de conexão, descartando usuário e senha. */
export function parseConn(v: string): Pick<DbConn, 'host' | 'port' | 'database'> | undefined {
  const s = v.trim()
  // jdbc:oracle:thin:@host:1521/SERVICE ou :@host:1521:SID ou descritor (DESCRIPTION=...)
  const ora = /@(?:\/\/)?([^:/()\s]+):(\d+)[/:]([\w.$-]+)/.exec(s)
  if (/oracle/i.test(s) && ora) return { host: ora[1], port: ora[2], database: ora[3] }
  const desc = /HOST\s*=\s*([^)\s]+).*?PORT\s*=\s*(\d+).*?(?:SERVICE_NAME|SID)\s*=\s*([^)\s]+)/i.exec(s)
  if (desc) return { host: desc[1], port: desc[2], database: desc[3] }
  // sqlserver://host:1433;databaseName=x
  const mss = /sqlserver:\/\/([^:;/]+)(?::(\d+))?.*?(?:databaseName|database)=([^;]+)/i.exec(s)
  if (mss) return { host: mss[1], port: mss[2], database: mss[3] }
  // esquema://[user[:pass]@]host[:port][/db]
  const url = /^(?:jdbc:)?[a-z][\w+.-]*:\/\/(?:[^@/]*@)?([^/:?,;]+)(?::(\d+))?(?:\/([^?;]*))?/i.exec(s)
  if (url) return { host: url[1], port: url[2], database: url[3] || undefined }
  return undefined
}

function DbTab({ obj }: { obj?: KubeObject }) {
  const [conns, setConns] = useState<DbConn[]>()
  const [err, setErr] = useState<string>()
  useEffect(() => {
    if (!obj) return
    let alive = true
    collectDb(obj)
      .then((c) => alive && setConns(c))
      .catch((e) => alive && setErr(errorText(e)))
    return () => {
      alive = false
    }
  }, [obj?.metadata.uid, obj?.metadata.resourceVersion])
  const live = useDbLive(obj, conns)
  if (!obj) return <Loading />
  if (err) return <div className="error-box">{err}</div>
  if (!conns) return <Loading />
  const main = mainOf(obj)
  const own = detect(main, obj.metadata.name)
  return (
    <>
      {own.tech === 'database' && (
        <div className="hint">
          Este pod é um banco de dados ({kindOf(main.image ?? '')}, imagem <span className="mono">{main.image}</span>). Portas:{' '}
          {(main.ports ?? []).map((p: any) => p.containerPort).join(', ') || 'não declaradas'}.
        </div>
      )}
      {!conns.length && own.tech !== 'database' && (
        <div className="muted small">
          Nenhum banco encontrado nas variáveis e ConfigMaps do pod.
        </div>
      )}
      {conns.length > 0 && (
        <table
          className="compact cs-db"
          title="Lido das variáveis e ConfigMaps do pod, sem usuário, senha nem Secrets. A conexão é vista de dentro do pod (conexões TCP abertas, a cada 15 s), sem abrir conexão nova."
        >
          <thead>
            <tr>
              <th>Banco</th>
              <th>Host</th>
              <th>Porta</th>
              <th>Base</th>
              <th className="db-st-h">
                Conexão
                <button className="icon-btn db-refresh" title="Verificar agora" onClick={live.refresh} disabled={live.busy}>
                  <Icon name="restart" size={12} />
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {conns.map((c, i) => (
              <tr key={i} title={`Origem: ${c.source}`}>
                <td>{c.kind}</td>
                <td className="mono wrap">{c.secretRef ? <span className="muted">em {c.secretRef}</span> : c.host ?? '—'}</td>
                <td className="mono">{c.port ?? '—'}</td>
                <td className="mono wrap">{c.database ?? '—'}</td>
                <td>
                  <DbStatusCell st={live.status(c)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}

const DEFAULT_PORT: Record<string, number> = {
  PostgreSQL: 5432,
  'MySQL/MariaDB': 3306,
  Oracle: 1521,
  'SQL Server': 1433,
  MongoDB: 27017,
  Redis: 6379,
  Cassandra: 9042,
  Elasticsearch: 9200
}

type DbStatus =
  | { kind: 'checking' }
  | { kind: 'unknown'; why: string }
  | { kind: 'up'; n: number; ips: string[]; byPort: boolean }
  | { kind: 'trying'; ips: string[] }
  | { kind: 'none'; why: string }

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/
/** Nome de Service do cluster: "svc", "svc.ns", "svc.ns.svc" ou "svc.ns.svc.cluster.local". */
const SVC = /^([a-z0-9]([-a-z0-9]*[a-z0-9])?)(\.([a-z0-9]([-a-z0-9]*[a-z0-9])?))?(\.svc(\.cluster\.local)?)?$/

/**
 * Estado da conexão de cada banco, visto de dentro do pod: lê as conexões TCP abertas no pod
 * (/proc/net/tcp) a cada 15 s e compara com o host e a porta configurados. Host que é Service do
 * cluster vira o IP do Service; outros nomes DNS são comparados só pela porta.
 */
function useDbLive(obj: KubeObject | undefined, conns: DbConn[] | undefined) {
  const [res, setRes] = useState<PodTcpResult>()
  const [busy, setBusy] = useState(false)
  const [svcIps, setSvcIps] = useState<Record<string, string | null>>({})
  const ns = obj?.metadata.namespace
  const name = obj?.metadata.name
  const containers = useMemo(() => {
    if (!obj) return []
    const main = mainOf(obj)?.name
    const all: string[] = (obj.spec?.containers ?? []).map((c: any) => c.name)
    return main ? [main, ...all.filter((c) => c !== main)] : all
  }, [obj?.metadata.uid])
  const running = obj?.status?.phase === 'Running'
  const read = async () => {
    if (!ns || !name || !running) return
    setBusy(true)
    try {
      setRes(await kube().podTcp(ns, name, containers))
    } catch (e) {
      setRes({ ok: false, error: errorText(e), conns: [], at: new Date().toISOString() })
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    setRes(undefined)
    if (!conns?.some((c) => c.host || c.port)) return
    void read()
    const t = setInterval(() => void read(), 15_000)
    return () => clearInterval(t)
  }, [obj?.metadata.uid, running, conns])
  // Resolve hosts que são Services do cluster para o IP do Service.
  useEffect(() => {
    if (!ns || !conns) return
    for (const c of conns) {
      const h = c.host?.toLowerCase()
      if (!h || IPV4.test(h) || h in svcIps) continue
      const m = SVC.exec(h)
      if (!m) {
        setSvcIps((s) => ({ ...s, [h]: null }))
        continue
      }
      kube()
        .get({ apiVersion: 'v1', kind: 'Service', name: m[1], namespace: m[4] ?? ns })
        .then(
          (svc) => setSvcIps((s) => ({ ...s, [h]: svc.spec?.clusterIP && svc.spec.clusterIP !== 'None' ? svc.spec.clusterIP : null })),
          () => setSvcIps((s) => ({ ...s, [h]: null }))
        )
    }
  }, [ns, conns])

  const status = (c: DbConn): DbStatus => {
    if (c.secretRef && !c.host) return { kind: 'unknown', why: 'O endereço está num Secret, que o K8sVision não lê.' }
    if (!running) return { kind: 'unknown', why: 'O pod não está em execução.' }
    if (!res) return { kind: 'checking' }
    if (!res.ok) return { kind: 'unknown', why: `Não foi possível ler as conexões dentro do pod: ${res.error}` }
    const port = Number(c.port) || DEFAULT_PORT[c.kind]
    if (!port) return { kind: 'unknown', why: 'Porta não informada.' }
    const h = c.host?.toLowerCase()
    const target = h && IPV4.test(h) ? h : h ? svcIps[h] : undefined
    const byPort = !target
    const match = res.conns.filter((t) => t.remotePort === port && (byPort || t.remoteIp === target))
    const ips = [...new Set(match.map((t) => t.remoteIp))]
    const up = match.filter((t) => t.state === 'established')
    if (up.length) return { kind: 'up', n: up.length, ips: [...new Set(up.map((t) => t.remoteIp))], byPort }
    if (match.some((t) => t.state === 'syn-sent')) return { kind: 'trying', ips }
    return {
      kind: 'none',
      why: `Nenhuma conexão aberta agora com ${target ?? (h ? `a porta ${port} (${h} não é um Service do cluster, então a comparação é só pela porta)` : `a porta ${port}`)}${target ? `:${port}` : ''}. Pode ser um pool ocioso ou o banco inacessível.`
    }
  }
  return { status, refresh: () => void read(), busy }
}

function DbStatusCell({ st }: { st: DbStatus }) {
  switch (st.kind) {
    case 'checking':
      return <span className="db-st muted">verificando…</span>
    case 'up':
      return (
        <span
          className="db-st up"
          title={`${st.n} ${st.n === 1 ? 'conexão estabelecida' : 'conexões estabelecidas'} com ${st.ips.join(', ')}${st.byPort ? ' (identificada pela porta)' : ''}`}
        >
          <i /> conectado{st.n > 1 ? ` · ${st.n}` : ''}
        </span>
      )
    case 'trying':
      return (
        <span className="db-st trying" title={`O pod está tentando conectar em ${st.ips.join(', ')} e ainda não teve resposta.`}>
          <i /> tentando
        </span>
      )
    case 'none':
      return (
        <span className="db-st none" title={st.why}>
          <i /> sem conexão
        </span>
      )
    case 'unknown':
      return (
        <span className="db-st unknown" title={st.why}>
          <i /> n/d
        </span>
      )
  }
}

/** Junta as variáveis de todos os contêineres (inclusive de ConfigMaps) e extrai as conexões. */
async function collectDb(pod: KubeObject): Promise<DbConn[]> {
  const ns = pod.metadata.namespace!
  const cms = new Map<string, Record<string, string> | null>()
  const cm = async (name: string) => {
    if (!cms.has(name)) cms.set(name, await kube().get({ apiVersion: 'v1', kind: 'ConfigMap', name, namespace: ns }).then((o) => o.data ?? {}, () => null))
    return cms.get(name)
  }
  const vars: { name: string; value?: string; secret?: string; source: string }[] = []
  for (const c of pod.spec?.containers ?? []) {
    for (const ef of c.envFrom ?? []) {
      if (ef.configMapRef?.name) {
        const d = await cm(ef.configMapRef.name)
        for (const [k, v] of Object.entries(d ?? {})) vars.push({ name: (ef.prefix ?? '') + k, value: v, source: `${c.name} · ConfigMap ${ef.configMapRef.name}` })
      }
    }
    for (const e of c.env ?? []) {
      if (e.value !== undefined) vars.push({ name: e.name, value: e.value, source: `${c.name} · env ${e.name}` })
      else if (e.valueFrom?.configMapKeyRef) {
        const r = e.valueFrom.configMapKeyRef
        const d = await cm(r.name)
        vars.push({ name: e.name, value: d?.[r.key], source: `${c.name} · ConfigMap ${r.name}/${r.key}` })
      } else if (e.valueFrom?.secretKeyRef) {
        const r = e.valueFrom.secretKeyRef
        vars.push({ name: e.name, secret: `Secret ${r.name}/${r.key}`, source: `${c.name} · env ${e.name}` })
      }
    }
  }
  const out: DbConn[] = []
  const seen = new Set<string>()
  const add = (c: DbConn) => {
    const k = `${c.kind}|${c.host}|${c.port}|${c.database}|${c.secretRef}`
    if (!seen.has(k)) (seen.add(k), out.push(c))
  }
  // 1) URLs de conexão completas, em qualquer variável que não seja de credencial.
  for (const v of vars) {
    if (SKIP.test(v.name) || !v.value) continue
    if (/^(jdbc:|postgres(ql)?:|mysql:|mariadb:|mongodb(\+srv)?:|rediss?:|sqlserver:|oracle:)/i.test(v.value.trim()) || /\(DESCRIPTION=/i.test(v.value)) {
      const p = parseConn(v.value)
      if (p) add({ source: v.source, kind: kindOf(v.value + ' ' + v.name), ...p })
    }
  }
  // 2) Host/porta/nome separados, agrupados pelo prefixo (DB_HOST + DB_PORT + DB_NAME).
  const groups = new Map<string, DbConn>()
  for (const v of vars) {
    if (SKIP.test(v.name) || !DB_NAME.test(v.name) || !DB_FIELD.test(v.name)) continue
    if (v.value && parseConn(v.value) && /:\/\//.test(v.value)) continue
    const prefix = v.name.replace(/_?(URL|URI|HOST(NAME)?|SERVER|ADDR(ESS)?|ENDPOINT|NAME|PORT|DSN|CONNECTION(_STRING)?)$/i, '') || v.name
    const g = groups.get(prefix) ?? { source: v.source, kind: kindOf(v.name + ' ' + (v.value ?? '')) }
    if (v.secret) {
      if (/HOST|URL|URI|SERVER|ADDR|ENDPOINT|DSN|CONNECTION/i.test(v.name)) g.secretRef = v.secret
    } else if (/PORT/i.test(v.name)) g.port = v.value
    else if (/NAME$/i.test(v.name) && !/HOST/i.test(v.name)) g.database = v.value
    else if (v.value) g.host = v.value
    groups.set(prefix, g)
  }
  for (const g of groups.values()) if (g.host || g.secretRef) add(g)
  return out
}
