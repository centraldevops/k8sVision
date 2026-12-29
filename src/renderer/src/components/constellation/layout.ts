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

/** Folga entre bolhas vizinhas, em pixels do mundo: ficam juntas como um cacho, sem se sobrepor. */
const GAP = 3

/**
 * Empacota os círculos em volta da origem sem sobreposição (packSiblings do d3-hierarchy, que
 * encosta cada círculo nos vizinhos da borda). A entrada é ordenada por tamanho e pelo hash do
 * nome, então a mesma lista de pods gera sempre o mesmo desenho. Cada raio ganha uma folga
 * (GAP), para que as bolhas fiquem próximas sem encostar umas nas outras.
 */
export function pack(items: { key: string; r: number }[]): Circle[] {
  const order = [...items].sort((a, b) => b.r - a.r || hash(a.key) - hash(b.key) || (a.key < b.key ? -1 : 1))
  const nodes = order.map((it) => ({ key: it.key, rr: it.r, r: it.r + GAP, x: 0, y: 0 }))
  packSiblings(nodes)
  // Recentra pelo menor círculo que envolve todos.
  const e = nodes.length ? packEnclose(nodes) : { x: 0, y: 0 }
  return nodes.map((n) => ({ key: n.key, r: n.rr, x: n.x - e.x, y: n.y - e.y }))
}

export const LABEL_H = 34

/**
 * Dispõe os namespaces em linhas centralizadas, na ordem recebida (os críticos e maiores primeiro).
 * A largura das linhas sai da proporção da tela, para o desenho ocupar a altura e a largura e não
 * virar uma faixa única com um namespace sobrando embaixo.
 */
export function layoutClusters(groups: { ns: string; items: { key: string; r: number }[] }[], aspect: number): ClusterLayout[] {
  const PAD = 64
  const packed = groups.map((g) => {
    const circles = pack(g.items)
    const R = Math.max(40, ...circles.map((c) => Math.hypot(c.x, c.y) + c.r)) + 16
    return { ns: g.ns, circles, R, w: R * 2 + PAD, h: R * 2 + LABEL_H + PAD }
  })
  if (!packed.length) return []
  const area = packed.reduce((n, p) => n + p.w * p.h, 0)
  const widest = Math.max(...packed.map((p) => p.w))
  // Largura alvo: a de um retângulo com a área do desenho e a proporção da tela.
  const target = Math.max(widest, Math.sqrt(area * Math.max(0.6, Math.min(4, aspect))) * 1.08)
  const rows: (typeof packed)[] = [[]]
  let used = 0
  for (const p of packed) {
    if (used > 0 && used + p.w > target) {
      rows.push([])
      used = 0
    }
    rows[rows.length - 1].push(p)
    used += p.w
  }
  // Linhas mais curtas que as outras ficam centralizadas.
  const rowW = rows.map((r) => r.reduce((n, p) => n + p.w, 0))
  const maxW = Math.max(...rowW)
  const out: ClusterLayout[] = []
  let y = 0
  rows.forEach((row, i) => {
    let x = (maxW - rowW[i]) / 2
    const rowH = Math.max(...row.map((p) => p.h))
    for (const p of row) {
      // Dentro da linha, cada namespace fica centralizado na vertical.
      const top = y + (rowH - p.h) / 2
      out.push({ ns: p.ns, cx: x + p.w / 2, cy: top + LABEL_H + p.R, R: p.R, circles: new Map(p.circles.map((c) => [c.key, c])) })
      x += p.w
    }
    y += rowH
  })
  return out
}
