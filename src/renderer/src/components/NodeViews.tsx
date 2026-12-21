import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { age, phaseTone, podPhase, type KubeObject } from '@shared/resources'
import { errorText, kube } from '../util'
import { useDialog } from './Dialog'

/** Pods agendados no nó, de todos os namespaces. Clicar abre o pod. */
export function NodePods({ node, onOpenPod }: { node: string; onOpenPod?(pod: KubeObject): void }) {
  const [pods, setPods] = useState<KubeObject[]>()
  const [error, setError] = useState<string>()
  const [filter, setFilter] = useState('')

  useEffect(() => {
    let alive = true
    const load = () =>
      kube()
        .podsOnNode(node)
        .then((items) => {
          if (!alive) return
          items.sort((a, b) => `${a.metadata.namespace}/${a.metadata.name}`.localeCompare(`${b.metadata.namespace}/${b.metadata.name}`))
          setPods(items)
          setError(undefined)
        })
        .catch((err) => alive && setError(errorText(err)))
    load()
    const timer = setInterval(load, 5000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [node])

  if (error) return <div className="error-box flush">{error}</div>
  if (!pods) return <div className="muted">Carregando pods do nó…</div>

  const q = filter.trim().toLowerCase()
  const visible = q ? pods.filter((p) => `${p.metadata.namespace}/${p.metadata.name}`.toLowerCase().includes(q)) : pods
  const running = pods.filter((p) => podPhase(p) === 'Running').length

  return (
    <div className="node-pods">
      <div className="toolbar small flush">
        <span className="muted nowrap">
          {pods.length} pod(s) neste nó · {running} em execução
        </span>
        <input className="search" placeholder="Filtrar pods…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <table className="compact clickable">
        <thead>
          <tr>
            <th>Nome</th>
            <th>Namespace</th>
            <th>Prontos</th>
            <th>Reinícios</th>
            <th>Status</th>
            <th>Idade</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((p) => {
            const cs = p.status?.containerStatuses ?? []
            const phase = podPhase(p)
            return (
              <tr key={p.metadata.uid} onClick={() => onOpenPod?.(p)} title={onOpenPod ? 'Abrir o pod' : undefined}>
                <td className="mono">{p.metadata.name}</td>
                <td>{p.metadata.namespace}</td>
                <td>
                  {cs.filter((c: any) => c.ready).length}/{p.spec?.containers?.length ?? 0}
                </td>
                <td>{cs.reduce((n: number, c: any) => n + (c.restartCount ?? 0), 0)}</td>
                <td className={phaseTone(phase) ?? ''}>{phase}</td>
                <td>{age(p.metadata.creationTimestamp)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const IMAGE_KEY = 'k8svision.nodeShellImage'

/**
 * Shell no host do nó. Antes de conectar, explica e pede confirmação: o app cria um pod
 * privilegiado em kube-system, preso ao nó, e o apaga quando a sessão termina.
 */
export function NodeShellView({ node }: { node: string }) {
  const dialog = useDialog()
  const [image, setImage] = useState(() => localStorage.getItem(IMAGE_KEY) || 'docker.io/alpine:3.19')
  const [session, setSession] = useState(0)

  const start = async () => {
    const ok = await dialog.confirm({
      title: `Abrir shell no nó ${node}?`,
      message:
        `O K8sVision vai criar um pod privilegiado em kube-system, preso a este nó, com acesso ao host (hostPID, hostNetwork e nsenter). ` +
        `Você terá acesso de root ao nó. O pod é apagado quando a sessão terminar. Imagem: ${image}.`,
      confirmLabel: 'Criar pod e conectar',
      danger: true
    })
    if (!ok) return
    localStorage.setItem(IMAGE_KEY, image)
    setSession((s) => s + 1)
  }

  if (session === 0) {
    return (
      <div className="node-shell-start">
        <p>
          Abre um terminal no sistema do nó <strong>{node}</strong>, como root.
        </p>
        <p className="muted small">
          Para isso, o K8sVision cria um pod temporário e privilegiado em <span className="mono">kube-system</span>, preso a este nó. O pod é
          apagado quando você fecha a sessão (e, por segurança, se encerra sozinho em 4 horas). Você precisa de permissão para criar pods
          privilegiados.
        </p>
        <label className="field">
          <span>
            Imagem do pod (precisa ter <span className="mono">nsenter</span>)
          </span>
          <input value={image} onChange={(e) => setImage(e.target.value)} placeholder="docker.io/alpine:3.19" />
        </label>
        <p className="muted small">Se o cluster não acessa a internet, use uma imagem do registro interno, por exemplo um busybox ou alpine espelhado.</p>
        <div>
          <button className="primary" disabled={!image.trim()} onClick={start}>
            Abrir shell no nó
          </button>
        </div>
      </div>
    )
  }
  return <NodeTerminal key={session} node={node} image={image.trim()} onReconnect={start} />
}

function NodeTerminal({ node, image, onReconnect }: { node: string; image: string; onReconnect(): void }) {
  const hostRef = useRef<HTMLDivElement>(null)
  // O andamento (criar pod, aguardar) aparece na barra, não no terminal: o terminal abre direto no shell.
  const [status, setStatus] = useState('Preparando o acesso ao nó…')

  useEffect(() => {
    const term = new Terminal({ fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 13, cursorBlink: true, theme: { background: '#0b1015' } })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(hostRef.current!)
    fit.fit()

    const sessionId = crypto.randomUUID()
    let id: string | undefined = sessionId
    let alive = true
    const offData = kube().onExecData((sid, chunk) => {
      if (sid !== id) return
      setStatus('')
      term.write(chunk)
    })
    const offExit = kube().onExecExit((sid, reason) => {
      if (sid !== id) return
      term.writeln(`\r\n\x1b[90m[sessão encerrada${reason ? `: ${reason}` : ''}; o pod auxiliar foi apagado]\x1b[0m`)
      id = undefined
      setStatus('Sessão encerrada')
    })
    const input = term.onData((d) => id && kube().writeExec(id, d))
    const resize = term.onResize(({ cols, rows }) => id && kube().resizeExec(id, cols, rows))
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(hostRef.current!)

    // Pequena espera antes de criar o pod: se a tela for montada e desmontada em seguida
    // (como o React faz em modo de desenvolvimento), nenhum pod é criado à toa.
    let started = false
    const startTimer = setTimeout(() => {
      started = true
      kube()
        .startNodeShell({ id: sessionId, node, image, cols: term.cols, rows: term.rows })
        .then(() => alive && term.focus())
        .catch((err) => {
          id = undefined
          if (alive) setStatus('Falhou')
          if (alive) term.writeln(`\r\n\x1b[31m${errorText(err)}\x1b[0m`)
        })
    }, 150)

    return () => {
      alive = false
      observer.disconnect()
      input.dispose()
      resize.dispose()
      offData()
      offExit()
      clearTimeout(startTimer)
      // Fecha a sessão e apaga o pod, mesmo se ainda estiver iniciando.
      if (started) void kube().stopExec(sessionId)
      term.dispose()
    }
  }, [node, image])

  return (
    <div className="shell">
      <div className="toolbar small">
        <span className="muted">
          Nó <strong>{node}</strong> · imagem <span className="mono">{image}</span>
        </span>
        {status && <span className="muted">{status}</span>}
        <button onClick={onReconnect}>Nova sessão</button>
      </div>
      <div ref={hostRef} className="term-host" />
    </div>
  )
}
