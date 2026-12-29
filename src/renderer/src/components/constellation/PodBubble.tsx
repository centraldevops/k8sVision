/**
 * Bolha de um pod: esfera com volume (gradiente do claro ao escuro), reflexo oval no alto à
 * esquerda, borda clara, halo na cor do status e uma leve respiração. Se couber, nome e valor em
 * uso aparecem dentro; reinícios viram um selo vermelho na borda. A posição é controlada pelo
 * movimento (useBubbleMotion), não pelo React; cor e tamanho mudam com transição.
 */
import { memo, useCallback } from 'react'
import { hash } from './layout'
import type { Level } from './colors'

interface Props {
  id: string
  r: number
  level: Level
  name: string
  value: string
  restarts: number
  selected: boolean
  dim: boolean
  oom: boolean
  bind(key: string, el: SVGGElement | null): void
  onSelect(key: string): void
  onHover(key: string | undefined): void
}

function truncate(s: string, max: number) {
  return s.length > max ? s.slice(0, Math.max(3, max - 1)) + '…' : s
}

export const PodBubble = memo(function PodBubble({ id, r, level, name, value, restarts, selected, dim, oom, bind, onSelect, onHover }: Props) {
  const ref = useCallback((el: SVGGElement | null) => bind(id, el), [bind, id])
  // Bolhas pequenas ficam sem texto: nome e valor aparecem no card ao passar o mouse.
  const showText = r >= 28
  const fs = Math.max(7, Math.min(13, r / 3.6))
  const chars = Math.max(4, Math.floor((r * 1.7) / (fs * 0.62)))
  const h = hash(id)
  // Cada bolha respira no seu ritmo, para o conjunto não pulsar em uníssono.
  const breathe = { animationDuration: `${3.2 + (h % 23) / 10}s`, animationDelay: `-${(h >>> 7) % 40 / 10}s` }
  const badge = restarts > 0 ? (restarts > 99 ? '99+' : `×${restarts}`) : ''
  const br = Math.max(6, Math.min(9, r * 0.22))
  return (
    <g
      ref={ref}
      className={`cs-bubble lv-${level} ${selected ? 'sel' : ''} ${dim ? 'dim' : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        onSelect(id)
      }}
      onMouseEnter={() => onHover(id)}
      onMouseLeave={() => onHover(undefined)}
      onDoubleClick={(e) => e.stopPropagation()}
      role="button"
      aria-label={`${name}: ${value}`}
    >
      <g className="cs-scale">
        <g className="cs-breathe" style={breathe}>
          <circle className="cs-halo" r={r * 1.45} style={{ r: r * 1.45 }} fill={`url(#cs-halo-${level})`} />
          <circle className="cs-body" r={r} style={{ r }} fill={`url(#cs-ball-${level})`} />
          <circle className="cs-core" r={r} style={{ r }} fill={`url(#cs-core-${level})`} />
          <circle className="cs-rim" r={r - 0.8} style={{ r: r - 0.8 }} />
          <ellipse className="cs-shine" cx={-r * 0.3} cy={-r * 0.46} rx={r * 0.42} ry={r * 0.24} style={{ cx: -r * 0.3, cy: -r * 0.46, rx: r * 0.42, ry: r * 0.24 }} fill="url(#cs-shine)" />
          <circle className="cs-spark" cx={-r * 0.48} cy={-r * 0.5} r={Math.max(1.2, r * 0.06)} />
        </g>
        {showText && (
          <>
            <text className="cs-name" y={-fs * 0.15} fontSize={fs}>
              {truncate(name, chars)}
            </text>
            <text className="cs-val" y={fs * 1.15} fontSize={fs * 1.12}>
              {value}
            </text>
          </>
        )}
        {badge && (
          <g className="cs-restart" transform={`translate(${r * 0.7}, ${-r * 0.7})`}>
            <title>{restarts} reinício(s)</title>
            <circle r={br} />
            <text fontSize={br * 0.95}>{badge}</text>
          </g>
        )}
        {oom && (
          <g transform={`translate(${-r * 0.7}, ${-r * 0.7})`}>
            <title>Risco de OOMKill</title>
            <circle r={7} className="cs-oom" />
            <text className="cs-oom-t" fontSize={5.5}>
              OOM
            </text>
          </g>
        )}
        {selected && <circle className="cs-ring" r={r + 4} />}
      </g>
    </g>
  )
})
