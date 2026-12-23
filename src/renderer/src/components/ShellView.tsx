import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { KubeObject } from '@shared/resources'
import { errorText, kube } from '../util'

export function ShellView({ pod, container: chosen, onContainer }: { pod: KubeObject; container?: string; onContainer?(c: string): void }) {
  const containers: string[] = (pod.spec?.containers ?? []).map((c: any) => c.name)
  const [container, setOwn] = useState(chosen ?? containers[0])
  useEffect(() => {
    if (chosen && chosen !== container) setOwn(chosen)
  }, [chosen])
  const setContainer = (c: string) => (setOwn(c), onContainer?.(c))
  const [session, setSession] = useState(0)
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const term = new Terminal({
      fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
      fontSize: 13,
      cursorBlink: true,
      theme: { background: '#0b1015' }
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(hostRef.current!)
    fit.fit()
    term.writeln(`\x1b[90mConectando em ${pod.metadata.name}/${container}…\x1b[0m`)

    // Id criado aqui: o prompt inicial do shell chega antes da resposta da chamada.
    const sessionId = crypto.randomUUID()
    let id: string | undefined = sessionId
    let alive = true
    const offData = kube().onExecData((sid, chunk) => sid === id && term.write(chunk))
    const offExit = kube().onExecExit((sid, reason) => {
      if (sid !== id) return
      term.writeln(`\r\n\x1b[90m[sessão encerrada${reason ? `: ${reason}` : ''}]\x1b[0m`)
      id = undefined
    })
    const input = term.onData((d) => id && kube().writeExec(id, d))
    const resize = term.onResize(({ cols, rows }) => id && kube().resizeExec(id, cols, rows))
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(hostRef.current!)

    kube()
      .startExec({ id: sessionId, namespace: pod.metadata.namespace!, pod: pod.metadata.name, container, cols: term.cols, rows: term.rows })
      .then((sid) => {
        if (!alive) return void kube().stopExec(sid)
        term.focus()
      })
      .catch((err) => {
        id = undefined
        if (alive) term.writeln(`\r\n\x1b[31m${errorText(err)}\x1b[0m`)
      })

    return () => {
      alive = false
      observer.disconnect()
      input.dispose()
      resize.dispose()
      offData()
      offExit()
      if (id) void kube().stopExec(id)
      term.dispose()
    }
  }, [pod.metadata.namespace, pod.metadata.name, container, session])

  return (
    <div className="shell">
      <div className="toolbar small">
        <select value={container} onChange={(e) => setContainer(e.target.value)}>
          {containers.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <button onClick={() => setSession((s) => s + 1)}>Reconectar</button>
      </div>
      <div ref={hostRef} className="term-host" />
    </div>
  )
}
