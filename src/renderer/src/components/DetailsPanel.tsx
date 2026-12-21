import { useEffect, useState } from 'react'
import type { ResourceRef } from '@shared/api'
import { age, type KubeObject, type ResourceKind } from '@shared/resources'
import { errorText, kube } from '../util'
import { useDialog } from './Dialog'
import { LogsView } from './LogsView'
import { ShellView } from './ShellView'
import { NodePods, NodeShellView } from './NodeViews'
import { YamlEditor } from './YamlEditor'

type Tab = 'resumo' | 'yaml' | 'eventos' | 'logs' | 'shell' | 'pods' | 'node-shell'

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

  const tabs: [Tab, string][] = [
    ['resumo', 'Resumo'],
    ['yaml', 'YAML'],
    ['eventos', 'Eventos'],
    ...(isPod ? ([['logs', 'Logs'], ['shell', 'Shell']] as [Tab, string][]) : []),
    ...(isNode ? ([['pods', 'Pods'], ['node-shell', 'Shell do nó']] as [Tab, string][]) : [])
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
          <button className="danger" onClick={doDelete}>
            Excluir
          </button>
          <button className="icon" title="Fechar" onClick={onClose}>
            ✕
          </button>
        </div>
      </header>
      <div className="tabs">
        {tabs.map(([id, label]) => (
          <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="tab-body">
        {tab === 'resumo' && <Summary obj={obj} kind={kind} />}
        {tab === 'yaml' && <YamlEditor refObj={ref} onSaved={onChanged} />}
        {tab === 'eventos' && <Events refObj={ref} />}
        {tab === 'logs' && isPod && <LogsView pod={obj} />}
        {tab === 'shell' && isPod && <ShellView pod={obj} />}
        {tab === 'pods' && isNode && <NodePods node={ref.name} onOpenPod={onOpenPod} />}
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

function Summary({ obj, kind }: { obj: KubeObject; kind: ResourceKind }) {
  const m = obj.metadata
  return (
    <div className="summary">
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
      {kind.kind === 'Secret' && <SecretData secret={obj} />}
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

function PodContainers({ pod }: { pod: KubeObject }) {
  const dialog = useDialog()
  const statuses = new Map<string, any>((pod.status?.containerStatuses ?? []).map((s: any) => [s.name, s]))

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
            {(c.resources?.requests || c.resources?.limits) && (
              <div className="small muted">
                requests: {JSON.stringify(c.resources?.requests ?? {})} · limits: {JSON.stringify(c.resources?.limits ?? {})}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

function decodeBase64(v: string): string {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(v), (c) => c.charCodeAt(0)))
  } catch {
    return v
  }
}

function SecretData({ secret }: { secret: KubeObject }) {
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const entries = Object.entries<string>(secret.data ?? {})
  return (
    <>
      <h3>Dados</h3>
      {entries.length === 0 && <div className="muted">Sem dados</div>}
      {entries.map(([k, v]) => (
        <div key={k} className="card">
          <div className="card-title">
            <strong>{k}</strong>
            <button className="link" onClick={() => setShown({ ...shown, [k]: !shown[k] })}>
              {shown[k] ? 'Ocultar' : 'Mostrar'}
            </button>
          </div>
          <pre className="mono small">{shown[k] ? decodeBase64(v) : '••••••••'}</pre>
        </div>
      ))}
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
