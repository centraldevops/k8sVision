import * as https from 'node:https'
import * as http from 'node:http'
import * as k8s from '@kubernetes/client-node'
import type { AppInfo, AppMetrics, JvmSample, PodHistory, Series, ServiceTraffic, Tech } from '@shared/api'
import { parseCpu, parseMemory } from './kube'
import { sampleJvm } from './jvmstat'
import { detect } from '@shared/tech'

// ---------------------------------------------------------------------------
// Detecção da tecnologia
// ---------------------------------------------------------------------------

const toBytes = (n: string, u: string) => Number(n) * ({ k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }[u.toLowerCase()] ?? 1)

/** Extrai -Xmx, -Xms e MaxRAMPercentage dos argumentos e de JAVA_OPTS. Guarda só os números. */
function jvmFlags(c: k8s.V1Container): AppInfo['jvm'] | undefined {
  const texts = [...(c.command ?? []), ...(c.args ?? [])]
  for (const e of c.env ?? []) if (/^(JAVA_OPTS|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|CATALINA_OPTS|JVM_OPTS)$/.test(e.name) && e.value) texts.push(e.value)
  const all = texts.join(' ')
  const xmx = /-Xmx(\d+)([kmgtKMGT]?)/.exec(all)
  const xms = /-Xms(\d+)([kmgtKMGT]?)/.exec(all)
  const pct = /-XX:MaxRAMPercentage=([\d.]+)/.exec(all)
  if (!xmx && !xms && !pct) return undefined
  return { xmx: xmx ? toBytes(xmx[1], xmx[2]) : undefined, xms: xms ? toBytes(xms[1], xms[2]) : undefined, maxRamPct: pct ? Number(pct[1]) : undefined }
}

/** Dono "de verdade" do pod: Deployment (via ReplicaSet), StatefulSet, DaemonSet, Job/CronJob ou o próprio pod. */
function ownerOf(p: k8s.V1Pod): { kind: string; name: string } {
  const o = p.metadata?.ownerReferences?.find((r) => r.controller) ?? p.metadata?.ownerReferences?.[0]
  if (!o) return { kind: 'Pod', name: p.metadata!.name! }
  if (o.kind === 'ReplicaSet') {
    const hash = p.metadata?.labels?.['pod-template-hash']
    return { kind: 'Deployment', name: hash && o.name.endsWith(`-${hash}`) ? o.name.slice(0, -hash.length - 1) : o.name.replace(/-[a-z0-9]{6,10}$/, '') }
  }
  if (o.kind === 'Job') {
    const cron = /^(.*)-\d{8,}$/.exec(o.name)
    return cron ? { kind: 'CronJob', name: cron[1] } : { kind: 'Job', name: o.name }
  }
  return { kind: o.kind, name: o.name }
}

export async function listApplications(kc: k8s.KubeConfig): Promise<AppInfo[]> {
  const core = kc.makeApiClient(k8s.CoreV1Api)
  const [pods, metrics] = await Promise.all([
    core.listPodForAllNamespaces(),
    new k8s.Metrics(kc).getPodMetrics().catch(() => undefined)
  ])
  const usage = new Map<string, { cpu: number; memory: number }>()
  for (const m of metrics?.items ?? [])
    usage.set(`${m.metadata.namespace}/${m.metadata.name}`, {
      cpu: m.containers.reduce((a, c) => a + parseCpu(c.usage.cpu), 0),
      memory: m.containers.reduce((a, c) => a + parseMemory(c.usage.memory), 0)
    })
  const apps = new Map<string, AppInfo>()
  for (const p of pods.items) {
    const phase = p.status?.phase
    if (phase === 'Succeeded' || phase === 'Failed') continue
    const ns = p.metadata!.namespace!
    const own = ownerOf(p)
    const key = `${ns}/${own.kind}/${own.name}`
    const containers = p.spec?.containers ?? []
    // O contêiner principal é o primeiro que não seja um sidecar conhecido.
    const main = containers.find((c) => !/^(istio-proxy|linkerd-proxy|envoy|vault-agent|fluent-?bit|filebeat|oauth2-proxy|cloud-sql-proxy)$/.test(c.name)) ?? containers[0]
    let a = apps.get(key)
    if (!a) {
      const d = main ? detect(main, own.name) : { tech: 'other' as Tech, evidence: [] }
      a = {
        namespace: ns,
        name: own.name,
        kind: own.kind,
        tech: d.tech,
        evidence: d.evidence,
        image: main?.image ?? '',
        container: main?.name ?? '',
        pods: [],
        replicas: { ready: 0, total: 0 },
        cpu: { request: 0, limit: 0 },
        memory: { request: 0, limit: 0 },
        restarts: 0,
        oomKilled: false,
        jvm: main && d.tech === 'java' ? jvmFlags(main) : undefined
      }
      apps.set(key, a)
    }
    a.pods.push(p.metadata!.name!)
    a.replicas.total++
    if (p.status?.containerStatuses?.length && p.status.containerStatuses.every((s) => s.ready)) a.replicas.ready++
    for (const c of containers) {
      a.cpu.request += parseCpu(c.resources?.requests?.cpu)
      a.cpu.limit += parseCpu(c.resources?.limits?.cpu)
      a.memory.request += parseMemory(c.resources?.requests?.memory)
      a.memory.limit += parseMemory(c.resources?.limits?.memory)
    }
    for (const s of p.status?.containerStatuses ?? []) {
      a.restarts += s.restartCount ?? 0
      if (s.lastState?.terminated?.reason === 'OOMKilled' || s.state?.terminated?.reason === 'OOMKilled') a.oomKilled = true
    }
    const u = usage.get(`${ns}/${p.metadata!.name}`)
    if (u) {
      a.cpu.usage = (a.cpu.usage ?? 0) + u.cpu
      a.memory.usage = (a.memory.usage ?? 0) + u.memory
    }
  }
  return [...apps.values()].sort((x, y) => x.namespace.localeCompare(y.namespace) || x.name.localeCompare(y.name))
}

// ---------------------------------------------------------------------------
// Métricas: Prometheus do cluster ou o endpoint do próprio pod
// ---------------------------------------------------------------------------

/** GET pelo API server (proxy de service ou de pod), com as credenciais do kubeconfig. */
async function apiGet(kc: k8s.KubeConfig, path: string, timeout = 8000): Promise<string> {
  const cluster = kc.getCurrentCluster()
  if (!cluster) throw new Error('sem cluster')
  const base = new URL(cluster.server)
  const url = new URL(base.pathname.replace(/\/$/, '') + path, base)
  const opts: https.RequestOptions = { method: 'GET', headers: {} }
  await kc.applyToHTTPSOptions(opts)
  const lib = url.protocol === 'http:' ? http : https
  return new Promise((resolve, reject) => {
    const req = lib.request(url, { ...opts, timeout }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > 8 * 1024 * 1024) req.destroy(new Error('resposta grande demais'))
        else chunks.push(c)
      })
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if ((res.statusCode ?? 500) >= 400) reject(new Error(`HTTP ${res.statusCode}`))
        else resolve(body)
      })
    })
    req.on('timeout', () => req.destroy(new Error('tempo esgotado')))
    req.on('error', reject)
    req.end()
  })
}

interface PromTarget {
  path: string
  label: string
}
const promCache = new Map<string, { at: number; target?: PromTarget }>()

/** Procura o Prometheus do cluster (kube-prometheus-stack, prometheus-operated, prometheus-server…). */
async function findPrometheus(kc: k8s.KubeConfig, key: string): Promise<PromTarget | undefined> {
  const hit = promCache.get(key)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.target
  let target: PromTarget | undefined
  try {
    const svcs = await kc.makeApiClient(k8s.CoreV1Api).listServiceForAllNamespaces()
    const cands = svcs.items
      .filter((s) => /prometheus/.test(s.metadata?.name ?? '') && !/(operator|alertmanager|exporter|kube-state|node-exporter|adapter|pushgateway|blackbox)/.test(s.metadata?.name ?? ''))
      .map((s) => {
        const port = s.spec?.ports?.find((p) => p.port === 9090 || p.name === 'web' || p.name === 'http-web') ?? s.spec?.ports?.[0]
        const name = s.metadata!.name!
        const score = (name === 'prometheus-operated' ? 3 : 0) + (/-prometheus$/.test(name) ? 2 : 0) + (port?.port === 9090 ? 1 : 0)
        return { s, port, score }
      })
      .filter((c) => c.port)
      .sort((a, b) => b.score - a.score)
    for (const c of cands.slice(0, 3)) {
      const ns = c.s.metadata!.namespace!
      const path = `/api/v1/namespaces/${ns}/services/${c.s.metadata!.name}:${c.port!.port}/proxy`
      try {
        const r = JSON.parse(await apiGet(kc, `${path}/api/v1/query?query=up`, 6000))
        if (r.status === 'success') {
          target = { path, label: `${ns}/${c.s.metadata!.name}` }
          break
        }
      } catch {
        /* tenta o próximo */
      }
    }
  } catch {
    /* sem permissão para listar services */
  }
  promCache.set(key, { at: Date.now(), target })
  return target
}

const esc = (s: string) => s.replace(/[\\"]/g, '\\$&')
const podRegex = (kind: string, name: string) => {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\\\$&')
  if (kind === 'Deployment') return `${n}-[a-z0-9]+-[a-z0-9]{5}`
  if (kind === 'StatefulSet') return `${n}-[0-9]+`
  if (kind === 'DaemonSet') return `${n}-[a-z0-9]{5}`
  if (kind === 'CronJob') return `${n}-[0-9]+-[a-z0-9]{5}`
  if (kind === 'Job') return `${n}-[a-z0-9]{5}`
  return n
}

async function promRange(kc: k8s.KubeConfig, t: PromTarget, query: string, start: number, end: number): Promise<Series | undefined> {
  const qs = new URLSearchParams({ query, start: String(start), end: String(end), step: '60' })
  const r = JSON.parse(await apiGet(kc, `${t.path}/api/v1/query_range?${qs}`, 15000))
  const v = r?.data?.result?.[0]?.values as [number, string][] | undefined
  return v?.length ? v.map(([ts, val]) => [ts * 1000, Number(val)] as [number, number]).filter(([, y]) => Number.isFinite(y)) : undefined
}

/** Caminhos onde aplicações costumam expor métricas no formato Prometheus. */
const POD_PATHS: { port: number; path: string; label: string }[] = [
  { port: 8080, path: '/actuator/prometheus', label: 'Spring Boot Actuator' },
  { port: 8081, path: '/actuator/prometheus', label: 'Spring Boot Actuator' },
  { port: 9404, path: '/metrics', label: 'JMX exporter' },
  { port: 8080, path: '/q/metrics', label: 'Quarkus' },
  { port: 9779, path: '/metrics', label: 'JMX exporter' },
  { port: 8080, path: '/metrics', label: 'endpoint /metrics' },
  { port: 9990, path: '/metrics', label: 'WildFly (MicroProfile Metrics)' }
]

/** Lê um valor (somado) de uma métrica no texto do Prometheus. */
function sumMetric(text: string, names: string[], match?: RegExp): number | undefined {
  let total: number | undefined
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) continue
    const m = /^([a-zA-Z_:][\w:]*)(\{[^}]*\})?\s+([^\s]+)/.exec(line)
    if (!m || !names.includes(m[1])) continue
    if (match && !match.test(m[2] ?? '')) continue
    const v = Number(m[3])
    if (Number.isFinite(v) && v >= 0) total = (total ?? 0) + v
  }
  return total
}

export async function appMetrics(
  kc: k8s.KubeConfig,
  key: string,
  app: { namespace: string; name: string; kind: string; tech: Tech; pods: string[]; container: string }
): Promise<AppMetrics> {
  // Java: primeiro os contadores da própria JVM no pod (a fonte do jstat), sem Prometheus.
  if (app.tech === 'java' && app.container) {
    let jvm: JvmSample[] | undefined
    let jvmError: string | undefined
    try {
      jvm = await sampleJvm(kc, `${key}/${app.namespace}/${app.kind}/${app.name}`, app.namespace, app.pods, app.container)
    } catch (e) {
      jvmError = String((e as Error)?.message ?? e)
    }
    const base = await usageMetrics(kc, key, app)
    if (jvm) return { ...base, jvm, detail: `JVM: contadores do jstat lidos no pod ${jvm.at(-1)!.pod}${base.cpu || base.memory ? ` · CPU e memória: ${base.detail}` : ''}` }
    const rest = await promAndPod(kc, key, app)
    return { ...rest, jvmError }
  }
  return promAndPod(kc, key, app)
}

/** Só CPU e memória da última hora pelo Prometheus, quando existir. */
async function usageMetrics(kc: k8s.KubeConfig, key: string, app: { namespace: string; name: string; kind: string }): Promise<AppMetrics> {
  const prom = await findPrometheus(kc, key)
  if (!prom) return { source: 'none', detail: 'sem Prometheus' }
  const end = Math.floor(Date.now() / 1000)
  const sel = `namespace="${esc(app.namespace)}",pod=~"${podRegex(app.kind, app.name)}"`
  const q = (s: string) => promRange(kc, prom, s, end - 3600, end).catch(() => undefined)
  const [cpu, memory] = await Promise.all([
    q(`sum(max by (pod, container) (rate(container_cpu_usage_seconds_total{${sel},container!="",container!="POD"}[3m])))`),
    q(`sum(max by (pod, container) (container_memory_working_set_bytes{${sel},container!="",container!="POD"}))`)
  ])
  return { source: 'prometheus', detail: `Prometheus ${prom.label}`, cpu, memory }
}

async function promAndPod(
  kc: k8s.KubeConfig,
  key: string,
  app: { namespace: string; name: string; kind: string; tech: Tech; pods: string[] }
): Promise<AppMetrics> {
  const end = Math.floor(Date.now() / 1000)
  const start = end - 3600
  const sel = `namespace="${esc(app.namespace)}",pod=~"${podRegex(app.kind, app.name)}"`
  const prom = await findPrometheus(kc, key)
  if (prom) {
    const q = (s: string) => promRange(kc, prom, s, start, end).catch(() => undefined)
    const jvm = app.tech === 'java'
    const [cpu, memory, heapUsed, heapMax, nonHeap, gc, threads] = await Promise.all([
      q(`sum(max by (pod, container) (rate(container_cpu_usage_seconds_total{${sel},container!="",container!="POD"}[3m])))`),
      q(`sum(max by (pod, container) (container_memory_working_set_bytes{${sel},container!="",container!="POD"}))`),
      jvm ? q(`sum(jvm_memory_used_bytes{${sel},area="heap"}) or sum(jvm_memory_bytes_used{${sel},area="heap"})`) : undefined,
      jvm ? q(`sum(jvm_memory_max_bytes{${sel},area="heap"} > 0) or sum(jvm_memory_bytes_max{${sel},area="heap"} > 0)`) : undefined,
      jvm ? q(`sum(jvm_memory_used_bytes{${sel},area="nonheap"}) or sum(jvm_memory_bytes_used{${sel},area="nonheap"})`) : undefined,
      jvm ? q(`sum(rate(jvm_gc_pause_seconds_sum{${sel}}[3m])) or sum(rate(jvm_gc_collection_seconds_sum{${sel}}[3m]))`) : undefined,
      jvm ? q(`sum(jvm_threads_live_threads{${sel}}) or sum(jvm_threads_current{${sel}})`) : undefined
    ])
    if (cpu || memory || heapUsed) {
      const note =
        jvm && !heapUsed
          ? 'O Prometheus não coleta métricas da JVM desta aplicação. Para ver heap, GC e threads, a aplicação precisa expor métricas (Spring Boot Actuator com Micrometer, JMX exporter ou similar) e o Prometheus precisa coletá-las (ServiceMonitor ou anotações).'
          : undefined
      if (jvm && !heapUsed) {
        const pod = await podScrape(kc, app)
        if (pod) return { ...pod, cpu, memory, source: 'prometheus', detail: `Prometheus ${prom.label} (CPU e memória) · ${pod.detail} (JVM, desde que a tela abriu)` }
      }
      return { source: 'prometheus', detail: `Prometheus ${prom.label}`, cpu, memory, heapUsed, heapMax, nonHeap, gc, threads, note }
    }
  }
  if (app.tech === 'java') {
    const pod = await podScrape(kc, app)
    if (pod) return pod
  }
  return {
    source: 'none',
    detail: prom ? `Prometheus ${prom.label} sem dados desta aplicação` : 'Prometheus não encontrado no cluster',
    note:
      app.tech === 'java'
        ? 'Nenhuma fonte de métricas da JVM encontrada. A aplicação precisa expor métricas (Spring Boot Actuator com Micrometer, JMX exporter ou similar).'
        : undefined
  }
}

/** Lê as métricas direto de um pod pelo proxy do API server. Devolve só o ponto atual. */
async function podScrape(kc: k8s.KubeConfig, app: { namespace: string; pods: string[] }): Promise<AppMetrics | undefined> {
  const core = kc.makeApiClient(k8s.CoreV1Api)
  const now = Date.now()
  for (const podName of app.pods.slice(0, 1)) {
    let paths = POD_PATHS
    let ports: number[] = []
    try {
      const pod = await core.readNamespacedPod({ name: podName, namespace: app.namespace })
      const ann = pod.metadata?.annotations ?? {}
      ports = (pod.spec?.containers ?? []).flatMap((c) => c.ports ?? []).map((p) => p.containerPort)
      const annPort = Number(ann['prometheus.io/port'])
      const annPath = ann['prometheus.io/path'] ?? '/metrics'
      paths = [
        ...(annPort ? [{ port: annPort, path: annPath, label: 'anotação prometheus.io' }] : []),
        ...POD_PATHS.filter((p) => ports.includes(p.port) || p.port === 9404)
      ]
    } catch {
      /* segue com os caminhos comuns */
    }
    for (const p of paths.slice(0, 5)) {
      try {
        const text = await apiGet(kc, `/api/v1/namespaces/${app.namespace}/pods/${podName}:${p.port}/proxy${p.path}`, 5000)
        const heapUsed =
          sumMetric(text, ['jvm_memory_used_bytes', 'jvm_memory_bytes_used'], /area="heap"/) ?? sumMetric(text, ['base_memory_usedHeap_bytes'])
        if (heapUsed == null) continue
        const heapMax = sumMetric(text, ['jvm_memory_max_bytes', 'jvm_memory_bytes_max'], /area="heap"/) ?? sumMetric(text, ['base_memory_maxHeap_bytes'])
        const nonHeap = sumMetric(text, ['jvm_memory_used_bytes', 'jvm_memory_bytes_used'], /area="nonheap"/)
        const gcSum = sumMetric(text, ['jvm_gc_pause_seconds_sum', 'jvm_gc_collection_seconds_sum', 'base_gc_time_total_seconds', 'base_gc_time_seconds_total'])
        const threads = sumMetric(text, ['jvm_threads_live_threads', 'jvm_threads_current', 'base_thread_count'])
        const pt = (v?: number): Series | undefined => (v == null ? undefined : [[now, v]])
        return {
          source: 'pod',
          detail: `${p.label} no pod ${podName} (porta ${p.port})`,
          heapUsed: pt(heapUsed),
          heapMax: pt(heapMax),
          nonHeap: pt(nonHeap),
          // Tempo total de GC (contador): a tela calcula a taxa entre leituras.
          gc: pt(gcSum),
          threads: pt(threads),
          jvmLive: true,
          note: 'Lido direto do pod: o gráfico vai sendo montado enquanto esta tela fica aberta.'
        }
      } catch {
        /* próximo caminho */
      }
    }
    // Elasticsearch expõe as estatísticas da JVM em JSON na porta 9200.
    if (ports.includes(9200)) {
      try {
        const r = JSON.parse(await apiGet(kc, `/api/v1/namespaces/${app.namespace}/pods/${podName}:9200/proxy/_nodes/_local/stats/jvm`, 5000))
        const node = Object.values(r?.nodes ?? {})[0] as any
        const j = node?.jvm
        if (j?.mem) {
          const gcMs = Object.values(j.gc?.collectors ?? {}).reduce((s: number, c: any) => s + (c.collection_time_in_millis ?? 0), 0)
          const pt = (v?: number): Series | undefined => (v == null ? undefined : [[now, v]])
          return {
            source: 'pod',
            detail: `estatísticas da JVM do Elasticsearch no pod ${podName}`,
            heapUsed: pt(j.mem.heap_used_in_bytes),
            heapMax: pt(j.mem.heap_max_in_bytes),
            nonHeap: pt(j.mem.non_heap_used_in_bytes),
            gc: pt(gcMs / 1000),
            threads: pt(j.threads?.count),
            jvmLive: true,
            note: 'Lido direto do pod: o gráfico vai sendo montado enquanto esta tela fica aberta.'
          }
        }
      } catch {
        /* Elasticsearch com autenticação ou sem acesso */
      }
    }
  }
  return undefined
}

/** Histórico de um pod pelo Prometheus do cluster: CPU, memória, rede e disco. */
/** Com container, CPU, memória e disco são só desse contêiner (a rede é sempre do pod). */
export async function podHistory(kc: k8s.KubeConfig, key: string, namespace: string, pod: string, hours: number, container?: string): Promise<PodHistory> {
  const prom = await findPrometheus(kc, key)
  if (!prom) return { source: 'none', detail: 'Nenhum Prometheus encontrado no cluster' }
  const end = Math.floor(Date.now() / 1000)
  const start = end - hours * 3600
  const step = Math.max(60, Math.round((hours * 3600) / 240))
  const sel = `namespace="${esc(namespace)}",pod="${esc(pod)}"`
  const ctr = container ? `${sel},container="${esc(container)}"` : `${sel},container!="",container!="POD"`
  const win = `${Math.max(3, Math.round((step * 3) / 60))}m`
  const q = async (query: string): Promise<Series | undefined> => {
    const qs = new URLSearchParams({ query, start: String(start), end: String(end), step: String(step) })
    try {
      const r = JSON.parse(await apiGet(kc, `${prom.path}/api/v1/query_range?${qs}`, 20000))
      const v = r?.data?.result?.[0]?.values as [number, string][] | undefined
      return v?.length ? v.map(([ts, val]) => [ts * 1000, Number(val)] as [number, number]).filter(([, y]) => Number.isFinite(y)) : undefined
    } catch {
      return undefined
    }
  }
  const [cpu, memory, netRx, netTx, fsRead, fsWrite] = await Promise.all([
    // max by (container): o cAdvisor pode ter mais de uma série por contêiner (duplicada por outro
    // job de coleta ou do contêiner anterior após reinício); somar todas multiplicava o valor.
    q(`sum(max by (container) (rate(container_cpu_usage_seconds_total{${ctr}}[${win}])))`),
    q(`sum(max by (container) (container_memory_working_set_bytes{${ctr}}))`),
    q(`sum(max by (interface) (rate(container_network_receive_bytes_total{${sel}}[${win}])))`),
    q(`sum(max by (interface) (rate(container_network_transmit_bytes_total{${sel}}[${win}])))`),
    q(`sum(max by (container, device) (rate(container_fs_reads_bytes_total{${ctr}}[${win}])))`),
    q(`sum(max by (container, device) (rate(container_fs_writes_bytes_total{${ctr}}[${win}])))`)
  ])
  return { source: 'prometheus', detail: `Prometheus ${prom.label}`, cpu, memory, netRx, netTx, fsRead, fsWrite }
}

/**
 * Tráfego dos services pelas métricas do Istio no Prometheus (istio_requests_total e
 * istio_request_duration_milliseconds): req/s, taxa de erro 5xx e latência p50 por service e por pod.
 * Sem Prometheus ou sem métricas do Istio, devolve source 'none' e o motivo: nunca inventa números.
 */
export async function serviceTraffic(kc: k8s.KubeConfig, key: string, services: { namespace: string; name: string }[]): Promise<ServiceTraffic> {
  if (!services.length) return { source: 'none', detail: 'Nenhum service para medir', services: {}, pods: {} }
  const prom = await findPrometheus(kc, key)
  if (!prom) return { source: 'none', detail: 'Nenhum Prometheus encontrado no cluster', services: {}, pods: {} }
  const q = async (query: string): Promise<any[] | undefined> => {
    try {
      const r = JSON.parse(await apiGet(kc, `${prom.path}/api/v1/query?${new URLSearchParams({ query })}`, 12000))
      return r?.status === 'success' ? (r.data?.result ?? []) : undefined
    } catch {
      return undefined
    }
  }
  const rx = (vals: string[]) => [...new Set(vals)].map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\\\$&')).join('|')
  const sel = (reporter: string) =>
    `reporter="${reporter}",destination_service_namespace=~"${rx(services.map((s) => s.namespace))}",destination_service_name=~"${rx(services.map((s) => s.name))}"`
  // O sidecar do destino é a fonte mais precisa; sem ele (pods fora da malha), usa o que o cliente/gateway reportou.
  let reporter = 'destination'
  let rps = await q(`sum by (destination_service_namespace, destination_service_name) (rate(istio_requests_total{${sel(reporter)}}[2m]))`)
  if (rps === undefined) return { source: 'none', detail: `Não foi possível consultar o Prometheus ${prom.label}`, services: {}, pods: {} }
  if (!rps.length) {
    reporter = 'source'
    rps = (await q(`sum by (destination_service_namespace, destination_service_name) (rate(istio_requests_total{${sel(reporter)}}[2m]))`)) ?? []
  }
  if (!rps.length) {
    const any = await q('count(istio_requests_total)')
    const detail = any?.length ? 'Sem tráfego recente registrado pelo Istio para estes services' : `O Prometheus ${prom.label} não tem métricas do Istio (istio_requests_total)`
    return { source: any?.length ? 'istio' : 'none', detail, services: {}, pods: {} }
  }
  const s = sel(reporter)
  const [errs, p50, podRps, podP50] = await Promise.all([
    q(`sum by (destination_service_namespace, destination_service_name) (rate(istio_requests_total{${s},response_code=~"5.."}[2m]))`),
    q(`histogram_quantile(0.5, sum by (le, destination_service_namespace, destination_service_name) (rate(istio_request_duration_milliseconds_bucket{${s}}[2m])))`),
    reporter === 'destination' ? q(`sum by (namespace, pod) (rate(istio_requests_total{${s}}[2m]))`) : Promise.resolve(undefined),
    reporter === 'destination'
      ? q(`histogram_quantile(0.5, sum by (le, namespace, pod) (rate(istio_request_duration_milliseconds_bucket{${s}}[2m])))`)
      : Promise.resolve(undefined)
  ])
  const num = (r: any) => {
    const v = Number(r?.value?.[1])
    return Number.isFinite(v) ? v : undefined
  }
  const out: ServiceTraffic = { source: 'istio', detail: `Istio no Prometheus ${prom.label}`, services: {}, pods: {} }
  const svcKey = (m: any) => `${m.destination_service_namespace}/${m.destination_service_name}`
  for (const r of rps) out.services[svcKey(r.metric)] = { rps: num(r) ?? 0 }
  for (const r of errs ?? []) {
    const e = out.services[svcKey(r.metric)]
    if (e && e.rps > 0) e.errorRate = (num(r) ?? 0) / e.rps
  }
  for (const r of p50 ?? []) {
    const e = out.services[svcKey(r.metric)]
    if (e) e.p50 = num(r)
  }
  for (const r of podRps ?? []) if (r.metric?.pod) out.pods[`${r.metric.namespace}/${r.metric.pod}`] = { rps: num(r) ?? 0 }
  for (const r of podP50 ?? []) {
    const e = out.pods[`${r.metric?.namespace}/${r.metric?.pod}`]
    if (e) e.p50 = num(r)
  }
  return out
}
