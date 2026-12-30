import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { errorText, kube } from '../util'
import { attachClipboard } from '../termClipboard'

export interface DockTab {
  key: string
  title: string
}

interface Props {
  tabs: DockTab[]
  active?: string
  height: number
  onSelect(key: string): void
  onClose(key: string): void
  onNew(): void
  onHide(): void
  onResize(h: number): void
}

/** Painel inferior com abas de terminal. Abas inativas continuam rodando em segundo plano. */
export function Dock({ tabs, active, height, onSelect, onClose, onNew, onHide, onResize }: Props) {
  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    const y0 = e.clientY
    const h0 = height
    const move = (ev: MouseEvent) => onResize(Math.max(120, Math.min(window.innerHeight - 160, h0 + y0 - ev.clientY)))
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <div className="dock" style={{ height }}>
      <div className="dock-grip" onMouseDown={startDrag} title="Arraste para redimensionar" />
      <div className="dock-tabs">
        {tabs.map((t) => (
          <div key={t.key} className={`dock-tab ${t.key === active ? 'active' : ''}`} onClick={() => onSelect(t.key)}>
            <span className="ellipsis">⌨ {t.title}</span>
            <button
              className="chip-x"
              title="Fechar aba"
              onClick={(e) => {
                e.stopPropagation()
                onClose(t.key)
              }}
            >
              ×
            </button>
          </div>
        ))}
        <button className="icon-btn" title="Novo terminal" onClick={onNew}>
          +
        </button>
        <span className="grow" />
        <button className="icon-btn" title="Esconder painel (as abas continuam abertas)" onClick={onHide}>
          ▾
        </button>
      </div>
      <div className="dock-body">
        {tabs.map((t) => (
          <div key={t.key} className="dock-pane" style={{ display: t.key === active ? 'flex' : 'none' }}>
            <LocalTerminal visible={t.key === active} />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Terminal local: edição de linha feita aqui, cada linha roda como um comando no processo principal. */
function LocalTerminal({ visible }: { visible: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<FitAddon | undefined>(undefined)

  useEffect(() => {
    if (visible) setTimeout(() => fitRef.current?.fit(), 0)
  }, [visible])

  useEffect(() => {
    const term = new Terminal({
      fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
      fontSize: 13,
      cursorBlink: true,
      convertEol: false,
      theme: { background: '#0b1015' }
    })
    const fit = new FitAddon()
    fitRef.current = fit
    term.loadAddon(fit)
    term.open(hostRef.current!)
    const offClip = attachClipboard(term, hostRef.current!)
    fit.fit()

    let id: string | undefined
    let context = ''
    let cwd = ''
    let line = ''
    let busy = false
    const history: string[] = []
    let hIndex = 0

    const shortCwd = () => (cwd.length > 40 ? '…' + cwd.slice(-39) : cwd)
    const prompt = () => term.write(`\r\n\x1b[36m${context}\x1b[0m \x1b[90m${shortCwd()}\x1b[0m\r\n\x1b[32m❯\x1b[0m `)
    const replaceLine = (next: string) => {
      term.write('\b \b'.repeat([...line].length))
      line = next
      term.write(line)
    }

    const submit = async () => {
      const cmd = line.trim()
      line = ''
      term.write('\r\n')
      if (!cmd) return prompt()
      if (history[history.length - 1] !== cmd) history.push(cmd)
      hIndex = history.length
      if (cmd === 'clear' || cmd === 'cls') {
        term.clear()
        return prompt()
      }
      if (!id) return prompt()
      busy = true
      try {
        await kube().terminal.run(id, cmd)
      } catch (err) {
        busy = false
        term.write(`\x1b[31m${errorText(err)}\x1b[0m`)
        prompt()
      }
    }

    const offData = kube().terminal.onData((sid, chunk) => sid === id && term.write(chunk))
    const offExit = kube().terminal.onExit((sid, code, newCwd) => {
      if (sid !== id) return
      busy = false
      cwd = newCwd
      if (code) term.write(`\x1b[90m[saiu com código ${code}]\x1b[0m`)
      prompt()
    })

    const input = term.onData((d) => {
      if (d === '\x03') {
        if (busy && id) void kube().terminal.interrupt(id)
        else {
          term.write('^C')
          line = ''
          prompt()
        }
        return
      }
      if (busy) return
      if (d === '\r') return void submit()
      if (d === '\x7f' || d === '\b') {
        if (line) replaceLine([...line].slice(0, -1).join(''))
        return
      }
      if (d === '\x1b[A') {
        if (hIndex > 0) replaceLine(history[--hIndex])
        return
      }
      if (d === '\x1b[B') {
        if (hIndex < history.length) replaceLine(history[++hIndex] ?? '')
        return
      }
      if (d === '\x0c') {
        term.clear()
        return
      }
      if (d.startsWith('\x1b')) return // outras teclas de controle
      // Texto digitado ou colado: só a primeira linha roda; o resto é descartado com aviso.
      const [first, ...rest] = d.replace(/\r\n?/g, '\n').split('\n')
      const printable = first.replace(/[\x00-\x1f]/g, '')
      line += printable
      term.write(printable)
      if (rest.length) {
        void submit()
        if (rest.some((r) => r.trim())) term.write('\x1b[90m(apenas a primeira linha colada foi executada)\x1b[0m\r\n')
      }
    })

    const observer = new ResizeObserver(() => hostRef.current?.offsetParent && fit.fit())
    observer.observe(hostRef.current!)

    kube()
      .terminal.open()
      .then((s) => {
        id = s.id
        context = s.context
        cwd = s.cwd
        term.writeln(`\x1b[90mTerminal local do K8sVision. kubectl e helm usam o cluster \x1b[0m\x1b[36m${context}\x1b[0m\x1b[90m.`)
        term.writeln('Cada linha roda como um comando; Ctrl+C interrompe; ↑/↓ navegam no histórico.\x1b[0m')
        prompt()
        term.focus()
      })
      .catch((err) => term.writeln(`\x1b[31m${errorText(err)}\x1b[0m`))

    return () => {
      observer.disconnect()
      input.dispose()
      offData()
      offExit()
      if (id) void kube().terminal.close(id)
      offClip()
      term.dispose()
    }
  }, [])

  return <div ref={hostRef} className="term-host" />
}
