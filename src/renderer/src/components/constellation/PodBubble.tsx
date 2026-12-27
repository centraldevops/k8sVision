/**
 * Bolha de um pod: esfera com gradiente radial, halo na cor do status, reflexo no canto superior
 * esquerdo e, se couber, o nome e o valor em uso no centro. Cor e tamanho mudam com transição.
 */
import { memo } from 'react'
import type { Level } from './colors'

interface Props {
  x: number
  y: number
  r: number
  level: Level
  name: string
  value: string
  selected: boolean
  dim: boolean
  oom: boolean
  onSelect(e: React.MouseEvent): void
}

function truncate(s: string, max: number) {
  return s.length > max ? s.slice(0, Math.max(3, max - 1)) + '…' : s
}

export const PodBubble = memo(function PodBubble({ x, y, r, level, name, value, selected, dim, oom, onSelect }: Props) {
  const showText = r >= 17
  const fs = Math.max(7, Math.min(13, r / 3.6))
  const chars = Math.max(4, Math.floor((r * 1.7) / (fs * 0.62)))
  return (
    <g
      className={`cs-bubble lv-${level} ${selected ? 'sel' : ''} ${dim ? 'dim' : ''}`}
      style={{ transform: `translate(${x}px, ${y}px)` }}
      onClick={(e) => {
        e.stopPropagation()
        onSelect(e)
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      role="button"
      aria-label={`${name}: ${value}`}
    >
      <g className="cs-scale">
        <circle className="cs-halo" r={r * 1.32} style={{ r: r * 1.32 }} fill={`url(#cs-halo-${level})`} />
        <circle className="cs-body" r={r} style={{ r }} fill={`url(#cs-ball-${level})`} />
        <circle className="cs-rim" r={r - 0.75} style={{ r: r - 0.75 }} />
        <ellipse className="cs-shine" cx={-r * 0.32} cy={-r * 0.42} rx={r * 0.38} ry={r * 0.22} fill="url(#cs-shine)" />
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
        {oom && (
          <g transform={`translate(${r * 0.62}, ${-r * 0.62})`}>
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
