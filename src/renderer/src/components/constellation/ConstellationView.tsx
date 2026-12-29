/**
 * Modo Constelações da página Aplicações: cada namespace é um aglomerado e cada pod uma bolha cuja
 * cor e tamanho mostram o consumo real (CPU ou memória) contra o limit do contêiner principal.
 *
 * Renderização em SVG: os aglomerados e bolhas são poucos elementos por pod (até algumas centenas
 * cabem bem), o texto fica nítido em qualquer zoom e cada bolha recebe clique e hover do próprio
 * navegador. O layout (o lugar de cada bolha) é calculado só quando muda o conjunto de pods ou o
 * modo; o movimento (useBubbleMotion) leva cada bolha até esse lugar e a deixa flutuar em volta.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { COLORS, CRIT_AT, fmt, fmtMem, levelOf, usage, type Level, type Mode } from './colors'
import { hash, layoutClusters, LABEL_H, type ClusterLayout } from './layout'
import { NamespaceCluster, NS_HUES } from './NamespaceCluster'
import { PodBubble } from './PodBubble'
import { PodDetailsPopover } from './PodDetailsPopover'
import { DescribeModal } from './DescribeModal'
import { PodSidePanel } from './PodSidePanel'
import { usePodMetrics, type PodPoint } from './usePodMetrics'
import { useBubbleMotion, type Target } from './useBubbleMotion'

interface Props {
  /** Namespaces marcados no topo; undefined = todos. */
  namespaces?: string[]
  hideSystem: boolean
  isSystem(ns: string): boolean
  search: string
  refreshKey: number
  onOpenPod?(ns: string, name: string): void
}

const MIN_R = 14
const MAX_R = 80
const REFRESH = [0, 10, 15, 30]
const MODE_KEY = 'k8svision.constellation.mode'
const SIDE_W_KEY = 'k8svision.constellation.sideWidth'
const SIDE_MIN = 380

type Cam = { x: number; y: number; k: number }

/** Tons de cada status para a esfera: luz (reflexo), corpo e sombra da borda. */
const SPHERE: Record<Level, [string, string, string]> = {
  ok: ['#bbf7d0', '#22c55e', '#14532d'],
  warn: ['#fed7aa', '#f97316', '#7c2d12'],
  crit: ['#fecaca', '#ef4444', '#7f1d1d'],
  unknown: ['#cbd5e1', '#64748b', '#1e293b']
}

export function ConstellationView({ namespaces, hideSystem, isSystem, search, refreshKey, onOpenPod }: Props) {
  const [mode, setModeState] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) === 'cpu' ? 'cpu' : 'memory'))
  const setMode = (m: Mode) => {
    setModeState(m)
    localStorage.setItem(MODE_KEY, m)
  }
  const [every, setEvery] = useState(15)
  const { data, error, loading, reload } = usePodMetrics(namespaces, every, refreshKey)
  const [selected, setSelected] = useState<string>()
  const [hovered, setHovered] = useState<string>()
  const hoverTimer = useRef<number | undefined>(undefined)
  const [describe, setDescribe] = useState<PodPoint>()
  /** Pod aberto na barra lateral de detalhes. */
  const [side, setSide] = useState<string>()
  const [focusNs, setFocusNs] = useState<string>()
  /** Card de risco de OOMKill aberto; recolhido, vira só o selo no topo. */
  const [alertOpen, setAlertOpen] = useState(true)
  const host = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  /** Largura da barra lateral do pod, ajustável arrastando a borda; fica guardada. */
  const [sideW, setSideW] = useState(() => Number(localStorage.getItem(SIDE_W_KEY)) || 510)
  const [resizing, setResizing] = useState(false)
  const [size, setSize] = useState({ width: 1000, height: 600 })
  const [cam, setCam] = useState<Cam>({ x: 20, y: 20, k: 1 })

  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }))
    ro.observe(el)
    setSize({ width: el.clientWidth, height: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  // Filtros: namespaces do sistema, busca (pod, namespace ou imagem) e namespace em foco.
  const q = search.trim().toLowerCase()
  const pods = useMemo(
    () =>
      (data?.pods ?? []).filter(
        (p) => (!hideSystem || namespaces?.length || !isSystem(p.ns)) && (!q || `${p.ns} ${p.name} ${p.image ?? ''}`.toLowerCase().includes(q))
      ),
    [data, hideSystem, q, namespaces?.join(',')]
  )
  const metricsError = data?.metricsError

  const maxUsed = useMemo(() => Math.max(1e-9, ...pods.map((p) => usage(p, mode).used ?? 0)), [pods, mode])
  const radiusOf = useCallback(
    (p: PodPoint) => {
      const u = usage(p, mode).used
      if (u === undefined || metricsError) return 22
      return MIN_R + (MAX_R - MIN_R) * Math.sqrt(Math.max(0, u) / maxUsed)
    },
    [mode, maxUsed, metricsError]
  )

  // Layout: só refeito quando muda o conjunto de pods, o modo ou a largura (em faixas).
  const layoutCache = useRef<{ sig: string; clusters: ClusterLayout[] }>({ sig: '', clusters: [] })
  const widthBucket = Math.max(900, Math.round(size.width / 200) * 200)
  // Proporção da tela em faixas, para o layout não mudar a cada pixel de redimensionamento.
  const aspect = Math.round((size.width / Math.max(300, size.height)) * 4) / 4
  // Gravidade de cada namespace (2 crítico, 1 atenção, 0 saudável): os mais graves vêm primeiro.
  const nsTone = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of pods) {
      const l = metricsError ? 'unknown' : levelOf(p, mode)
      m.set(p.ns, Math.max(m.get(p.ns) ?? 0, l === 'crit' ? 2 : l === 'warn' ? 1 : 0))
    }
    return m
  }, [pods, mode, metricsError])
  const sig = `${mode}|${aspect}|${metricsError ? 'nm' : 'm'}|${[...nsTone].map(([n, t]) => n + t).sort().join(',')}|${pods
    .map((p) => p.key)
    .sort()
    .join(',')}`
  if (layoutCache.current.sig !== sig) {
    const groups = new Map<string, { key: string; r: number }[]>()
    for (const p of pods) groups.set(p.ns, [...(groups.get(p.ns) ?? []), { key: p.key, r: radiusOf(p) }])
    const weight = (items: { r: number }[]) => items.reduce((n, i) => n + i.r * i.r, 0)
    const ordered = [...groups.entries()]
      .sort((a, b) => (nsTone.get(b[0]) ?? 0) - (nsTone.get(a[0]) ?? 0) || weight(b[1]) - weight(a[1]) || a[0].localeCompare(b[0]))
      .map(([ns, items]) => ({ ns, items }))
    layoutCache.current = { sig, clusters: layoutClusters(ordered, aspect) }
  }
  const clusters = layoutCache.current.clusters
  const byKey = useMemo(() => new Map(pods.map((p) => [p.key, p])), [pods])

  // Lugar de cada bolha no mundo; o movimento puxa a bolha até lá.
  const targets = useMemo(() => {
    const m = new Map<string, Target>()
    for (const cl of clusters)
      for (const c of cl.circles.values()) {
        const p = byKey.get(c.key)
        if (p) m.set(c.key, { x: cl.cx + c.x, y: cl.cy + c.y, r: Math.min(radiusOf(p), c.r * 1.2) })
      }
    return m
  }, [clusters, byKey, radiusOf])
  const origin = useMemo(() => {
    if (!clusters.length) return undefined
    const x1 = Math.min(...clusters.map((c) => c.cx - c.R))
    const x2 = Math.max(...clusters.map((c) => c.cx + c.R))
    const y1 = Math.min(...clusters.map((c) => c.cy - c.R))
    const y2 = Math.max(...clusters.map((c) => c.cy + c.R))
    return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 }
  }, [clusters])
  const motion = useBubbleMotion(targets, origin)

  // Enquadra o desenho todo (ou um namespace).
  /** true depois que a pessoa mexe no zoom ou arrasta a vista; enquadrar zera. */
  const userCam = useRef(false)
  const fit = useCallback(
    // Com a barra lateral aberta, enquadra na área que fica livre à esquerda dela.
    (only?: string, width = side ? size.width - Math.min(sideW, size.width * 0.92) : size.width) => {
      userCam.current = false
      const list = only ? clusters.filter((c) => c.ns === only) : clusters
      if (!list.length) return
      const x1 = Math.min(...list.map((c) => c.cx - c.R))
      const x2 = Math.max(...list.map((c) => c.cx + c.R))
      const y1 = Math.min(...list.map((c) => c.cy - c.R - LABEL_H))
      const y2 = Math.max(...list.map((c) => c.cy + c.R))
      const pad = 30
      // A faixa de controles do topo ocupa uns 50 px: o desenho começa abaixo dela.
      const top = 50
      const k = Math.max(0.15, Math.min(only ? 2.2 : 1.2, (width - pad * 2) / (x2 - x1), (size.height - top - pad * 2) / (y2 - y1)))
      setCam({ k, x: (width - (x2 - x1) * k) / 2 - x1 * k, y: top + (size.height - top - (y2 - y1) * k) / 2 - y1 * k })
    },
    [clusters, size, side, sideW]
  )
  const fittedSig = useRef('')
  useEffect(() => {
    // Enquadra na primeira carga e quando muda o que está visível, não a cada atualização.
    const s = `${clusters.map((c) => c.ns).join(',')}|${widthBucket}|${aspect}`
    if (clusters.length && fittedSig.current !== s) {
      fittedSig.current = s
      fit(focusNs)
    }
  }, [clusters, widthBucket, aspect, fit, focusNs])

  // Pan arrastando o fundo; zoom com a roda do mouse no ponto do cursor.
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null)
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest('.cs-bubble, .cs-label, .cs-ui, .cs-pop')) return
    drag.current = { sx: e.clientX, sy: e.clientY, ox: cam.x, oy: cam.y, moved: false }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.sx
    const dy = e.clientY - d.sy
    if (Math.abs(dx) + Math.abs(dy) > 3) {
      d.moved = true
      userCam.current = true
    }
    setCam((c) => ({ ...c, x: d.ox + dx, y: d.oy + dy }))
  }
  const onUp = () => {
    drag.current = null
  }
  const zoomAt = (f: number, mx = size.width / 2, my = size.height / 2) => {
    userCam.current = true
    return setCam((c) => {
      const k = Math.max(0.15, Math.min(4, c.k * f))
      return { k, x: mx - ((mx - c.x) * k) / c.k, y: my - ((my - c.y) * k) / c.k }
    })
  }
  useEffect(() => {
    const el = host.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element).closest('.cs-ui')) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [size])

  // Contadores e risco de OOMKill.
  const levels = useMemo(() => new Map(pods.map((p) => [p.key, metricsError && !levelOf(p, mode).startsWith('c') ? ('unknown' as Level) : levelOf(p, mode)])), [pods, mode, metricsError])
  const count = (l: Level) => [...levels.values()].filter((x) => x === l).length
  const oom = useMemo(() => {
    const out: { p: PodPoint; pct: number; growth?: number }[] = []
    for (const p of pods) {
      if (p.mem === undefined || !p.memLim) continue
      const pct = p.mem / p.memLim
      const h = data?.memHistory.get(p.key) ?? []
      const growth = h.length >= 3 && h[0] > 0 ? (h[h.length - 1] - h[0]) / h[0] : undefined
      if (pct >= CRIT_AT || (growth !== undefined && growth >= 0.25 && pct >= 0.6)) out.push({ p, pct, growth })
    }
    return out.sort((a, b) => b.pct - a.pct)
  }, [pods, data])
  const oomSig = oom.map((o) => o.p.key).join(',')
  const oomLevel = oom.some((o) => o.pct >= 0.95) ? 'alto' : oom.some((o) => o.pct >= CRIT_AT) ? 'médio' : 'baixo'
  const oomKeys = useMemo(() => new Set(oom.map((o) => o.p.key)), [oomSig])

  // O card abre ao passar o cursor numa bolha e fica preso com um clique.
  const shown = selected ?? hovered
  const selPod = shown ? byKey.get(shown) : undefined
  const selPos = useMemo(() => {
    if (!selPod) return undefined
    const t = targets.get(selPod.key)
    const p = motion.pos(selPod.key)
    if (!t || !p) return undefined
    return { x: p.x * cam.k + cam.x, y: p.y * cam.k + cam.y, r: t.r * cam.k }
  }, [selPod, targets, cam, motion])
  const closePop = useCallback(() => {
    setSelected(undefined)
    setHovered(undefined)
  }, [])
  const onHover = useCallback((key: string | undefined) => {
    window.clearTimeout(hoverTimer.current)
    // Um pequeno atraso: entrar evita piscar ao cruzar bolhas; sair dá tempo de chegar ao card.
    hoverTimer.current = window.setTimeout(() => setHovered(key), key ? 140 : 260)
  }, [])
  const keepHover = useCallback(() => window.clearTimeout(hoverTimer.current), [])
  // Com a barra lateral aberta o card de OOMKill recolhe para o selo do topo.
  useEffect(() => {
    if (side) setAlertOpen(false)
  }, [!!side])
  /** Abre o pod na barra lateral e leva a bolha dele para o meio da área livre. */
  const openFromAlert = (key: string) => {
    setSelected(undefined)
    setHovered(undefined)
    setSide(key)
    const p = motion.pos(key)
    if (!p) return
    const panel = Math.min(sideW, size.width * 0.92)
    const k = Math.max(cam.k, 0.9)
    const fx = (size.width - panel) / 2
    setCam({ k, x: fx - p.x * k, y: size.height / 2 - p.y * k })
    // Foco escolhido pela pessoa: não é desfeito ao mudar a largura da barra.
    userCam.current = true
  }
  // Ao soltar a borda da barra lateral, as constelações cabem na área que sobrou. Se a pessoa já
  // mexeu no zoom ou na posição, a vista fica como está e só o pod aberto é trazido para a área livre.
  const resized = useRef(false)
  useEffect(() => {
    if (resizing) {
      resized.current = true
      return
    }
    if (!resized.current || !side) return
    resized.current = false
    const panel = Math.min(sideW, size.width * 0.92)
    if (!userCam.current) return fit(focusNs)
    const p = motion.pos(side)
    if (!p) return
    const sx = p.x * cam.k + cam.x
    const free = size.width - panel - 60
    if (sx > free) setCam((c) => ({ ...c, x: c.x - (sx - free) - Math.min(120, free / 3) }))
  }, [resizing])
  // Ao abrir a barra lateral, desloca a câmera se a bolha do pod ficaria escondida atrás dela.
  useEffect(() => {
    if (!side) return
    const p = motion.pos(side)
    if (!p) return
    const panel = Math.min(sideW, size.width * 0.92)
    const sx = p.x * cam.k + cam.x
    const free = size.width - panel - 60
    if (sx > free) setCam((c) => ({ ...c, x: c.x - (sx - free) - Math.min(120, free / 3) }))
  }, [side])
  const sideRef = useRef(side)
  sideRef.current = side
  // Com a barra lateral aberta, clicar numa bolha troca o pod mostrado nela.
  const onSelect = useCallback((key: string) => {
    if (sideRef.current) {
      setSide(key)
      setSelected(undefined)
      setHovered(undefined)
      return
    }
    setSelected((s) => (s === key ? undefined : key))
  }, [])
  useEffect(() => () => window.clearTimeout(hoverTimer.current), [])

  const focus = (ns: string) => {
    setFocusNs(ns)
    fit(ns)
  }
  const resetCam = () => {
    setFocusNs(undefined)
    fit()
  }

  return (
    <div
      ref={root}
      className={`cs-root ${side ? 'has-side' : ''} ${resizing ? 'resizing' : ''}`}
      style={{ ['--cs-side-w' as string]: `min(${sideW}px, 92%)` }}
    >
      <div className="cs-top cs-ui">
        <div className="cs-mode" role="group" aria-label="Medida">
          <i className="cs-mode-dot" />
          <button className={mode === 'cpu' ? 'on' : ''} onClick={() => setMode('cpu')}>
            CPU
          </button>
          <button className={mode === 'memory' ? 'on' : ''} onClick={() => setMode('memory')}>
            Memória
          </button>
          <span className="cs-sep" />
          <b>Constelações</b>
        </div>
        <div className="cs-counters">
          <span className="lv-t-ok">Saudáveis {count('ok')}</span>·<span className="lv-t-warn">Atenção {count('warn')}</span>·
          <span className="lv-t-crit">Críticos {count('crit')}</span>
          {count('unknown') > 0 && (
            <>
              ·<span className="muted">Sem métricas {count('unknown')}</span>
            </>
          )}
        </div>
        {oom.length > 0 && (
          <button
            className={`cs-oom-badge lvl-${oomLevel} ${alertOpen ? 'on' : ''}`}
            onClick={() => setAlertOpen(!alertOpen)}
            title={alertOpen ? 'Recolher o alerta de OOMKill' : 'Ver os pods com risco de OOMKill'}
            aria-expanded={alertOpen}
          >
            ⚠ OOM {oom.length} · {oomLevel}
          </button>
        )}
        <label className="cs-refresh" title="Atualização automática das métricas">
          ↻
          <select value={every} onChange={(e) => setEvery(Number(e.target.value))}>
            {REFRESH.map((s) => (
              <option key={s} value={s}>
                {s ? `${s}s` : 'manual'}
              </option>
            ))}
          </select>
          <button className="linkish small" onClick={() => void reload()} disabled={loading}>
            {loading ? 'atualizando…' : 'atualizar'}
          </button>
        </label>
      </div>

      <div ref={host} className="cs-stage" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={resetCam}>
        {error && <div className="cs-msg error-box">{error}</div>}
        {metricsError && <div className="cs-msg cs-warn">metrics-server não disponível: as bolhas aparecem em cinza e sem tamanho proporcional. ({metricsError})</div>}
        {!data && !error && (
          <div className="cs-skeleton">
            {Array.from({ length: 14 }, (_, i) => (
              <i key={i} style={{ width: 30 + ((i * 37) % 70), height: 30 + ((i * 37) % 70) }} />
            ))}
          </div>
        )}
        {data && !pods.length && <div className="cs-msg muted">Nenhum pod encontrado{q ? ` para “${search}”` : ''}.</div>}
        <svg className="cs-svg" width={size.width} height={size.height}>
          <defs>
            {(Object.keys(SPHERE) as Level[]).map((l) => {
              const [light, body, shade] = SPHERE[l]
              return (
                <g key={l}>
                  <radialGradient id={`cs-ball-${l}`} cx="36%" cy="30%" r="75%">
                    <stop offset="0%" stopColor={light} />
                    <stop offset="32%" stopColor={body} />
                    <stop offset="72%" stopColor={body} />
                    <stop offset="100%" stopColor={shade} />
                  </radialGradient>
                  {/* Luz interna vinda de baixo, que dá a sensação de esfera translúcida. */}
                  <radialGradient id={`cs-core-${l}`} cx="55%" cy="78%" r="55%">
                    <stop offset="0%" stopColor={light} stopOpacity="0.35" />
                    <stop offset="100%" stopColor={light} stopOpacity="0" />
                  </radialGradient>
                  <radialGradient id={`cs-halo-${l}`}>
                    <stop offset="55%" stopColor={COLORS[l].glow} />
                    <stop offset="72%" stopColor={COLORS[l].glow} stopOpacity="0.35" />
                    <stop offset="100%" stopColor={COLORS[l].glow} stopOpacity="0" />
                  </radialGradient>
                </g>
              )
            })}
            <radialGradient id="cs-shine">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.9" />
              <stop offset="55%" stopColor="#ffffff" stopOpacity="0.25" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </radialGradient>
            {[...NS_HUES.map((c, i) => [String(i), c]), ['warn', '#f97316'], ['crit', '#ef4444']].map(([id, c]) => (
              <radialGradient key={id} id={`cs-neb-${id}`}>
                <stop offset="0%" stopColor={c} stopOpacity={id === 'warn' || id === 'crit' ? 0.2 : 0.09} />
                <stop offset="60%" stopColor={c} stopOpacity={id === 'warn' || id === 'crit' ? 0.07 : 0.03} />
                <stop offset="100%" stopColor={c} stopOpacity="0" />
              </radialGradient>
            ))}
          </defs>
          <g transform={`translate(${cam.x}, ${cam.y}) scale(${cam.k})`}>
            {clusters.map((cl) => {
              const members = [...cl.circles.keys()].map((k) => byKey.get(k)).filter(Boolean) as PodPoint[]
              const lvls = members.map((p) => levels.get(p.key))
              const tone = lvls.includes('crit') ? 'crit' : lvls.includes('warn') ? 'warn' : 'ok'
              return (
                <NamespaceCluster
                  key={cl.ns}
                  ns={cl.ns}
                  cx={cl.cx}
                  cy={cl.cy}
                  R={cl.R}
                  count={members.length}
                  tone={tone}
                  dim={!!focusNs && focusNs !== cl.ns}
                  onLabel={() => (focusNs === cl.ns ? resetCam() : focus(cl.ns))}
                />
              )
            })}
            <g className="cs-bubbles">
              {pods.map((p) => {
                const t = targets.get(p.key)
                if (!t) return null
                const u = usage(p, mode).used
                return (
                  <PodBubble
                    key={p.key}
                    id={p.key}
                    r={t.r}
                    level={levels.get(p.key) ?? 'unknown'}
                    name={p.name}
                    value={metricsError || u === undefined ? 'n/d' : fmt(mode, u)}
                    restarts={p.restarts}
                    selected={selected === p.key || side === p.key}
                    dim={!!focusNs && focusNs !== p.ns}
                    oom={oomKeys.has(p.key)}
                    bind={motion.bind}
                    onSelect={onSelect}
                    onHover={onHover}
                  />
                )
              })}
            </g>
          </g>
        </svg>

        {selPod && selPos && (
          <PodDetailsPopover
            pod={selPod}
            mode={mode}
            anchor={selPos}
            bounds={size}
            metricsError={metricsError}
            pinned={!!selected}
            onClose={closePop}
            onPointerEnter={keepHover}
            onPointerLeave={() => onHover(undefined)}
            onDescribe={() => setDescribe(selPod)}
            onDetails={() => {
              setSide(selPod.key)
              closePop()
            }}
          />
        )}

        <div className="cs-zoom cs-ui">
          <button title="Aproximar" onClick={() => zoomAt(1.2)}>
            +
          </button>
          <button title="Afastar" onClick={() => zoomAt(1 / 1.2)}>
            −
          </button>
          <button title="Enquadrar tudo (ou duplo clique no fundo)" onClick={resetCam}>
            ⤢
          </button>
          <span>{Math.round(cam.k * 100)}%</span>
        </div>

        {oom.length > 0 && alertOpen && (
          <div className={`cs-oom-alert cs-ui lvl-${oomLevel}`}>
            <div className="cs-oom-head">
              <span className="cs-oom-icon">!</span>
              <b>Risco de OOMKill</b>
              <span className="cs-oom-chip">
                {oom.length} · nível {oomLevel}
              </span>
              <span className="push" />
              <button className="icon-btn" title="Recolher para o selo no topo" onClick={() => setAlertOpen(false)}>
                ✕
              </button>
            </div>
            {(
              <>
                <div className="muted small">Pods com memória acima de {Math.round(CRIT_AT * 100)}% do limit ou com crescimento acelerado.</div>
                <ul>
                  {oom.slice(0, 8).map(({ p, pct, growth }) => (
                    <li key={p.key}>
                      <button className="linkish" onClick={() => openFromAlert(p.key)} title={`Abrir ${p.ns}/${p.name} e focar a bolha`}>
                        {p.name}
                      </button>
                      <span className={pct >= CRIT_AT ? 'lv-t-crit' : 'lv-t-warn'}>
                        {fmtMem(p.mem)} / {fmtMem(p.memLim)} ({Math.round(pct * 100)}%)
                      </span>
                      {growth !== undefined && growth >= 0.25 && <span className="lv-t-warn">↑ {Math.round(growth * 100)}%</span>}
                    </li>
                  ))}
                  {oom.length > 8 && <li className="muted">+{oom.length - 8} pods</li>}
                </ul>
              </>
            )}
          </div>
        )}
      </div>

      {side && (
        <div
          className={`cs-side-resize ${resizing ? 'on' : ''}`}
          style={{ right: `min(${sideW}px, 92%)` }}
          title="Arraste para os lados para mudar a largura · duplo clique volta ao padrão"
          onPointerDown={(e) => {
            if (e.button !== 0 || !root.current) return
            e.preventDefault()
            const r = root.current.getBoundingClientRect()
            const max = Math.max(SIDE_MIN, r.width - 260)
            let w = sideW
            setResizing(true)
            const move = (ev: PointerEvent) => {
              w = Math.round(Math.max(SIDE_MIN, Math.min(max, r.right - ev.clientX)))
              setSideW(w)
            }
            const up = () => {
              setResizing(false)
              localStorage.setItem(SIDE_W_KEY, String(w))
              window.removeEventListener('pointermove', move)
              window.removeEventListener('pointerup', up)
            }
            window.addEventListener('pointermove', move)
            window.addEventListener('pointerup', up)
          }}
          onDoubleClick={() => {
            setSideW(510)
            localStorage.setItem(SIDE_W_KEY, '510')
          }}
        >
          <span className="grip" />
        </div>
      )}
      {side && (
        <PodSidePanel
          key={side}
          podKey={side}
          pod={byKey.get(side)}
          mode={mode}
          oom={oom.find((o) => o.p.key === side)}
          metricsError={metricsError}
          onClose={() => setSide(undefined)}
          onOpenFull={onOpenPod ? () => onOpenPod(...(side.split('/') as [string, string])) : undefined}
        />
      )}
      {describe && <DescribeModal ns={describe.ns} name={describe.name} onClose={() => setDescribe(undefined)} />}
    </div>
  )
}

/** Usado só para estabilizar a ordem quando dois pods têm o mesmo tamanho. */
export const stableKey = (s: string) => hash(s)
