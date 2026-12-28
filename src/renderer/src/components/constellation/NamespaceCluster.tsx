/**
 * Área de um namespace: uma mancha de luz difusa atrás do aglomerado, o círculo tracejado discreto
 * e o rótulo com o contador de pods. Cada namespace tem a sua cor de rótulo (fixa, pelo nome);
 * com pods em atenção ou críticos o rótulo e a mancha passam a laranja ou vermelho.
 */
import type { ReactNode } from 'react'
import { hash } from './layout'

/** Cores de rótulo, sem laranja e vermelho, que ficam para o status. */
export const NS_HUES = ['#38bdf8', '#a78bfa', '#2dd4bf', '#f472b6', '#818cf8', '#22d3ee', '#a3e635', '#c084fc']

interface Props {
  ns: string
  cx: number
  cy: number
  R: number
  count: number
  tone: 'ok' | 'warn' | 'crit'
  dim: boolean
  onLabel(): void
  children?: ReactNode
}

export function NamespaceCluster({ ns, cx, cy, R, count, tone, dim, onLabel, children }: Props) {
  const w = Math.max(70, ns.length * 7.4 + 24)
  const hi = hash(ns) % NS_HUES.length
  const color = tone === 'crit' ? '#f87171' : tone === 'warn' ? '#fb923c' : NS_HUES[hi]
  const neb = tone === 'ok' ? `cs-neb-${hi}` : `cs-neb-${tone}`
  const h = hash(ns + '~')
  return (
    <g className={`cs-cluster tone-${tone} ${dim ? 'dim' : ''}`}>
      <circle
        className="cs-neb"
        cx={cx}
        cy={cy}
        r={R * 1.5}
        fill={`url(#${neb})`}
        style={{ animationDuration: `${9 + (h % 70) / 10}s`, animationDelay: `-${(h >>> 8) % 90 / 10}s` }}
      />
      <circle className="cs-area" cx={cx} cy={cy} r={R} />
      <g
        className="cs-label"
        transform={`translate(${cx}, ${cy - R - 16})`}
        onClick={(e) => {
          e.stopPropagation()
          onLabel()
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        style={{ color }}
      >
        <title>Aproximar {ns}</title>
        <rect x={-w / 2} y={-11} width={w} height={22} rx={4} />
        <text className="cs-label-t">{ns}</text>
        <text className="cs-count" x={w / 2 + 8}>
          {count}
        </text>
      </g>
      {children && <g transform={`translate(${cx}, ${cy})`}>{children}</g>}
    </g>
  )
}
