/**
 * Describe do pod no formato do "kubectl describe pod", montado pelo app a partir do objeto e dos
 * eventos (não depende do kubectl instalado). Valores de variáveis com nome sensível
 * (senha, token, chave…) ficam ocultos. Tem busca interna e copiar.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { KubeObject } from '@shared/resources'
import { age } from '@shared/resources'
import { errorText, kube } from '../../util'
import { useDialog } from '../Dialog'

const SENSITIVE = /pass|secret|token|key|cred|pwd|auth|cert/i

function kv(obj?: Record<string, string>, indent = 16): string {
  const e = Object.entries(obj ?? {})
  if (!e.length) return '<none>'
  return e.map(([k, v], i) => (i ? ' '.repeat(indent) : '') + `${k}=${v}`).join('\n')
}

const pad = (s: string, n = 16) => (s + ':').padEnd(n)

function envLine(e: any): string {
  if (e.valueFrom?.secretKeyRef) return `<set to the key '${e.valueFrom.secretKeyRef.key}' in secret '${e.valueFrom.secretKeyRef.name}'>`
  if (e.valueFrom?.configMapKeyRef) return `<set to the key '${e.valueFrom.configMapKeyRef.key}' of config map '${e.valueFrom.configMapKeyRef.name}'>`
  if (e.valueFrom?.fieldRef) return `(${e.valueFrom.fieldRef.apiVersion ?? 'v1'}:${e.valueFrom.fieldRef.fieldPath})`
  if (e.valueFrom?.resourceFieldRef) return `${e.valueFrom.resourceFieldRef.resource}`
  if (SENSITIVE.test(e.name)) return '<valor oculto pelo K8sVision>'
  return e.value ?? ''
}

function stateText(s: any): string[] {
  if (!s) return ['Waiting']
  if (s.running) return ['Running', `      Started:      ${s.running.startedAt ?? ''}`]
  if (s.waiting) return ['Waiting', `      Reason:       ${s.waiting.reason ?? ''}`]
  if (s.terminated)
    return [
      'Terminated',
      `      Reason:       ${s.terminated.reason ?? ''}`,
      `      Exit Code:    ${s.terminated.exitCode ?? ''}`,
      `      Started:      ${s.terminated.startedAt ?? ''}`,
      `      Finished:     ${s.terminated.finishedAt ?? ''}`
    ]
  return ['Unknown']
}

export function describePod(p: KubeObject, events: KubeObject[]): string {
  const L: string[] = []
  const m = p.metadata
  const st = p.status ?? {}
  const sp = p.spec ?? {}
  L.push(`${pad('Name')}${m.name}`)
  L.push(`${pad('Namespace')}${m.namespace}`)
  L.push(`${pad('Priority')}${sp.priority ?? 0}`)
  if (sp.priorityClassName) L.push(`${pad('Priority Class Name')}${sp.priorityClassName}`)
  L.push(`${pad('Service Account')}${sp.serviceAccountName ?? 'default'}`)
  L.push(`${pad('Node')}${sp.nodeName ? `${sp.nodeName}/${st.hostIP ?? ''}` : '<none>'}`)
  L.push(`${pad('Start Time')}${st.startTime ?? '<none>'}`)
  L.push(`${pad('Labels')}${kv(m.labels)}`)
  L.push(`${pad('Annotations')}${kv(Object.fromEntries(Object.entries(m.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration')))}`)
  L.push(`${pad('Status')}${m.deletionTimestamp ? 'Terminating' : (st.phase ?? '')}`)
  if (st.reason) L.push(`${pad('Reason')}${st.reason}`)
  L.push(`${pad('IP')}${st.podIP ?? ''}`)
  L.push('IPs:')
  for (const ip of st.podIPs ?? []) L.push(`  IP:           ${ip.ip}`)
  if (m.ownerReferences?.length) L.push(`${pad('Controlled By')}${m.ownerReferences.map((o) => `${o.kind}/${o.name}`).join(', ')}`)
  const block = (title: string, list: any[], statuses: any[]) => {
    if (!list?.length) return
    L.push(`${title}:`)
    for (const c of list) {
      const s = statuses.find((x) => x.name === c.name) ?? {}
      L.push(`  ${c.name}:`)
      L.push(`    Container ID:  ${s.containerID ?? ''}`)
      L.push(`    Image:         ${c.image}`)
      L.push(`    Image ID:      ${s.imageID ?? ''}`)
      const ports = (c.ports ?? []).map((p: any) => `${p.containerPort}/${p.protocol ?? 'TCP'}`)
      L.push(`    Port:          ${ports.length ? ports.join(', ') : '<none>'}`)
      if (c.command) L.push(`    Command:\n${c.command.map((x: string) => `      ${x}`).join('\n')}`)
      if (c.args) L.push(`    Args:\n${c.args.map((x: string) => `      ${x}`).join('\n')}`)
      const [state, ...rest] = stateText(s.state)
      L.push(`    State:          ${state}`)
      L.push(...rest)
      if (s.lastState && Object.keys(s.lastState).length) {
        const [ls, ...lrest] = stateText(s.lastState)
        L.push(`    Last State:     ${ls}`)
        L.push(...lrest)
      }
      L.push(`    Ready:          ${s.ready ? 'True' : 'False'}`)
      L.push(`    Restart Count:  ${s.restartCount ?? 0}`)
      const lim = c.resources?.limits
      const req = c.resources?.requests
      if (lim) L.push('    Limits:', ...Object.entries(lim).map(([k, v]) => `      ${k}:  ${v}`))
      if (req) L.push('    Requests:', ...Object.entries(req).map(([k, v]) => `      ${k}:  ${v}`))
      for (const [n, pr] of [
        ['Liveness', c.livenessProbe],
        ['Readiness', c.readinessProbe],
        ['Startup', c.startupProbe]
      ] as const) {
        if (!pr) continue
        const how = pr.httpGet ? `http-get ${pr.httpGet.scheme ?? 'http'}://:${pr.httpGet.port}${pr.httpGet.path ?? '/'}` : pr.tcpSocket ? `tcp-socket :${pr.tcpSocket.port}` : pr.exec ? `exec [${(pr.exec.command ?? []).join(' ')}]` : pr.grpc ? `grpc :${pr.grpc.port}` : ''
        L.push(`    ${n}:${' '.repeat(Math.max(1, 15 - n.length))}${how} delay=${pr.initialDelaySeconds ?? 0}s timeout=${pr.timeoutSeconds ?? 1}s period=${pr.periodSeconds ?? 10}s #success=${pr.successThreshold ?? 1} #failure=${pr.failureThreshold ?? 3}`)
      }
      if (c.envFrom?.length) {
        L.push('    Environment Variables from:')
        for (const f of c.envFrom) L.push(`      ${f.configMapRef ? `${f.configMapRef.name}  ConfigMap` : `${f.secretRef?.name}  Secret`}  Optional: ${(f.configMapRef ?? f.secretRef)?.optional ? 'true' : 'false'}`)
      }
      L.push('    Environment:' + ((c.env ?? []).length ? '' : '  <none>'))
      for (const e of c.env ?? []) L.push(`      ${e.name}:  ${envLine(e)}`)
      L.push('    Mounts:' + ((c.volumeMounts ?? []).length ? '' : '  <none>'))
      for (const v of c.volumeMounts ?? []) L.push(`      ${v.mountPath} from ${v.name} (${v.readOnly ? 'ro' : 'rw'})`)
    }
  }
  block('Init Containers', sp.initContainers ?? [], st.initContainerStatuses ?? [])
  block('Containers', sp.containers ?? [], st.containerStatuses ?? [])
  L.push('Conditions:')
  L.push('  Type              Status')
  for (const c of st.conditions ?? []) L.push(`  ${String(c.type).padEnd(18)}${c.status}`)
  L.push('Volumes:')
  for (const v of sp.volumes ?? []) {
    const type = Object.keys(v).find((k) => k !== 'name') ?? ''
    const src = v[type] ?? {}
    const ref = src.secretName ?? src.name ?? src.claimName ?? src.path ?? ''
    L.push(`  ${v.name}:`)
    L.push(`    Type:       ${type}${ref ? ` (${ref})` : ''}`)
  }
  L.push(`${pad('QoS Class')}${st.qosClass ?? ''}`)
  L.push(`${pad('Node-Selectors')}${kv(sp.nodeSelector)}`)
  L.push(`${pad('Tolerations')}${(sp.tolerations ?? []).map((t: any, i: number) => (i ? ' '.repeat(16) : '') + `${t.key ?? ''}${t.operator === 'Exists' ? '' : `=${t.value ?? ''}`}:${t.effect ?? ''}${t.tolerationSeconds !== undefined ? ` for ${t.tolerationSeconds}s` : ''}`).join('\n') || '<none>'}`)
  L.push('Events:')
  if (!events.length) L.push('  <none>', '  (nenhum evento deste pod; o Kubernetes guarda eventos por cerca de 1 hora; o histórico do K8sVision se liga em Preferências)')
  else {
    L.push('  Type     Reason            Age     From                 Message')
    L.push('  ----     ------            ----    ----                 -------')
    const sorted = [...events].sort((a, b) => Date.parse(a.lastTimestamp ?? a.eventTime ?? a.metadata.creationTimestamp ?? '') - Date.parse(b.lastTimestamp ?? b.eventTime ?? b.metadata.creationTimestamp ?? ''))
    for (const e of sorted) {
      const when = e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp
      const from = e.source?.component ?? e.reportingComponent ?? ''
      L.push(`  ${String(e.type ?? '').padEnd(9)}${String(e.reason ?? '').padEnd(18)}${age(when).padEnd(8)}${String(from).padEnd(21)}${(e.message ?? '').replace(/\s+/g, ' ')}${e.count > 1 ? ` (x${e.count})` : ''}${e.k8svisionSaved ? '  [guardado pelo K8sVision]' : ''}`)
    }
  }
  return L.join('\n')
}

const cpuOf = (q?: string): number => {
  const m = q ? /^([0-9.]+)([numk]?)$/.exec(String(q)) : null
  if (!m) return 0
  const n = parseFloat(m[1])
  return ({ '': n, n: n / 1e9, u: n / 1e6, m: n / 1e3, k: n * 1e3 } as Record<string, number>)[m[2]] ?? n
}
const memOf = (q?: string): number => {
  const m = q ? /^([0-9.e+]+)([A-Za-z]*)$/.exec(String(q)) : null
  if (!m) return 0
  const u: Record<string, number> = { '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, m: 1e-3 }
  return parseFloat(m[1]) * (u[m[2]] ?? 1)
}
const fmtCpu = (n: number) => (n === 0 ? '0' : Number.isInteger(n) ? String(n) : `${Math.round(n * 1000)}m`)
const fmtMem = (n: number) => (n === 0 ? '0' : n >= 1024 ** 3 && n % 1024 ** 3 === 0 ? `${n / 1024 ** 3}Gi` : n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)}Mi` : `${Math.round(n / 1024)}Ki`)

/** Describe do nó no formato do "kubectl describe node", incluindo pods e recursos alocados. */
export function describeNode(n: KubeObject, events: KubeObject[], pods: KubeObject[]): string {
  const L: string[] = []
  const m = n.metadata
  const st = n.status ?? {}
  const sp = n.spec ?? {}
  const roles = Object.keys(m.labels ?? {}).filter((k) => k.startsWith('node-role.kubernetes.io/')).map((k) => k.slice(24) || 'node')
  L.push(`${pad('Name', 20)}${m.name}`)
  L.push(`${pad('Roles', 20)}${roles.join(',') || '<none>'}`)
  L.push(`${pad('Labels', 20)}${kv(m.labels, 20)}`)
  L.push(`${pad('Annotations', 20)}${kv(Object.fromEntries(Object.entries(m.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration')), 20)}`)
  L.push(`${pad('CreationTimestamp', 20)}${m.creationTimestamp ?? ''}`)
  const taints = (sp.taints ?? []).map((t: any) => `${t.key}${t.value ? `=${t.value}` : ''}:${t.effect}`)
  L.push(`${pad('Taints', 20)}${taints.length ? taints.join('\n' + ' '.repeat(20)) : '<none>'}`)
  L.push(`${pad('Unschedulable', 20)}${sp.unschedulable ? 'true' : 'false'}`)
  L.push('Conditions:')
  L.push('  Type                 Status  LastHeartbeatTime     Reason                       Message')
  L.push('  ----                 ------  -----------------     ------                       -------')
  for (const c of st.conditions ?? [])
    L.push(`  ${String(c.type).padEnd(21)}${String(c.status).padEnd(8)}${String(c.lastHeartbeatTime ?? '').padEnd(22)}${String(c.reason ?? '').padEnd(29)}${c.message ?? ''}`)
  L.push('Addresses:')
  for (const a of st.addresses ?? []) L.push(`  ${a.type}:  ${a.address}`)
  for (const [title, res] of [['Capacity', st.capacity], ['Allocatable', st.allocatable]] as [string, Record<string, string> | undefined][]) {
    L.push(`${title}:`)
    for (const [k, v] of Object.entries(res ?? {})) L.push(`  ${(k + ':').padEnd(20)}${v}`)
  }
  const ni = st.nodeInfo ?? {}
  L.push('System Info:')
  for (const [k, v] of [
    ['Machine ID', ni.machineID], ['System UUID', ni.systemUUID], ['Boot ID', ni.bootID], ['Kernel Version', ni.kernelVersion],
    ['OS Image', ni.osImage], ['Operating System', ni.operatingSystem], ['Architecture', ni.architecture],
    ['Container Runtime Version', ni.containerRuntimeVersion], ['Kubelet Version', ni.kubeletVersion], ['Kube-Proxy Version', ni.kubeProxyVersion]
  ])
    L.push(`  ${(k + ':').padEnd(27)}${v ?? ''}`)
  if (sp.podCIDR) L.push(`${pad('PodCIDR', 20)}${sp.podCIDR}`)
  if (sp.providerID) L.push(`${pad('ProviderID', 20)}${sp.providerID}`)
  const active = pods.filter((p) => !['Succeeded', 'Failed'].includes(p.status?.phase))
  const alloc = st.allocatable ?? {}
  const capCpu = cpuOf(alloc.cpu)
  const capMem = memOf(alloc.memory)
  const sum = (p: KubeObject, f: 'requests' | 'limits', r: 'cpu' | 'memory') =>
    (p.spec?.containers ?? []).reduce((n: number, c: any) => n + (r === 'cpu' ? cpuOf(c.resources?.[f]?.cpu) : memOf(c.resources?.[f]?.memory)), 0)
  const pc = (v: number, cap: number) => (cap > 0 ? `(${Math.round((v / cap) * 100)}%)` : '')
  L.push(`Non-terminated Pods:          (${active.length} in total)`)
  L.push('  Namespace                  Name                                         CPU Requests  CPU Limits  Memory Requests  Memory Limits  Age')
  L.push('  ---------                  ----                                         ------------  ----------  ---------------  -------------  ---')
  for (const p of active) {
    const cr = sum(p, 'requests', 'cpu'), cl = sum(p, 'limits', 'cpu'), mr = sum(p, 'requests', 'memory'), ml = sum(p, 'limits', 'memory')
    L.push(
      `  ${String(p.metadata.namespace).padEnd(27)}${String(p.metadata.name).padEnd(45)}${`${fmtCpu(cr)} ${pc(cr, capCpu)}`.padEnd(14)}${`${fmtCpu(cl)} ${pc(cl, capCpu)}`.padEnd(12)}${`${fmtMem(mr)} ${pc(mr, capMem)}`.padEnd(17)}${`${fmtMem(ml)} ${pc(ml, capMem)}`.padEnd(15)}${age(p.metadata.creationTimestamp)}`
    )
  }
  const tot = (f: 'requests' | 'limits', r: 'cpu' | 'memory') => active.reduce((n, p) => n + sum(p, f, r), 0)
  L.push('Allocated resources:')
  L.push('  (Total limits may be over 100 percent, i.e., overcommitted.)')
  L.push('  Resource           Requests      Limits')
  L.push('  --------           --------      ------')
  L.push(`  cpu                ${`${fmtCpu(tot('requests', 'cpu'))} ${pc(tot('requests', 'cpu'), capCpu)}`.padEnd(14)}${fmtCpu(tot('limits', 'cpu'))} ${pc(tot('limits', 'cpu'), capCpu)}`)
  L.push(`  memory             ${`${fmtMem(tot('requests', 'memory'))} ${pc(tot('requests', 'memory'), capMem)}`.padEnd(14)}${fmtMem(tot('limits', 'memory'))} ${pc(tot('limits', 'memory'), capMem)}`)
  L.push('Events:')
  if (!events.length) L.push('  <none>')
  else {
    L.push('  Type     Reason                   Age    From             Message')
    L.push('  ----     ------                   ---    ----             -------')
    for (const e of events.slice(0, 30) as any[])
      L.push(`  ${String(e.type).padEnd(9)}${String(e.reason ?? '').padEnd(25)}${age(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp).padEnd(7)}${String(e.source?.component ?? e.reportingComponent ?? '').padEnd(17)}${e.message ?? ''}`)
  }
  return L.join('\n')
}

export function DescribeModal({ ns, name, onClose }: { ns: string; name: string; onClose(): void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal cs-describe-modal" role="dialog" aria-label={`Describe ${name}`} onMouseDown={(e) => e.stopPropagation()}>
        <DescribeBody ns={ns} name={name} title={`Describe · ${ns}/${name}`} onClose={onClose} />
      </div>
    </div>
  )
}

/** Conteúdo do describe (busca, copiar e texto), usado no modal e na barra lateral do pod. */
export function DescribeBody({ ns, name, title, onClose, kind = 'Pod' }: { ns?: string; name: string; title?: string; onClose?(): void; kind?: 'Pod' | 'Node' }) {
  const [text, setText] = useState<string>()
  const [error, setError] = useState<string>()
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const pre = useRef<HTMLPreElement>(null)
  const { notify } = useDialog()

  useEffect(() => {
    let alive = true
    const ref = { apiVersion: 'v1', kind, name, namespace: kind === 'Pod' ? ns : undefined }
    Promise.all([kube().get(ref), kube().eventsFor(ref).catch(() => []), kind === 'Node' ? kube().podsOnNode(name).catch(() => []) : Promise.resolve([])])
      .then(([o, ev, pods]) => alive && setText(kind === 'Node' ? describeNode(o, ev, pods) : describePod(o, ev)))
      .catch((err) => alive && setError(errorText(err)))
    return () => {
      alive = false
    }
  }, [ns, name, kind])
  const parts = useMemo(() => {
    if (!text) return []
    if (!q) return [{ t: text, hit: false }]
    const out: { t: string; hit: boolean }[] = []
    const low = text.toLowerCase()
    const needle = q.toLowerCase()
    let i = 0
    for (;;) {
      const j = low.indexOf(needle, i)
      if (j < 0) break
      out.push({ t: text.slice(i, j), hit: false }, { t: text.slice(j, j + q.length), hit: true })
      i = j + q.length
    }
    out.push({ t: text.slice(i), hit: false })
    return out
  }, [text, q])
  const hits = parts.filter((p) => p.hit).length
  useEffect(() => setIdx(0), [q])
  useEffect(() => {
    const el = pre.current?.querySelectorAll('mark')[idx] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'center' })
  }, [idx, parts])

  let n = -1
  return (
    <>
        <div className="cs-describe-head">
          {title ? <h3 className="ellipsis">{title}</h3> : <span className="push" />}
          <input
            className="search"
            placeholder="Buscar no describe…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && hits) setIdx((i) => (e.shiftKey ? (i - 1 + hits) % hits : (i + 1) % hits))
            }}
          />
          {q && <span className="muted small">{hits ? `${idx + 1} de ${hits}` : 'nada'}</span>}
          <button
            disabled={!text}
            onClick={() =>
              navigator.clipboard.writeText(text ?? '').then(
                () => notify('Describe copiado'),
                () => notify('Não foi possível copiar', 'error')
              )
            }
          >
            Copiar
          </button>
          {onClose && <button onClick={onClose}>Fechar</button>}
        </div>
        {error && <div className="error-box flush">{error}</div>}
        {!text && !error && <div className="muted">Carregando…</div>}
        {text && (
          <pre ref={pre} className="cs-describe-text">
            {parts.map((p, i) => {
              if (!p.hit) return p.t
              n++
              return (
                <mark key={i} className={n === idx ? 'cur' : ''}>
                  {p.t}
                </mark>
              )
            })}
          </pre>
        )}
    </>
  )
}
