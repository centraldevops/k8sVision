import { useEffect, useRef, useState } from 'react'
import type { PortForwardInfo, ResourceRef } from '@shared/api'
import { age, type KubeObject, type ResourceKind } from '@shared/resources'
import { RouteDiagram } from './RouteDiagram'
import { GatewayDetails, GatewayDiagram, GatewayProps } from './GatewayView'
import { errorText, kube } from '../util'
import { Icon, type IconName } from './icons'
import { useDialog } from './Dialog'
import { LogsView } from './LogsView'
import { ShellView } from './ShellView'
import { NodePods, NodeShellView, NodeTopPods } from './NodeViews'
import { NodePanel } from './NodePanel'
import { YamlEditor } from './YamlEditor'
import { PodHeader, PodMetrics, PodOverview, type PodAction } from './PodView'
import { JvmTab, mainOf } from './constellation/PodSidePanel'
import { detect } from '@shared/tech'

type Tab = 'resumo' | 'yaml' | 'diagrama' | 'metricas' | 'eventos' | 'logs' | 'shell' | 'pods' | 'node-shell' | 'portforward' | 'jvm'

interface Props {
  kind: ResourceKind
  object: KubeObject
  onClose(): void
  onChanged(): void
  /** Abre um pod (usado pela lista de pods do nó). */
  onOpenPod?(pod: KubeObject): void
  /** Abre outro objeto (namespace, gateway, service…) no painel de detalhe. */
  onOpenObject?(ref: ObjectLink): void
}

/** Referência a um objeto que pode ser aberto a partir de um link no resumo. */
export interface ObjectLink {
  kind: string
  apiVersion?: string
  name: string
  namespace?: string
}

export function DetailsPanel({ kind, object, onClose, onChanged, onOpenPod, onOpenObject }: Props) {
  const [tab, setTab] = useState<Tab>('resumo')
  // Pod com mais de um contêiner: o ícone de Logs ou Shell abre a lista para escolher o contêiner.
  const [podContainer, setPodContainer] = useState<{ logs?: string; shell?: string }>({})
  const [picker, setPicker] = useState<{ tab: 'logs' | 'shell'; left: number; top: number } | null>(null)
  const [obj, setObj] = useState<KubeObject>(object)
  const dialog = useDialog()
  const ref: ResourceRef = {
    apiVersion: kind.apiVersion,
    kind: kind.kind,
    name: object.metadata.name,
    namespace: object.metadata.namespace
  }
  const isPod = kind.kind === 'Pod'
  const isNode = kind.kind === 'Node'

  useEffect(() => {
    setObj(object)
    if (!isPod && (tab === 'logs' || tab === 'shell' || tab === 'metricas')) setTab('resumo')
    if (object.metadata.uid !== obj.metadata.uid) setPodContainer({})
    setPicker(null)
    if (!isNode && (tab === 'pods' || tab === 'node-shell')) setTab('resumo')
  }, [object])

  const run = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn()
      dialog.notify(label)
      onChanged()
      setObj(await kube().get(ref))
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  const doDelete = async () => {
    const ok = await dialog.confirm({
      title: `Excluir ${kind.kind}?`,
      message: `${ref.namespace ? ref.namespace + '/' : ''}${ref.name} será excluído do cluster.`,
      confirmLabel: 'Excluir',
      danger: true
    })
    if (!ok) return
    try {
      await kube().remove(ref)
      dialog.notify(`${ref.name} excluído`)
      onChanged()
      onClose()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  const doScale = async () => {
    const v = await dialog.prompt({
      title: 'Escalar réplicas',
      value: String(obj.spec?.replicas ?? 1),
      type: 'number',
      confirmLabel: 'Escalar'
    })
    if (v == null) return
    await run(`Escalado para ${v} réplica(s)`, () => kube().scale(ref, Number(v)))
  }

  const tabs: [Tab, string, IconName][] = [
    ['resumo', 'Resumo', 'info'],
    ['yaml', 'Editar', 'pencil'],
    ['eventos', 'Eventos', 'bell'],
    ...(isGatewayRoute(kind) || isGateway(kind) ? ([['diagrama', 'Diagrama', 'gateway']] as [Tab, string, IconName][]) : []),
    ...(isPod
      ? ([
          ['logs', 'Logs', 'logs'],
          ['shell', 'Shell', 'terminal']
        ] as [Tab, string, IconName][])
      : []),
    ...(isNode
      ? ([
          ['pods', 'Pods', 'workloads'],
          ['node-shell', 'Shell do nó', 'server-terminal']
        ] as [Tab, string, IconName][])
      : []),
    ...(kind.kind === 'Service' ? ([['portforward', 'Port-forward', 'portforwards']] as [Tab, string, IconName][]) : [])
  ]

  const openPicker = (t: 'logs' | 'shell', anchor: HTMLElement) => {
    const r = anchor.getBoundingClientRect()
    setPicker(picker?.tab === t ? null : { tab: t, left: r.left, top: r.bottom + 4 })
  }
  const POD_LABEL: Record<string, string> = {
    yaml: 'Editar',
    shell: 'Terminal',
    logs: 'Logs',
    metricas: 'Métricas',
    eventos: 'Eventos',
    jvm: 'JVM'
  }

  if (isNode) return <NodePanel node={object} onClose={onClose} onChanged={onChanged} onOpenPod={onOpenPod} />

  return (
    <section className={`details ${isPod ? 'is-pod' : ''}`}>
      {isPod ? (
        <>
          <PodHeader
            pod={obj}
            action={tab as PodAction}
            multi={{ shell: containerChoices(obj, false).length > 1, logs: containerChoices(obj, true).length > 1 }}
            onAction={(a, anchor) => {
              if ((a === 'shell' || a === 'logs') && anchor) return openPicker(a, anchor)
              setPicker(null)
              setTab(a)
            }}
            onClose={onClose}
            onDeleted={onClose}
            onChanged={onChanged}
          />
          {tab !== 'resumo' && (
            <div className="pod-subbar">
              <button className="linkish" onClick={() => setTab('resumo')}>
                ← Resumo do pod
              </button>
              <span className="tab-label">
                {POD_LABEL[tab]}
                {(tab === 'logs' || tab === 'shell') && podContainer[tab] ? ` · ${podContainer[tab]}` : ''}
              </span>
            </div>
          )}
        </>
      ) : (
        <>
          <header>
            <div>
              <div className="muted small">
                {kind.kind}
                {ref.namespace ? ` · ${ref.namespace}` : ''}
              </div>
              <h2>{ref.name}</h2>
            </div>
            <div className="actions">
              {kind.scalable && <button onClick={doScale}>Escalar</button>}
              {kind.restartable && <button onClick={() => run('Reinício solicitado', () => kube().restart(ref))}>Reiniciar</button>}
              {kind.kind === 'CronJob' && (
                <>
                  <button onClick={() => run('Job criado', () => kube().triggerCronJob(ref))}>Executar agora</button>
                  <button onClick={() => run(obj.spec?.suspend ? 'Retomado' : 'Suspenso', () => kube().setSuspend(ref, !obj.spec?.suspend))}>
                    {obj.spec?.suspend ? 'Retomar' : 'Suspender'}
                  </button>
                </>
              )}
              {kind.kind === 'Node' && (
                <button
                  onClick={() =>
                    run(obj.spec?.unschedulable ? 'Nó liberado' : 'Nó isolado (cordon)', () => kube().cordon(ref.name, !obj.spec?.unschedulable))
                  }
                >
                  {obj.spec?.unschedulable ? 'Uncordon' : 'Cordon'}
                </button>
              )}
              {kind.kind === 'Node' && (
                <button
                  onClick={async () => {
                    const ok = await dialog.confirm({
                      title: `Esvaziar o nó ${ref.name}?`,
                      message:
                        'O nó fica isolado (cordon) e os pods dele são removidos para irem a outros nós. Pods de DaemonSet e pods estáticos ficam. PodDisruptionBudgets são respeitados.',
                      confirmLabel: 'Esvaziar (drain)',
                      danger: true
                    })
                    if (!ok) return
                    try {
                      const r = await kube().drain(ref.name)
                      dialog.notify(
                        `Drain: ${r.evicted} pod(s) removido(s), ${r.skipped} mantido(s)` +
                          (r.failed.length ? `, ${r.failed.length} falha(s): ${r.failed[0]}` : ''),
                        r.failed.length ? 'error' : 'info'
                      )
                      onChanged()
                    } catch (err) {
                      dialog.notify(errorText(err), 'error')
                    }
                  }}
                >
                  Drain
                </button>
              )}
              <button className="danger icon-btn" onClick={doDelete} title={`Excluir ${kind.kind}`} aria-label={`Excluir ${kind.kind}`}>
                <Icon name="trash" size={16} />
              </button>
              <button className="icon" title="Fechar" onClick={onClose}>
                ✕
              </button>
            </div>
          </header>
          <div className="tabs icon-tabs" role="tablist">
            {tabs.map(([id, label, icon]) => {
              const choices = id === 'logs' ? containerChoices(obj, true) : id === 'shell' ? containerChoices(obj, false) : []
              const multi = choices.length > 1
              return (
                <button
                  key={id}
                  role="tab"
                  aria-selected={tab === id}
                  aria-label={label}
                  aria-haspopup={multi ? 'menu' : undefined}
                  title={multi ? `${label}: escolher o contêiner` : label}
                  className={tab === id ? 'active' : ''}
                  onClick={(e) => {
                    if (!multi) return setTab(id)
                    const r = e.currentTarget.getBoundingClientRect()
                    setPicker(picker?.tab === id ? null : { tab: id as 'logs' | 'shell', left: r.left, top: r.bottom + 4 })
                  }}
                >
                  <Icon name={icon} size={17} />
                  {multi && <span className="tab-caret">▾</span>}
                </button>
              )
            })}
            <span className="tab-label">
              {tabs.find(([id]) => id === tab)?.[1]}
              {(tab === 'logs' || tab === 'shell') && podContainer[tab] ? ` · ${podContainer[tab]}` : ''}
            </span>
          </div>
        </>
      )}
      {picker && (
        <ContainerPicker
          pos={picker}
          title={picker.tab === 'logs' ? 'Logs do contêiner' : 'Shell no contêiner'}
          choices={containerChoices(obj, picker.tab === 'logs')}
          current={tab === picker.tab ? podContainer[picker.tab] : undefined}
          onPick={(name) => {
            setPodContainer({ ...podContainer, [picker.tab]: name })
            setTab(picker.tab)
            setPicker(null)
          }}
          onClose={() => setPicker(null)}
        />
      )}
      <div className="tab-body">
        {tab === 'resumo' && isPod && (
          <PodOverview
            pod={obj}
            onShell={(c) => (setPodContainer({ ...podContainer, shell: c }), setTab('shell'))}
            onLogs={(c) => (setPodContainer({ ...podContainer, logs: c }), setTab('logs'))}
            onEvents={() => setTab('eventos')}
          />
        )}
        {tab === 'resumo' && !isPod && (
          <Summary
            obj={obj}
            kind={kind}
            onOpenPod={onOpenPod}
            onOpenObject={onOpenObject}
            onSaved={async () => {
              onChanged()
              setObj(await kube().get(ref))
            }}
          />
        )}
        {tab === 'yaml' && <YamlEditor refObj={ref} onSaved={onChanged} />}
        {tab === 'metricas' && isPod && <PodMetrics pod={obj} />}
        {tab === 'jvm' && isPod && <JvmTab obj={obj} main={mainOf(obj)} tech={detect(mainOf(obj), obj.metadata.name)} />}
        {tab === 'eventos' && <Events refObj={ref} />}
        {tab === 'diagrama' && isGateway(kind) && <GatewayDiagram gw={obj} apiVersion={kind.apiVersion} onOpen={onOpenObject} />}
        {tab === 'diagrama' && isGatewayRoute(kind) && <RouteDiagram route={obj} kind={kind.kind} apiVersion={kind.apiVersion} onOpen={onOpenObject} />}
        {tab === 'logs' && isPod && (
          <LogsView pod={obj} container={podContainer.logs} onContainer={(c) => setPodContainer({ ...podContainer, logs: c })} />
        )}
        {tab === 'shell' && isPod && (
          <ShellView pod={obj} container={podContainer.shell} onContainer={(c) => setPodContainer({ ...podContainer, shell: c })} />
        )}
        {tab === 'pods' && isNode && <NodePods node={ref.name} onOpenPod={onOpenPod} />}
        {tab === 'portforward' && kind.kind === 'Service' && <ServicePortForward svc={obj} />}
        {tab === 'node-shell' && isNode && <NodeShellView node={ref.name} />}
      </div>
    </section>
  )
}

function KeyValues({ data }: { data?: Record<string, string> }) {
  const entries = Object.entries(data ?? {})
  if (entries.length === 0) return <span className="muted">—</span>
  return (
    <div className="chips">
      {entries.map(([k, v]) => (
        <span key={k} className="chip" title={`${k}=${v}`}>
          {k}={v.length > 60 ? v.slice(0, 60) + '…' : v}
        </span>
      ))}
    </div>
  )
}

function Summary({
  obj,
  kind,
  onSaved,
  onOpenPod,
  onOpenObject
}: {
  obj: KubeObject
  kind: ResourceKind
  onSaved(): void
  onOpenPod?(pod: KubeObject): void
  onOpenObject?(ref: ObjectLink): void
}) {
  const ref: ResourceRef = { apiVersion: kind.apiVersion, kind: kind.kind, name: obj.metadata.name, namespace: obj.metadata.namespace }
  const m = obj.metadata
  const isRoute = isGatewayRoute(kind)
  return (
    <div className="summary">
      {kind.kind === 'Node' && <NodeTopPods node={obj} onOpenPod={onOpenPod} />}
      <dl>
        <dt>Criado</dt>
        <dd>
          {m.creationTimestamp ? new Date(m.creationTimestamp).toLocaleString('pt-BR') : '—'} ({age(m.creationTimestamp)})
        </dd>
        {m.namespace && (
          <>
            <dt>Namespace</dt>
            <dd>
              <ObjLink to={{ kind: 'Namespace', apiVersion: 'v1', name: m.namespace }} onOpen={onOpenObject} />
            </dd>
          </>
        )}
        <dt>UID</dt>
        <dd className="mono">{m.uid}</dd>
        {m.ownerReferences && (
          <>
            <dt>Controlado por</dt>
            <dd>{m.ownerReferences.map((o) => `${o.kind}/${o.name}`).join(', ')}</dd>
          </>
        )}
        <dt>Labels</dt>
        <dd>
          <KeyValues data={m.labels} />
        </dd>
        <dt>Annotations</dt>
        <dd>
          <KeyValues
            data={Object.fromEntries(Object.entries(m.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration'))}
          />
        </dd>
        {isRoute && <RouteProps route={obj} kind={kind.kind} />}
        {isGateway(kind) && <GatewayProps gw={obj} onOpen={onOpenObject} />}
      </dl>
      {kind.kind === 'Secret' && <SecretData secret={obj} refObj={ref} onSaved={onSaved} />}
      {kind.kind === 'ConfigMap' && <ConfigMapData cm={obj} />}
      {isRoute && <RouteDetails route={obj} kind={kind.kind} onOpen={onOpenObject} />}
      {isGateway(kind) && <GatewayDetails gw={obj} onOpen={onOpenObject} />}
      {Array.isArray(obj.status?.conditions) && !isGateway(kind) && (
        <>
          <h3>Condições</h3>
          <table className="compact">
            <thead>
              <tr>
                <th>Tipo</th>
                <th>Status</th>
                <th>Motivo</th>
                <th>Mensagem</th>
              </tr>
            </thead>
            <tbody>
              {obj.status.conditions.map((c: any) => (
                <tr key={c.type}>
                  <td>{c.type}</td>
                  <td className={c.status === 'True' ? 'ok' : 'warn'}>{c.status}</td>
                  <td>{c.reason}</td>
                  <td>{c.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  )
}

// ---- Rotas da Gateway API (HTTPRoute, GRPCRoute, TLSRoute, TCPRoute, UDPRoute) ----

const ROUTE_KINDS = ['HTTPRoute', 'GRPCRoute', 'TLSRoute', 'TCPRoute', 'UDPRoute']
const isGateway = (kind: ResourceKind) => kind.kind === 'Gateway' && kind.apiVersion.startsWith('gateway.networking.')
const isGatewayRoute = (kind: ResourceKind) => ROUTE_KINDS.includes(kind.kind) && kind.apiVersion.startsWith('gateway.networking.')
/** Ordem de exibição das condições: as principais primeiro. */
const ROUTE_CONDS = ['Accepted', 'ResolvedRefs']
const condOrder = (t: string) => {
  const i = ROUTE_CONDS.indexOf(t)
  return i < 0 ? 99 : i
}
const condTone = (status?: string) => (status === 'True' ? 'ok' : status === 'False' ? 'error' : 'warn')

/** Link para outro objeto; sem onOpen vira texto simples. */
function ObjLink({ to, label, onOpen }: { to: ObjectLink; label?: string; onOpen?(ref: ObjectLink): void }) {
  const text = label ?? to.name
  if (!onOpen) return <>{text}</>
  return (
    <button className="linkish" title={`Abrir ${to.kind} ${to.name}`} onClick={() => onOpen(to)}>
      {text}
    </button>
  )
}

function CondChips({ conds }: { conds: any[] }) {
  if (conds.length === 0) return <span className="muted">—</span>
  return (
    <span className="pod-chips flush">
      {conds.map((c: any) => (
        <span key={c.type} className={`pod-chip ${condTone(c.status)}`} title={[c.status, c.reason, c.message].filter(Boolean).join(' · ')}>
          {c.status === 'True' ? '✓' : c.status === 'False' ? '✕' : '?'} {c.type}
        </span>
      ))}
    </span>
  )
}

/**
 * Junta as condições de todos os gateways: uma condição só fica verde se for True em todos;
 * se algum gateway tiver False, ela fica vermelha.
 */
function mergedConds(route: KubeObject): any[] {
  const by = new Map<string, any>()
  for (const p of route.status?.parents ?? []) {
    for (const c of p.conditions ?? []) {
      const prev = by.get(c.type)
      const rank = (s?: string) => (s === 'False' ? 2 : s === 'True' ? 0 : 1)
      if (!prev || rank(c.status) > rank(prev.status)) by.set(c.type, c)
    }
  }
  return [...by.values()].sort((a, b) => condOrder(a.type) - condOrder(b.type))
}

/** Hostnames e condições, como linhas extras da lista de propriedades. */
function RouteProps({ route, kind }: { route: KubeObject; kind: string }) {
  const hosts: string[] = route.spec?.hostnames ?? []
  return (
    <>
      {ROUTE_HOSTS.has(kind) ? (
        <>
          <dt>Hostnames</dt>
          <dd>{hosts.length ? hosts.map((h) => <div key={h}>{h}</div>) : <span className="muted">Todos os do gateway</span>}</dd>
        </>
      ) : null}
      <dt>Condições</dt>
      <dd>
        <CondChips conds={mergedConds(route)} />
      </dd>
    </>
  )
}
const ROUTE_HOSTS = new Set(['HTTPRoute', 'GRPCRoute', 'TLSRoute'])

const refKey = (r: any) => `${r.group ?? ''}|${r.kind ?? 'Gateway'}|${r.namespace ?? ''}|${r.name}|${r.sectionName ?? ''}|${r.port ?? ''}`

function matchText(m: any): string {
  const parts: string[] = []
  if (m.path) parts.push(`${m.path.type ?? 'PathPrefix'}:${m.path.value ?? '/'}`)
  if (m.method && typeof m.method === 'string') parts.push(`método ${m.method}`)
  if (m.method && typeof m.method === 'object') parts.push(`${m.method.service ?? '*'}/${m.method.method ?? '*'}`)
  for (const h of m.headers ?? []) parts.push(`header ${h.name}${h.type === 'RegularExpression' ? ' ~ ' : '='}${h.value}`)
  for (const q of m.queryParams ?? []) parts.push(`query ${q.name}${q.type === 'RegularExpression' ? ' ~ ' : '='}${q.value}`)
  return parts.join(' · ') || 'todas as requisições'
}

/** Gateways (parentRefs) com o estado de cada um, e as regras com correspondências e backends. */
function RouteDetails({ route, kind, onOpen }: { route: KubeObject; kind: string; onOpen?(ref: ObjectLink): void }) {
  const ns = route.metadata.namespace
  const refs: any[] = route.spec?.parentRefs ?? []
  const statusBy = new Map<string, any>()
  for (const p of route.status?.parents ?? []) statusBy.set(refKey({ ...p.parentRef, namespace: p.parentRef?.namespace ?? ns }), p)
  const rules: any[] = route.spec?.rules ?? []
  const problems = (route.status?.parents ?? []).flatMap((p: any) =>
    (p.conditions ?? []).filter((c: any) => c.status !== 'True').map((c: any) => ({ gw: p.parentRef?.name, ...c }))
  )
  const hasMatches = kind === 'HTTPRoute' || kind === 'GRPCRoute'

  return (
    <>
      <h3>Gateways (parent refs)</h3>
      {refs.length === 0 ? (
        <div className="muted small">A rota não aponta para nenhum gateway.</div>
      ) : (
        <table className="compact">
          <thead>
            <tr>
              <th>Nome</th>
              <th>Namespace</th>
              <th>Seção</th>
              <th>Porta</th>
              <th>Condições</th>
            </tr>
          </thead>
          <tbody>
            {refs.map((r, i) => {
              const rns = r.namespace ?? ns
              const st = statusBy.get(refKey({ ...r, namespace: rns }))
              const kindName = r.kind ?? 'Gateway'
              return (
                <tr key={i}>
                  <td>
                    {kindName !== 'Gateway' && <span className="muted">{kindName} </span>}
                    <ObjLink to={{ kind: kindName, name: r.name, namespace: rns }} onOpen={onOpen} />
                  </td>
                  <td>{rns ?? '—'}</td>
                  <td>{r.sectionName ?? '—'}</td>
                  <td>{r.port ?? '—'}</td>
                  <td>
                    {st ? (
                      <CondChips conds={[...(st.conditions ?? [])].sort((a: any, b: any) => condOrder(a.type) - condOrder(b.type))} />
                    ) : (
                      <span className="muted">Sem status deste gateway</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {problems.length > 0 && (
        <div className="route-problems">
          {problems.map((c: any, i: number) => (
            <div key={i} className={condTone(c.status)}>
              <b>
                {c.gw} · {c.type}={c.status}
              </b>
              {c.reason ? ` · ${c.reason}` : ''}
              {c.message ? `: ${c.message}` : ''}
            </div>
          ))}
        </div>
      )}

      <h3>Regras</h3>
      {rules.length === 0 && <div className="muted small">Nenhuma regra.</div>}
      {rules.map((rule, i) => {
        const backends: any[] = rule.backendRefs ?? []
        const filters: any[] = rule.filters ?? []
        return (
          <div key={i} className="route-rule">
            <div className="route-rule-title caps">
              Regra {i + 1}
              {rule.name ? <span className="muted"> · {rule.name}</span> : null}
            </div>
            <dl>
              {hasMatches && (
                <>
                  <dt>Correspondências</dt>
                  <dd>
                    {(rule.matches?.length ? rule.matches : [{ path: { type: 'PathPrefix', value: '/' } }]).map((m: any, j: number) => (
                      <div key={j} className="mono">
                        {matchText(m)}
                      </div>
                    ))}
                  </dd>
                </>
              )}
              {filters.length > 0 && (
                <>
                  <dt>Filtros</dt>
                  <dd>
                    {filters.map((f, j) => (
                      <div key={j}>{f.type}</div>
                    ))}
                  </dd>
                </>
              )}
              {rule.timeouts && (
                <>
                  <dt>Timeouts</dt>
                  <dd className="mono">
                    {Object.entries(rule.timeouts)
                      .map(([k, v]) => `${k}=${v}`)
                      .join(' · ')}
                  </dd>
                </>
              )}
              <dt>Backends</dt>
              <dd>
                {backends.length === 0 && <span className="muted">Nenhum backend</span>}
                {backends.map((b, j) => {
                  const bk = b.kind ?? 'Service'
                  const bns = b.namespace ?? ns
                  return (
                    <div key={j}>
                      {bk !== 'Service' && <span className="muted">{bk} </span>}
                      <ObjLink to={{ kind: bk, apiVersion: bk === 'Service' && !b.group ? 'v1' : undefined, name: b.name, namespace: bns }} onOpen={onOpen} />
                      {b.namespace && b.namespace !== ns ? <span className="muted"> ({b.namespace})</span> : null}
                      {b.port !== undefined ? `:${b.port}` : ''}
                      <span className="muted"> (peso {b.weight ?? 1})</span>
                    </div>
                  )
                })}
              </dd>
            </dl>
          </div>
        )
      })}
    </>
  )
}

/** Decodifica base64 como UTF-8; devolve null quando o conteúdo é binário (não dá para editar como texto). */
function decodeText(v: string): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(v), (c) => c.charCodeAt(0)))
  } catch {
    return null
  }
}

function encodeBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/**
 * Dados do Secret: cada chave tem um campo de texto. Com o olho aberto o campo mostra o valor
 * decodificado e pode ser editado; fechado, mostra o mesmo valor em base64, como fica no cluster.
 * Os valores nunca vão para logs nem notificações.
 */
function SecretData({ secret, refObj, onSaved }: { secret: KubeObject; refObj: ResourceRef; onSaved(): void }) {
  const dialog = useDialog()
  const original = secret.data ?? {}
  const keys = Object.keys(original)
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  // Outro Secret (ou nova versão do mesmo) descarta o que não foi salvo.
  useEffect(() => {
    setShown({})
    setEdits({})
  }, [secret.metadata.uid, secret.metadata.resourceVersion])

  const changed = keys.filter((k) => edits[k] !== undefined && encodeBase64(edits[k]) !== original[k])

  const save = async () => {
    const ok = await dialog.confirm({
      title: 'Salvar Secret',
      message: `Gravar ${changed.length === 1 ? 'a chave ' + changed[0] : changed.length + ' chaves'} em ${secret.metadata.name}? Pods que já leram o valor só veem a mudança ao reiniciar.`,
      confirmLabel: 'Salvar'
    })
    if (!ok) return
    setSaving(true)
    try {
      const current = await kube().get(refObj)
      const data = { ...(current.data ?? {}) }
      for (const k of changed) data[k] = encodeBase64(edits[k])
      await kube().applyYaml(JSON.stringify({ ...current, data }))
      dialog.notify('Secret salvo')
      onSaved()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <h3>Dados</h3>
      {keys.length === 0 && <div className="muted">Sem dados</div>}
      <div className="secret-data">
        {keys.map((k) => {
          const plain = edits[k] ?? decodeText(original[k])
          const binary = plain === null
          const open = shown[k] && !binary
          const value = open ? plain! : edits[k] !== undefined ? encodeBase64(edits[k]) : original[k]
          return (
            <div key={k} className="secret-row">
              <div className="secret-key">
                <strong>{k}</strong>
                {changed.includes(k) && <span className="secret-dirty">alterado</span>}
                {binary ? (
                  <span className="muted small">binário (só base64)</span>
                ) : (
                  <button
                    className="icon-btn"
                    title={open ? 'Mostrar em base64' : 'Mostrar e editar o valor'}
                    aria-label={open ? 'Mostrar em base64' : 'Mostrar e editar o valor'}
                    onClick={() => setShown({ ...shown, [k]: !open })}
                  >
                    <Icon name={open ? 'eye' : 'eye-off'} />
                  </button>
                )}
              </div>
              <textarea
                className={`mono small secret-value${open ? '' : ' encoded'}`}
                value={value}
                readOnly={!open}
                spellCheck={false}
                autoComplete="off"
                rows={Math.min(8, Math.max(1, value.split('\n').length))}
                onChange={(e) => setEdits({ ...edits, [k]: e.target.value })}
              />
            </div>
          )
        })}
      </div>
      {keys.length > 0 && (
        <div className="secret-actions">
          {changed.length > 0 && (
            <button className="link" disabled={saving} onClick={() => setEdits({})}>
              Descartar
            </button>
          )}
          <button className="primary" disabled={changed.length === 0 || saving} onClick={save}>
            {saving ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      )}
    </>
  )
}

function ConfigMapData({ cm }: { cm: KubeObject }) {
  return (
    <>
      <h3>Dados</h3>
      {Object.entries<string>(cm.data ?? {}).map(([k, v]) => (
        <div key={k} className="card">
          <div className="card-title">
            <strong>{k}</strong>
          </div>
          <pre className="mono small">{v}</pre>
        </div>
      ))}
    </>
  )
}

function Events({ refObj }: { refObj: ResourceRef }) {
  const [events, setEvents] = useState<KubeObject[] | null>(null)
  const [error, setError] = useState<string>()
  useEffect(() => {
    kube()
      .eventsFor(refObj)
      .then(setEvents)
      .catch((e) => setError(errorText(e)))
  }, [refObj.name, refObj.namespace, refObj.kind])
  if (error) return <div className="error-box">{error}</div>
  if (!events) return <div className="muted pad">Carregando…</div>
  if (events.length === 0) return <div className="muted pad">Nenhum evento recente</div>
  return (
    <table className="compact">
      <thead>
        <tr>
          <th>Tipo</th>
          <th>Motivo</th>
          <th>Mensagem</th>
          <th>Vezes</th>
          <th>Visto</th>
        </tr>
      </thead>
      <tbody>
        {events.map((e) => (
          <tr key={e.metadata.uid}>
            <td className={e.type === 'Warning' ? 'warn' : ''}>{e.type}</td>
            <td>
              {e.reason}
              {e.k8svisionSaved && (
                <span className="ev-saved" title="Este evento já saiu do cluster; o K8sVision guardou quando ele aconteceu">
                  guardado
                </span>
              )}
            </td>
            <td>{e.message}</td>
            <td>{e.count ?? 1}</td>
            <td>{age(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Aba de port-forward de um Service: uma linha por porta, com início, abrir no navegador e parar. */
function ServicePortForward({ svc }: { svc: KubeObject }) {
  const dialog = useDialog()
  const ns = svc.metadata.namespace!
  const name = svc.metadata.name
  const ports: { name?: string; port: number; targetPort?: number | string; protocol?: string }[] = svc.spec?.ports ?? []
  const [active, setActive] = useState<PortForwardInfo[]>([])
  const [local, setLocal] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState<number>()
  const load = () =>
    kube()
      .listPortForwards()
      .then((l) => setActive(l.filter((p) => p.service === name && p.namespace === ns)))
      .catch(() => undefined)
  useEffect(() => {
    void load()
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [ns, name])

  const noSelector = !svc.spec?.selector || Object.keys(svc.spec.selector).length === 0
  const start = async (port: number, open: boolean) => {
    setBusy(port)
    try {
      const v = local[port]
      const pf = await kube().startServicePortForward({ namespace: ns, service: name, port, localPort: v ? Number(v) : undefined })
      dialog.notify(`Encaminhando localhost:${pf.localPort} → service/${name}:${port}`)
      if (open) void kube().openExternal(`http://localhost:${pf.localPort}`)
      await load()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <div className="svc-pf">
      <p className="muted small">
        Abre uma porta no seu computador (127.0.0.1) que leva até um pod pronto deste Service. O encaminhamento fica ativo até você parar ou fechar o
        app, e também aparece em Rede › Port-forwards.
      </p>
      {svc.spec?.type === 'ExternalName' && <div className="hint">Service do tipo ExternalName não tem pods: não dá para fazer port-forward.</div>}
      {noSelector && svc.spec?.type !== 'ExternalName' && (
        <div className="hint">Este Service não tem selector, então não há pods para encaminhar.</div>
      )}
      <table className="compact">
        <thead>
          <tr>
            <th>Porta</th>
            <th>Destino no pod</th>
            <th>Porta local</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {ports.map((p) => {
            const on = active.filter((a) => a.servicePort === p.port)
            const tcp = (p.protocol ?? 'TCP') === 'TCP'
            return (
              <tr key={p.port}>
                <td>
                  <b>{p.port}</b>/{p.protocol ?? 'TCP'} {p.name && <span className="muted">({p.name})</span>}
                </td>
                <td className="mono">{p.targetPort ?? p.port}</td>
                <td>
                  {on.length ? (
                    on.map((a) => (
                      <div key={a.id} className="pf-on">
                        <span className="dot-on" />
                        <button
                          className="link"
                          onClick={() => void kube().openExternal(`http://localhost:${a.localPort}`)}
                          title="Abrir no navegador"
                        >
                          localhost:{a.localPort}
                        </button>
                        <button
                          className="icon-btn"
                          title="Copiar endereço"
                          onClick={() => void navigator.clipboard.writeText(`localhost:${a.localPort}`).then(() => dialog.notify('Endereço copiado'))}
                        >
                          ⎘
                        </button>
                        <span className="muted small">via {a.pod}</span>
                      </div>
                    ))
                  ) : (
                    <input
                      className="pf-port"
                      type="number"
                      placeholder="automática"
                      value={local[p.port] ?? ''}
                      onChange={(e) => setLocal({ ...local, [p.port]: e.target.value })}
                      disabled={!tcp || noSelector}
                    />
                  )}
                </td>
                <td className="pf-actions">
                  {on.length ? (
                    on.map((a) => (
                      <button key={a.id} className="danger" onClick={() => void kube().stopPortForward(a.id).then(load)}>
                        Parar
                      </button>
                    ))
                  ) : (
                    <>
                      <button disabled={!tcp || noSelector || busy === p.port} onClick={() => void start(p.port, false)}>
                        Iniciar
                      </button>
                      <button className="primary" disabled={!tcp || noSelector || busy === p.port} onClick={() => void start(p.port, true)}>
                        Iniciar e abrir ↗
                      </button>
                    </>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {ports.some((p) => (p.protocol ?? 'TCP') !== 'TCP') && (
        <p className="muted small">Portas UDP não podem ser encaminhadas (o Kubernetes só encaminha TCP).</p>
      )}
    </div>
  )
}

interface ContainerChoice {
  name: string
  init: boolean
  state: 'ok' | 'warn' | 'error' | 'done'
  detail: string
}

/** Contêineres do pod com o estado de cada um (para o quadradinho colorido da lista). */
function containerChoices(pod: KubeObject, withInit: boolean): ContainerChoice[] {
  const st = new Map<string, any>(
    [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])].map((x: any) => [x.name, x])
  )
  const list = [
    ...(withInit ? (pod.spec?.initContainers ?? []).map((c: any) => ({ c, init: true })) : []),
    ...(pod.spec?.containers ?? []).map((c: any) => ({ c, init: false }))
  ]
  return list.map(({ c, init }) => {
    const s = st.get(c.name)
    let state: ContainerChoice['state'] = 'warn'
    let detail = 'Aguardando'
    if (s?.state?.running) {
      state = s.ready || init ? 'ok' : 'warn'
      detail = s.ready || init ? 'Rodando' : 'Rodando, não pronto'
    } else if (s?.state?.terminated) {
      const t = s.state.terminated
      state = t.exitCode === 0 ? 'done' : 'error'
      detail = t.exitCode === 0 ? 'Concluído' : `Encerrado (${t.reason ?? 'código ' + t.exitCode})`
    } else if (s?.state?.waiting) {
      const w = s.state.waiting.reason ?? 'Aguardando'
      state = /CrashLoop|Err|BackOff|Invalid/i.test(w) ? 'error' : 'warn'
      detail = w
    }
    return { name: c.name, init, state, detail }
  })
}

function ContainerPicker({
  pos,
  title,
  choices,
  current,
  onPick,
  onClose
}: {
  pos: { left: number; top: number }
  title: string
  choices: ContainerChoice[]
  current?: string
  onPick(name: string): void
  onClose(): void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (!ref.current?.contains(t) && !t.closest('[aria-haspopup="menu"]')) onClose()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus()
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [])
  return (
    <div ref={ref} className="menu container-picker" role="menu" style={{ left: Math.min(pos.left, window.innerWidth - 280), top: pos.top }}>
      <div className="menu-note">{title}</div>
      {choices.map((c) => (
        <button key={c.name} role="menuitem" className={c.name === current ? 'current' : ''} title={c.detail} onClick={() => onPick(c.name)}>
          <span className={`ctr-dot ${c.state}`} aria-hidden="true" />
          <span className="ellipsis">{c.name}</span>
          {c.init && <span className="ctr-tag">init</span>}
          <span className="ctr-detail">{c.detail}</span>
        </button>
      ))}
    </div>
  )
}
