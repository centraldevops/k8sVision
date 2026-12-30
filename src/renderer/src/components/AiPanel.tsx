import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { errorText, kube } from '../util'
import { Icon } from './icons'
import { attachClipboard } from '../termClipboard'

interface Props {
  width: number
  onResize(w: number): void
  onClose(): void
  /** Muda a cada clique em "Perguntar à IA" com o painel já aberto: abre uma conversa nova. */
  session: number
  onNewSession(): void
}

/** Painel lateral com a ferramenta de IA rodando num terminal real (PTY) dentro do app. */
export function AiPanel({ width, onResize, onClose, session, onNewSession }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [info, setInfo] = useState<{ tool: string; context: string }>()
  const [status, setStatus] = useState('Abrindo…')

  useEffect(() => {
    const term = new Terminal({
      fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: true,
      theme: { background: '#0b1015' }
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(hostRef.current!)
    const offClip = attachClipboard(term, hostRef.current!)
    fit.fit()

    let id: string | undefined
    let alive = true
    const pending: string[] = []
    const offData = kube().ai.onData((sid, d) => {
      if (id === undefined) pending.push(d) // a saída pode chegar antes da resposta do launch
      else if (sid === id) term.write(d)
    })
    const offExit = kube().ai.onExit((sid, code) => {
      if (sid !== id) return
      term.writeln(`\r\n\x1b[90m[conversa encerrada${code ? ` · código ${code}` : ''}]\x1b[0m`)
      setStatus('Encerrada')
      id = undefined
    })
    const input = term.onData((d) => id && kube().ai.write(id, d))
    const resize = term.onResize(({ cols, rows }) => id && kube().ai.resize(id, cols, rows))
    const observer = new ResizeObserver(() => {
      try {
        fit.fit()
      } catch {
        /* painel escondido */
      }
    })
    observer.observe(hostRef.current!)

    // Pequena espera: no modo de desenvolvimento o React monta e desmonta a tela em seguida,
    // e assim a ferramenta não é aberta duas vezes.
    const timer = setTimeout(() => kube()
      .ai.launch({ cols: term.cols, rows: term.rows })
      .then((res) => {
        if (!alive) return void kube().ai.stop(res.id)
        id = res.id
        pending.splice(0).forEach((d) => term.write(d))
        setInfo({ tool: res.tool, context: res.context })
        setStatus('')
        term.focus()
      })
      .catch((err) => {
        setStatus('Falhou')
        term.writeln(`\x1b[31m${errorText(err)}\x1b[0m`)
      }), 150)

    return () => {
      alive = false
      clearTimeout(timer)
      observer.disconnect()
      input.dispose()
      resize.dispose()
      offData()
      offExit()
      if (id) void kube().ai.stop(id)
      offClip()
      term.dispose()
    }
  }, [session])

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    const x0 = e.clientX
    const w0 = width
    const move = (ev: MouseEvent) => onResize(Math.max(360, Math.min(window.innerWidth - 480, w0 + x0 - ev.clientX)))
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <aside className="ai-panel" style={{ width }}>
      <div className="ai-grip" onMouseDown={startDrag} title="Arraste para redimensionar" />
      <div className="ai-panel-head">
        <Icon name="ai" size={16} />
        <strong>Assistente de IA</strong>
        <span className="muted ellipsis">{info ? `${info.tool} · ${info.context}` : ''}</span>
        {status && <span className="muted">{status}</span>}
        <span className="grow" />
        <button onClick={onNewSession} title="Encerra esta conversa e abre outra">
          Nova conversa
        </button>
        <button className="icon-btn" onClick={onClose} title="Fechar o painel (encerra a conversa)">
          ×
        </button>
      </div>
      <div className="ai-term" ref={hostRef} />
    </aside>
  )
}
