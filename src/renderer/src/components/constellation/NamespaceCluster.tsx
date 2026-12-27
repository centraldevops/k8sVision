/**
 * Área de um namespace: círculo pontilhado discreto e o rótulo em pílula com a cor do status
 * (azul saudável, laranja com pods em atenção, vermelho com pods críticos) e o contador de pods.
 */
import type { ReactNode } from 'react'

interface Props {
  ns: string
  cx: number
  cy: number
  R: number
  count: number
  tone: 'ok' | 'warn' | 'crit'
  dim: boolean
  onLabel(): void
  children: ReactNode
}

export function NamespaceCluster({ ns, cx, cy, R, count, tone, dim, onLabel, children }: Props) {
  const w = Math.max(70, ns.length * 7.4 + 24)
  return (
    <g className={`cs-cluster tone-${tone} ${dim ? 'dim' : ''}`}>
      <circle className="cs-area" cx={cx} cy={cy} r={R} />
      <g
        className="cs-label"
        transform={`translate(${cx}, ${cy - R - 16})`}
        onClick={(e) => {
          e.stopPropagation()
          onLabel()
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <title>Aproximar {ns}</title>
        <rect x={-w / 2} y={-11} width={w} height={22} rx={4} />
        <text className="cs-label-t">{ns}</text>
        <text className="cs-count" x={w / 2 + 8}>
          {count}
        </text>
      </g>
      <g transform={`translate(${cx}, ${cy})`}>{children}</g>
    </g>
  )
}
