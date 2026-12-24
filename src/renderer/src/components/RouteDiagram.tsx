/**
 * Diagrama do caminho do tráfego de uma rota da Gateway API:
 * cliente (hostnames) → gateways → rota → regras → services → pods.
 * Os dados vêm do cluster: gateways, services e pods são lidos ao abrir a aba.
 */
import { useEffect, useState } from 'react'
import type { KubeObject } from '@shared/resources'
import { errorText, kube } from '../util'
import { Icon } from './icons'

export interface DiagramLink {
  kind: string
  apiVersion?: string
  name: string
  namespace?: string
}

interface Props {
  route: KubeObject
  kind: string
  onOpen?(ref: DiagramLink): void
}

interface Loaded {
  gateways: Map<string, KubeObject | Error>
  services: Map<string, KubeObject | Error>
  pods: Map<string, KubeObject[]>
}

const key = (ns: string | undefined, name: string) => `${ns ?? ''}/${name}`
const tone = (s?: string) => (s === 'True' ? 'ok' : s === 'False' ? 'error' : 'warn')
const mark = (s?: string) => (s === 'True' ? '✓' : s === 'False' ? '✕' : '?')
const ORDER = ['Accepted', 'ResolvedRefs', 'Programmed']
const byOrder = (a: any, b: any) => (ORDER.indexOf(a.type) + 1 || 99) - (ORDER.indexOf(b.type) + 1 || 99)

function Conds({ list }: { list: any[] }) {
  if (!list.length) return null
  return (
    <div className="rd-conds">
      {[...list].sort(byOrder).map((c) => (
        <span key={c.type} className={`pod-chip ${tone(c.status)}`} title={[c.status, c.reason, c.message].filter(Boolean).join(' · ')}>
          {mark(c.status)} {c.type}
        </span>
      ))}
    </div>
  )
}

function matches(labels: Record<string, string> | undefined, selector: Record<string, string> | undefined) {
  if (!selector || Object.keys(selector).length === 0) return false
  return Object.entries(selector).every(([k, v]) => labels?.[k] === v)
}

function podHealth(p: KubeObject): 'ok' | 'warn' | 'error' {
  const ready = (p.status?.conditions ?? []).some((c: any) => c.type === 'Ready' && c.status === 'True')
  if (ready) return 'ok'
  if (p.status?.phase === 'Running' || p.status?.phase === 'Pending') return 'warn'
  return 'error'
}

function matchText(m: any): string {
  const parts: string[] = []
  if (m.path) parts.push(`${m.path.type ?? 'PathPrefix'} '${m.path.value ?? '/'}'`)
  if (typeof m.method === 'string') parts.push(m.method)
  if (m.method && typeof m.method === 'object') parts.push(`${m.method.service ?? '*'}/${m.method.method ?? '*'}`)
  for (const h of m.headers ?? []) parts.push(`header ${h.name}=${h.value}`)
  for (const q of m.queryParams ?? []) parts.push(`query ${q.name}=${q.value}`)
  return parts.join(' · ')
}

function Arrow() {
  return <div className="rd-arrow" aria-hidden="true" />
}

export function RouteDiagram({ route, kind, onOpen }: Props) {
  const ns = route.metadata.namespace
  const parentRefs: any[] = route.spec?.parentRefs ?? []
  const rules: any[] = route.spec?.rules ?? []
  const hosts: string[] = route.spec?.hostnames ?? []
  const [data, setData] = useState<Loaded>()
  const [error, setError] = useState<string>()
  const [zoom, setZoom] = useState(1)
  const [full, setFull] = useState(false)

  useEffect(() => {
    let alive = true
    const load = async () => {
      const gateways = new Map<string, KubeObject | Error>()
      const services = new Map<string, KubeObject | Error>()
      const pods = new Map<string, KubeObject[]>()
      await Promise.all(
        parentRefs
          .filter((r) => (r.kind ?? 'Gateway') === 'Gateway')
          .map(async (r) => {
            const gns = r.namespace ?? ns
            const group = r.group ?? 'gateway.networking.k8s.io'
            try {
              gateways.set(key(gns, r.name), await kube().get({ apiVersion: `${group}/v1`, kind: 'Gateway', name: r.name, namespace: gns }))
            } catch (err) {
              gateways.set(key(gns, r.name), new Error(errorText(err)))
            }
          })
      )
      const svcRefs = rules.flatMap((r) => r.backendRefs ?? []).filter((b: any) => (b.kind ?? 'Service') === 'Service' && !b.group)
      await Promise.all(
        svcRefs.map(async (b: any) => {
          const sns = b.namespace ?? ns
          const k = key(sns, b.name)
          if (services.has(k)) return
          services.set(k, new Error('carregando'))
          try {
            services.set(k, await kube().get({ apiVersion: 'v1', kind: 'Service', name: b.name, namespace: sns }))
          } catch (err) {
            services.set(k, new Error(errorText(err)))
          }
        })
      )
      const namespaces = new Set([...services.entries()].filter(([, v]) => !(v instanceof Error)).map(([k]) => k.split('/')[0]))
      await Promise.all(
        [...namespaces].map(async (n) => {
          try {
            pods.set(n, await kube().list('v1', 'Pod', n))
          } catch {
            pods.set(n, [])
          }
        })
      )
      if (alive) setData({ gateways, services, pods })
    }
    load().catch((err) => alive && setError(errorText(err)))
    return () => {
      alive = false
    }
  }, [route.metadata.uid, route.metadata.resourceVersion])

  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [full])

  const parentStatus = (r: any) =>
    (route.status?.parents ?? []).find(
      (p: any) => p.parentRef?.name === r.name && (p.parentRef?.namespace ?? ns) === (r.namespace ?? ns) && (p.parentRef?.sectionName ?? '') === (r.sectionName ?? '')
    )
  const labels = Object.entries(route.metadata.labels ?? {})
  const annotations = Object.keys(route.metadata.annotations ?? {}).filter((k) => k !== 'kubectl.kubernetes.io/last-applied-configuration')
  const routeConds = (route.status?.parents ?? []).flatMap((p: any) => p.conditions ?? [])
  const mergedConds = [...new Map(routeConds.map((c: any) => [c.type, c])).values()]

  const link = (ref: DiagramLink) => (onOpen ? () => onOpen(ref) : undefined)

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
      {error && <div className="error-box flush">{error}</div>}
      <div className="rd-canvas">
        <div className="rd-flow" style={{ transform: `scale(${zoom})` }}>
          {/* Cliente */}
          {kind !== 'TCPRoute' && kind !== 'UDPRoute' && (
            <>
              <div className="rd-node">
                <div className="rd-title">
                  <Icon name="network" /> Requisições do cliente
                </div>
                <div className="rd-body">
                  <span className="muted">Hostnames</span>
                  {hosts.length ? hosts.map((h) => <div key={h} className="mono">{h}</div>) : <div className="muted">Todos os aceitos pelo gateway</div>}
                </div>
              </div>
              <Arrow />
            </>
          )}

          {/* Gateways */}
          <div className="rd-row">
            {parentRefs.length === 0 && <div className="rd-node muted">Nenhum gateway</div>}
            {parentRefs.map((r, i) => {
              const gns = r.namespace ?? ns
              const gw = data?.gateways.get(key(gns, r.name))
              const obj = gw instanceof Error ? undefined : gw
              const listeners: any[] = obj?.spec?.listeners ?? []
              const used = r.sectionName ? listeners.filter((l) => l.name === r.sectionName) : listeners.filter((l) => !r.port || l.port === r.port)
              const st = parentStatus(r)
              const programmed = (obj?.status?.conditions ?? []).filter((c: any) => c.type === 'Programmed')
              return (
                <div key={i} className="rd-node">
                  <div className="rd-title">
                    <Icon name="gateway" />
                    <button className="linkish" onClick={link({ kind: r.kind ?? 'Gateway', name: r.name, namespace: gns })}>
                      {r.kind && r.kind !== 'Gateway' ? `${r.kind}: ` : 'Gateway: '}
                      {r.name}
                    </button>
                  </div>
                  <div className="rd-sub muted">Namespace: {gns}</div>
                  <div className="rd-body">
                    {obj?.spec?.gatewayClassName && <div>Classe: {obj.spec.gatewayClassName}</div>}
                    {used.slice(0, 4).map((l) => (
                      <div key={l.name}>
                        Listener <b>{l.name}</b> · {l.protocol}:{l.port}
                        {l.hostname ? ` · ${l.hostname}` : ''}
                      </div>
                    ))}
                    {used.length > 4 && <div className="muted">+{used.length - 4} listeners</div>}
                    {gw instanceof Error && <div className="muted small">Não foi possível ler o gateway: {gw.message}</div>}
                    {!data && <div className="muted small">Carregando…</div>}
                  </div>
                  <Conds list={[...programmed, ...(st?.conditions ?? [])]} />
                </div>
              )
            })}
          </div>
          <Arrow />

          {/* Rota */}
          <div className="rd-node rd-main">
            <div className="rd-title">
              <Icon name="network" /> {kind}: {route.metadata.name}
              {ns && <span className="rd-tag">{ns}</span>}
            </div>
            <div className="rd-body">
              <div>Criado: {route.metadata.creationTimestamp ? new Date(route.metadata.creationTimestamp).toLocaleString('pt-BR') : '—'}</div>
              <div title={labels.map(([k, v]) => `${k}=${v}`).join('\n')}>
                Labels: {labels.length ? labels.map(([k, v]) => `${k}=${v}`).join(', ') : '—'}
              </div>
              <div title={annotations.join('\n')}>Annotations: {annotations.length || '—'}</div>
            </div>
            <Conds list={mergedConds} />
          </div>
          <Arrow />

          {/* Regras e backends */}
          <div className="rd-row top">
            {rules.length === 0 && <div className="rd-node muted">Nenhuma regra</div>}
            {rules.map((rule, i) => {
              const backends: any[] = rule.backendRefs ?? []
              const total = backends.reduce((s, b) => s + (b.weight ?? 1), 0)
              const ms: any[] = rule.matches?.length ? rule.matches : kind === 'HTTPRoute' ? [{ path: { type: 'PathPrefix', value: '/' } }] : []
              return (
                <div key={i} className="rd-col">
                  <div className="rd-node rd-rule">
                    <div className="rd-title caps">
                      Regra {i + 1}
                      {rule.name ? ` · ${rule.name}` : ''}
                    </div>
                    <div className="rd-body">
                      {ms.map((m, j) => (
                        <div key={j} className="mono">
                          {matchText(m) || 'todas as requisições'}
                        </div>
                      ))}
                      {(rule.filters ?? []).length > 0 && <div className="muted">Filtros: {rule.filters.map((f: any) => f.type).join(', ')}</div>}
                    </div>
                  </div>
                  <Arrow />
                  <div className="rd-row top">
                    {backends.length === 0 && <div className="rd-node muted">Sem backend</div>}
                    {backends.map((b, j) => {
                      const bk = b.kind ?? 'Service'
                      const bns = b.namespace ?? ns
                      const svc = bk === 'Service' && !b.group ? data?.services.get(key(bns, b.name)) : undefined
                      const sobj = svc instanceof Error ? undefined : svc
                      const pct = total > 0 ? Math.round(((b.weight ?? 1) / total) * 100) : 0
                      const pods = sobj ? (data?.pods.get(bns ?? '') ?? []).filter((p) => matches(p.metadata.labels, sobj.spec?.selector)) : []
                      const ready = pods.filter((p) => podHealth(p) === 'ok').length
                      return (
                        <div key={j} className="rd-col">
                          <div className="rd-weight muted small">
                            peso {b.weight ?? 1} ({pct}%)
                          </div>
                          <div className="rd-node">
                            <div className="rd-title">
                              <Icon name="network" />
                              <button className="linkish" onClick={link({ kind: bk, apiVersion: bk === 'Service' ? 'v1' : undefined, name: b.name, namespace: bns })}>
                                {bk}: {b.name}
                              </button>
                            </div>
                            <div className="rd-sub muted">Namespace: {bns}</div>
                            <div className="rd-body">
                              {b.port !== undefined && <div>Porta: {b.port}</div>}
                              {sobj && <div>Tipo: {sobj.spec?.type ?? 'ClusterIP'}</div>}
                              {svc instanceof Error && svc.message !== 'carregando' && <div className="error small">Service não encontrado: {svc.message}</div>}
                            </div>
                          </div>
                          {sobj && (
                            <>
                              <Arrow />
                              <div className="rd-node rd-pods">
                                <div className="rd-title">
                                  <Icon name="workloads" /> Pods{' '}
                                  <span className={`muted small ${pods.length && ready < pods.length ? 'warn' : ''}`}>
                                    {ready}/{pods.length} prontos
                                  </span>
                                </div>
                                {pods.length === 0 ? (
                                  <div className="rd-body muted">{sobj.spec?.selector ? 'Nenhum pod com o seletor do Service' : 'Service sem seletor'}</div>
                                ) : (
                                  <div className="rd-pod-dots">
                                    {pods.slice(0, 24).map((p) => (
                                      <button
                                        key={p.metadata.uid}
                                        className={`rd-pod ${podHealth(p)}`}
                                        title={`${p.metadata.name} · ${p.status?.phase ?? ''}`}
                                        onClick={link({ kind: 'Pod', apiVersion: 'v1', name: p.metadata.name, namespace: p.metadata.namespace })}
                                      />
                                    ))}
                                    {pods.length > 24 && <span className="muted small">+{pods.length - 24}</span>}
                                  </div>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>
      <div className="rd-legend small">
        <span className="pod-chip ok">✓ True</span>
        <span className="pod-chip error">✕ False</span>
        <span className="pod-chip warn">? Unknown</span>
        <span className="rd-pod ok" /> pronto
        <span className="rd-pod warn" /> iniciando
        <span className="rd-pod error" /> com falha
      </div>
    </div>
  )
}
