import { useEffect, useState } from 'react'
import type { PortForwardInfo } from '@shared/api'
import { kube } from '../util'

export function PortForwards() {
  const [items, setItems] = useState<PortForwardInfo[]>([])
  const load = () => kube().listPortForwards().then(setItems)
  useEffect(() => {
    void load()
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [])
  return (
    <div className="table-view">
      <div className="toolbar">
        <h2>Port-forwards ativos</h2>
      </div>
      {items.length === 0 ? (
        <div className="muted pad">Nenhum port-forward ativo. Abra um Service (aba Port-forward) ou um pod (porta do container) para iniciar.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Destino</th>
              <th>Namespace</th>
              <th>Porta remota</th>
              <th>Endereço local</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {items.map((p) => (
              <tr key={p.id}>
                <td>
                  {p.service ? (
                    <>
                      service/{p.service}:{p.servicePort} <span className="muted small">via {p.pod}</span>
                    </>
                  ) : (
                    p.pod
                  )}
                </td>
                <td>{p.namespace}</td>
                <td>{p.remotePort}</td>
                <td>
                  <button className="link" onClick={() => kube().openExternal(`http://localhost:${p.localPort}`)}>
                    localhost:{p.localPort}
                  </button>
                </td>
                <td>
                  <button className="danger" onClick={() => kube().stopPortForward(p.id).then(load)}>
                    Parar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
