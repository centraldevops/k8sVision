import { useEffect, useState } from 'react'
import type { PortForwardInfo, ResourceRef } from '@shared/api'
import { age, type KubeObject, type ResourceKind } from '@shared/resources'
import { errorText, formatBytes, formatCores, kube, parseCpu, parseMemory } from '../util'
import { Icon, type IconName } from './icons'
import { useDialog } from './Dialog'
import { LogsView } from './LogsView'
import { ShellView } from './ShellView'
import { NodePods, NodeShellView, NodeTopPods } from './NodeViews'
import { YamlEditor } from './YamlEditor'

type Tab = 'resumo' | 'yaml' | 'eventos' | 'logs' | 'shell' | 'pods' | 'node-shell' | 'portforward'

interface Props {
  kind: ResourceKind
  object: KubeObject
  onClose(): void
  onChanged(): void
  /** Abre um pod (usado pela lista de pods do nó). */
  onOpenPod?(pod: KubeObject): void
}

export function DetailsPanel({ kind, object, onClose, onChanged, onOpenPod }: Props) {
  const [tab, setTab] = useState<Tab>('resumo')
  const [obj, setObj] = useState<KubeObject>(object)
  const dialog = useDialog()
  const ref: ResourceRef = { apiVersion: kind.apiVersion, kind: kind.kind, name: object.metadata.name, namespace: object.metadata.namespace }
  const isPod = kind.kind === 'Pod'
  const isNode = kind.kind === 'Node'

  useEffect(() => {
    setObj(object)
    if (!isPod && (tab === 'logs' || tab === 'shell')) setTab('resumo')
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
    const v = await dialog.prompt({ title: 'Escalar réplicas', value: String(obj.spec?.replicas ?? 1), type: 'number', confirmLabel: 'Escalar' })
    if (v == null) return
    await run(`Escalado para ${v} réplica(s)`, () => kube().scale(ref, Number(v)))
  }

  const tabs: [Tab, string, IconName][] = [
    ['resumo', 'Resumo', 'info'],
    ['yaml', 'Editar', 'pencil'],
    ['eventos', 'Eventos', 'bell'],
    ...(isPod ? ([['logs', 'Logs', 'logs'], ['shell', 'Shell', 'terminal']] as [Tab, string, IconName][]) : []),
    ...(isNode ? ([['pods', 'Pods', 'workloads'], ['node-shell', 'Shell do nó', 'server-terminal']] as [Tab, string, IconName][]) : []),
    ...(kind.kind === 'Service' ? ([['portforward', 'Port-forward', 'portforwards']] as [Tab, string, IconName][]) : [])
  ]

  return (
    <section className="details">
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
          {kind.restartable && (
            <button onClick={() => run('Reinício solicitado', () => kube().restart(ref))}>Reiniciar</button>
          )}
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
                    `Drain: ${r.evicted} pod(s) removido(s), ${r.skipped} mantido(s)` + (r.failed.length ? `, ${r.failed.length} falha(s): ${r.failed[0]}` : ''),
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
        {tabs.map(([id, label, icon]) => (
          <button key={id} role="tab" aria-selected={tab === id} aria-label={label} title={label} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            <Icon name={icon} size={17} />
          </button>
        ))}
        <span className="tab-label">{tabs.find(([id]) => id === tab)?.[1]}</span>
      </div>
      <div className="tab-body">
        {tab === 'resumo' && (
          <Summary
            obj={obj}
            kind={kind}
            onOpenPod={onOpenPod}
            onSaved={async () => {
              onChanged()
              setObj(await kube().get(ref))
            }}
          />
        )}
        {tab === 'yaml' && <YamlEditor refObj={ref} onSaved={onChanged} />}
        {tab === 'eventos' && <Events refObj={ref} />}
        {tab === 'logs' && isPod && <LogsView pod={obj} />}
        {tab === 'shell' && isPod && <ShellView pod={obj} />}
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

function Summary({ obj, kind, onSaved, onOpenPod }: { obj: KubeObject; kind: ResourceKind; onSaved(): void; onOpenPod?(pod: KubeObject): void }) {
  const ref: ResourceRef = { apiVersion: kind.apiVersion, kind: kind.kind, name: obj.metadata.name, namespace: obj.metadata.namespace }
  const m = obj.metadata
  return (
    <div className="summary">
      {kind.kind === 'Node' && <NodeTopPods node={obj} onOpenPod={onOpenPod} />}
      <dl>
        <dt>Criado</dt>
        <dd>
          {m.creationTimestamp ? new Date(m.creationTimestamp).toLocaleString('pt-BR') : '—'} ({age(m.creationTimestamp)})
        </dd>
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
          <KeyValues data={Object.fromEntries(Object.entries(m.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration'))} />
        </dd>
      </dl>
      {kind.kind === 'Pod' && <PodContainers pod={obj} />}
      {kind.kind === 'Secret' && (
        <SecretData
          secret={obj}
          refObj={ref}
          onSaved={onSaved}
        />
      )}
      {kind.kind === 'ConfigMap' && <ConfigMapData cm={obj} />}
      {Array.isArray(obj.status?.conditions) && (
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

/**
 * Barra de recurso de um container: o preenchimento é o uso atual, a marca tracejada é o request
 * e o fim da trilha é o limit. Cores: verde até o request (ou 70% do limit), amarelo acima disso,
 * vermelho a partir de 90% do limit ou acima dele.
 */
function Gauge({ label, icon, usage, request, limit, format }: { label: string; icon: IconName; usage?: number; request?: number; limit?: number; format: (n?: number) => string }) {
  const max = limit ? Math.max(limit, usage ?? 0) : Math.max(request ?? 0, usage ?? 0) * 1.25 || 1
  const pct = (v?: number) => (v == null ? undefined : Math.min(100, (v / max) * 100))
  const u = pct(usage)
  const overLimit = usage != null && !!limit && usage >= limit * 0.9
  const overRequest = usage != null && !!request && usage > request
  const tone = usage == null ? undefined : overLimit ? 'error' : overRequest || (limit && usage >= limit * 0.7) ? 'warn' : 'ok'
  return (
    <div className="rgauge">
      <div className="rg-head">
        <span className="rg-label">
          <Icon name={icon} size={15} /> {label}
        </span>
        <span className={`rg-use ${tone ?? ''}`}>{usage != null ? format(usage) : 'sem métricas'}</span>
      </div>
      <div className="rg-track" title={`Uso: ${format(usage)} · Request: ${format(request)} · Limit: ${limit ? format(limit) : 'sem limite'}`}>
        {u != null && <div className={`rg-fill ${tone}`} style={{ width: `${u}%` }} />}
        {request != null && <div className="rg-req" style={{ left: `${pct(request)}%` }} />}
        {!limit && <div className="rg-nolimit" />}
      </div>
      <div className="rg-foot">
        <span className={usage == null || !request ? '' : overRequest ? 'warn' : 'ok'}>
          <i className="dot req" /> request {format(request)}
        </span>
        <span className={usage == null || !limit ? '' : overLimit ? 'error' : 'ok'}>
          <i className="dot lim" /> limit {limit ? format(limit) : 'sem limite'}
        </span>
      </div>
    </div>
  )
}

function PodContainers({ pod }: { pod: KubeObject }) {
  const dialog = useDialog()
  const statuses = new Map<string, any>((pod.status?.containerStatuses ?? []).map((s: any) => [s.name, s]))
  // Uso atual de cada container (metrics-server), atualizado a cada 10 s.
  const [usage, setUsage] = useState<Map<string, { cpu: number; memory: number }>>(new Map())
  useEffect(() => {
    let alive = true
    const load = () =>
      kube()
        .podMetrics(pod.metadata.namespace)
        .then((list) => {
          const m = list.find((x) => x.name === pod.metadata.name)
          if (alive) setUsage(new Map((m?.containers ?? []).map((c) => [c.name, c])))
        })
        .catch(() => undefined)
    void load()
    const t = setInterval(load, 10_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [pod.metadata.namespace, pod.metadata.name])

  const forward = async (port: number) => {
    const local = await dialog.prompt({ title: `Port-forward da porta ${port}`, message: 'Porta local (deixe vazio para escolher automaticamente)', value: String(port), type: 'number', confirmLabel: 'Iniciar' })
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
    <>
      <h3>Containers</h3>
      {(pod.spec?.containers ?? []).map((c: any) => {
        const s = statuses.get(c.name)
        const state = s ? Object.keys(s.state ?? {})[0] : 'desconhecido'
        return (
          <div key={c.name} className="card">
            <div className="card-title">
              <strong>{c.name}</strong>
              <span className={s?.ready ? 'ok' : 'warn'}>{s?.ready ? 'pronto' : state}</span>
              {s?.restartCount ? <span className="muted">{s.restartCount} reinício(s)</span> : null}
            </div>
            <div className="mono small">{c.image}</div>
            {c.ports?.length > 0 && (
              <div className="ports">
                {c.ports.map((p: any) => (
                  <button key={p.containerPort} className="chip button" onClick={() => forward(p.containerPort)} title="Abrir port-forward">
                    {p.name ? `${p.name} ` : ''}
                    {p.containerPort}/{p.protocol ?? 'TCP'} ↗
                  </button>
                ))}
              </div>
            )}
            {(c.resources?.requests || c.resources?.limits || usage.has(c.name)) && (
              <div className="rgauges">
                <Gauge
                  label="CPU"
                  icon="cpu"
                  usage={usage.get(c.name)?.cpu}
                  request={parseCpu(c.resources?.requests?.cpu)}
                  limit={parseCpu(c.resources?.limits?.cpu)}
                  format={formatCores}
                />
                <Gauge
                  label="Memória"
                  icon="memory"
                  usage={usage.get(c.name)?.memory}
                  request={parseMemory(c.resources?.requests?.memory)}
                  limit={parseMemory(c.resources?.limits?.memory)}
                  format={formatBytes}
                />
              </div>
            )}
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
      confirmLabel: 'Salvar',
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
            <td>{e.reason}</td>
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
        Abre uma porta no seu computador (127.0.0.1) que leva até um pod pronto deste Service. O encaminhamento fica ativo até você parar ou fechar o app,
        e também aparece em Rede › Port-forwards.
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
                        <button className="link" onClick={() => void kube().openExternal(`http://localhost:${a.localPort}`)} title="Abrir no navegador">
                          localhost:{a.localPort}
                        </button>
                        <button className="icon-btn" title="Copiar endereço" onClick={() => void navigator.clipboard.writeText(`localhost:${a.localPort}`).then(() => dialog.notify('Endereço copiado'))}>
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
      {ports.some((p) => (p.protocol ?? 'TCP') !== 'TCP') && <p className="muted small">Portas UDP não podem ser encaminhadas (o Kubernetes só encaminha TCP).</p>}
    </div>
  )
}
