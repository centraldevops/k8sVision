/**
 * Topologia dinâmica de uma rota da Gateway API: clientes → gateways → rota → services → pods,
 * com fluxo animado, estado ao vivo (atualização automática) e métricas reais quando o cluster tem
 * fonte para elas: CPU dos pods pelo metrics-server; req/s, erros e latência pelo Istio no Prometheus.
 * Sem fonte, o dado aparece como indisponível (n/d), com o motivo.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PodMetric, ServiceTraffic } from '@shared/api'
import { age, type KubeObject } from '@shared/resources'
import { errorText, kube } from '../util'
import { Icon } from './icons'
import { useDialog } from './Dialog'
import { FlowCanvas, Toggle, type FlowEdge, type FlowNode } from './flow/FlowCanvas'

export interface DiagramLink {
  kind: string
  apiVersion?: string
  name: string
  namespace?: string
}

interface Props {
  route: KubeObject
  kind: string
  apiVersion: string
  onOpen?(ref: DiagramLink): void
}

interface Live {
  route: KubeObject
  gateways: Map<string, KubeObject | Error>
  services: Map<string, KubeObject | Error>
  pods: Map<string, KubeObject[]>
  usage: Map<string, PodMetric>
  usageError?: string
  traffic?: ServiceTraffic
  at: number
}

export const key = (ns: string | undefined, name: string) => `${ns ?? ''}/${name}`
const tone = (s?: string) => (s === 'True' ? 'ok' : s === 'False' ? 'error' : 'warn')
const ORDER = ['Accepted', 'ResolvedRefs', 'Programmed']
const byOrder = (a: any, b: any) => (ORDER.indexOf(a.type) + 1 || 99) - (ORDER.indexOf(b.type) + 1 || 99)
export const REFRESH_OPTIONS = [0, 5, 10, 30]

export function Conds({ list }: { list: any[] }) {
  if (!list.length) return null
  return (
    <div className="rd-conds">
      {[...list].sort(byOrder).map((c) => (
        <span key={c.type} className={`pod-chip ${tone(c.status)}`} title={[c.status, c.reason, c.message].filter(Boolean).join(' · ')}>
          {c.status === 'True' ? '✓' : c.status === 'False' ? '✕' : '?'} {c.type}
        </span>
      ))}
    </div>
  )
}

export function selects(labels: Record<string, string> | undefined, selector: Record<string, string> | undefined) {
  if (!selector || Object.keys(selector).length === 0) return false
  return Object.entries(selector).every(([k, v]) => labels?.[k] === v)
}

export function podHealth(p: KubeObject): 'ok' | 'warn' | 'error' {
  if ((p.status?.conditions ?? []).some((c: any) => c.type === 'Ready' && c.status === 'True')) return 'ok'
  if (p.status?.phase === 'Running' || p.status?.phase === 'Pending') return 'warn'
  return 'error'
}

export function matchText(m: any): string {
  const parts: string[] = []
  if (m.path) parts.push(`${m.path.type ?? 'PathPrefix'} ${m.path.value ?? '/'}`)
  if (typeof m.method === 'string') parts.push(m.method)
  if (m.method && typeof m.method === 'object') parts.push(`${m.method.service ?? '*'}/${m.method.method ?? '*'}`)
  for (const h of m.headers ?? []) parts.push(`header ${h.name}=${h.value}`)
  for (const q of m.queryParams ?? []) parts.push(`query ${q.name}=${q.value}`)
  return parts.join(' · ')
}

export const fmtRps = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)).replace('.', ',')
export const fmtMs = (v: number) => (v >= 100 ? v.toFixed(0) : v.toFixed(1)).replace('.', ',') + ' ms'
export const flowSpeed = (rps?: number) => (rps === undefined ? 0.5 : rps <= 0 ? 0 : Math.min(1, 0.25 + Math.log10(1 + rps) / 3))

/** CPU do pod: % do limite quando todos os contêineres têm limite; senão, em millicores. */
export function cpuText(p: KubeObject, m?: PodMetric): string | undefined {
  if (!m) return undefined
  const limits = (p.spec?.containers ?? []).map((c: any) => c.resources?.limits?.cpu)
  if (limits.length && limits.every(Boolean)) {
    const total = limits.reduce((s: number, l: string) => s + (String(l).endsWith('m') ? Number(String(l).slice(0, -1)) / 1000 : Number(l)), 0)
    if (total > 0) return `${Math.round((m.cpu / total) * 100)}%`
  }
  return `${Math.round(m.cpu * 1000)}m`
}

/** Métrica indisponível, com o motivo no título. */
export function NA({ why }: { why?: string }) {
  return (
    <span className="muted" title={why ?? 'Sem fonte de métricas no cluster'}>
      n/d
    </span>
  )
}

/** Lê pods e uso de CPU dos namespaces indicados. */
export async function loadPods(namespaces: string[]) {
  const pods = new Map<string, KubeObject[]>()
  const usage = new Map<string, PodMetric>()
  let usageError: string | undefined
  await Promise.all(
    namespaces.map(async (n) => {
      pods.set(n, await kube().list('v1', 'Pod', n).catch(() => []))
      try {
        for (const m of await kube().podMetrics(n)) usage.set(key(m.namespace, m.name), m)
      } catch (err) {
        usageError = `metrics-server indisponível: ${errorText(err)}`
      }
    })
  )
  return { pods, usage, usageError }
}

export async function loadTraffic(services: { namespace: string; name: string }[]): Promise<ServiceTraffic> {
  return kube()
    .serviceTraffic(services)
    .catch((err): ServiceTraffic => ({ source: 'none', detail: errorText(err), services: {}, pods: {} }))
}

async function loadLive(route: KubeObject, apiVersion: string, kind: string): Promise<Live> {
  const ns = route.metadata.namespace
  const fresh = await kube().get({ apiVersion, kind, name: route.metadata.name, namespace: ns })
  const gateways = new Map<string, KubeObject | Error>()
  const services = new Map<string, KubeObject | Error>()
  const parentRefs: any[] = fresh.spec?.parentRefs ?? []
  const rules: any[] = fresh.spec?.rules ?? []
  await Promise.all(
    parentRefs
      .filter((r) => (r.kind ?? 'Gateway') === 'Gateway')
      .map(async (r) => {
        const gns = r.namespace ?? ns
        try {
          gateways.set(key(gns, r.name), await kube().get({ apiVersion: `${r.group ?? 'gateway.networking.k8s.io'}/v1`, kind: 'Gateway', name: r.name, namespace: gns }))
        } catch (err) {
          gateways.set(key(gns, r.name), new Error(errorText(err)))
        }
      })
  )
  const svcRefs = rules.flatMap((r) => r.backendRefs ?? []).filter((b: any) => (b.kind ?? 'Service') === 'Service' && !b.group)
  const wanted = [...new Map(svcRefs.map((b: any) => [key(b.namespace ?? ns, b.name), { namespace: b.namespace ?? ns, name: b.name as string }])).values()]
  await Promise.all(
    wanted.map(async (s) => {
      try {
        services.set(key(s.namespace, s.name), await kube().get({ apiVersion: 'v1', kind: 'Service', name: s.name, namespace: s.namespace }))
      } catch (err) {
        services.set(key(s.namespace, s.name), new Error(errorText(err)))
      }
    })
  )
  const [traffic, podData] = await Promise.all([loadTraffic(wanted), loadPods([...new Set(wanted.map((s) => s.namespace))])])
  return { route: fresh, gateways, services, ...podData, traffic, at: Date.now() }
}

/** Atualização ao vivo: carrega já e repete no intervalo escolhido, sem sobrepor cargas. */
export function useLive<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [every, setEvery] = useState(5)
  const busy = useRef(false)
  const refresh = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setLoading(true)
    try {
      setData(await load())
      setError(undefined)
    } catch (err) {
      setError(errorText(err))
    } finally {
      busy.current = false
      setLoading(false)
    }
  }, deps)
  useEffect(() => {
    void refresh()
  }, [refresh])
  useEffect(() => {
    if (!every) return
    const t = setInterval(() => void refresh(), every * 1000)
    return () => clearInterval(t)
  }, [every, refresh])
  return { data, error, loading, every, setEvery, refresh }
}

/** Barra superior comum aos diagramas dinâmicos. */
export function LiveBar({
  title,
  every,
  at,
  loading,
  error,
  filter,
  onFilter,
  onRefresh
}: {
  title: string
  every: number
  at?: number
  loading: boolean
  error?: string
  filter: string
  onFilter(v: string): void
  onRefresh(): void
}) {
  return (
    <>
      <b className="topo-h">{title}</b>
      <span className={`live-pill ${every ? 'on' : ''}`} title={at ? `Atualizado às ${new Date(at).toLocaleTimeString('pt-BR')}` : ''}>
        {every ? 'Ao vivo' : 'Pausado'} <i />
      </span>
      <input className="search" placeholder="Filtrar cartões" value={filter} onChange={(e) => onFilter(e.target.value)} />
      <button onClick={onRefresh} disabled={loading} title="Atualizar agora">
        {loading ? '…' : '⟳'} Atualizar
      </button>
      {error && (
        <span className="error small ellipsis" title={error}>
          {error}
        </span>
      )}
    </>
  )
}

export function RefreshSelect({ every, onChange }: { every: number; onChange(v: number): void }) {
  return (
    <label className="flow-toggle on" title="Intervalo da atualização automática">
      ↻
      <select value={every} onChange={(e) => onChange(Number(e.target.value))}>
        {REFRESH_OPTIONS.map((s) => (
          <option key={s} value={s}>
            {s ? `Atualizar: ${s}s` : 'Atualização manual'}
          </option>
        ))}
      </select>
    </label>
  )
}

export function useExport(name: string) {
  const dialog = useDialog()
  return async (rect: DOMRect) => {
    try {
      const path = await kube().exportPng({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }, name)
      if (path) dialog.notify(`Diagrama salvo em ${path}`)
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }
}

/** Cartões de pods ligados a um nó (service), no máximo 12, com estado, tempo no ar, latência e CPU. */
export function addPodNodes(
  nodes: FlowNode[],
  edges: FlowEdge[],
  parent: string,
  pods: KubeObject[],
  live: { usage: Map<string, PodMetric>; usageError?: string; traffic?: ServiceTraffic } | undefined,
  hit: (...t: (string | undefined)[]) => boolean,
  link: (ref: DiagramLink) => (() => void) | undefined
) {
  const traffic = live?.traffic
  const hasTraffic = traffic?.source === 'istio'
  const why = traffic?.detail
  const MAX = 12
  for (const p of pods.slice(0, MAX)) {
    const h = podHealth(p)
    const pt = traffic?.pods[key(p.metadata.namespace, p.metadata.name)]
    const m = live?.usage.get(key(p.metadata.namespace, p.metadata.name))
    const restarts = (p.status?.containerStatuses ?? []).reduce((s: number, c: any) => s + (c.restartCount ?? 0), 0)
    const id = `pod:${p.metadata.uid}`
    nodes.push({
      id,
      parent,
      className: `fn-pod ${h}`,
      dim: !hit(p.metadata.name, 'pod'),
      content: (
        <>
          <div className="fn-head" data-drag>
            <Icon name="workloads" />
            <button className="linkish ellipsis" onClick={link({ kind: 'Pod', apiVersion: 'v1', name: p.metadata.name, namespace: p.metadata.namespace })}>
              pod/{p.metadata.name}
            </button>
          </div>
          <div className="fn-podline">
            <span className={h}>
              {p.metadata.deletionTimestamp ? 'Terminating' : (p.status?.phase ?? '?')} <i className={`fn-dot ${h}`} />
            </span>
            <span title="Tempo no ar">⏱ {p.status?.startTime ? age(p.status.startTime) : '—'}</span>
            <span title={hasTraffic ? 'Latência mediana (Istio)' : why}>◷ {pt?.p50 !== undefined ? fmtMs(pt.p50) : <NA why={why} />}</span>
            <span title={live?.usageError ?? 'CPU atual (metrics-server)'}>CPU: {cpuText(p, m) ?? <NA why={live?.usageError} />}</span>
            {restarts > 0 && <span className="warn">↻ {restarts}</span>}
          </div>
        </>
      )
    })
    edges.push({ id: `e-${parent}-${id}`, from: parent, to: id, flow: true, speed: flowSpeed(hasTraffic ? (pt?.rps ?? 0) : undefined), tone: h })
  }
  if (pods.length > MAX) {
    nodes.push({ id: `${parent}:more`, parent, className: 'fn-more', content: <div className="muted">+{pods.length - MAX} pods</div> })
    edges.push({ id: `e-${parent}-more`, from: parent, to: `${parent}:more`, tone: 'idle' })
  }
}

export function RouteDiagram({ route, kind, apiVersion, onOpen }: Props) {
  const { data: live, error, loading, every, setEvery, refresh } = useLive(() => loadLive(route, apiVersion, kind), [route.metadata.uid, apiVersion, kind])
  const [showTraffic, setShowTraffic] = useState(true)
  const [showBackends, setShowBackends] = useState(true)
  const [showAnnotations, setShowAnnotations] = useState(true)
  const [showConds, setShowConds] = useState(true)
  const [filter, setFilter] = useState('')
  const exportPng = useExport(`${kind}-${route.metadata.name}`)

  const r = live?.route ?? route
  const ns = r.metadata.namespace
  const parentRefs: any[] = r.spec?.parentRefs ?? []
  const rules: any[] = r.spec?.rules ?? []
  const hosts: string[] = r.spec?.hostnames ?? []
  const labels = Object.entries(r.metadata.labels ?? {})
  const annotations = Object.entries(r.metadata.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration')
  const lastApplied = !!r.metadata.annotations?.['kubectl.kubernetes.io/last-applied-configuration']
  const allConds = (r.status?.parents ?? []).flatMap((p: any) => p.conditions ?? [])
  const merged = [...new Map(allConds.map((c: any) => [c.type, c])).values()].sort(byOrder)
  const traffic = live?.traffic
  const hasTraffic = traffic?.source === 'istio'
  const trafficWhy = traffic?.detail
  const q = filter.trim().toLowerCase()
  const hit = (...texts: (string | undefined)[]) => !q || texts.some((t) => t?.toLowerCase().includes(q))
  const link = (ref: DiagramLink) => (onOpen ? () => onOpen(ref) : undefined)
  const l4 = kind === 'TCPRoute' || kind === 'UDPRoute'

  // Backends: um nó por service (mesmo que apareça em várias regras), com os pesos de cada regra.
  type Backend = { id: string; kind: string; name: string; ns?: string; port?: number; uses: { rule: number; weight: number; pct: number }[] }
  const backends = new Map<string, Backend>()
  rules.forEach((rule, i) => {
    const refs: any[] = rule.backendRefs ?? []
    const total = refs.reduce((s, b) => s + (b.weight ?? 1), 0)
    for (const b of refs) {
      const bk = b.kind ?? 'Service'
      const bns = b.namespace ?? ns
      const id = `be:${bk}:${bns}/${b.name}:${b.port ?? ''}`
      const e: Backend = backends.get(id) ?? { id, kind: bk, name: b.name, ns: bns, port: b.port, uses: [] }
      e.uses.push({ rule: i + 1, weight: b.weight ?? 1, pct: total ? Math.round(((b.weight ?? 1) / total) * 100) : 0 })
      backends.set(id, e)
    }
  })
  const svcT = (b: Backend) => (b.kind === 'Service' ? traffic?.services[key(b.ns, b.name)] : undefined)
  const totalRps = hasTraffic ? [...backends.values()].reduce((s, b) => s + (svcT(b)?.rps ?? 0), 0) : undefined
  const p50s = [...backends.values()].map((b) => svcT(b)?.p50).filter((v): v is number => v !== undefined)
  const routeP50 = p50s.length ? Math.max(...p50s) : undefined

  const nodes: FlowNode[] = []
  const edges: FlowEdge[] = []

  nodes.push({
    id: 'clients',
    className: 'fn-clients',
    dim: !hit('cliente', ...hosts),
    content: (
      <>
        <div className="fn-head" data-drag>
          <Icon name="network" />
          <b>{l4 ? 'Conexões de clientes' : 'Tráfego de entrada / clientes'}</b>
        </div>
        <div className="fn-body">
          {hosts.length ? (
            hosts.map((h) => (
              <div key={h} className="mono ellipsis" title={h}>
                Host: {h}
              </div>
            ))
          ) : (
            <div className="muted">{l4 ? 'Qualquer origem' : 'Todos os hostnames do gateway'}</div>
          )}
          <div className="fn-chips">
            <span className="pod-chip plain">{totalRps !== undefined ? `${fmtRps(totalRps)} req/s` : <>req/s: <NA why={trafficWhy} /></>}</span>
            {routeP50 !== undefined && <span className="pod-chip ok">{fmtMs(routeP50)}</span>}
          </div>
        </div>
      </>
    )
  })

  let lastGw = 'clients'
  parentRefs.forEach((ref, i) => {
    const gns = ref.namespace ?? ns
    const gw = live?.gateways.get(key(gns, ref.name))
    const obj = gw instanceof Error ? undefined : gw
    const listeners: any[] = obj?.spec?.listeners ?? []
    const used = ref.sectionName ? listeners.filter((l) => l.name === ref.sectionName) : listeners.filter((l) => !ref.port || l.port === ref.port)
    const st = (r.status?.parents ?? []).find(
      (p: any) => p.parentRef?.name === ref.name && (p.parentRef?.namespace ?? ns) === gns && (p.parentRef?.sectionName ?? '') === (ref.sectionName ?? '')
    )
    const accepted = (st?.conditions ?? []).find((c: any) => c.type === 'Accepted')
    const programmed = (obj?.status?.conditions ?? []).filter((c: any) => c.type === 'Programmed')
    const id = `gw:${i}`
    nodes.push({
      id,
      parent: 'clients',
      className: 'fn-gateway',
      dim: !hit(ref.name, gns, 'gateway'),
      content: (
        <>
          <div className="fn-head" data-drag>
            <Icon name="gateway" />
            <button className="linkish ellipsis" onClick={link({ kind: ref.kind ?? 'Gateway', name: ref.name, namespace: gns })}>
              Gateway: {ref.name}
            </button>
          </div>
          <div className="fn-sub">Namespace: {gns}</div>
          {gw instanceof Error && <div className="fn-body muted small">Não foi possível ler o gateway: {gw.message}</div>}
          {showConds && <Conds list={programmed} />}
        </>
      )
    })
    const ports = [...new Set(used.map((l) => l.port))].join('/')
    const protos = [...new Set(used.map((l) => l.protocol))].join('/')
    edges.push({ id: `e-clients-${id}`, from: 'clients', to: id, flow: true, speed: flowSpeed(totalRps), tone: obj ? 'ok' : 'idle', label: ports ? `Porta ${ports} (${protos})` : undefined })
    edges.push({
      id: `e-${id}-route`,
      from: id,
      to: 'route',
      flow: true,
      speed: flowSpeed(totalRps),
      tone: accepted ? (tone(accepted.status) as FlowEdge['tone']) : 'warn',
      label: accepted ? (accepted.status === 'True' ? 'Accepted ✓' : `${accepted.reason || 'Não aceita'} ✕`) : 'Sem status'
    })
    lastGw = id
  })

  nodes.push({
    id: 'route',
    parent: lastGw,
    className: 'fn-main',
    width: 340,
    dim: !hit(r.metadata.name, ns, ...hosts),
    content: (
      <>
        <div className="fn-head" data-drag>
          <Icon name="network" />
          <b className="ellipsis">
            {kind}: {r.metadata.name}
          </b>
        </div>
        <div className="fn-sub">Namespace: {ns}</div>
        <div className="fn-body">
          {showConds && (
            <div className="fn-row">
              <span className="muted">Condições:</span>
              <Conds list={merged} />
            </div>
          )}
          <div>Vazão: {totalRps !== undefined ? `${fmtRps(totalRps)} req/s` : <NA why={trafficWhy} />}</div>
          {rules.slice(0, 4).map((rule, i) => {
            const ms: any[] = rule.matches?.length ? rule.matches : kind === 'HTTPRoute' ? [{ path: { type: 'PathPrefix', value: '/' } }] : []
            const txt = ms.map(matchText).filter(Boolean).join(', ')
            return txt ? (
              <div key={i} className="mono ellipsis" title={txt}>
                {rules.length > 1 ? `Regra ${i + 1}: ` : ''}
                {txt}
              </div>
            ) : null
          })}
          {rules.length > 4 && <div className="muted">+{rules.length - 4} regras</div>}
          {showAnnotations && (
            <div className="muted" title={[...labels.map(([k, v]) => `${k}=${v}`), ...annotations.map(([k]) => k)].join('\n')}>
              Labels: {labels.length} · Annotations: {annotations.length + (lastApplied ? 1 : 0)}
            </div>
          )}
          <div className="fn-chips">
            <span className="pod-chip plain">Criada em {r.metadata.creationTimestamp ? new Date(r.metadata.creationTimestamp).toLocaleDateString('pt-BR') : '—'}</span>
          </div>
        </div>
      </>
    )
  })

  if (showBackends) {
    for (const b of backends.values()) {
      const svc = b.kind === 'Service' ? live?.services.get(key(b.ns, b.name)) : undefined
      const sobj = svc instanceof Error ? undefined : svc
      const t = svcT(b)
      const pods = sobj ? (live?.pods.get(b.ns ?? '') ?? []).filter((p) => selects(p.metadata.labels, sobj.spec?.selector)) : []
      const ready = pods.filter((p) => podHealth(p) === 'ok').length
      const svcTone: FlowEdge['tone'] = svc instanceof Error ? 'error' : pods.length && ready === 0 ? 'error' : ready < pods.length ? 'warn' : 'ok'
      nodes.push({
        id: b.id,
        parent: 'route',
        className: 'fn-service',
        dim: !hit(b.name, b.ns, 'service'),
        content: (
          <>
            <div className="fn-head" data-drag>
              <Icon name="network" />
              <button className="linkish ellipsis" onClick={link({ kind: b.kind, apiVersion: b.kind === 'Service' ? 'v1' : undefined, name: b.name, namespace: b.ns })}>
                {b.kind}: {b.name}
                {b.port !== undefined ? `:${b.port}` : ''}
              </button>
            </div>
            <div className="fn-sub">
              Namespace: {b.ns} · peso {b.uses.map((u) => `${u.weight} / ${u.pct}%`).join(', ')}
            </div>
            <div className="fn-body">
              {sobj && (
                <div>
                  {sobj.spec?.type ?? 'ClusterIP'} · pods {ready}/{pods.length} prontos
                </div>
              )}
              {svc instanceof Error && <div className="error small">Service não encontrado: {svc.message}</div>}
              {t && (
                <div>
                  {fmtRps(t.rps)} req/s{t.p50 !== undefined ? ` · p50 ${fmtMs(t.p50)}` : ''}
                  {t.errorRate !== undefined && t.errorRate > 0 ? <span className="error"> · {(t.errorRate * 100).toFixed(1).replace('.', ',')}% 5xx</span> : null}
                </div>
              )}
            </div>
          </>
        )
      })
      edges.push({
        id: `e-route-${b.id}`,
        from: 'route',
        to: b.id,
        flow: true,
        speed: flowSpeed(hasTraffic ? (t?.rps ?? 0) : undefined),
        tone: svcTone,
        label: `${b.uses.map((u) => `w${u.weight} (${u.pct}%)`).join(' · ')}${hasTraffic ? ` → ${fmtRps(t?.rps ?? 0)} req/s` : ''}`
      })
      addPodNodes(nodes, edges, b.id, pods, live, hit, link)
      if (sobj && pods.length === 0) {
        nodes.push({
          id: `${b.id}:none`,
          parent: b.id,
          className: 'fn-more',
          content: <div className="muted">{sobj.spec?.selector ? 'Nenhum pod com o seletor do Service' : 'Service sem seletor'}</div>
        })
        edges.push({ id: `e-${b.id}-none`, from: b.id, to: `${b.id}:none`, tone: 'error' })
      }
    }
  }

  return (
    <div className="topo">
      <aside className="topo-side">
        <div className="topo-title">
          <b>
            {kind}: {r.metadata.name}
          </b>
          {ns && <span className="rd-tag">Namespace: {ns}</span>}
        </div>
        <div className="topo-card">
          <span className="muted">Criada</span>
          <div>
            há {age(r.metadata.creationTimestamp)} ({r.metadata.creationTimestamp ? new Date(r.metadata.creationTimestamp).toLocaleString('pt-BR') : '—'})
          </div>
        </div>
        {!l4 && (
          <div className="topo-card">
            <span className="muted">Hostnames</span>
            {hosts.length ? hosts.map((h) => <div key={h} className="mono">{h}</div>) : <div className="muted">Todos os do gateway</div>}
          </div>
        )}
        <div className="topo-card">
          <span className="muted">Labels</span>
          {labels.length ? (
            labels.map(([k, v]) => (
              <div key={k} className="mono ellipsis" title={`${k}=${v}`}>
                {k}={v}
              </div>
            ))
          ) : (
            <div className="muted">—</div>
          )}
        </div>
        {showAnnotations && (
          <div className="topo-card">
            <span className="muted">Annotations</span>
            {annotations.map(([k, v]) => (
              <div key={k} className="mono ellipsis" title={`${k}=${v}`}>
                {k}={v}
              </div>
            ))}
            {lastApplied && <div className="mono ellipsis muted">kubectl.kubernetes.io/last-applied-configuration</div>}
            {!annotations.length && !lastApplied && <div className="muted">—</div>}
          </div>
        )}
        {showConds && (
          <div className="topo-card">
            <span className="muted">Condições</span>
            {merged.length ? (
              merged.map((c: any) => (
                <div key={c.type} className={tone(c.status)} title={[c.reason, c.message].filter(Boolean).join(': ')}>
                  [{c.type}: {c.status}]
                </div>
              ))
            ) : (
              <div className="muted">Sem status</div>
            )}
          </div>
        )}
        <div className="topo-card">
          <span className="muted">Parent refs</span>
          {parentRefs.map((p, i) => (
            <div key={i}>
              {p.name} ({p.namespace ?? ns}){p.sectionName ? ` · ${p.sectionName}` : ''}
            </div>
          ))}
          {!parentRefs.length && <div className="muted">—</div>}
        </div>
        <div className="topo-card">
          <span className="muted">Backends</span>
          {[...backends.values()].map((b) => (
            <div key={b.id}>
              {b.name}
              {b.port !== undefined ? `:${b.port}` : ''} <span className="muted">(peso {b.uses.map((u) => `${u.weight} / ${u.pct}%`).join(', ')})</span>
            </div>
          ))}
          {!backends.size && <div className="muted">—</div>}
        </div>
        <div className="topo-card">
          <span className="muted">Fontes de métricas</span>
          <div className={hasTraffic ? 'ok' : 'muted'}>Tráfego: {trafficWhy ?? 'carregando…'}</div>
          <div className={live?.usageError ? 'muted' : 'ok'}>CPU: {live?.usageError ?? (live ? 'metrics-server' : 'carregando…')}</div>
        </div>
        <div className="topo-toggles">
          <Toggle on={showTraffic} label="Tráfego ao vivo" onChange={setShowTraffic} title="Anima o fluxo nas ligações; a velocidade acompanha as req/s quando há métricas" />
          <RefreshSelect every={every} onChange={setEvery} />
          <Toggle on={showBackends} label="Backends e pods" onChange={setShowBackends} />
          <Toggle on={showAnnotations} label="Annotations" onChange={setShowAnnotations} />
          <Toggle on={showConds} label="Condições" onChange={setShowConds} />
        </div>
      </aside>
      <FlowCanvas
        nodes={nodes}
        edges={edges}
        animate={showTraffic}
        layoutKey={`${r.metadata.uid}:${showBackends}`}
        onExport={exportPng}
        toolbar={
          <LiveBar
            title="Topologia dinâmica · estado ao vivo"
            every={every}
            at={(live as Live | undefined)?.at}
            loading={loading}
            error={error}
            filter={filter}
            onFilter={setFilter}
            onRefresh={() => void refresh()}
          />
        }
      />
    </div>
  )
}
