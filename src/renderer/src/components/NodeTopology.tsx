import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { age, phaseTone, podPhase, type KubeObject } from '@shared/resources'
import { errorText, formatBytes, formatCores, kube, parseCpu, parseMemory } from '../util'
import { useDialog } from './Dialog'
import { DescribeBody } from './constellation/DescribeModal'

/**
 * Topologia dos nós, abaixo da tabela de Nós, em duas camadas: em cima o plano de controle
 * (os nós control-plane, ou um cartão quando o provedor gerencia o plano, como AKS, EKS e GKE),
 * embaixo os nós de trabalho agrupados por node pool ou zona. Tudo vem do cluster
 * (nós, metrics-server e pods); sem métrica, o valor aparece como "n/d".
 */

type Tone = 'normal' | 'warning' | 'overloaded'
type Use = { cpu: number; memory: number }
type GroupBy = 'pool' | 'zone' | 'none'

const POLL_MS = 10000
export const NODE_INSPECT_EVENT = 'k8svision:node-inspect'
const MAX_CELLS = 72
const COLS = 6
/** Acima disto, a visão automática usa racks compactos (sem a grade de pods). */
const COMPACT_OVER = 12

const isReady = (n: KubeObject) => (n.status?.conditions ?? []).find((c: any) => c.type === 'Ready')?.status === 'True'
const pressures = (n: KubeObject): string[] =>
  (n.status?.conditions ?? []).filter((c: any) => c.type !== 'Ready' && c.status === 'True').map((c: any) => c.type)
const roles = (n: KubeObject) =>
  Object.keys(n.metadata.labels ?? {})
    .filter((k) => k.startsWith('node-role.kubernetes.io/'))
    .map((k) => k.slice('node-role.kubernetes.io/'.length) || 'node')
const CP_KEYS = ['node-role.kubernetes.io/control-plane', 'node-role.kubernetes.io/master']
const isControlPlane = (n: KubeObject) =>
  roles(n).some((r) => r === 'control-plane' || r === 'master' || r === 'controlplane' || r === 'etcd') ||
  (n.spec?.taints ?? []).some((t: any) => CP_KEYS.includes(t.key))
const internalIp = (n: KubeObject) => (n.status?.addresses ?? []).find((a: any) => a.type === 'InternalIP')?.address ?? ''
const label = (n: KubeObject, keys: string[]) => {
  const l = n.metadata.labels ?? {}
  for (const k of keys) if (l[k]) return l[k]
  return undefined
}
const POOL_KEYS = [
  'kubernetes.azure.com/agentpool', 'agentpool',
  'eks.amazonaws.com/nodegroup', 'alpha.eksctl.io/nodegroup-name', 'karpenter.sh/nodepool', 'karpenter.sh/provisioner-name',
  'cloud.google.com/gke-nodepool', 'doks.digitalocean.com/node-pool', 'node.kubernetes.io/pool', 'nodepool', 'node-pool', 'pool'
]
const ZONE_KEYS = ['topology.kubernetes.io/zone', 'failure-domain.beta.kubernetes.io/zone']
const poolOf = (n: KubeObject) => label(n, POOL_KEYS)
const zoneOf = (n: KubeObject) => label(n, ZONE_KEYS)
const instanceOf = (n: KubeObject) => label(n, ['node.kubernetes.io/instance-type', 'beta.kubernetes.io/instance-type'])

interface Provider {
  id: 'aks' | 'eks' | 'gke' | 'oke' | 'doks' | 'cloud' | 'onprem'
  name: string
  managed: boolean
  vendor?: string
}

/** Reconhece o provedor pelo providerID e pelos labels que cada nuvem põe nos nós. */
function detectProvider(nodes: KubeObject[]): Provider {
  const pid = nodes.map((n) => String(n.spec?.providerID ?? '')).find(Boolean) ?? ''
  const keys = new Set(nodes.flatMap((n) => Object.keys(n.metadata.labels ?? {})))
  const has = (p: string) => [...keys].some((k) => k.startsWith(p))
  if (has('kubernetes.azure.com/')) return { id: 'aks', name: 'AKS', managed: true, vendor: 'Azure' }
  if (has('eks.amazonaws.com/')) return { id: 'eks', name: 'EKS', managed: true, vendor: 'AWS' }
  if (has('cloud.google.com/gke')) return { id: 'gke', name: 'GKE', managed: true, vendor: 'Google Cloud' }
  if (has('oci.oraclecloud.com/')) return { id: 'oke', name: 'OKE', managed: true, vendor: 'Oracle Cloud' }
  if (has('doks.digitalocean.com/')) return { id: 'doks', name: 'DOKS', managed: true, vendor: 'DigitalOcean' }
  if (/^(azure|aws|gce|oci|digitalocean|openstack|vsphere):\/\//.test(pid)) {
    const v = pid.split(':')[0]
    const names: Record<string, string> = { azure: 'Azure', aws: 'AWS', gce: 'Google Cloud', oci: 'Oracle Cloud', digitalocean: 'DigitalOcean', openstack: 'OpenStack', vsphere: 'vSphere' }
    return { id: 'cloud', name: names[v] ?? v, managed: false, vendor: names[v] }
  }
  return { id: 'onprem', name: 'On-premise', managed: false }
}

interface NodeView {
  node: KubeObject
  name: string
  short: string
  cp: boolean
  cpuCap: number
  memCap: number
  podCap: number
  cpu?: number
  mem?: number
  pods: KubeObject[]
  tone: Tone
  reasons: string[]
}

interface Group {
  key: string
  title: string
  sub?: string
  nodes: NodeView[]
  tone: Tone
  load: number
}

function toneOf(ready: boolean, press: string[], cpu?: number, mem?: number): { tone: Tone; reasons: string[] } {
  const reasons: string[] = []
  if (!ready) reasons.push('Nó fora de Ready')
  reasons.push(...press)
  if (cpu != null && cpu >= 0.85) reasons.push(`CPU em ${Math.round(cpu * 100)}%`)
  if (mem != null && mem >= 0.85) reasons.push(`Memória em ${Math.round(mem * 100)}%`)
  if (reasons.length) return { tone: 'overloaded', reasons }
  if (cpu != null && cpu >= 0.65) reasons.push(`CPU em ${Math.round(cpu * 100)}%`)
  if (mem != null && mem >= 0.65) reasons.push(`Memória em ${Math.round(mem * 100)}%`)
  return { tone: reasons.length ? 'warning' : 'normal', reasons }
}

const worst = (ts: Tone[]): Tone => (ts.includes('overloaded') ? 'overloaded' : ts.includes('warning') ? 'warning' : 'normal')

/** Tira o prefixo comum dos nomes ("cluster-a-w01", "cluster-a-w02" → "w01", "w02"). */
function shortNames(names: string[]): (n: string) => string {
  if (names.length < 2) return (n) => n
  let p = names[0]
  for (const n of names) while (!n.startsWith(p)) p = p.slice(0, -1)
  let cut = p.lastIndexOf('-') + 1
  // Não reduz a só um número ("demo-cp-1" → "cp-1", não "1").
  while (cut > 0 && names.some((n) => /^\d+$/.test(n.slice(cut)))) cut = p.lastIndexOf('-', cut - 2) + 1
  return cut > 0 ? (n) => n.slice(cut) || n : (n) => n
}

const pct = (f?: number) => (f == null ? 'n/d' : `${Math.round(f * 100)}%`)
const avg = (xs: (number | undefined)[]) => {
  const v = xs.filter((x): x is number => x != null)
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined
}

export function NodeTopology({ onOpenNode, onOpenPod }: { onOpenNode(node: KubeObject): void; onOpenPod(pod: KubeObject): void }) {
  const [nodes, setNodes] = useState<KubeObject[]>()
  const [use, setUse] = useState<Map<string, Use>>(new Map())
  const [pods, setPods] = useState<KubeObject[]>([])
  const [error, setError] = useState<string>()
  const [live, setLive] = useState(true)
  const [tick, setTick] = useState(0)
  const [at, setAt] = useState<number>()
  const [inspect, setInspect] = useState<string>()
  const [tip, setTip] = useState<{ x: number; y: number; pod: KubeObject; node: string }>()

  useEffect(() => {
    if (!live && tick === 0) return
    let alive = true
    const load = async () => {
      try {
        const [ns, m, ps] = await Promise.all([
          kube().list('v1', 'Node'),
          kube().nodeMetrics().catch(() => []),
          kube().list('v1', 'Pod').catch(() => [] as KubeObject[])
        ])
        if (!alive) return
        setNodes(ns)
        setUse(new Map(m.map((x) => [x.name, { cpu: x.cpu, memory: x.memory }])))
        setPods(ps)
        setAt(Date.now())
        setError(undefined)
      } catch (err) {
        if (alive) setError(errorText(err))
      }
    }
    void load()
    const t = live ? setInterval(load, POLL_MS) : undefined
    return () => {
      alive = false
      if (t) clearInterval(t)
    }
  }, [live, tick])
  const reload = useCallback(() => setTick((t) => t + 1), [])

  // Avisa a tabela de Nós qual nó está aberto na gaveta, para destacar a linha.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(NODE_INSPECT_EVENT, { detail: inspect }))
  }, [inspect])
  useEffect(() => () => void window.dispatchEvent(new CustomEvent(NODE_INSPECT_EVENT, { detail: undefined })), [])

  const provider = useMemo(() => detectProvider(nodes ?? []), [nodes])

  const all = useMemo<NodeView[]>(() => {
    if (!nodes) return []
    const sorted = nodes.slice().sort((a, b) => a.metadata.name.localeCompare(b.metadata.name))
    const short = shortNames(sorted.map((n) => n.metadata.name))
    const byNode = new Map<string, KubeObject[]>()
    for (const p of pods) {
      const nn = p.spec?.nodeName
      if (!nn || p.status?.phase === 'Succeeded') continue
      const l = byNode.get(nn) ?? []
      l.push(p)
      byNode.set(nn, l)
    }
    return sorted.map((n) => {
      const name = n.metadata.name
      const cpuCap = parseCpu(n.status?.allocatable?.cpu) ?? 0
      const memCap = parseMemory(n.status?.allocatable?.memory) ?? 0
      const u = use.get(name)
      const cpu = u && cpuCap > 0 ? u.cpu / cpuCap : undefined
      const mem = u && memCap > 0 ? u.memory / memCap : undefined
      const list = (byNode.get(name) ?? []).sort((a, b) => a.metadata.name.localeCompare(b.metadata.name))
      return {
        node: n, name, short: short(name), cp: isControlPlane(n), cpuCap, memCap,
        podCap: Number(n.status?.allocatable?.pods ?? 0),
        cpu, mem, pods: list,
        ...toneOf(isReady(n), pressures(n), cpu, mem)
      }
    })
  }, [nodes, use, pods])

  const cps = all.filter((v) => v.cp)
  const workerAll = all.filter((v) => !v.cp)
  // Agrupamento automático: por node pool quando os nós têm esse label (AKS, EKS, GKE, Karpenter),
  // senão por zona quando há mais de uma, senão um bloco só.
  const by: GroupBy = workerAll.some((v) => poolOf(v.node))
    ? 'pool'
    : new Set(workerAll.map((v) => zoneOf(v.node)).filter(Boolean)).size > 1
      ? 'zone'
      : 'none'

  const groups = useMemo<Group[]>(() => {
    const ws = workerAll
    const keyOf = (v: NodeView) => (by === 'pool' ? poolOf(v.node) : by === 'zone' ? zoneOf(v.node) : undefined) ?? (by === 'none' ? 'workers' : '—')
    const map = new Map<string, NodeView[]>()
    for (const v of ws) {
      const k = keyOf(v)
      map.set(k, [...(map.get(k) ?? []), v])
    }
    return [...map.entries()]
      .sort(([a], [b]) => (a === '—' ? 1 : b === '—' ? -1 : a.localeCompare(b, undefined, { numeric: true })))
      .map(([k, list]) => {
        const zones = [...new Set(list.map((v) => zoneOf(v.node)).filter(Boolean))]
        const types = [...new Set(list.map((v) => instanceOf(v.node)).filter(Boolean))]
        const title = by === 'none' ? 'Nós de trabalho' : k === '—' ? (by === 'pool' ? 'Sem pool' : 'Sem zona') : k
        const sub = [by !== 'zone' && zones.length ? `zona ${zones.join(', ')}` : '', types.length === 1 ? types[0] : types.length > 1 ? `${types.length} tipos de VM` : '']
          .filter(Boolean)
          .join(' · ')
        return {
          key: k, title, sub: sub || undefined, nodes: list,
          tone: worst(list.map((v) => v.tone)),
          load: Math.max(avg(list.map((v) => v.cpu)) ?? 0, avg(list.map((v) => v.mem)) ?? 0)
        }
      })
  }, [all, by])

  // Nome curto por bloco: o prefixo comum muda de pool para pool (ex.: "aks-apps-1234-vmss000004" → "vmss000004").
  const shortMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const list of [cps, ...groups.map((g) => g.nodes)]) {
      const f = shortNames(list.map((v) => v.name))
      for (const v of list) m.set(v.name, f(v.name))
    }
    return m
  }, [cps.map((v) => v.name).join(), groups])
  const workerCount = groups.reduce((n, g) => n + g.nodes.length, 0)
  const compact = workerCount > COMPACT_OVER

  // Posições reais dos blocos, para os cabos ligarem cada control-plane ao barramento e o barramento a cada grupo.
  const stageRef = useRef<HTMLDivElement>(null)
  const [wires, setWires] = useState<{ w: number; h: number; top: { x: number; y: number }[]; down: { x: number; y: number; key: string }[]; hub: { x: number; y: number } } | undefined>()
  const layoutKey = `${cps.map((v) => v.name).join()}|${groups.map((g) => `${g.key}:${g.nodes.length}`).join()}|${compact}|${provider.id}`
  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const measure = () => {
      const base = stage.getBoundingClientRect()
      const rel = (el: Element) => {
        const r = el.getBoundingClientRect()
        return { x: r.left - base.left + r.width / 2, top: r.top - base.top, bottom: r.bottom - base.top }
      }
      const tops = [...stage.querySelectorAll('.nt-tier.cp .nt-rack, .nt-tier.cp .nt-managed')].map(rel)
      const downs = [...stage.querySelectorAll<HTMLElement>('.nt-group')].map((el) => ({ ...rel(el), key: el.dataset.key ?? '' }))
      const hubEl = stage.querySelector('.nt-hub')
      if (!hubEl || !downs.length) return setWires(undefined)
      const hub = rel(hubEl)
      setWires({
        w: stage.offsetWidth,
        h: stage.offsetHeight,
        top: tops.map((t) => ({ x: t.x, y: t.bottom })),
        down: downs.map((d) => ({ x: d.x, y: d.top, key: d.key })),
        hub: { x: hub.x, y: hub.bottom }
      })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(stage)
    return () => ro.disconnect()
  }, [layoutKey])

  const noMetrics = nodes && nodes.length > 0 && use.size === 0
  const current = all.find((v) => v.name === inspect)
  const onTip = (short: string) => (e: React.MouseEvent, pod?: KubeObject) => setTip(pod ? { x: e.clientX, y: e.clientY, pod, node: short } : undefined)
  const rack = (nv: NodeView, i: number) => {
    const v = { ...nv, short: shortMap.get(nv.name) ?? nv.short }
    return (
    <Rack key={v.name} v={v} index={i} compact={compact && !v.cp} selected={inspect === v.name} onOpen={() => setInspect(v.name)} onPod={onOpenPod} onTip={onTip(v.short)} />
    )
  }

  return (
    <section className={`nt ${current ? 'has-drawer' : ''}`}>
      <div className="nt-head">
        <h3>Topologia dos nós</h3>
        <div className="nt-tools">
          <span className="nt-legend"><i className="normal" /> Normal</span>
          <span className="nt-legend"><i className="warning" /> Alerta ≥65%</span>
          <span className="nt-legend"><i className="overloaded" /> Sobrecarga ≥85%</span>
          <button
            className={`nt-live ${live ? 'on' : ''}`}
            onClick={() => setLive(!live)}
            title={`${live ? 'Pausar a atualização (a cada 10 s)' : 'Retomar a atualização'}${at ? ` · atualizado às ${new Date(at).toLocaleTimeString('pt-BR')}` : ''}`}
          >
            <span className="dot" /> {live ? 'Ao vivo' : 'Pausado'}
          </button>
        </div>
      </div>

      {error && <div className="error-box flush small">{error}</div>}
      {noMetrics && <div className="hint small">Sem metrics-server: CPU e memória aparecem como n/d. A cor do rack segue só o estado do nó.</div>}
      {!nodes && !error && <div className="muted small">Carregando a topologia…</div>}

      {nodes && nodes.length > 0 && (
        <div className="nt-scroll">
          <div className="nt-stage" ref={stageRef} style={{ minWidth: groups.length > 1 ? groups.length * 220 : undefined }}>
            {wires && <Wires wires={wires} groups={groups} cps={cps} />}

            <div className="nt-tier cp">
              <div className="nt-hub-wrap">
                <div className="nt-hub">
                  <span className="nt-radar" />
                  <span className="nt-radar late" />
                  <svg viewBox="0 0 24 24" className="nt-hub-ico" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                    <path d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7z" />
                    <circle cx="12" cy="12" r="3" />
                    <path d="M12 9V5.5M12 15v3.5M9.4 13.5l-3 1.8M14.6 10.5l3-1.8M9.4 10.5l-3-1.8M14.6 13.5l3 1.8" />
                  </svg>
                  <span>CLUSTER</span>
                  <span className={`nt-prov ${provider.id}`}>{provider.name}</span>
                </div>
              </div>
              <div className="nt-cp-row">
                {cps.map(rack)}
                {cps.length === 0 && (
                  <div className="nt-managed">
                    <div className="nt-managed-title">
                      {provider.managed ? `Plano de controle gerenciado · ${provider.name}` : 'Plano de controle não aparece como nó'}
                    </div>
                    {provider.managed && <div className="muted small">API server e etcd ficam na {provider.vendor}</div>}
                  </div>
                )}
              </div>
            </div>

            <div className="nt-tier wk">
              <div className="nt-groups">
                {groups.map((g) => {
                  const solo = groups.length === 1
                  return (
                    <div key={g.key} data-key={g.key} className={`nt-group ${g.tone} ${solo ? 'solo' : ''}`} style={{ flexGrow: g.nodes.length }}>
                      {/* Com vários pools ou zonas, só o nome e a quantidade; o resto está nos racks. */}
                      {!solo && (
                        <div className="nt-group-tag" title={g.sub}>
                          {g.title} <span>{g.nodes.length}</span>
                        </div>
                      )}
                      <div className={`nt-grid ${compact ? 'compact' : ''}`}>{g.nodes.map(rack)}</div>
                    </div>
                  )
                })}
                {groups.length === 0 && <div className="muted small pad">O cluster não tem nós de trabalho separados.</div>}
              </div>
            </div>
          </div>
        </div>
      )}

      {tip && (
        <div className="nt-tip" style={{ left: tip.x + 12, top: tip.y - 44 }}>
          <div className="mono">{tip.pod.metadata.name}</div>
          <div className="muted">
            {tip.pod.metadata.namespace} · nó {tip.node} · {podPhase(tip.pod)}
          </div>
        </div>
      )}

      {inspect && current && (
        <NodeInspector
          key={inspect}
          view={current}
          provider={provider}
          onClose={() => setInspect(undefined)}
          onChanged={reload}
          onOpenNode={() => {
            setInspect(undefined)
            onOpenNode(current.node)
          }}
          onOpenPod={(p) => {
            setInspect(undefined)
            onOpenPod(p)
          }}
        />
      )}
    </section>
  )
}

function Wires({
  wires, groups, cps
}: {
  wires: { w: number; h: number; top: { x: number; y: number }[]; down: { x: number; y: number; key: string }[]; hub: { x: number; y: number } }
  groups: Group[]
  cps: NodeView[]
}) {
  const { w, h, top, down, hub } = wires
  const fromY = Math.max(hub.y, ...top.map((t) => t.y))
  const toY = Math.min(...down.map((d) => d.y))
  if (toY - fromY < 20) return null
  const busY = fromY + (toY - fromY) / 2
  const r = 9
  const elbow = (x0: number, y0: number, x1: number, y1: number) => {
    if (Math.abs(x1 - x0) < 2 * r) return `M ${x0} ${y0} L ${x0} ${busY} L ${x1} ${busY} L ${x1} ${y1}`
    const s = Math.sign(x1 - x0)
    return `M ${x0} ${y0} L ${x0} ${busY - r} Q ${x0} ${busY} ${x0 + r * s} ${busY} L ${x1 - r * s} ${busY} Q ${x1} ${busY} ${x1} ${busY + r} L ${x1} ${y1}`
  }
  const byKey = new Map(groups.map((g) => [g.key, g]))
  // Centro de onde descem os cabos: o meio dos control-plane (ou o cartão do plano gerenciado).
  const x0 = top.length ? (Math.min(...top.map((t) => t.x)) + Math.max(...top.map((t) => t.x))) / 2 : hub.x
  return (
    <svg className="nt-wires" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <defs>
        <filter id="nt-glow" x="-100%" y="-100%" width="300%" height="300%">
          <feGaussianBlur stdDeviation="2.4" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      {/* Hub ao plano de controle. */}
      {top.length > 0 && <path d={`M ${hub.x} ${hub.y} L ${hub.x} ${hub.y + 6}`} className="nt-wire" />}
      {/* Cada control-plane desce ao barramento; o pacote sobe (chamadas ao API server). */}
      {top.map((t, i) => {
        const v = cps[i]
        const d = `M ${t.x} ${busY} L ${t.x} ${t.y}`
        return (
          <g key={`t${i}`} className={`nt-cable ${v?.tone ?? 'normal'}`}>
            <path d={`M ${t.x} ${t.y} L ${t.x} ${busY}`} className="nt-wire" />
            <circle r="2.6" className="nt-packet b" filter="url(#nt-glow)">
              <animateMotion dur={`${1.6 + (i % 3) * 0.3}s`} repeatCount="indefinite" path={d} />
            </circle>
          </g>
        )
      })}
      {top.length > 1 && <path d={`M ${Math.min(...top.map((t) => t.x))} ${busY} L ${Math.max(...top.map((t) => t.x))} ${busY}`} className="nt-wire bus" />}
      {/* Barramento a cada grupo de trabalho: cor pelo pior nó do grupo, ritmo pela carga média. */}
      {down.map((d) => {
        const g = byKey.get(d.key)
        const path = elbow(x0, fromY, d.x, d.y)
        const dur = Math.max(0.6, 3 - 2.2 * Math.min(1, g?.load ?? 0))
        return (
          <g key={d.key} className={`nt-cable ${g?.tone ?? 'normal'}`}>
            <path d={path} className="nt-wire" />
            <circle r="3.2" className="nt-packet" filter="url(#nt-glow)">
              <animateMotion dur={`${dur.toFixed(2)}s`} repeatCount="indefinite" path={path} />
            </circle>
            <circle r="2.3" className="nt-packet b" filter="url(#nt-glow)">
              <animateMotion dur={`${dur.toFixed(2)}s`} begin={`${(dur / 2).toFixed(2)}s`} repeatCount="indefinite" path={path} />
            </circle>
          </g>
        )
      })}
    </svg>
  )
}

function Bar({ label, f, text }: { label: string; f?: number; text: string }) {
  const p = f == null ? 0 : Math.min(100, Math.round(f * 100))
  const cls = f == null ? 'nd' : f >= 0.85 ? 'hot' : f >= 0.65 ? 'warm' : ''
  return (
    <div className="nt-bar">
      <div className="nt-bar-top">
        <span>{label}</span>
        <span className="mono" title={text}>{pct(f)}</span>
      </div>
      <div className="nt-track">
        <span className={cls} style={{ width: `${p}%` }} />
      </div>
    </div>
  )
}

function Rack({
  v, index, compact, selected, onOpen, onPod, onTip
}: {
  v: NodeView
  index: number
  compact: boolean
  selected: boolean
  onOpen(): void
  onPod(p: KubeObject): void
  onTip(e: React.MouseEvent, pod?: KubeObject): void
}) {
  const shown = v.pods.slice(0, MAX_CELLS)
  const extra = v.pods.length - shown.length
  const used = shown.length + (extra > 0 ? 1 : 0)
  const empty = (COLS - (used % COLS)) % COLS
  const cordoned = !!v.node.spec?.unschedulable
  const errs = v.pods.filter((p) => phaseTone(podPhase(p)) === 'error').length
  return (
    <div
      className={`nt-rack ${v.tone} ${selected ? 'sel' : ''} ${compact ? 'compact' : ''} ${v.cp ? 'cp' : ''}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
      title={v.name}
    >
      <div className="nt-rack-head">
        <span className="nt-name mono">{v.short}</span>
        {cordoned && <span className="nt-cordon" title="Isolado (cordon): não recebe pods novos">cordon</span>}
        {errs > 0 && (
          <span className="nt-errbadge" title={`${errs} pod(s) em erro neste nó`}>
            {errs} err
          </span>
        )}
        <span className="nt-leds">
          <i className="led a" style={{ animationDuration: `${0.8 + (index % 5) * 0.2}s` }} />
          <i className="led b" style={{ animationDuration: `${1.4 + (index % 4) * 0.15}s` }} />
        </span>
      </div>
      {v.tone === 'overloaded' ? (
        <span className="nt-alert" title={v.reasons.join(' · ')}>⚠ {v.reasons[0]}</span>
      ) : (
        <span className="nt-sub mono">
          {v.cp ? 'control-plane · ' : ''}
          {internalIp(v.node)}
        </span>
      )}
      <Bar label="CPU" f={v.cpu} text={v.cpu != null ? `${formatCores(v.cpu * v.cpuCap)} / ${formatCores(v.cpuCap)}` : 'sem métrica'} />
      <Bar label="MEM" f={v.mem} text={v.mem != null ? `${formatBytes(v.mem * v.memCap)} / ${formatBytes(v.memCap)}` : 'sem métrica'} />
      <div className="nt-pods-head small">
        <span>Pods</span>
        <span className="mono">
          {v.pods.length}
          {v.podCap ? ` / ${v.podCap}` : ''}
        </span>
      </div>
      {compact ? (
        <div className="nt-track thin" title={`${v.pods.length} pod(s) de ${v.podCap || '?'} possíveis`}>
          <span className={v.pods.some((p) => phaseTone(podPhase(p)) === 'error') ? 'hot' : ''} style={{ width: `${v.podCap ? Math.min(100, (v.pods.length / v.podCap) * 100) : 0}%` }} />
        </div>
      ) : (
        <div className="nt-pods" style={{ gridTemplateColumns: `repeat(${COLS}, 1fr)` }}>
          {shown.map((p, i) => {
            const t = phaseTone(podPhase(p))
            return (
              <span
                key={p.metadata.uid ?? p.metadata.name}
                className={`nt-pod ${t === 'error' ? 'nt-bad' : t === 'warn' ? 'nt-pend' : ''}`}
                style={{ animationDelay: `${((i * 0.27) % 2.4).toFixed(2)}s` }}
                onClick={(e) => {
                  e.stopPropagation()
                  onTip(e)
                  onPod(p)
                }}
                onMouseEnter={(e) => onTip(e, p)}
                onMouseMove={(e) => onTip(e, p)}
                onMouseLeave={(e) => onTip(e)}
              />
            )
          })}
          {extra > 0 && <span className="nt-pod nt-more">+{extra}</span>}
          {Array.from({ length: empty }, (_, i) => (
            <span key={`e${i}`} className="nt-pod nt-empty" />
          ))}
        </div>
      )}
    </div>
  )
}

type DrawerView = 'info' | 'events' | 'describe'

function NodeInspector({
  view, provider, onClose, onChanged, onOpenNode, onOpenPod
}: {
  view: NodeView
  provider: Provider
  onClose(): void
  onChanged(): void
  onOpenNode(): void
  onOpenPod(p: KubeObject): void
}) {
  const node = view.node
  const name = node.metadata.name
  const dialog = useDialog()
  const [events, setEvents] = useState<KubeObject[]>()
  const [evError, setEvError] = useState<string>()
  const [q, setQ] = useState('')
  const [onlyErr, setOnlyErr] = useState(false)
  const [mode, setMode] = useState<DrawerView>('info')
  const [busy, setBusy] = useState<string>()

  useEffect(() => {
    let alive = true
    const load = () =>
      kube()
        .eventsFor({ apiVersion: 'v1', kind: 'Node', name })
        .then((e) => alive && (setEvents(e), setEvError(undefined)))
        .catch((err) => alive && setEvError(errorText(err)))
    load()
    const t = setInterval(load, 20000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [name])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.modal-backdrop')) return
      if (mode !== 'info') setMode('info')
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, mode])

  const cordoned = !!node.spec?.unschedulable
  const cordon = async () => {
    const ok = await dialog.confirm({
      title: cordoned ? `Liberar o nó ${name}?` : `Isolar o nó ${name} (cordon)?`,
      message: cordoned
        ? 'O nó volta a receber pods novos (uncordon).'
        : 'O nó deixa de receber pods novos. Os pods que já estão nele continuam rodando. Dá para desfazer com Uncordon.',
      confirmLabel: cordoned ? 'Uncordon' : 'Cordon'
    })
    if (!ok) return
    setBusy('cordon')
    try {
      await kube().cordon(name, !cordoned)
      dialog.notify(cordoned ? `Nó ${name} liberado` : `Nó ${name} isolado (cordon)`)
      onChanged()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setBusy(undefined)
    }
  }
  const drain = async () => {
    const ok = await dialog.confirm({
      title: `Esvaziar o nó ${name} (drain)?`,
      message:
        `O nó fica isolado (cordon) e os ${view.pods.length} pod(s) dele são removidos para irem a outros nós. ` +
        'Pods de DaemonSet e pods estáticos ficam. PodDisruptionBudgets são respeitados. Depois, use Uncordon para o nó voltar a receber pods.',
      confirmLabel: 'Esvaziar (drain)',
      danger: true
    })
    if (!ok) return
    setBusy('drain')
    try {
      const r = await kube().drain(name)
      dialog.notify(
        `Drain: ${r.evicted} pod(s) removido(s), ${r.skipped} mantido(s)` + (r.failed.length ? `, ${r.failed.length} falha(s): ${r.failed[0]}` : ''),
        r.failed.length ? 'error' : 'info'
      )
      onChanged()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setBusy(undefined)
    }
  }

  const ready = isReady(node)
  const { tone, reasons } = view
  const badge = !ready ? 'NOT READY' : tone === 'overloaded' ? 'SOBRECARGA' : tone === 'warning' ? 'ALERTA' : cordoned ? 'READY (CORDON)' : 'READY'
  const info = node.status?.nodeInfo ?? {}
  const pods = view.pods
  const ql = q.trim().toLowerCase()
  const isErr = (p: KubeObject) => phaseTone(podPhase(p)) === 'error'
  const errCount = pods.filter(isErr).length
  const shownPods = pods.filter((p) => (!onlyErr || isErr(p)) && (!ql || `${p.metadata.namespace}/${p.metadata.name}`.toLowerCase().includes(ql)))
  const running = pods.filter((p) => podPhase(p) === 'Running').length
  const warnings = (events ?? []).filter((e: any) => e.type === 'Warning').length
  const tiles: [string, string][] = [
    ['IP interno', internalIp(node) || '—'],
    ['Versão do kubelet', info.kubeletVersion ?? '—'],
    ['CPU', view.cpu != null ? `${pct(view.cpu)} · ${formatCores(view.cpu * view.cpuCap)} / ${formatCores(view.cpuCap)}` : `n/d · ${formatCores(view.cpuCap)} alocável`],
    ['Memória', view.mem != null ? `${pct(view.mem)} · ${formatBytes(view.mem * view.memCap)} / ${formatBytes(view.memCap)}` : `n/d · ${formatBytes(view.memCap)} alocável`],
    ['Papéis', roles(node).join(', ') || '—'],
    ['Idade', age(node.metadata.creationTimestamp)],
    ...(poolOf(node) ? [['Node pool', poolOf(node)!] as [string, string]] : []),
    ...(zoneOf(node) ? [['Zona', zoneOf(node)!] as [string, string]] : []),
    ...(instanceOf(node) ? [['Tipo de VM', instanceOf(node)!] as [string, string]] : []),
    ['Provedor', provider.name],
    ['Runtime', info.containerRuntimeVersion ?? '—'],
    ['Sistema', info.osImage ?? '—'],
    ['Versão do kernel', info.kernelVersion ?? '—']
  ]
  // Textos longos ocupam a linha inteira, um abaixo do outro.
  const WIDE = new Set(['Sistema', 'Versão do kernel'])

  const eventList = (list: KubeObject[]) =>
    list.map((e: any) => (
      <div key={e.metadata.uid} className={`nt-ev ${e.type === 'Warning' ? 'warn' : ''}`}>
        <span className="nt-ev-type">[{e.type}]</span> <strong>{e.reason}</strong>
        {e.count > 1 ? <span className="muted"> ×{e.count}</span> : null}
        <span className="muted"> · {age(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp)}</span>
        <div>{e.message}</div>
      </div>
    ))

  return (
    <aside className={`nt-drawer ${mode === 'describe' ? 'wide' : ''}`} aria-label={`Inspeção do nó ${name}`}>
      <div className="nt-drawer-head">
        <div className="nt-drawer-title">
          <div className="kicker">{mode === 'events' ? 'Eventos do nó' : mode === 'describe' ? 'kubectl describe node' : 'Inspeção do nó'}</div>
          <h3 title={name}>{name}</h3>
        </div>
        {mode !== 'info' && (
          <button onClick={() => setMode('info')} title="Voltar à inspeção (Esc)">
            ← Voltar
          </button>
        )}
        <button className="icon" onClick={onClose} title="Fechar" aria-label="Fechar">
          ✕
        </button>
      </div>

      {mode === 'describe' && (
        <div className="nt-drawer-body nt-describe">
          <DescribeBody kind="Node" name={name} />
        </div>
      )}

      {mode === 'events' && (
        <div className="nt-drawer-body">
          {evError && <div className="error-box flush small">{evError}</div>}
          {!events && !evError && <div className="muted small">Carregando…</div>}
          {events && (
            <div className="muted small">
              {events.length} evento(s){warnings ? `, ${warnings} de alerta` : ''}. O cluster guarda eventos por pouco tempo, em geral 1 hora.
            </div>
          )}
          {events && eventList(events)}
        </div>
      )}

      {mode === 'info' && (
        <div className="nt-drawer-body">
          <div className="nt-state">
            <span className="muted">Estado atual</span>
            <span className={`nt-badge ${tone}`}>{badge}</span>
          </div>
          {reasons.length > 0 && <div className={`nt-reasons ${tone}`}>{reasons.join(' · ')}</div>}

          <div className="nt-tiles">
            {tiles.map(([k, v]) => (
              <Tile key={k} k={k} v={v} wide={WIDE.has(k)} />
            ))}
          </div>

          <div className="nt-conds">
            {(node.status?.conditions ?? []).map((c: any) => {
              // Verde só no Ready; condições sem problema ficam apagadas; ativas em vermelho.
              const cls = c.type === 'Ready' ? (c.status === 'True' ? 'ready' : 'bad') : c.status === 'True' ? 'bad' : c.status === 'Unknown' ? 'warn' : 'off'
              return (
                <span key={c.type} className={`nt-cond ${cls}`} title={`${c.type}: ${c.status}${c.message ? ` · ${c.message}` : ''}`}>
                  {c.type}
                </span>
              )
            })}
          </div>

          <div className="nt-sec">
            <div className="nt-sec-head">
              <span>Ações rápidas (SRE)</span>
            </div>
            <div className="nt-sre">
              <button className="sre-cordon" disabled={!!busy} onClick={cordon} title={cordoned ? 'Voltar a receber pods novos' : 'Parar de receber pods novos'}>
                {busy === 'cordon' ? 'Aplicando…' : cordoned ? 'Uncordon Node' : 'Cordon Node'}
              </button>
              <button className="sre-drain" disabled={!!busy} onClick={drain} title="Isolar e remover os pods para outros nós">
                {busy === 'drain' ? 'Esvaziando…' : 'Drain Node'}
              </button>
              <button onClick={() => setMode('events')}>
                Ver Eventos{events?.length ? ` (${events.length})` : ''}
              </button>
              <button className="mono" onClick={() => setMode('describe')}>
                kubectl describe
              </button>
            </div>
          </div>

          <div className="nt-sec">
            <div className="nt-sec-head">
              <span>
                Pods no nó ({pods.length}
                {pods.length !== running ? ` · ${running} em execução` : ''})
              </span>
              <div className="nt-podtools">
                <div className="seg small" role="tablist" aria-label="Filtrar por status">
                  <button className={!onlyErr ? 'on' : ''} onClick={() => setOnlyErr(false)}>
                    Todos
                  </button>
                  <button className={`${onlyErr ? 'on' : ''} ${errCount ? 'has-err' : ''}`} onClick={() => setOnlyErr(true)}>
                    Erros{errCount ? ` (${errCount})` : ''}
                  </button>
                </div>
                {pods.length > 8 && <input className="search" placeholder="Filtrar…" value={q} onChange={(e) => setQ(e.target.value)} />}
              </div>
            </div>
            <div className="nt-podlist">
              {shownPods.map((p) => {
                const ph = podPhase(p)
                return (
                  <button key={p.metadata.uid ?? p.metadata.name} className="nt-podrow" onClick={() => onOpenPod(p)} title="Abrir o pod">
                    <span className="mono ellipsis">{p.metadata.name}</span>
                    <span className="muted small ellipsis">{p.metadata.namespace}</span>
                    <span className={`nt-ph ${phaseTone(ph) ?? ''}`}>{ph}</span>
                  </button>
                )
              })}
              {pods.length === 0 && <div className="muted small">Nenhum pod neste nó.</div>}
              {pods.length > 0 && shownPods.length === 0 && <div className="muted small">{onlyErr && !errCount ? 'Nenhum pod em erro neste nó.' : 'Nenhum pod com esse filtro.'}</div>}
            </div>
          </div>

          <div className="nt-sec">
            <div className="nt-sec-head">
              <span>Eventos recentes</span>
              {events && events.length > 4 && (
                <button className="link small" onClick={() => setMode('events')}>
                  ver todos ({events.length})
                </button>
              )}
            </div>
            {evError && <div className="error-box flush small">{evError}</div>}
            {!events && !evError && <div className="muted small">Carregando…</div>}
            {events && events.length === 0 && <div className="muted small">Nenhum evento recente do nó. O cluster guarda eventos por pouco tempo, em geral 1 hora.</div>}
            {events && eventList(events.slice(0, 4))}
          </div>

          <button className="primary nt-full" onClick={onOpenNode}>
            Abrir detalhes completos do nó
          </button>
        </div>
      )}
    </aside>
  )
}

function Tile({ k, v, wide }: { k: string; v: string; wide?: boolean }) {
  return (
    <div className={`nt-tile ${wide ? 'wide' : ''}`}>
      <div className="muted">{k}</div>
      <div className="mono" title={v}>{v}</div>
    </div>
  )
}
