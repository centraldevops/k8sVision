/**
 * Tela de topologia do K8sVision: cartões posicionados livremente, ligados por curvas com
 * animação de fluxo. Arrastar o fundo move a vista, a roda do mouse com Ctrl dá zoom, os cartões
 * podem ser arrastados pelo título e "Organizar" volta ao layout em cascata.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'

export interface FlowNode {
  id: string
  /** Nó pai no layout em cascata (o cartão fica à direita e abaixo dele). */
  parent?: string
  content: ReactNode
  className?: string
  /** Esmaecido (não bate com o filtro). */
  dim?: boolean
  /** Largura do cartão, em pixels. */
  width?: number
}

export interface FlowEdge {
  id: string
  from: string
  to: string
  label?: ReactNode
  tone?: 'ok' | 'warn' | 'error' | 'idle'
  /** Mostra o fluxo animado nesta ligação. */
  flow?: boolean
  /** Velocidade relativa do fluxo: 0 (parado) a 1 (rápido). */
  speed?: number
}

interface Props {
  nodes: FlowNode[]
  edges: FlowEdge[]
  /** Liga a animação de fluxo nas ligações com flow=true. */
  animate: boolean
  /** Muda quando o layout deve ser refeito (por exemplo, outro objeto). */
  layoutKey: string
  toolbar?: ReactNode
  onExport?(rect: DOMRect): void
}

type Pt = { x: number; y: number }
const DX = 150 // deslocamento horizontal de cada nível da cascata
const GAP = 26 // espaço vertical entre cartões

export function FlowCanvas({ nodes, edges, animate, layoutKey, toolbar, onExport }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [sizes, setSizes] = useState<Record<string, { w: number; h: number }>>({})
  const [moved, setMoved] = useState<Record<string, Pt>>({})
  const [view, setView] = useState({ x: 24, y: 24, z: 1 })
  const fitted = useRef('')
  const [full, setFull] = useState(false)
  // Tela cheia vale para o diagrama inteiro (painel lateral incluído).
  useEffect(() => {
    const topo = host.current?.closest('.topo')
    topo?.classList.toggle('topo-full', full)
    if (!full) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      topo?.classList.remove('topo-full')
    }
  }, [full])
  const nodeEls = useRef(new Map<string, HTMLDivElement>())

  // Mede os cartões para posicionar e ligar as curvas.
  useLayoutEffect(() => {
    const next: Record<string, { w: number; h: number }> = {}
    let changed = false
    for (const n of nodes) {
      const el = nodeEls.current.get(n.id)
      if (!el) continue
      const s = { w: el.offsetWidth, h: el.offsetHeight }
      next[n.id] = s
      if (sizes[n.id]?.w !== s.w || sizes[n.id]?.h !== s.h) changed = true
    }
    if (changed || Object.keys(next).length !== Object.keys(sizes).length) setSizes(next)
  })

  useEffect(() => {
    setMoved({})
    fitted.current = ''
  }, [layoutKey])

  /** Cascata: percorre a árvore de pais em profundidade; cada cartão desce uma linha e anda um nível. */
  const auto = useMemo(() => {
    const pos: Record<string, Pt> = {}
    const kids = new Map<string, FlowNode[]>()
    const ids = new Set(nodes.map((n) => n.id))
    const roots: FlowNode[] = []
    for (const n of nodes) {
      if (n.parent && ids.has(n.parent)) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n])
      else roots.push(n)
    }
    let y = 0
    const place = (n: FlowNode, depth: number) => {
      pos[n.id] = { x: depth * DX, y }
      y += (sizes[n.id]?.h ?? 90) + GAP
      for (const c of kids.get(n.id) ?? []) place(c, depth + 1)
    }
    for (const r of roots) place(r, 0)
    return pos
  }, [nodes, sizes])

  const posOf = useCallback((id: string): Pt => moved[id] ?? auto[id] ?? { x: 0, y: 0 }, [moved, auto])

  const fit = useCallback(() => {
    const el = host.current
    if (!el || !nodes.length) return
    let x1 = Infinity
    let y1 = Infinity
    let x2 = -Infinity
    let y2 = -Infinity
    for (const n of nodes) {
      const p = posOf(n.id)
      const s = sizes[n.id] ?? { w: 260, h: 90 }
      x1 = Math.min(x1, p.x)
      y1 = Math.min(y1, p.y)
      x2 = Math.max(x2, p.x + s.w)
      y2 = Math.max(y2, p.y + s.h)
    }
    const pad = 28
    const z = Math.max(0.35, Math.min(1, (el.clientWidth - pad * 2) / (x2 - x1), (el.clientHeight - pad * 2) / (y2 - y1)))
    setView({ z, x: pad - x1 * z + Math.max(0, (el.clientWidth - pad * 2 - (x2 - x1) * z) / 2), y: pad - y1 * z })
  }, [nodes, sizes, posOf])

  // Enquadra uma vez, quando todos os cartões já foram medidos.
  useEffect(() => {
    if (fitted.current === layoutKey) return
    if (nodes.length && nodes.every((n) => sizes[n.id])) {
      fitted.current = layoutKey
      fit()
    }
  }, [sizes, nodes, layoutKey, fit])

  // Arrastar: o fundo move a vista; o título de um cartão move o cartão.
  const drag = useRef<{ kind: 'pan' | 'node'; id?: string; sx: number; sy: number; ox: number; oy: number } | null>(null)
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const t = e.target as HTMLElement
    if (t.closest('button, a, input, select, textarea')) return
    const handle = t.closest('[data-drag]') as HTMLElement | null
    const card = t.closest('[data-node]') as HTMLElement | null
    if (handle && card) {
      const id = card.dataset.node!
      const p = posOf(id)
      drag.current = { kind: 'node', id, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y }
    } else if (!card) {
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y }
    } else return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.sx
    const dy = e.clientY - d.sy
    if (d.kind === 'pan') setView((v) => ({ ...v, x: d.ox + dx, y: d.oy + dy }))
    else setMoved((m) => ({ ...m, [d.id!]: { x: d.ox + dx / view.z, y: d.oy + dy / view.z } }))
  }
  const onPointerUp = () => {
    drag.current = null
  }
  const onWheel = (e: React.WheelEvent) => {
    const el = host.current
    if (!el) return
    if (e.ctrlKey || e.metaKey) {
      const r = el.getBoundingClientRect()
      const mx = e.clientX - r.left
      const my = e.clientY - r.top
      setView((v) => {
        const z = Math.max(0.3, Math.min(2, v.z * (e.deltaY < 0 ? 1.1 : 1 / 1.1)))
        return { z, x: mx - ((mx - v.x) * z) / v.z, y: my - ((my - v.y) * z) / v.z }
      })
    } else {
      setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
    }
  }
  const zoomBy = (f: number) => {
    const el = host.current
    const cx = (el?.clientWidth ?? 600) / 2
    const cy = (el?.clientHeight ?? 400) / 2
    setView((v) => {
      const z = Math.max(0.3, Math.min(2, v.z * f))
      return { z, x: cx - ((cx - v.x) * z) / v.z, y: cy - ((cy - v.y) * z) / v.z }
    })
  }

  // Curvas: saem da base do cartão de origem (perto da esquerda) e entram pela esquerda do destino.
  const paths = edges
    .map((e) => {
      const a = posOf(e.from)
      const b = posOf(e.to)
      const sa = sizes[e.from]
      const sb = sizes[e.to]
      if (!sa || !sb) return null
      let sx: number
      let sy: number
      const ex = b.x
      const ey = b.y + sb.h / 2
      if (ex > a.x + 40 && ey > a.y + sa.h) {
        sx = a.x + Math.min(48, sa.w / 4)
        sy = a.y + sa.h
      } else {
        // Destino ao lado ou acima: sai pela direita.
        sx = a.x + sa.w
        sy = a.y + sa.h / 2
      }
      const vertical = sy === a.y + sa.h
      const c1 = vertical ? { x: sx, y: sy + Math.max(30, (ey - sy) * 0.7) } : { x: sx + Math.max(40, (ex - sx) * 0.5), y: sy }
      const c2 = { x: ex - Math.max(40, (ex - sx) * 0.5), y: ey }
      const d = `M${sx},${sy} C${c1.x},${c1.y} ${c2.x},${c2.y} ${ex},${ey}`
      // Ponto do meio da curva (t = 0,5) para o rótulo.
      const mid = { x: (sx + 3 * c1.x + 3 * c2.x + ex) / 8, y: (sy + 3 * c1.y + 3 * c2.y + ey) / 8 }
      return { e, d, mid }
    })
    .filter(Boolean) as { e: FlowEdge; d: string; mid: Pt }[]

  return (
    <div className="flow">
      <div className="flow-tools">
        {toolbar}
        <span className="push" />
        <button title="Diminuir (Ctrl + roda do mouse)" onClick={() => zoomBy(1 / 1.15)}>
          −
        </button>
        <button title="Enquadrar tudo" onClick={fit}>
          Zoom: {Math.round(view.z * 100)}%
        </button>
        <button title="Aumentar (Ctrl + roda do mouse)" onClick={() => zoomBy(1.15)}>
          +
        </button>
        <button
          title="Volta os cartões para a cascata e enquadra tudo"
          onClick={() => {
            setMoved({})
            fitted.current = ''
          }}
        >
          ⇄ Organizar
        </button>
        <button title={full ? 'Sair da tela cheia (Esc)' : 'Tela cheia'} onClick={() => setFull(!full)}>
          {full ? '⤡' : '⤢'}
        </button>
        {onExport && (
          <button title="Salva a área visível do diagrama como imagem PNG" onClick={() => host.current && onExport(host.current.getBoundingClientRect())}>
            ⤓ Exportar PNG
          </button>
        )}
      </div>
      <div
        ref={host}
        className="flow-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        <div className="flow-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
          <svg className="flow-edges" width="1" height="1" overflow="visible">
            {paths.map(({ e, d }) => (
              <g key={e.id} className={`flow-edge ${e.tone ?? 'ok'}`}>
                <path className="glow" d={d} />
                <path className="line" d={d} />
                {animate && e.flow && (e.speed ?? 0.5) > 0 && (
                  <path className="dash" d={d} style={{ animationDuration: `${(2.6 - 2 * Math.min(1, e.speed ?? 0.5)).toFixed(2)}s` }} />
                )}
              </g>
            ))}
          </svg>
          {paths
            .filter((p) => p.e.label)
            .map(({ e, mid }) => (
              <div key={e.id} className={`flow-label ${e.tone ?? ''}`} style={{ left: mid.x, top: mid.y }}>
                {e.label}
              </div>
            ))}
          {nodes.map((n) => {
            const p = posOf(n.id)
            return (
              <div
                key={n.id}
                data-node={n.id}
                ref={(el) => {
                  if (el) nodeEls.current.set(n.id, el)
                  else nodeEls.current.delete(n.id)
                }}
                className={`flow-node ${n.className ?? ''} ${n.dim ? 'dim' : ''}`}
                style={{ left: p.x, top: p.y, width: n.width }}
              >
                {n.content}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

/** Chave liga/desliga do painel lateral. */
export function Toggle({ on, label, onChange, title }: { on: boolean; label: string; onChange(v: boolean): void; title?: string }) {
  return (
    <button className={`flow-toggle ${on ? 'on' : ''}`} title={title} onClick={() => onChange(!on)}>
      <span className="knob" />
      {label}
    </button>
  )
}
