import { useEffect, useState } from 'react'
import type { ClusterOverview } from '@shared/api'
import { age } from '@shared/resources'
import { errorText, formatBytes, formatCores, kube } from '../util'

function Gauge({ label, used, total, format }: { label: string; used?: number; total: number; format(n?: number): string }) {
  const pct = used != null && total > 0 ? Math.min(100, (used / total) * 100) : undefined
  return (
    <div className="gauge">
      <div className="gauge-label">{label}</div>
      <div className="gauge-bar">
        <div className={`gauge-fill ${pct != null && pct > 85 ? 'hot' : ''}`} style={{ width: `${pct ?? 0}%` }} />
      </div>
      <div className="gauge-text">
        {pct != null ? `${format(used)} de ${format(total)} (${pct.toFixed(0)}%)` : `${format(total)} alocável`}
      </div>
    </div>
  )
}

export function Overview({ refreshKey }: { refreshKey: number }) {
  const [data, setData] = useState<ClusterOverview>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    let alive = true
    const load = () =>
      kube()
        .overview()
        .then((d) => alive && (setData(d), setError(undefined)))
        .catch((e) => alive && setError(errorText(e)))
    void load()
    const t = setInterval(load, 10000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [refreshKey])

  if (error) return <div className="pad"><div className="error-box">{error}</div></div>
  if (!data) return <div className="muted pad">Carregando visão geral…</div>

  return (
    <div className="overview">
      <div className="toolbar">
        <h2>Visão geral</h2>
        {data.version && <span className="muted">Kubernetes {data.version}</span>}
      </div>
      <div className="stats">
        <div className="stat">
          <div className="stat-value">
            {data.nodes.ready}/{data.nodes.total}
          </div>
          <div className="stat-label">Nós prontos</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data.pods.total}</div>
          <div className="stat-label">Pods</div>
        </div>
        <div className="stat">
          <div className="stat-value ok">{data.pods.running}</div>
          <div className="stat-label">Em execução</div>
        </div>
        <div className="stat">
          <div className="stat-value warn">{data.pods.pending}</div>
          <div className="stat-label">Pendentes</div>
        </div>
        <div className="stat">
          <div className="stat-value error">{data.pods.failed}</div>
          <div className="stat-label">Com falha</div>
        </div>
        <div className="stat">
          <div className="stat-value">{data.namespaces}</div>
          <div className="stat-label">Namespaces</div>
        </div>
      </div>
      <div className="gauges">
        <Gauge label="CPU" used={data.cpu.usage} total={data.cpu.allocatable} format={formatCores} />
        <Gauge label="Memória" used={data.memory.usage} total={data.memory.allocatable} format={formatBytes} />
      </div>
      {!data.metricsAvailable && (
        <div className="hint">Instale o metrics-server no cluster para ver o uso de CPU e memória.</div>
      )}
      <h3>Avisos recentes</h3>
      {data.warnings.length === 0 ? (
        <div className="muted">Nenhum aviso. Tudo tranquilo.</div>
      ) : (
        <table className="compact">
          <thead>
            <tr>
              <th>Objeto</th>
              <th>Namespace</th>
              <th>Motivo</th>
              <th>Mensagem</th>
              <th>Visto</th>
            </tr>
          </thead>
          <tbody>
            {data.warnings.map((e) => (
              <tr key={e.metadata.uid}>
                <td>
                  {e.involvedObject?.kind}/{e.involvedObject?.name}
                </td>
                <td>{e.metadata.namespace}</td>
                <td className="warn">{e.reason}</td>
                <td>{e.message}</td>
                <td>{age(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
