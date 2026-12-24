/**
 * Gateway (Gateway API): resumo com listeners e rotas ligadas, e o diagrama do gateway.
 * As rotas são procuradas em todos os namespaces e filtradas pelas que apontam para este gateway.
 */
import { useEffect, useState } from 'react'
import type { PodMetric, ServiceTraffic } from '@shared/api'
import { age, type KubeObject } from '@shared/resources'
import { errorText, kube } from '../util'
import { Icon } from './icons'
import { FlowCanvas, Toggle, type FlowEdge, type FlowNode } from './flow/FlowCanvas'
import { addPodNodes, flowSpeed, fmtMs, fmtRps, key, LiveBar, loadPods, loadTraffic, NA, podHealth, RefreshSelect, selects, useExport, useLive } from './RouteDiagram'

export interface GwLink {
  kind: string
  apiVersion?: string
  name: string
  namespace?: string
}
type Open = ((ref: GwLink) => void) | undefined

const GROUP = 'gateway.networking.k8s.io'
/** Tipos de rota e as versões da API tentadas, da mais nova para a mais antiga. */
const ROUTE_TYPES: [string, string[]][] = [
  ['HTTPRoute', ['v1']],
  ['GRPCRoute', ['v1']],
  ['TLSRoute', ['v1', 'v1alpha3', 'v1alpha2']],
  ['TCPRoute', ['v1alpha2']],
  ['UDPRoute', ['v1alpha2']]
]
/** Condições em que False é o estado bom (polaridade invertida). */
const NEGATIVE = new Set(['Conflicted', 'OverlappingTLSConfig', 'Detached'])
const ORDER = ['Accepted', 'Programmed', 'ResolvedRefs', 'Conflicted']
const byOrder = (a: any, b: any) => (ORDER.indexOf(a.type) + 1 || 99) - (ORDER.indexOf(b.type) + 1 || 99)

/** Selos de condição; nas de polaridade invertida, False aparece apagado e True em vermelho. */
export function GwConds({ list }: { list: any[] }) {
  if (!list?.length) return <span className="muted">—</span>
  return (
    <span className="pod-chips flush">
      {[...list].sort(byOrder).map((c) => {
        const neg = NEGATIVE.has(c.type)
        const good = neg ? c.status === 'False' : c.status === 'True'
        const bad = neg ? c.status === 'True' : c.status === 'False'
        const title = [c.status, c.reason, c.message].filter(Boolean).join(' · ')
        if (neg && good)
          return (
            <span key={c.type} className="pod-chip plain muted" title={title}>
              {c.type}
            </span>
          )
        return (
          <span key={c.type} className={`pod-chip ${good ? 'ok' : bad ? 'error' : 'warn'}`} title={title}>
            {good ? '✓' : bad ? '✕' : '?'} {c.type}
          </span>
        )
      })}
    </span>
  )
}

function Lnk({ to, label, onOpen }: { to: GwLink; label?: string; onOpen: Open }) {
  if (!onOpen) return <>{label ?? to.name}</>
  return (
    <button className="linkish" title={`Abrir ${to.kind} ${to.name}`} onClick={() => onOpen(to)}>
      {label ?? to.name}
    </button>
  )
}

/** A referência aponta para este gateway? */
function refersTo(ref: any, routeNs: string | undefined, gw: KubeObject) {
  return (
    (ref.kind ?? 'Gateway') === 'Gateway' &&
    (ref.group ?? GROUP) === GROUP &&
    ref.name === gw.metadata.name &&
    (ref.namespace ?? routeNs) === gw.metadata.namespace
  )
}

/** Listeners a que uma referência da rota se liga: pela seção, pela porta ou todos. */
export function listenersFor(ref: any, listeners: any[]): string[] {
  if (ref.sectionName) return [ref.sectionName]
  if (ref.port) return listeners.filter((l) => l.port === ref.port).map((l) => l.name)
  return listeners.map((l) => l.name)
}

export interface GwRoute {
  route: KubeObject
  refs: any[]
  status?: any
}

/** Rotas de todos os tipos e namespaces que apontam para o gateway. */
/** Procura em todos os namespaces as rotas (de todos os tipos) que apontam para o gateway. */
export async function loadGatewayRoutes(gw: KubeObject): Promise<{ routes: GwRoute[]; error?: string }> {
  const found: GwRoute[] = []
  const failures: string[] = []
  await Promise.all(
    ROUTE_TYPES.map(async ([kind, versions]) => {
      for (const v of versions) {
        try {
          const items = await kube().list(`${GROUP}/${v}`, kind)
          for (const r of items) {
            const refs = (r.spec?.parentRefs ?? []).filter((p: any) => refersTo(p, r.metadata.namespace, gw))
            if (!refs.length) continue
            const status = (r.status?.parents ?? []).find((p: any) => p.parentRef && refersTo(p.parentRef, r.metadata.namespace, gw))
            found.push({ route: { ...r, kind, apiVersion: `${GROUP}/${v}` }, refs, status })
          }
          return
        } catch (err) {
          const t = errorText(err)
          // Tipo de rota não instalado no cluster: não é erro.
          if (!/not found|404|could not find|no matches/i.test(t)) failures.push(`${kind}: ${t}`)
        }
      }
    })
  )
  found.sort((a, b) => (a.route.metadata.namespace ?? '').localeCompare(b.route.metadata.namespace ?? '') || a.route.metadata.name.localeCompare(b.route.metadata.name))
  return { routes: found, error: failures.length ? failures.join('; ') : undefined }
}

export function useGatewayRoutes(gw: KubeObject) {
  const [state, setState] = useState<{ routes?: GwRoute[]; error?: string }>({})
  useEffect(() => {
    let alive = true
    void loadGatewayRoutes(gw).then((r) => alive && setState(r))
    return () => {
      alive = false
    }
  }, [gw.metadata.uid, gw.metadata.resourceVersion])
  return state
}

function allowedNs(l: any): string {
  const ns = l.allowedRoutes?.namespaces
  const from = ns?.from ?? 'Same'
  if (from === 'All') return 'Todos'
  if (from === 'Same') return 'Mesmo namespace do gateway'
  if (from === 'Selector') {
    const sel = ns?.selector?.matchLabels ?? {}
    const exprs = (ns?.selector?.matchExpressions ?? []).map((e: any) => `${e.key} ${e.operator} ${(e.values ?? []).join(',')}`)
    return 'Seletor: ' + [...Object.entries(sel).map(([k, v]) => `${k}=${v}`), ...exprs].join(', ')
  }
  return from
}

/** Linhas extras da lista de propriedades do Gateway. */
export function GatewayProps({ gw, onOpen }: { gw: KubeObject; onOpen: Open }) {
  const addrs: any[] = gw.status?.addresses ?? []
  return (
    <>
      <dt>Gateway Class</dt>
      <dd>
        {gw.spec?.gatewayClassName ? (
          <Lnk to={{ kind: 'GatewayClass', name: gw.spec.gatewayClassName }} onOpen={onOpen} />
        ) : (
          '—'
        )}
      </dd>
      <dt>Endereços</dt>
      <dd>
        {addrs.length ? (
          addrs.map((a, i) => (
            <div key={i} className="mono">
              {a.value}
              {a.type && a.type !== 'IPAddress' ? <span className="muted"> ({a.type})</span> : null}
            </div>
          ))
        ) : (
          <span className="muted">Nenhum endereço atribuído</span>
        )}
      </dd>
      <dt>Condições</dt>
      <dd>
        <GwConds list={gw.status?.conditions ?? []} />
      </dd>
    </>
  )
}

/** Listeners e rotas ligadas ao gateway. */
export function GatewayDetails({ gw, onOpen }: { gw: KubeObject; onOpen: Open }) {
  const listeners: any[] = gw.spec?.listeners ?? []
  const lstatus = new Map<string, any>((gw.status?.listeners ?? []).map((l: any) => [l.name, l]))
  const { routes, error } = useGatewayRoutes(gw)
  const ns = gw.metadata.namespace
  const problems = (gw.status?.conditions ?? []).filter((c: any) => (NEGATIVE.has(c.type) ? c.status === 'True' : c.status !== 'True'))

  return (
    <>
      {problems.length > 0 && (
        <div className="route-problems">
          {problems.map((c: any) => (
            <div key={c.type} className="warn">
              <b>
                {c.type}={c.status}
              </b>
              {c.reason ? ` · ${c.reason}` : ''}
              {c.message ? `: ${c.message}` : ''}
            </div>
          ))}
        </div>
      )}
      <h3>Listeners ({listeners.length})</h3>
      {listeners.map((l) => {
        const st = lstatus.get(l.name)
        const certs: any[] = l.tls?.certificateRefs ?? []
        const kinds: string[] = (l.allowedRoutes?.kinds ?? st?.supportedKinds ?? []).map((k: any) => k.kind)
        return (
          <div key={l.name} className="route-rule">
            <div className="route-rule-title caps">{l.name}</div>
            <dl>
              <dt>Protocolo</dt>
              <dd>{l.protocol}</dd>
              <dt>Porta</dt>
              <dd>{l.port}</dd>
              {l.hostname && (
                <>
                  <dt>Hostname</dt>
                  <dd className="mono">{l.hostname}</dd>
                </>
              )}
              <dt>Rotas anexadas</dt>
              <dd>{st?.attachedRoutes ?? '—'}</dd>
              <dt>Namespaces permitidos</dt>
              <dd>{allowedNs(l)}</dd>
              {kinds.length > 0 && (
                <>
                  <dt>Tipos de rota</dt>
                  <dd>{kinds.join(', ')}</dd>
                </>
              )}
              {l.tls && (
                <>
                  <dt>Modo TLS</dt>
                  <dd>{l.tls.mode ?? 'Terminate'}</dd>
                </>
              )}
              {certs.length > 0 && (
                <>
                  <dt>Certificados TLS</dt>
                  <dd>
                    {certs.map((c, i) => (
                      <div key={i}>
                        <Lnk to={{ kind: c.kind ?? 'Secret', apiVersion: !c.group && (c.kind ?? 'Secret') === 'Secret' ? 'v1' : undefined, name: c.name, namespace: c.namespace ?? ns }} onOpen={onOpen} />
                        {c.namespace && c.namespace !== ns ? <span className="muted"> ({c.namespace})</span> : null}
                      </div>
                    ))}
                  </dd>
                </>
              )}
              <dt>Condições</dt>
              <dd>
                <GwConds list={st?.conditions ?? []} />
              </dd>
            </dl>
          </div>
        )
      })}

      <h3>Rotas {routes ? `(${routes.length})` : ''}</h3>
      {error && <div className="muted small">Algumas rotas não puderam ser lidas: {error}</div>}
      {!routes && <div className="muted small">Procurando rotas em todos os namespaces…</div>}
      {routes?.length === 0 && <div className="muted small">Nenhuma rota aponta para este gateway.</div>}
      {routes && routes.length > 0 && (
        <table className="compact">
          <thead>
            <tr>
              <th>Tipo</th>
              <th>Nome</th>
              <th>Namespace</th>
              <th>Listener</th>
              <th>Aceita</th>
              <th>Idade</th>
            </tr>
          </thead>
          <tbody>
            {routes.map(({ route, refs, status }) => {
              const acc = (status?.conditions ?? []).find((c: any) => c.type === 'Accepted')
              return (
                <tr key={route.metadata.uid}>
                  <td>{route.kind}</td>
                  <td>
                    <Lnk to={{ kind: route.kind!, apiVersion: route.apiVersion, name: route.metadata.name, namespace: route.metadata.namespace }} onOpen={onOpen} />
                  </td>
                  <td>{route.metadata.namespace}</td>
                  <td>{[...new Set(refs.flatMap((r) => listenersFor(r, listeners)))].join(', ') || '—'}</td>
                  <td className={acc ? (acc.status === 'True' ? 'ok' : 'error') : 'muted'} title={[acc?.reason, acc?.message].filter(Boolean).join(': ')}>
                    {acc ? (acc.status === 'True' ? 'Sim' : acc.reason || 'Não') : '—'}
                  </td>
                  <td>{age(route.metadata.creationTimestamp)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </>
  )
}

interface GwLive {
  gw: KubeObject
  routes: GwRoute[]
  routesError?: string
  services: Map<string, KubeObject | Error>
  pods: Map<string, KubeObject[]>
  usage: Map<string, PodMetric>
  usageError?: string
  traffic?: ServiceTraffic
  at: number
}

type SvcRef = { namespace: string; name: string; port?: number }
const svcRefsOf = (route: KubeObject): SvcRef[] =>
  (route.spec?.rules ?? [])
    .flatMap((r: any) => r.backendRefs ?? [])
    .filter((b: any) => (b.kind ?? 'Service') === 'Service' && !b.group)
    .map((b: any) => ({ namespace: (b.namespace ?? route.metadata.namespace) as string, name: b.name as string, port: b.port as number | undefined }))

async function loadGwLive(gw: KubeObject, apiVersion: string, withPods: boolean): Promise<GwLive> {
  const fresh = await kube().get({ apiVersion, kind: 'Gateway', name: gw.metadata.name, namespace: gw.metadata.namespace })
  const { routes, error } = await loadGatewayRoutes(fresh)
  const wanted = [...new Map(routes.flatMap((r) => svcRefsOf(r.route)).map((s) => [key(s.namespace, s.name), { namespace: s.namespace, name: s.name }])).values()]
  const services = new Map<string, KubeObject | Error>()
  const [traffic, podData] = await Promise.all([
    loadTraffic(wanted.slice(0, 200)),
    withPods
      ? Promise.all(
          wanted.map(async (s) => {
            try {
              services.set(key(s.namespace, s.name), await kube().get({ apiVersion: 'v1', kind: 'Service', name: s.name, namespace: s.namespace }))
            } catch (err) {
              services.set(key(s.namespace, s.name), new Error(errorText(err)))
            }
          })
        ).then(() => loadPods([...new Set(wanted.map((s) => s.namespace))]))
      : Promise.resolve({ pods: new Map<string, KubeObject[]>(), usage: new Map<string, PodMetric>(), usageError: undefined })
  ])
  return { gw: fresh, routes, routesError: error, services, ...podData, traffic, at: Date.now() }
}

/**
 * Topologia dinâmica do gateway: clientes → gateway → listeners → rotas → services → pods.
 * Com muitas rotas, services e pods ficam desligados por padrão; o filtro e o clique num listener
 * reduzem o desenho. Clicar no nome de uma rota abre o detalhe dela.
 */
export function GatewayDiagram({ gw, apiVersion, onOpen }: { gw: KubeObject; apiVersion: string; onOpen: Open }) {
  const [showTraffic, setShowTraffic] = useState(true)
  const [showBackends, setShowBackends] = useState(false)
  const [showPods, setShowPods] = useState(false)
  const [showConds, setShowConds] = useState(true)
  const [showAnnotations, setShowAnnotations] = useState(true)
  const [filter, setFilter] = useState('')
  const [only, setOnly] = useState<string>()
  const { data: live, error, loading, every, setEvery, refresh } = useLive(() => loadGwLive(gw, apiVersion, showBackends && showPods), [gw.metadata.uid, apiVersion, showBackends && showPods])
  const exportPng = useExport(`Gateway-${gw.metadata.name}`)

  const g = live?.gw ?? gw
  const ns = g.metadata.namespace
  const listeners: any[] = g.spec?.listeners ?? []
  const lstatus = new Map<string, any>((g.status?.listeners ?? []).map((l: any) => [l.name, l]))
  const addrs: any[] = g.status?.addresses ?? []
  const routes = live?.routes ?? []
  const traffic = live?.traffic
  const hasTraffic = traffic?.source === 'istio'
  const why = traffic?.detail
  const q = filter.trim().toLowerCase()
  const hit = (...t: (string | undefined)[]) => !q || t.some((x) => x?.toLowerCase().includes(q))
  const link = (ref: GwLink) => (onOpen ? () => onOpen(ref) : undefined)
  const annotations = Object.entries(g.metadata.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration')

  const routeRps = (route: KubeObject): number | undefined =>
    hasTraffic ? [...new Set(svcRefsOf(route).map((s) => key(s.namespace, s.name)))].reduce((sum, k) => sum + (traffic!.services[k]?.rps ?? 0), 0) : undefined
  const shownRoutes = routes.filter(({ refs }) => !only || refs.some((r) => listenersFor(r, listeners).includes(only)))
  const total = hasTraffic ? routes.reduce((s, r) => s + (routeRps(r.route) ?? 0), 0) : undefined

  const nodes: FlowNode[] = []
  const edges: FlowEdge[] = []
  nodes.push({
    id: 'clients',
    className: 'fn-clients',
    dim: !hit('cliente', ...addrs.map((a) => a.value)),
    content: (
      <>
        <div className="fn-head" data-drag>
          <Icon name="network" />
          <b>Tráfego de entrada / clientes</b>
        </div>
        <div className="fn-body">
          {addrs.length ? (
            addrs.map((a, i) => (
              <div key={i} className="mono">
                Endereço: {a.value}
              </div>
            ))
          ) : (
            <div className="muted">Nenhum endereço atribuído</div>
          )}
          <div className="fn-chips">
            <span className="pod-chip plain">{total !== undefined ? `${fmtRps(total)} req/s` : <>req/s: <NA why={why} /></>}</span>
          </div>
        </div>
      </>
    )
  })
  nodes.push({
    id: 'gw',
    parent: 'clients',
    className: 'fn-main',
    width: 330,
    dim: !hit(g.metadata.name, ns, 'gateway'),
    content: (
      <>
        <div className="fn-head" data-drag>
          <Icon name="gateway" />
          <b className="ellipsis">Gateway: {g.metadata.name}</b>
        </div>
        <div className="fn-sub">Namespace: {ns}</div>
        <div className="fn-body">
          <div>
            Classe: {g.spec?.gatewayClassName ? <Lnk to={{ kind: 'GatewayClass', name: g.spec.gatewayClassName }} onOpen={onOpen} /> : '—'}
          </div>
          {showConds && (
            <div className="fn-row">
              <span className="muted">Condições:</span>
              <GwConds list={g.status?.conditions ?? []} />
            </div>
          )}
          <div>
            Listeners: {listeners.length} · Rotas: {live ? routes.length : '…'}
          </div>
          <div>Vazão: {total !== undefined ? `${fmtRps(total)} req/s` : <NA why={why} />}</div>
        </div>
      </>
    )
  })
  edges.push({ id: 'e-clients-gw', from: 'clients', to: 'gw', flow: true, speed: flowSpeed(total), tone: addrs.length ? 'ok' : 'warn' })

  // Rotas ligadas a cada listener; a rota fica embaixo do primeiro listener a que se liga.
  const placed = new Set<string>()
  for (const l of listeners) {
    if (only && l.name !== only) continue
    const st = lstatus.get(l.name)
    const lid = `ls:${l.name}`
    const mine = shownRoutes.filter(({ refs }) => refs.some((r) => listenersFor(r, listeners).includes(l.name)))
    const bad = (st?.conditions ?? []).some((c: any) => (NEGATIVE.has(c.type) ? c.status === 'True' : c.status === 'False'))
    nodes.push({
      id: lid,
      parent: 'gw',
      className: `fn-listener ${only === l.name ? 'active' : ''}`,
      dim: !hit(l.name, l.hostname, String(l.port), l.protocol),
      content: (
        <>
          <div className="fn-head" data-drag>
            <Icon name="network" />
            <b>Listener {l.name}</b>
            <button className="linkish small push" onClick={() => setOnly(only === l.name ? undefined : l.name)}>
              {only === l.name ? 'ver todos' : 'só este'}
            </button>
          </div>
          <div className="fn-body">
            <div>
              {l.protocol}:{l.port}
              {l.tls ? ` · TLS ${l.tls.mode ?? 'Terminate'}` : ''}
            </div>
            {l.hostname && <div className="mono ellipsis">{l.hostname}</div>}
            <div>Rotas anexadas: {st?.attachedRoutes ?? '—'}</div>
            {showConds && <GwConds list={st?.conditions ?? []} />}
          </div>
        </>
      )
    })
    edges.push({ id: `e-gw-${lid}`, from: 'gw', to: lid, flow: true, speed: flowSpeed(total), tone: bad ? 'error' : 'ok', label: `${l.protocol}:${l.port}` })
    for (const { route, status } of mine) {
      const rid = `rt:${route.metadata.uid}`
      const rps = routeRps(route)
      const acc = (status?.conditions ?? []).find((c: any) => c.type === 'Accepted')
      const rbad = (status?.conditions ?? []).some((c: any) => c.status === 'False' && !NEGATIVE.has(c.type))
      const rtone: FlowEdge['tone'] = !status ? 'warn' : rbad ? 'error' : 'ok'
      const first = !placed.has(rid)
      edges.push({ id: `e-${lid}-${rid}`, from: lid, to: rid, flow: first, speed: flowSpeed(hasTraffic ? (rps ?? 0) : undefined), tone: first ? rtone : 'idle' })
      if (!first) continue
      placed.add(rid)
      const hosts: string[] = route.spec?.hostnames ?? []
      nodes.push({
        id: rid,
        parent: lid,
        className: `fn-route ${rbad ? 'bad' : ''}`,
        dim: !hit(route.metadata.name, route.metadata.namespace, ...hosts),
        content: (
          <>
            <div className="fn-head" data-drag>
              <i className={`fn-dot ${rtone}`} />
              <button
                className="linkish ellipsis"
                title="Abrir a rota (ela tem o próprio diagrama)"
                onClick={link({ kind: route.kind!, apiVersion: route.apiVersion, name: route.metadata.name, namespace: route.metadata.namespace })}
              >
                {route.kind}: {route.metadata.name}
              </button>
            </div>
            <div className="fn-sub">
              Namespace: {route.metadata.namespace}
              {acc ? (acc.status === 'True' ? ' · Accepted ✓' : ` · ${acc.reason || 'Não aceita'}`) : ' · sem status'}
            </div>
            <div className="fn-body">
              {hosts.length > 0 && (
                <div className="mono ellipsis" title={hosts.join('\n')}>
                  {hosts[0]}
                  {hosts.length > 1 ? ` +${hosts.length - 1}` : ''}
                </div>
              )}
              <div>{rps !== undefined ? `${fmtRps(rps)} req/s` : <>req/s: <NA why={why} /></>}</div>
            </div>
          </>
        )
      })
      if (showBackends) {
        const seen = new Set<string>()
        for (const s of svcRefsOf(route)) {
          const sk = key(s.namespace, s.name)
          if (seen.has(sk)) continue
          seen.add(sk)
          const sid = `${rid}:svc:${sk}`
          const t = traffic?.services[sk]
          const svc = live?.services.get(sk)
          const sobj = svc instanceof Error ? undefined : svc
          const pods = showPods && sobj ? (live?.pods.get(s.namespace) ?? []).filter((p) => selects(p.metadata.labels, sobj.spec?.selector)) : []
          const ready = pods.filter((p) => podHealth(p) === 'ok').length
          nodes.push({
            id: sid,
            parent: rid,
            className: 'fn-service',
            dim: !hit(s.name, s.namespace, 'service'),
            content: (
              <>
                <div className="fn-head" data-drag>
                  <Icon name="network" />
                  <button className="linkish ellipsis" onClick={link({ kind: 'Service', apiVersion: 'v1', name: s.name, namespace: s.namespace })}>
                    Service: {s.name}
                    {s.port !== undefined ? `:${s.port}` : ''}
                  </button>
                </div>
                <div className="fn-sub">
                  Namespace: {s.namespace}
                  {showPods && sobj ? ` · pods ${ready}/${pods.length}` : ''}
                </div>
                {t && (
                  <div className="fn-body">
                    {fmtRps(t.rps)} req/s{t.p50 !== undefined ? ` · p50 ${fmtMs(t.p50)}` : ''}
                  </div>
                )}
                {svc instanceof Error && <div className="fn-body error small">Service não encontrado</div>}
              </>
            )
          })
          edges.push({ id: `e-${rid}-${sid}`, from: rid, to: sid, flow: true, speed: flowSpeed(hasTraffic ? (t?.rps ?? 0) : undefined), tone: svc instanceof Error ? 'error' : 'ok' })
          if (showPods) addPodNodes(nodes, edges, sid, pods, live, hit, link)
        }
      }
    }
  }

  return (
    <div className="topo">
      <aside className="topo-side">
        <div className="topo-title">
          <b>Gateway: {g.metadata.name}</b>
          {ns && <span className="rd-tag">Namespace: {ns}</span>}
        </div>
        <div className="topo-card">
          <span className="muted">Criado</span>
          <div>
            há {age(g.metadata.creationTimestamp)} ({g.metadata.creationTimestamp ? new Date(g.metadata.creationTimestamp).toLocaleString('pt-BR') : '—'})
          </div>
        </div>
        <div className="topo-card">
          <span className="muted">Gateway Class</span>
          <div>{g.spec?.gatewayClassName ?? '—'}</div>
        </div>
        <div className="topo-card">
          <span className="muted">Endereços</span>
          {addrs.length ? addrs.map((a, i) => <div key={i} className="mono">{a.value}</div>) : <div className="muted">—</div>}
        </div>
        {showAnnotations && (
          <div className="topo-card">
            <span className="muted">Annotations</span>
            {annotations.map(([k, v]) => (
              <div key={k} className="mono ellipsis" title={`${k}=${v}`}>
                {k}={v}
              </div>
            ))}
            {g.metadata.annotations?.['kubectl.kubernetes.io/last-applied-configuration'] && <div className="mono ellipsis muted">kubectl.kubernetes.io/last-applied-configuration</div>}
            {!annotations.length && !g.metadata.annotations?.['kubectl.kubernetes.io/last-applied-configuration'] && <div className="muted">—</div>}
          </div>
        )}
        {showConds && (
          <div className="topo-card">
            <span className="muted">Condições</span>
            <GwConds list={g.status?.conditions ?? []} />
          </div>
        )}
        <div className="topo-card">
          <span className="muted">Listeners</span>
          {listeners.map((l) => (
            <button key={l.name} className={`linkish topo-listener ${only === l.name ? 'on' : ''}`} onClick={() => setOnly(only === l.name ? undefined : l.name)}>
              {l.name} · {l.protocol}:{l.port} · {lstatus.get(l.name)?.attachedRoutes ?? '—'} rotas
            </button>
          ))}
          {only && <div className="muted small">Mostrando só o listener {only}.</div>}
        </div>
        <div className="topo-card">
          <span className="muted">Rotas</span>
          <div>
            {live ? `${shownRoutes.length} de ${routes.length}` : 'procurando em todos os namespaces…'}
            {live && routes.some((r) => !r.status) ? <span className="warn"> · {routes.filter((r) => !r.status).length} sem status</span> : null}
          </div>
          {live?.routesError && <div className="muted small">Algumas rotas não puderam ser lidas: {live.routesError}</div>}
        </div>
        <div className="topo-card">
          <span className="muted">Fontes de métricas</span>
          <div className={hasTraffic ? 'ok' : 'muted'}>Tráfego: {why ?? 'carregando…'}</div>
          {showPods && <div className={live?.usageError ? 'muted' : 'ok'}>CPU: {live?.usageError ?? (live ? 'metrics-server' : 'carregando…')}</div>}
        </div>
        <div className="topo-toggles">
          <Toggle on={showTraffic} label="Tráfego ao vivo" onChange={setShowTraffic} />
          <RefreshSelect every={every} onChange={setEvery} />
          <Toggle on={showBackends} label="Services" onChange={setShowBackends} title="Mostra os services de cada rota" />
          <Toggle
            on={showPods}
            label="Pods"
            onChange={(v) => {
              setShowPods(v)
              if (v) setShowBackends(true)
            }}
            title="Mostra os pods de cada service (com muitas rotas o desenho fica grande)"
          />
          <Toggle on={showAnnotations} label="Annotations" onChange={setShowAnnotations} />
          <Toggle on={showConds} label="Condições" onChange={setShowConds} />
        </div>
      </aside>
      <FlowCanvas
        nodes={nodes}
        edges={edges}
        animate={showTraffic}
        layoutKey={`${g.metadata.uid}:${showBackends}:${showPods}:${only ?? ''}:${live ? 'ok' : 'wait'}`}
        onExport={exportPng}
        toolbar={
          <LiveBar
            title="Topologia dinâmica do gateway"
            every={every}
            at={live?.at}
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
