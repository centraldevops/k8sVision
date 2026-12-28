/**
 * Card do pod: abre ao passar o cursor numa bolha e fica preso com um clique. Fica perto da
 * bolha sem sair da área visível. Clicar fora ou Esc fecha.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { age } from '@shared/resources'
import { COLORS, fmtCpu, fmtMem, levelOf, statusText, usage, type Mode } from './colors'
import type { PodPoint } from './usePodMetrics'

interface Props {
  pod: PodPoint
  mode: Mode
  /** Posição da bolha na área do desenho (pixels) e o raio já com zoom. */
  anchor: { x: number; y: number; r: number }
  bounds: { width: number; height: number }
  metricsError?: string
  /** Preso por clique (borda mais forte); senão é só a prévia do hover. */
  pinned?: boolean
  onClose(): void
  onPointerEnter?(): void
  onPointerLeave?(): void
  onDescribe(): void
  onDetails?(): void
}

function line(used: number | undefined, lim: number | undefined, req: number | undefined, f: (v?: number) => string) {
  if (used === undefined) return 'sem métrica'
  const ref = lim ?? req
  if (!ref) return `${f(used)} (sem limit)`
  return `${f(used)} / ${f(ref)}${lim ? '' : ' req'} (${Math.round((used / ref) * 100)}%)`
}

export function PodDetailsPopover({ pod, mode, anchor, bounds, metricsError, pinned, onClose, onPointerEnter, onPointerLeave, onDescribe, onDetails }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: anchor.x + anchor.r + 12, top: anchor.y - 40 })

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    let left = anchor.x + anchor.r + 12
    if (left + w > bounds.width - 8) left = anchor.x - anchor.r - 12 - w
    left = Math.max(8, Math.min(left, bounds.width - w - 8))
    const top = Math.max(8, Math.min(anchor.y - h / 2, bounds.height - h - 8))
    setPos({ left, top })
  }, [anchor.x, anchor.y, anchor.r, bounds.width, bounds.height, pod.key, mode])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.cs-bubble')) onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [onClose])

  const lv = levelOf(pod, mode)
  const color = COLORS[lv].fill
  const cpuU = usage(pod, 'cpu')
  const memU = usage(pod, 'memory')
  return (
    <div
      ref={box}
      key={pod.key}
      className={`cs-pop cs-ui ${pinned ? 'pinned' : ''}`}
      style={{ left: pos.left, top: pos.top, borderColor: pinned ? color : `${color}99`, boxShadow: `0 12px 32px #000a, 0 0 ${pinned ? 22 : 14}px ${color}33` }}
      role="dialog"
      aria-label={`Pod ${pod.name}`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <span className="cs-pop-ns">● {pod.ns}</span>
      <div className="cs-pop-title" style={{ color }} title={pod.name}>
        {pod.name}
      </div>
      <dl>
        <dt>Namespace</dt>
        <dd>{pod.ns}</dd>
        <dt>Node</dt>
        <dd>{pod.node ?? '—'}</dd>
        <dt>CPU</dt>
        <dd className={mode === 'cpu' ? `lv-t-${lv}` : ''}>{metricsError ? 'n/d' : line(cpuU.used, pod.cpuLim, pod.cpuReq, fmtCpu)}</dd>
        <dt>Memória</dt>
        <dd className={mode === 'memory' ? `lv-t-${lv}` : ''}>{metricsError ? 'n/d' : line(memU.used, pod.memLim, pod.memReq, fmtMem)}</dd>
        <dt>Restarts</dt>
        <dd className={pod.restarts > 0 ? 'warn' : ''}>{pod.restarts}</dd>
        <dt>Status</dt>
        <dd className={`lv-t-${lv}`}>{statusText(pod, mode)}</dd>
        <dt>Age</dt>
        <dd>{age(pod.created)}</dd>
        {pod.containers > 1 && (
          <>
            <dt>Contêiner</dt>
            <dd title="Uso e limites são do contêiner principal">{pod.container} (de {pod.containers})</dd>
          </>
        )}
      </dl>
      {metricsError && <div className="muted small">Métricas indisponíveis: {metricsError}</div>}
      <div className="cs-pop-foot">
        {onDetails ? (
          <button className="linkish small" onClick={onDetails}>
            Clique para detalhes
          </button>
        ) : (
          <span />
        )}
        <button className="cs-describe" onClick={onDescribe}>
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 3.5h8l4 4v13H6z" />
            <path d="M14 3.5v4h4M9 12h6M9 15.5h6" />
          </svg>
          Describe
        </button>
      </div>
    </div>
  )
}
