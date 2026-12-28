/**
 * Movimento das bolhas, fora do React: cada bolha tem posição e velocidade próprias e é puxada por
 * uma mola até o seu lugar no aglomerado. Na primeira carga todas partem de um amontoado no centro
 * e deslizam até o namespace, com pequenos atrasos diferentes; depois de assentadas continuam a
 * flutuar alguns pixels em volta do lugar, cada uma no seu ritmo. Ao mudar o layout (CPU/Memória,
 * pods novos) elas deslizam até o novo lugar em vez de pular.
 *
 * A cada quadro só o atributo transform de cada <g> muda; nada passa pelo React. Com
 * prefers-reduced-motion as bolhas vão direto ao lugar e não flutuam.
 */
import { useCallback, useEffect, useRef } from 'react'
import { hash } from './layout'

export interface Target {
  x: number
  y: number
  r: number
}

interface Body {
  x: number
  y: number
  vx: number
  vy: number
  /** Instante (ms do relógio do quadro) a partir do qual a bolha começa a se mover. */
  wake: number
  ph1: number
  ph2: number
  f1: number
  f2: number
}

const K = 7 // rigidez da mola
const C = 4.6 // amortecimento (pouco abaixo do crítico: um leve balanço ao chegar)

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

export function useBubbleMotion(targets: Map<string, Target>, origin: { x: number; y: number } | undefined) {
  const els = useRef(new Map<string, SVGGElement>())
  const bodies = useRef(new Map<string, Body>())
  const tgt = useRef(targets)
  tgt.current = targets
  const org = useRef(origin)
  org.current = origin
  const introDone = useRef(false)

  const spawn = (key: string, now: number): Body => {
    const t = tgt.current.get(key)!
    const h = hash(key)
    const a = ((h & 0xffff) / 0xffff) * Math.PI * 2
    const d = ((h >>> 16) & 0xff) / 0xff
    const intro = !introDone.current && org.current
    // Na abertura: amontoado no centro do desenho. Depois: nasce no próprio lugar.
    const bx = intro ? org.current!.x + Math.cos(a) * d * 60 : t.x + Math.cos(a) * 6
    const by = intro ? org.current!.y + Math.sin(a) * d * 60 : t.y + Math.sin(a) * 6
    return {
      x: bx,
      y: by,
      vx: 0,
      vy: 0,
      wake: now + (intro ? 150 + ((h >>> 8) % 900) : 0),
      ph1: ((h >>> 3) % 628) / 100,
      ph2: ((h >>> 11) % 628) / 100,
      f1: 0.35 + ((h >>> 5) % 40) / 100,
      f2: 0.55 + ((h >>> 13) % 45) / 100
    }
  }

  const place = (el: SVGGElement, x: number, y: number) => el.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)})`)

  useEffect(() => {
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const still = reducedMotion()
      const t = now / 1000
      for (const [key, el] of els.current) {
        const target = tgt.current.get(key)
        if (!target) continue
        let b = bodies.current.get(key)
        if (!b) {
          b = spawn(key, now)
          bodies.current.set(key, b)
        }
        if (still) {
          b.x = target.x
          b.y = target.y
          b.vx = b.vy = 0
        } else if (now >= b.wake) {
          // Flutuação: duas senoides por eixo, amplitude que cresce um pouco com o tamanho.
          const amp = 1.6 + target.r * 0.045
          const gx = target.x + amp * Math.sin(t * b.f1 + b.ph1) + amp * 0.5 * Math.sin(t * b.f2 * 1.7 + b.ph2)
          const gy = target.y + amp * Math.cos(t * b.f2 + b.ph2) + amp * 0.5 * Math.sin(t * b.f1 * 1.3 + b.ph1)
          b.vx += (K * (gx - b.x) - C * b.vx) * dt
          b.vy += (K * (gy - b.y) - C * b.vy) * dt
          b.x += b.vx * dt
          b.y += b.vy * dt
        }
        place(el, b.x, b.y)
      }
      if (els.current.size && tgt.current.size) introDone.current = true
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  // Esquece bolhas de pods que saíram, para que voltem a nascer no lugar se reaparecerem.
  useEffect(() => {
    for (const k of [...bodies.current.keys()]) if (!targets.has(k)) bodies.current.delete(k)
  }, [targets])

  /** Ref de cada bolha: registra o <g> e já o põe na posição atual, sem esperar o próximo quadro. */
  const bind = useCallback((key: string, el: SVGGElement | null) => {
    if (!el) {
      els.current.delete(key)
      return
    }
    els.current.set(key, el)
    let b = bodies.current.get(key)
    if (!b && tgt.current.has(key)) {
      b = spawn(key, performance.now())
      bodies.current.set(key, b)
    }
    if (b) place(el, b.x, b.y)
  }, [])

  /** Posição atual de uma bolha no mundo (para ancorar o card). */
  const pos = useCallback((key: string) => {
    const b = bodies.current.get(key)
    return b ? { x: b.x, y: b.y } : tgt.current.get(key)
  }, [])

  return { bind, pos }
}
