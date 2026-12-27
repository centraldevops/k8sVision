/**
 * Regras de status das bolhas. A utilização é medida contra o limit do contêiner principal
 * (na falta dele, contra o request). Vermelho também para pod fora de Running ou com
 * reinícios frequentes nas últimas 24 h.
 */
import type { PodPoint } from './usePodMetrics'

export type Mode = 'cpu' | 'memory'
export type Level = 'ok' | 'warn' | 'crit' | 'unknown'

export const COLORS: Record<Level, { fill: string; glow: string; label: string }> = {
  ok: { fill: '#22c55e', glow: 'rgba(34,197,94,.6)', label: 'Saudável' },
  warn: { fill: '#f97316', glow: 'rgba(249,115,22,.65)', label: 'Atenção' },
  crit: { fill: '#ef4444', glow: 'rgba(239,68,68,.7)', label: 'Crítico' },
  unknown: { fill: '#6b7682', glow: 'rgba(107,118,130,.45)', label: 'Sem métricas' }
}

export const WARN_AT = 0.6
export const CRIT_AT = 0.85
export const RESTARTS_24H = 5

export interface Usage {
  used?: number
  /** Referência para a porcentagem: limit, ou request na falta dele. */
  ref?: number
  refKind: 'limit' | 'request' | 'none'
  pct?: number
}

export function usage(p: PodPoint, mode: Mode): Usage {
  const used = mode === 'cpu' ? p.cpu : p.mem
  const lim = mode === 'cpu' ? p.cpuLim : p.memLim
  const req = mode === 'cpu' ? p.cpuReq : p.memReq
  const ref = lim || req
  const refKind = lim ? 'limit' : req ? 'request' : 'none'
  return { used, ref, refKind, pct: used !== undefined && ref ? used / ref : undefined }
}

/** Motivo de o pod estar vermelho independentemente do consumo, ou nada. */
export function statusProblem(p: PodPoint): string | undefined {
  if (p.reason && /CrashLoopBackOff|Error|OOMKilled|ImagePull|ErrImage|CreateContainer|Evicted/i.test(p.reason)) return p.reason
  if (p.terminating) return 'Terminating'
  if (p.phase !== 'Running' && p.phase !== 'Succeeded') return p.reason || p.phase || 'Desconhecido'
  if (p.recentRestarts > RESTARTS_24H) return `${p.restarts} reinícios (vários nas últimas 24 h)`
  return undefined
}

export function levelOf(p: PodPoint, mode: Mode): Level {
  if (statusProblem(p)) return 'crit'
  const u = usage(p, mode)
  if (u.used === undefined) return 'unknown'
  if (u.pct === undefined) return 'ok'
  if (u.pct > CRIT_AT) return 'crit'
  if (u.pct >= WARN_AT) return 'warn'
  return 'ok'
}

/** Texto de status do card. */
export function statusText(p: PodPoint, mode: Mode): string {
  const prob = statusProblem(p)
  if (prob) return prob
  const l = levelOf(p, mode)
  if (l === 'warn') return `Atenção (${mode === 'cpu' ? 'CPU' : 'memória'} acima de ${Math.round(WARN_AT * 100)}% do ${usage(p, mode).refKind})`
  if (l === 'crit') return `Crítico (${mode === 'cpu' ? 'CPU' : 'memória'} acima de ${Math.round(CRIT_AT * 100)}% do ${usage(p, mode).refKind})`
  return COLORS[l].label
}

export function fmtCpu(c?: number): string {
  if (c === undefined) return '—'
  if (c >= 10) return `${c.toFixed(0)}`
  if (c >= 1) return `${c.toFixed(2).replace(/\.?0+$/, '')}`
  return `${Math.round(c * 1000)}m`
}

export function fmtMem(b?: number): string {
  if (b === undefined) return '—'
  const mi = b / 1024 / 1024
  if (mi >= 1024) return `${(mi / 1024).toFixed(mi >= 10240 ? 0 : 1)}Gi`
  if (mi >= 1) return `${Math.round(mi)}Mi`
  return `${Math.round(b / 1024)}Ki`
}

export const fmt = (mode: Mode, v?: number) => (mode === 'cpu' ? fmtCpu(v) : fmtMem(v))
