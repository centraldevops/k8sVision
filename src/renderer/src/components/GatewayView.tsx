/**
 * Gateway (Gateway API): resumo com listeners e rotas ligadas, e o diagrama do gateway.
 * As rotas são procuradas em todos os namespaces e filtradas pelas que apontam para este gateway.
 */
import { useEffect, useMemo, useState } from 'react'
import { age, type KubeObject } from '@shared/resources'
import { errorText, kube } from '../util'
import { Icon } from './icons'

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
export function useGatewayRoutes(gw: KubeObject) {
  const [routes, setRoutes] = useState<GwRoute[]>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let alive = true
    const load = async () => {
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
                found.push({ route: { ...r, kind }, refs, status })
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
      if (!alive) return
      setRoutes(found)
      setError(failures.length ? failures.join('; ') : undefined)
    }
    void load()
    return () => {
      alive = false
    }
  }, [gw.metadata.uid, gw.metadata.resourceVersion])
  return { routes, error }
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

function Arrow() {
  return <div className="rd-arrow" aria-hidden="true" />
}

/** Diagrama do gateway: clientes → gateway → listeners → rotas (→ services). */
export function GatewayDiagram({ gw, onOpen }: { gw: KubeObject; onOpen: Open }) {
  const listeners: any[] = gw.spec?.listeners ?? []
  const lstatus = new Map<string, any>((gw.status?.listeners ?? []).map((l: any) => [l.name, l]))
  const { routes, error } = useGatewayRoutes(gw)
  const [zoom, setZoom] = useState(1)
  const [full, setFull] = useState(false)
  const [filter, setFilter] = useState('')
  const [only, setOnly] = useState<string>()
  const addrs: any[] = gw.status?.addresses ?? []

  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [full])

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return (routes ?? []).filter(({ route, refs }) => {
      if (only && !refs.some((r) => listenersFor(r, listeners).includes(only))) return false
      if (!q) return true
      const hay = [route.metadata.name, route.metadata.namespace, ...(route.spec?.hostnames ?? [])].join(' ').toLowerCase()
      return hay.includes(q)
    })
  }, [routes, filter, only])

  return (
    <div className={`rd ${full ? 'rd-full' : ''}`}>
      <div className="rd-tools">
        <span className="muted small">Caminho do tráfego</span>
        <span className="push" />
        <button className="icon-btn" title="Diminuir" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))}>
          −
        </button>
        <button className="icon-btn" title="Tamanho original" onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <button className="icon-btn" title="Aumentar" onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.1).toFixed(2)))}>
          +
        </button>
        <button className="icon-btn" title={full ? 'Sair da tela cheia (Esc)' : 'Tela cheia'} onClick={() => setFull(!full)}>
          {full ? '⤡' : '⤢'}
        </button>
      </div>
      <div className="rd-canvas">
        <div className="rd-flow" style={{ transform: `scale(${zoom})` }}>
          <div className="rd-node">
            <div className="rd-title">
              <Icon name="network" /> Clientes
            </div>
            <div className="rd-body">
              <span className="muted">Endereços do gateway</span>
              {addrs.length ? addrs.map((a, i) => <div key={i} className="mono">{a.value}</div>) : <div className="muted">Nenhum endereço atribuído</div>}
            </div>
          </div>
          <Arrow />

          <div className="rd-node rd-main">
            <div className="rd-title">
              <Icon name="gateway" /> Gateway: {gw.metadata.name}
              {gw.metadata.namespace && <span className="rd-tag">{gw.metadata.namespace}</span>}
            </div>
            <div className="rd-body">
              <div>
                Classe:{' '}
                {gw.spec?.gatewayClassName ? <Lnk to={{ kind: 'GatewayClass', name: gw.spec.gatewayClassName }} onOpen={onOpen} /> : '—'}
              </div>
              <div>Listeners: {listeners.length}</div>
              <div>Rotas: {routes ? routes.length : '…'}</div>
            </div>
            <div className="rd-conds">
              <GwConds list={gw.status?.conditions ?? []} />
            </div>
          </div>
          <Arrow />

          <div className="rd-row top">
            {listeners.map((l) => {
              const st = lstatus.get(l.name)
              const active = only === l.name
              return (
                <div
                  key={l.name}
                  className={`rd-node rd-listener ${active ? 'active' : ''}`}
                  role="button"
                  title={active ? 'Mostrar as rotas de todos os listeners' : 'Mostrar só as rotas deste listener'}
                  onClick={() => setOnly(active ? undefined : l.name)}
                >
                  <div className="rd-title">
                    <Icon name="network" /> {l.name}
                  </div>
                  <div className="rd-body">
                    <div>
                      {l.protocol}:{l.port}
                      {l.tls ? ` · TLS ${l.tls.mode ?? 'Terminate'}` : ''}
                    </div>
                    {l.hostname && <div className="mono">{l.hostname}</div>}
                    <div>Rotas anexadas: {st?.attachedRoutes ?? '—'}</div>
                  </div>
                  <div className="rd-conds">
                    <GwConds list={st?.conditions ?? []} />
                  </div>
                </div>
              )
            })}
          </div>
          <Arrow />

          <div className="rd-routes">
            <div className="rd-routes-head">
              <b>Rotas</b>
              <span className="muted small">
                {routes ? `${shown.length} de ${routes.length}` : 'procurando…'}
                {only ? ` · listener ${only}` : ''}
              </span>
              <input className="search" placeholder="Filtrar por nome, namespace ou hostname" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
            {error && <div className="muted small">Algumas rotas não puderam ser lidas: {error}</div>}
            <div className="rd-route-grid">
              {shown.map(({ route, refs, status }) => {
                const conds: any[] = status?.conditions ?? []
                const bad = conds.some((c) => c.status !== 'True' && !NEGATIVE.has(c.type))
                const backends = new Set((route.spec?.rules ?? []).flatMap((r: any) => (r.backendRefs ?? []).map((b: any) => `${b.namespace ?? route.metadata.namespace}/${b.name}`)))
                const hosts: string[] = route.spec?.hostnames ?? []
                return (
                  <button
                    key={route.metadata.uid}
                    className={`rd-route ${bad ? 'bad' : conds.length ? 'good' : ''}`}
                    title="Abrir a rota (ela tem o próprio diagrama)"
                    onClick={() => onOpen?.({ kind: route.kind!, apiVersion: route.apiVersion, name: route.metadata.name, namespace: route.metadata.namespace })}
                  >
                    <span className="rd-route-name">
                      <span className={`ctr-dot ${bad ? 'error' : conds.length ? 'ok' : 'warn'}`} />
                      {route.metadata.name}
                    </span>
                    <span className="muted small">
                      {route.kind} · {route.metadata.namespace}
                    </span>
                    {hosts.length > 0 && (
                      <span className="mono small ellipsis" title={hosts.join('\n')}>
                        {hosts[0]}
                        {hosts.length > 1 ? ` +${hosts.length - 1}` : ''}
                      </span>
                    )}
                    <span className="muted small">
                      {backends.size} backend{backends.size === 1 ? '' : 's'} · {[...new Set(refs.flatMap((r) => listenersFor(r, listeners)))].join(', ')}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </div>
      <div className="rd-legend small">
        <span className="pod-chip ok">✓ True</span>
        <span className="pod-chip error">✕ False</span>
        <span className="pod-chip plain muted">Conflicted</span> sem conflito
        <span className="ctr-dot ok" /> rota aceita
        <span className="ctr-dot error" /> com problema
        <span className="muted">Clique num listener para filtrar; numa rota para abrir.</span>
      </div>
    </div>
  )
}
