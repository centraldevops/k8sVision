import { useEffect, useState } from 'react'
import type { PodHistory, ResourceRef } from '@shared/api'
import { age, type KubeObject } from '@shared/resources'
import { detect } from '@shared/tech'
import { errorText, formatBytes, formatCores, kube, parseCpu, parseMemory } from '../util'
import { Chart } from './Applications'
import { TechLogo } from './TechLogo'
import { useDialog } from './Dialog'
import { Icon, type IconName } from './icons'

export type PodAction = 'resumo' | 'yaml' | 'shell' | 'logs' | 'metricas' | 'eventos' | 'jvm'

type Usage = Map<string, { cpu: number; memory: number }>

/** Uso atual de cada contêiner do pod (metrics-server), lido a cada 10 s. */
function usePodUsage(pod: KubeObject): Usage | undefined {
  const [usage, setUsage] = useState<Usage>()
  useEffect(() => {
    let alive = true
    const load = () =>
      kube()
        .podMetrics(pod.metadata.namespace)
        .then((list) => {
          const m = list.find((x) => x.name === pod.metadata.name)
          if (alive) setUsage(new Map((m?.containers ?? []).map((c) => [c.name, c])))
        })
        .catch(() => alive && setUsage(new Map()))
    void load()
    const t = setInterval(load, 10_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [pod.metadata.namespace, pod.metadata.name])
  return usage
}

const restartsOf = (pod: KubeObject) => (pod.status?.containerStatuses ?? []).reduce((n: number, s: any) => n + (s.restartCount ?? 0), 0)
const phaseTone = (p?: string) => (p === 'Running' || p === 'Succeeded' ? 'ok' : p === 'Pending' ? 'warn' : p ? 'error' : '')

/** Motivo mais útil quando o pod está com problema (CrashLoopBackOff, ImagePullBackOff…). */
function podReason(pod: KubeObject): string | undefined {
  if (pod.metadata.deletionTimestamp) return 'Terminating'
  for (const s of [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])]) {
    const w = s.state?.waiting?.reason
    if (w && w !== 'PodInitializing' && w !== 'ContainerCreating') return w
    const t = s.state?.terminated
    if (t && t.exitCode !== 0 && !s.ready) return t.reason ?? `Erro ${t.exitCode}`
  }
  return undefined
}

function uptime(from?: string): string {
  if (!from) return '—'
  const s = Math.max(0, (Date.now() - new Date(from).getTime()) / 1000)
  if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}min`
  return `${Math.floor(s / 60)}min`
}

const when = (ts?: string) => (ts ? new Date(ts).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—')

/** Cabeçalho do pod: caminho, nome, situação e as ações. */
export function PodHeader({
  pod,
  action,
  multi,
  onAction,
  onClose,
  onDeleted,
  onChanged
}: {
  pod: KubeObject
  action: PodAction
  multi: { shell: boolean; logs: boolean }
  onAction(a: PodAction, anchor?: HTMLElement): void
  onClose(): void
  onDeleted(): void
  onChanged(): void
}) {
  const dialog = useDialog()
  const ref: ResourceRef = { apiVersion: 'v1', kind: 'Pod', name: pod.metadata.name, namespace: pod.metadata.namespace }
  const total = pod.spec?.containers?.length ?? 0
  const ready = (pod.status?.containerStatuses ?? []).filter((s: any) => s.ready).length
  const restarts = restartsOf(pod)
  const isJava = (pod.spec?.containers ?? []).some((c: any) => detect(c, pod.metadata.name).tech === 'java')
  const phase = podReason(pod) ?? pod.status?.phase ?? 'Desconhecido'
  const owner =
    (pod.metadata.ownerReferences as { kind: string; name: string; controller?: boolean }[] | undefined)?.find((o) => o.controller) ??
    pod.metadata.ownerReferences?.[0]

  const remove = async (restart: boolean) => {
    const ok = await dialog.confirm(
      restart
        ? {
            title: 'Reiniciar o pod?',
            message: owner
              ? `O pod ${ref.name} será excluído e o ${owner.kind} ${owner.name} cria outro no lugar. Os contêineres param durante a troca.`
              : `Este pod não tem controlador (Deployment, StatefulSet…). Se for excluído, ninguém cria outro no lugar.`,
            confirmLabel: owner ? 'Reiniciar' : 'Excluir mesmo assim',
            danger: !owner
          }
        : {
            title: 'Remover o pod?',
            message: `${ref.namespace}/${ref.name} será excluído do cluster.${owner ? ` O ${owner.kind} ${owner.name} pode criar outro no lugar.` : ''}`,
            confirmLabel: 'Remover',
            danger: true
          }
    )
    if (!ok) return
    try {
      await kube().remove(ref)
      dialog.notify(restart ? `${ref.name} reiniciando` : `${ref.name} removido`)
      onChanged()
      onDeleted()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  const btn = (a: PodAction, icon: IconName, label: string, hasMenu = false) => (
    <button
      className={`pod-act ${action === a ? 'on' : ''}`}
      aria-haspopup={hasMenu ? 'menu' : undefined}
      title={hasMenu ? `${label}: escolher o contêiner` : label}
      onClick={(e) => onAction(a, hasMenu ? e.currentTarget : undefined)}
    >
      <Icon name={icon} size={15} /> {label}
      {hasMenu && <span className="tab-caret">▾</span>}
    </button>
  )

  return (
    <header className="pod-head">
      <div className="pod-crumbs">
        <button className="linkish" onClick={() => onAction('resumo')}>
          Pods
        </button>
        <span>/</span>
        <span>{ref.namespace}</span>
        <span>/</span>
        <span className="ellipsis">{ref.name}</span>
        <button className="icon pod-close" title="Fechar" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="pod-title">
        <h2 className="ellipsis" title={ref.name}>
          {ref.name}
        </h2>
        <button
          className="icon-btn"
          title="Copiar o nome"
          aria-label="Copiar o nome"
          onClick={() =>
            navigator.clipboard.writeText(ref.name).then(
              () => dialog.notify('Nome copiado'),
              () => dialog.notify('Não foi possível copiar', 'error')
            )
          }
        >
          <Icon name="copy" size={15} />
        </button>
      </div>
      <div className="pod-chips">
        <span className={`pod-chip ${phaseTone(pod.status?.phase)} ${podReason(pod) ? 'error' : ''}`}>
          <i /> {phase}
        </span>
        <span className={`pod-chip plain ${ready === total ? 'ok' : 'warn'}`}>
          ✓ {ready} / {total} contêineres prontos
        </span>
        <span className={`pod-chip plain ${restarts ? 'warn' : ''}`}>
          ↻ {restarts} {restarts === 1 ? 'reinício' : 'reinícios'}
        </span>
        <span className="pod-chip plain">
          ◷ Criado há {age(pod.metadata.creationTimestamp)} ({when(pod.metadata.creationTimestamp)})
        </span>
      </div>
      <div className="pod-actions">
        {btn('yaml', 'pencil', 'Editar')}
        {btn('shell', 'terminal', 'Terminal do pod', multi.shell)}
        {btn('logs', 'logs', 'Ver logs', multi.logs)}
        {btn('metricas', 'chart', 'Métricas')}
        {isJava && btn('jvm', 'java', 'JVM')}
        <button className="pod-act" onClick={() => remove(true)} title="Excluir o pod para o controlador criar outro">
          <Icon name="restart" size={15} /> Reiniciar pod
        </button>
        <button className="pod-act danger" onClick={() => remove(false)}>
          <Icon name="trash" size={15} /> Remover
        </button>
      </div>
    </header>
  )
}

/** Percentual e cor de uma barra de uso em relação ao limit (ou ao request, quando não há limit). */
function share(used?: number, request?: number, limit?: number) {
  const base = limit || request
  if (used == null || !base) return { pct: undefined, tone: '', of: '' }
  const pct = (used / base) * 100
  const tone = limit ? (pct >= 90 ? 'error' : pct >= 70 ? 'warn' : 'ok') : pct > 100 ? 'warn' : 'ok'
  return { pct, tone, of: limit ? 'do limite' : 'do request' }
}

function UseBar({ pct, tone }: { pct?: number; tone: string }) {
  return (
    <div className="pod-bar">
      <div className={`pod-bar-fill ${tone}`} style={{ width: `${Math.min(100, pct ?? 0)}%` }} />
    </div>
  )
}

const sum = (xs: (number | undefined)[]) => (xs.some((x) => x == null) ? undefined : xs.reduce<number>((a, b) => a + (b ?? 0), 0))

/** Resumo do pod no modelo de painel: cartões, contêineres, metadados, condições e eventos. */
export function PodOverview({
  pod,
  onShell,
  onLogs,
  onEvents,
  onOpenNode
}: {
  pod: KubeObject
  onShell(container: string): void
  onLogs(container: string): void
  onEvents(): void
  onOpenNode?(name: string): void
}) {
  const dialog = useDialog()
  const usage = usePodUsage(pod)
  const [events, setEvents] = useState<KubeObject[]>()
  const [showAnn, setShowAnn] = useState(false)
  const ref: ResourceRef = { apiVersion: 'v1', kind: 'Pod', name: pod.metadata.name, namespace: pod.metadata.namespace }

  useEffect(() => {
    let alive = true
    kube()
      .eventsFor(ref)
      .then((e) => alive && setEvents(e))
      .catch(() => alive && setEvents([]))
    return () => {
      alive = false
    }
  }, [pod.metadata.uid, pod.metadata.resourceVersion])

  const containers: any[] = pod.spec?.containers ?? []
  const statuses = new Map<string, any>((pod.status?.containerStatuses ?? []).map((s: any) => [s.name, s]))
  const metrics = usage && usage.size > 0
  const cpuUsed = metrics ? containers.reduce((n, c) => n + (usage!.get(c.name)?.cpu ?? 0), 0) : undefined
  const memUsed = metrics ? containers.reduce((n, c) => n + (usage!.get(c.name)?.memory ?? 0), 0) : undefined
  const cpuReq = sum(containers.map((c) => parseCpu(c.resources?.requests?.cpu) ?? 0))
  const memReq = sum(containers.map((c) => parseMemory(c.resources?.requests?.memory) ?? 0))
  // O limite total só existe quando todos os contêineres têm limit.
  const cpuLim = sum(containers.map((c) => parseCpu(c.resources?.limits?.cpu)))
  const memLim = sum(containers.map((c) => parseMemory(c.resources?.limits?.memory)))
  const cpuShare = share(cpuUsed, cpuReq, cpuLim)
  const memShare = share(memUsed, memReq, memLim)
  const owner =
    (pod.metadata.ownerReferences as { kind: string; name: string; controller?: boolean }[] | undefined)?.find((o) => o.controller) ??
    pod.metadata.ownerReferences?.[0]
  const running = containers.filter((c) => statuses.get(c.name)?.state?.running).length
  const reason = podReason(pod)
  const ann = Object.entries(pod.metadata.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration')
  const reqLim = (req?: number, lim?: number, fmt = formatBytes) => `Request: ${req ? fmt(req) : '—'} | Limite: ${lim ? fmt(lim) : 'sem limite'}`

  const forward = async (port: number) => {
    const local = await dialog.prompt({
      title: `Port-forward da porta ${port}`,
      message: 'Porta local (deixe vazio para escolher automaticamente)',
      value: String(port),
      type: 'number',
      confirmLabel: 'Iniciar'
    })
    if (local == null) return
    try {
      const pf = await kube().startPortForward({
        namespace: pod.metadata.namespace!,
        pod: pod.metadata.name,
        remotePort: port,
        localPort: local ? Number(local) : undefined
      })
      dialog.notify(`Encaminhando localhost:${pf.localPort} → ${pod.metadata.name}:${port}`)
      void kube().openExternal(`http://localhost:${pf.localPort}`)
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  return (
    <div className="pod-view">
      <div className="pod-cards">
        <div className="pod-card">
          <div className="pod-card-title">
            <span className={`dot-i ${phaseTone(pod.status?.phase)} ${reason ? 'error' : ''}`} /> Status do pod
          </div>
          <div className={`pod-big ${reason ? 'error' : phaseTone(pod.status?.phase)}`}>{reason ?? pod.status?.phase ?? '—'}</div>
          <dl className="pod-kv">
            <dt>Uptime</dt>
            <dd>{uptime(pod.status?.startTime)}</dd>
            <dt>Reinícios</dt>
            <dd className={restartsOf(pod) ? 'warn-text' : ''}>{restartsOf(pod)}</dd>
            <dt>Criado</dt>
            <dd>{when(pod.metadata.creationTimestamp)}</dd>
          </dl>
        </div>
        <div className="pod-card">
          <div className="pod-card-title">
            <Icon name="cpu" size={15} /> Uso de CPU
          </div>
          <div className="pod-big">{cpuUsed != null ? formatCores(cpuUsed) : '—'}</div>
          <div className="pod-sub">{usage ? (metrics ? 'Total dos contêineres' : 'Sem métricas (metrics-server)') : 'Carregando…'}</div>
          <div className="pod-meter-head">
            <span>Uso</span>
            <span className={cpuShare.tone}>{cpuShare.pct != null ? `${Math.round(cpuShare.pct)}% ${cpuShare.of}` : ''}</span>
          </div>
          <UseBar pct={cpuShare.pct} tone={cpuShare.tone} />
          <div className="pod-foot">{reqLim(cpuReq, cpuLim, formatCores)}</div>
        </div>
        <div className="pod-card">
          <div className="pod-card-title">
            <Icon name="memory" size={15} /> Uso de memória
          </div>
          <div className={`pod-big ${memShare.tone === 'ok' ? '' : memShare.tone}`}>{memUsed != null ? formatBytes(memUsed) : '—'}</div>
          <div className="pod-sub">
            {memShare.pct != null
              ? `${Math.round(memShare.pct)}% ${memLim ? 'do limite total' : 'do request total'}`
              : metrics
                ? 'Total dos contêineres'
                : usage
                  ? 'Sem métricas (metrics-server)'
                  : 'Carregando…'}
          </div>
          <div className="pod-meter-head">
            <span>Memória</span>
            <span className={memShare.tone}>{memShare.pct != null ? `${Math.round(memShare.pct)}%` : ''}</span>
          </div>
          <UseBar pct={memShare.pct} tone={memShare.tone} />
          <div className="pod-foot">{reqLim(memReq, memLim)}</div>
        </div>
        <div className="pod-card">
          <div className="pod-card-title">
            <Icon name="nodes" size={15} /> Infraestrutura
          </div>
          <dl className="pod-kv">
            <dt>Nó</dt>
            <dd>
              {pod.spec?.nodeName && onOpenNode ? (
                <button className="linkish" onClick={() => onOpenNode(pod.spec.nodeName)}>
                  {pod.spec.nodeName}
                </button>
              ) : (
                (pod.spec?.nodeName ?? '—')
              )}
            </dd>
            <dt>IP</dt>
            <dd className="mono">{pod.status?.podIP ?? '—'}</dd>
            <dt>QoS</dt>
            <dd>{pod.status?.qosClass ?? '—'}</dd>
          </dl>
          <div className="pod-sub top-gap">Controlado por</div>
          <div className="pod-owner">{owner ? `${owner.kind}/${owner.name}` : 'Nenhum (pod avulso)'}</div>
        </div>
      </div>

      <h3 className="pod-section">
        Contêineres ({running} {running === 1 ? 'ativo' : 'ativos'}
        {running !== containers.length ? ` de ${containers.length}` : ''})
        {(pod.spec?.initContainers?.length ?? 0) > 0 && <span className="muted"> · {pod.spec.initContainers.length} de init</span>}
      </h3>
      <div className="pod-ctrs">
        {containers.map((c) => {
          const s = statuses.get(c.name)
          const u = usage?.get(c.name)
          const cReq = parseCpu(c.resources?.requests?.cpu)
          const cLim = parseCpu(c.resources?.limits?.cpu)
          const mReq = parseMemory(c.resources?.requests?.memory)
          const mLim = parseMemory(c.resources?.limits?.memory)
          const cs = share(u?.cpu, cReq, cLim)
          const ms = share(u?.memory, mReq, mLim)
          const waiting = s?.state?.waiting?.reason
          const term = s?.state?.terminated
          const label = s?.ready ? 'Pronto' : (waiting ?? (term ? (term.reason ?? 'Encerrado') : s?.state?.running ? 'Não pronto' : 'Aguardando'))
          const tone = s?.ready
            ? 'ok'
            : waiting && /CrashLoop|Err|BackOff|Invalid/i.test(waiting)
              ? 'error'
              : term && term.exitCode !== 0
                ? 'error'
                : 'warn'
          const tech = detect(c, owner?.name ?? pod.metadata.name).tech
          return (
            <div key={c.name} className="pod-ctr">
              <TechLogo container={c} tech={tech} size={36} />
              <div className="pod-ctr-id">
                <div className="pod-ctr-name">
                  <strong>{c.name}</strong>
                  <span className={`pod-badge ${tone}`}>
                    {label} · {s?.restartCount ?? 0} {s?.restartCount === 1 ? 'reinício' : 'reinícios'}
                  </span>
                </div>
                <div className="mono small muted ellipsis" title={c.image}>
                  {c.image}
                </div>
                {c.ports?.length > 0 && (
                  <div className="ports">
                    {c.ports.map((p: any) => (
                      <button
                        key={`${p.containerPort}/${p.protocol}`}
                        className="chip button"
                        onClick={() => forward(p.containerPort)}
                        title="Abrir port-forward"
                      >
                        ⊕ {p.containerPort}/{p.protocol ?? 'TCP'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="pod-ctr-meter">
                <div className="pod-meter-head">
                  <span>CPU</span>
                  <span className={cs.tone}>{cs.pct != null ? `${Math.round(cs.pct)}%` : ''}</span>
                </div>
                <div className="pod-ctr-val">{u ? formatCores(u.cpu) : '—'}</div>
                <UseBar pct={cs.pct} tone={cs.tone} />
                <div className="pod-foot">
                  Request {cReq ? formatCores(cReq) : '—'} | Limite {cLim ? formatCores(cLim) : 'sem limite'}
                </div>
              </div>
              <div className="pod-ctr-meter">
                <div className="pod-meter-head">
                  <span>Memória</span>
                  <span className={ms.tone}>{ms.pct != null ? `${Math.round(ms.pct)}%` : ''}</span>
                </div>
                <div className="pod-ctr-val">{u ? formatBytes(u.memory) : '—'}</div>
                <UseBar pct={ms.pct} tone={ms.tone} />
                <div className="pod-foot">
                  Request {mReq ? formatBytes(mReq) : '—'} | Limite {mLim ? formatBytes(mLim) : 'sem limite'}
                </div>
              </div>
              <div className="pod-ctr-btns">
                <button
                  className="icon-btn boxed"
                  title={`Terminal em ${c.name}`}
                  aria-label={`Terminal em ${c.name}`}
                  onClick={() => onShell(c.name)}
                >
                  <Icon name="terminal" size={16} />
                </button>
                <button className="icon-btn boxed" title={`Logs de ${c.name}`} aria-label={`Logs de ${c.name}`} onClick={() => onLogs(c.name)}>
                  <Icon name="logs" size={16} />
                </button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="pod-bottom">
        <div className="pod-card">
          <div className="pod-card-title caps">Metadados</div>
          <dl className="pod-kv">
            <dt>UID</dt>
            <dd className="mono small">{pod.metadata.uid}</dd>
            <dt>Controlado por</dt>
            <dd>{owner ? `${owner.kind}/${owner.name}` : '—'}</dd>
            <dt>Service account</dt>
            <dd>{pod.spec?.serviceAccountName ?? 'default'}</dd>
          </dl>
          <div className="pod-sub top-gap">Labels</div>
          <div className="pod-labels">
            {Object.entries(pod.metadata.labels ?? {}).map(([k, v]) => (
              <span key={k} className="chip" title={`${k}=${v}`}>
                {k}={v}
              </span>
            ))}
            {!pod.metadata.labels && <span className="muted small">Nenhum</span>}
          </div>
          <div className="pod-sub top-gap">
            Annotations{' '}
            {ann.length > 0 && (
              <button className="linkish small" onClick={() => setShowAnn(!showAnn)}>
                {showAnn ? 'ocultar' : `mostrar ${ann.length}`}
              </button>
            )}
            {ann.length === 0 && <span className="muted">—</span>}
          </div>
          {showAnn && (
            <div className="pod-labels">
              {ann.map(([k, v]) => (
                <span key={k} className="chip" title={`${k}=${v}`}>
                  {k}={v}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="pod-card">
          <div className="pod-card-title caps">Condições do pod</div>
          <ul className="pod-conds">
            {(pod.status?.conditions ?? []).map((c: any) => (
              <li key={c.type} title={c.message ?? c.reason ?? ''}>
                <span className={`cond-i ${c.status === 'True' ? 'ok' : 'warn'}`}>{c.status === 'True' ? '✓' : '!'}</span>
                <span className="ellipsis">{c.type}</span>
                <span className={c.status === 'True' ? 'muted' : 'warn-text'}>{c.status}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="pod-card">
          <div className="pod-card-title caps">
            Últimos eventos {events ? `(${events.length})` : ''}
            {events && events.length > 4 && (
              <button className="linkish small push" onClick={onEvents}>
                ver todos
              </button>
            )}
          </div>
          {!events && <div className="muted small">Carregando…</div>}
          {events?.length === 0 && <div className="muted small">Nenhum evento recente</div>}
          <ul className="pod-events">
            {(events ?? []).slice(0, 4).map((e) => (
              <li key={e.metadata.uid}>
                <span className={`ev-dot ${e.type === 'Warning' ? 'warn' : 'ok'}`} />
                <div>
                  <div>
                    <b className={e.type === 'Warning' ? 'warn-text' : ''}>{e.type}</b> · {e.reason}
                    <span className="muted push small">{age(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp)} atrás</span>
                  </div>
                  <div className="muted small ev-msg" title={e.message}>
                    {e.message}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}

const RANGES: [number, string][] = [
  [1, '1 hora'],
  [6, '6 horas'],
  [24, '24 horas']
]
const rate = (n?: number) => (n == null ? '—' : `${formatBytes(n)}/s`)

/** Gráficos do pod pelo Prometheus do cluster: CPU, memória, rede e disco. */
export function PodMetrics({ pod }: { pod: KubeObject }) {
  const [hours, setHours] = useState(1)
  const [data, setData] = useState<PodHistory>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const containers: any[] = pod.spec?.containers ?? []
  const cpuLim = sum(containers.map((c) => parseCpu(c.resources?.limits?.cpu)))
  const memLim = sum(containers.map((c) => parseMemory(c.resources?.limits?.memory)))
  const cpuReq = sum(containers.map((c) => parseCpu(c.resources?.requests?.cpu) ?? 0)) || undefined
  const memReq = sum(containers.map((c) => parseMemory(c.resources?.requests?.memory) ?? 0)) || undefined

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(undefined)
    kube()
      .podHistory(pod.metadata.namespace!, pod.metadata.name, hours)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(errorText(e)))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [pod.metadata.namespace, pod.metadata.name, hours])

  const none = data && data.source === 'prometheus' && !data.cpu && !data.memory && !data.netRx && !data.fsRead
  return (
    <div className="pod-metrics">
      <div className="toolbar small">
        <span className="seg">
          {RANGES.map(([h, label]) => (
            <button key={h} className={hours === h ? 'on' : ''} onClick={() => setHours(h)}>
              {label}
            </button>
          ))}
        </span>
        {loading && <span className="muted">Carregando…</span>}
        {data && <span className="muted">Fonte: {data.detail}</span>}
      </div>
      {error && <div className="error-box">{error}</div>}
      {data?.source === 'none' && (
        <div className="muted pad">
          Nenhum Prometheus foi encontrado no cluster, então não há histórico. O uso atual de CPU e memória continua no resumo do pod
          (metrics-server).
        </div>
      )}
      {none && (
        <div className="muted pad">O Prometheus não tem dados deste pod no período (as métricas do cAdvisor podem não estar sendo coletadas).</div>
      )}
      {data?.source === 'prometheus' && (
        <div className="pod-charts">
          <Chart title="CPU" series={[{ name: 'uso', data: data.cpu, color: '#2bb3a3' }]} fmt={formatCores} limit={cpuLim} request={cpuReq} />
          <Chart
            title="Memória"
            series={[{ name: 'working set', data: data.memory, color: '#e5a83b' }]}
            fmt={formatBytes}
            limit={memLim}
            request={memReq}
          />
          <Chart
            title="Rede"
            series={[
              { name: 'recebido', data: data.netRx, color: '#5b9cf0' },
              { name: 'enviado', data: data.netTx, color: '#c084fc' }
            ]}
            fmt={rate}
          />
          <Chart
            title="Disco"
            series={[
              { name: 'leitura', data: data.fsRead, color: '#4cc38a' },
              { name: 'escrita', data: data.fsWrite, color: '#ef6461' }
            ]}
            fmt={rate}
          />
        </div>
      )}
    </div>
  )
}
