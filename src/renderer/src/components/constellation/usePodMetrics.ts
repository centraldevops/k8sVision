/**
 * Pods com uso atual (metrics-server) e limites do contêiner principal, atualizados a cada N segundos.
 * Guarda um histórico curto da memória de cada pod para perceber crescimento acelerado.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PodMetric } from '@shared/api'
import type { KubeObject } from '@shared/resources'
import { errorText, kube, parseCpu, parseMemory } from '../../util'

export interface PodPoint {
  key: string
  uid?: string
  name: string
  ns: string
  node?: string
  phase?: string
  reason?: string
  terminating: boolean
  restarts: number
  /** Reinícios que parecem ser das últimas 24 h (último término nesse intervalo). */
  recentRestarts: number
  created?: string
  container?: string
  containers: number
  image?: string
  cpu?: number
  mem?: number
  cpuLim?: number
  cpuReq?: number
  memLim?: number
  memReq?: number
}

/** Contêineres auxiliares da malha de serviço não contam como principal. */
const SIDECAR = /^(istio-proxy|linkerd-proxy|envoy|vault-agent|.*-sidecar)$/

function mainContainer(p: KubeObject): any {
  const cs: any[] = p.spec?.containers ?? []
  return cs.find((c) => !SIDECAR.test(c.name)) ?? cs[0]
}

function toPoint(p: KubeObject, m: PodMetric | undefined): PodPoint {
  const main = mainContainer(p)
  const statuses: any[] = p.status?.containerStatuses ?? []
  const restarts = statuses.reduce((s, c) => s + (c.restartCount ?? 0), 0)
  const dayAgo = Date.now() - 24 * 3600_000
  const recentRestarts = statuses.reduce((s, c) => {
    const fin = c.lastState?.terminated?.finishedAt
    return s + (fin && Date.parse(fin) > dayAgo ? (c.restartCount ?? 0) : 0)
  }, 0)
  const waiting = statuses.map((c) => c.state?.waiting?.reason ?? c.lastState?.terminated?.reason).find(Boolean)
  const mc = m?.containers?.find((c) => c.name === main?.name)
  return {
    key: `${p.metadata.namespace}/${p.metadata.name}`,
    uid: p.metadata.uid,
    name: p.metadata.name,
    ns: p.metadata.namespace ?? '',
    node: p.spec?.nodeName,
    phase: p.status?.phase,
    reason: statuses.find((c) => c.state?.waiting)?.state?.waiting?.reason ?? p.status?.reason ?? (p.status?.phase === 'Running' ? undefined : waiting),
    terminating: !!p.metadata.deletionTimestamp,
    restarts,
    recentRestarts,
    created: p.metadata.creationTimestamp,
    container: main?.name,
    containers: (p.spec?.containers ?? []).length,
    image: main?.image,
    // Uso do contêiner principal quando a métrica vem separada; senão, o do pod.
    cpu: mc?.cpu ?? m?.cpu,
    mem: mc?.memory ?? m?.memory,
    cpuLim: parseCpu(main?.resources?.limits?.cpu),
    cpuReq: parseCpu(main?.resources?.requests?.cpu),
    memLim: parseMemory(main?.resources?.limits?.memory),
    memReq: parseMemory(main?.resources?.requests?.memory)
  }
}

export interface PodData {
  pods: PodPoint[]
  metricsError?: string
  at: number
  /** Últimas amostras de memória por pod (mais antiga primeiro). */
  memHistory: Map<string, number[]>
}

/** namespaces: lista dos marcados, ou undefined para todos. */
export function usePodMetrics(namespaces: string[] | undefined, every: number, refreshKey: number) {
  const [data, setData] = useState<PodData>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const history = useRef(new Map<string, number[]>())
  const busy = useRef(false)
  const scope = namespaces?.join(',') ?? '*'

  const load = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    setLoading(true)
    try {
      const nsList = namespaces?.length ? namespaces : [undefined]
      const pods = (await Promise.all(nsList.map((n) => kube().list('v1', 'Pod', n)))).flat()
      let metrics: PodMetric[] = []
      let metricsError: string | undefined
      try {
        metrics = (await Promise.all(nsList.map((n) => kube().podMetrics(n)))).flat()
      } catch (err) {
        metricsError = errorText(err)
      }
      const byKey = new Map(metrics.map((m) => [`${m.namespace}/${m.name}`, m]))
      const points = pods.filter((p) => p.status?.phase !== 'Succeeded').map((p) => toPoint(p, byKey.get(`${p.metadata.namespace}/${p.metadata.name}`)))
      const hist = history.current
      const seen = new Set<string>()
      for (const p of points) {
        seen.add(p.key)
        if (p.mem === undefined) continue
        const h = [...(hist.get(p.key) ?? []), p.mem].slice(-8)
        hist.set(p.key, h)
      }
      for (const k of [...hist.keys()]) if (!seen.has(k)) hist.delete(k)
      setData({ pods: points, metricsError, at: Date.now(), memHistory: new Map(hist) })
      setError(undefined)
    } catch (err) {
      setError(errorText(err))
    } finally {
      busy.current = false
      setLoading(false)
    }
  }, [scope])

  useEffect(() => {
    history.current = new Map()
    setData(undefined)
  }, [scope])
  useEffect(() => {
    void load()
  }, [load, refreshKey])
  useEffect(() => {
    if (!every) return
    const t = setInterval(() => void load(), every * 1000)
    return () => clearInterval(t)
  }, [every, load])

  return { data, error, loading, reload: load }
}
