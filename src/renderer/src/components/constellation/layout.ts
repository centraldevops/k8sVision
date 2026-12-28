/**
 * Layout determinístico das constelações: as bolhas de cada namespace são empacotadas em volta
 * do centro (levemente sobrepostas) e os namespaces são dispostos em linhas. A mesma lista de pods
 * gera sempre o mesmo desenho: a ordem vem do tamanho e de um hash do nome.
 */
import { packEnclose, packSiblings } from 'd3-hierarchy'

export interface Circle {
  key: string
  r: number
  x: number
  y: number
}

export interface ClusterLayout {
  ns: string
  /** Centro e raio da área pontilhada do namespace, no mundo. */
  cx: number
  cy: number
  R: number
  circles: Map<string, Circle>
}

/** FNV-1a de 32 bits. */
export function hash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Raio usado no empacotamento, em fração do raio real: as bolhas se sobrepõem um pouco, como um cacho. */
const TIGHT = 0.86

/**
 * Empacota os círculos em volta da origem sem sobreposição (packSiblings do d3-hierarchy, que
 * encosta cada círculo nos vizinhos da borda). A entrada é ordenada por tamanho e pelo hash do
 * nome, então a mesma lista de pods gera sempre o mesmo desenho. Os raios entram reduzidos
 * (TIGHT), para que as bolhas vizinhas se sobreponham de leve e o namespace pareça um cacho.
 */
export function pack(items: { key: string; r: number }[]): Circle[] {
  const order = [...items].sort((a, b) => b.r - a.r || hash(a.key) - hash(b.key) || (a.key < b.key ? -1 : 1))
  const nodes = order.map((it) => ({ key: it.key, rr: it.r, r: it.r * TIGHT, x: 0, y: 0 }))
  packSiblings(nodes)
  // Recentra pelo menor círculo que envolve todos.
  const e = nodes.length ? packEnclose(nodes) : { x: 0, y: 0 }
  return nodes.map((n) => ({ key: n.key, r: n.rr, x: n.x - e.x, y: n.y - e.y }))
}

export const LABEL_H = 34

/** Dispõe os namespaces em linhas, cada um com o seu empacotamento e espaço para o rótulo. */
export function layoutClusters(groups: { ns: string; items: { key: string; r: number }[] }[], width: number): ClusterLayout[] {
  const packed = groups.map((g) => {
    const circles = pack(g.items)
    const R = Math.max(40, ...circles.map((c) => Math.hypot(c.x, c.y) + c.r)) + 16
    return { ns: g.ns, circles, R }
  })
  const out: ClusterLayout[] = []
  const PAD = 64
  let x = 0
  let y = 0
  let rowH = 0
  for (const p of packed) {
    const w = p.R * 2
    const h = p.R * 2 + LABEL_H
    if (x > 0 && x + w > width) {
      x = 0
      y += rowH + PAD
      rowH = 0
    }
    out.push({ ns: p.ns, cx: x + p.R, cy: y + LABEL_H + p.R, R: p.R, circles: new Map(p.circles.map((c) => [c.key, c])) })
    x += w + PAD
    rowH = Math.max(rowH, h)
  }
  return out
}
