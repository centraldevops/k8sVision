import * as https from 'node:https'
import * as http from 'node:http'
import * as k8s from '@kubernetes/client-node'
import type { AppInfo, AppMetrics, JvmSample, Series, Tech } from '@shared/api'
import { parseCpu, parseMemory } from './kube'
import { sampleJvm } from './jvmstat'

// ---------------------------------------------------------------------------
// Detecção da tecnologia
// ---------------------------------------------------------------------------

/** Padrões no nome da imagem. A ordem importa: o primeiro que bater vence. */
const IMAGE_RULES: [RegExp, Tech][] = [
  [/(^|[/_-])(openjdk|temurin|eclipse-temurin|jdk|jre|java|corretto|zulu|liberica|semeru|graalvm|tomcat|jboss|wildfly|payara|glassfish|jetty|keycloak|spring|quarkus|micronaut|elasticsearch|opensearch|logstash|kafka|zookeeper|jenkins|sonarqube|nexus|cassandra|solr|activemq|artemis|flink|spark|hadoop|trino|neo4j|camunda|metabase)([/:_-]|$)/i, 'java'],
  [/(^|[/_-])(python|pypy|django|flask|fastapi|gunicorn|uvicorn|airflow|jupyter|odoo|superset|celery|streamlit)([/:_-]|$)/i, 'python'],
  [/(^|[/_-])(node|nodejs|next|nuxt|express|nestjs|strapi|ghost|n8n|deno|bun)([/:_-]|$)/i, 'node'],
  [/(^|[/_-])(dotnet|aspnet|mssql-tools)([/:_-]|$)|mcr\.microsoft\.com\/dotnet/i, 'dotnet'],
  [/(^|[/_-])(php|php-fpm|wordpress|laravel|drupal|moodle|nextcloud|joomla|magento|glpi|zabbix-web)([/:_-]|$)/i, 'php'],
  [/(^|[/_-])(ruby|rails|gitlab|redmine|discourse|mastodon)([/:_-]|$)/i, 'ruby'],
  [/(^|[/_-])(rabbitmq|elixir|erlang|emqx|couchdb)([/:_-]|$)/i, 'erlang'],
  [/(^|[/_-])(postgres|postgresql|mysql|mariadb|mongo|mongodb|redis|valkey|memcached|oracle|mssql|influxdb|clickhouse|timescaledb|cockroach|etcd)([/:_-]|$)/i, 'database'],
  [/(^|[/_-])(golang|go|prometheus|alertmanager|node-exporter|kube-state-metrics|grafana|coredns|traefik|metrics-server|calico|cilium|flannel|cert-manager|argocd|argo|minio|loki|promtail|tempo|mimir|thanos|metallb|speaker|controller|trivy|velero|vault|consul|nats|harbor|registry|kube-[a-z-]+|rancher|fleet|longhorn|csi-[a-z-]+|external-dns|external-secrets|kyverno|gatekeeper|istio|linkerd|jaeger|otel|opentelemetry|k8s-[a-z-]+)([/:_-]|$)/i, 'go'],
  [/(^|[/_-])(nginx|ingress-nginx|httpd|apache|caddy|haproxy|envoy|openresty|lighttpd|varnish|squid)([/:_-]|$)/i, 'web']
]

const ENV_RULES: [RegExp, Tech][] = [
  [/^(JAVA_HOME|JAVA_OPTS|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|JAVA_VERSION|CATALINA_[A-Z_]+|SPRING_[A-Z_]+|JVM_[A-Z_]+|QUARKUS_[A-Z_]+|MAVEN_[A-Z_]+)$/, 'java'],
  [/^(PYTHON[A-Z_]*|DJANGO_[A-Z_]+|FLASK_[A-Z_]+|GUNICORN_[A-Z_]+|UVICORN_[A-Z_]+|PIP_[A-Z_]+)$/, 'python'],
  [/^(NODE_ENV|NODE_OPTIONS|NODE_VERSION|NPM_[A-Z_]+|YARN_[A-Z_]+)$/, 'node'],
  [/^(ASPNETCORE_[A-Z_]+|DOTNET_[A-Z_]+)$/, 'dotnet'],
  [/^(PHP_[A-Z_]+|COMPOSER_[A-Z_]+)$/, 'php'],
  [/^(RUBY_[A-Z_]+|RAILS_[A-Z_]+|BUNDLE_[A-Z_]+|GEM_[A-Z_]+)$/, 'ruby'],
  [/^(GOMAXPROCS|GOGC|GOMEMLIMIT|GODEBUG)$/, 'go']
]

const CMD_RULES: [RegExp, Tech][] = [
  [/(^|\/)java$|\.jar$|^-jar$|^-Xm[xs]|^-XX:/, 'java'],
  [/(^|\/)(python[0-9.]*|gunicorn|uvicorn|celery|hypercorn|daphne)$|\.py$/, 'python'],
  [/(^|\/)(node|npm|yarn|pnpm|npx)$|\.(m?js|cjs)$/, 'node'],
  [/(^|\/)dotnet$|\.dll$/, 'dotnet'],
  [/(^|\/)(php|php-fpm[0-9.]*)$/, 'php'],
  [/(^|\/)(ruby|rails|bundle|puma|unicorn)$/, 'ruby'],
  [/(^|\/)(nginx|httpd|caddy|haproxy|envoy)$/, 'web']
]

const repoOf = (image: string) => image.replace(/@sha256:.*/, '').replace(/:[^/:]+$/, '')

/** Portas típicas de servidores Java (gerência do WildFly/JBoss, AJP, debug, JMX). */
const JAVA_PORTS = new Map<number, string>([
  [9990, 'gerência WildFly/JBoss'],
  [8009, 'AJP'],
  [5005, 'debug Java'],
  [9404, 'JMX exporter'],
  [1099, 'JMX/RMI']
])

function detect(c: k8s.V1Container, workload: string): { tech: Tech; evidence: string[] } {
  const ev: string[] = []
  const found = new Map<Tech, number>()
  const vote = (t: Tech, w: number, why: string) => {
    found.set(t, (found.get(t) ?? 0) + w)
    ev.push(why)
  }
  // Variáveis: só o NOME é olhado; o valor nunca sai daqui.
  for (const e of c.env ?? []) {
    const r = ENV_RULES.find(([re]) => re.test(e.name))
    if (r) vote(r[1], 3, `variável ${e.name}`)
  }
  for (const part of [...(c.command ?? []), ...(c.args ?? [])].flatMap((s) => s.split(/\s+/)).slice(0, 40)) {
    const r = CMD_RULES.find(([re]) => re.test(part))
    if (r) {
      vote(r[1], 3, `comando ${part.replace(/^.*\//, '').slice(0, 30)}`)
      break
    }
  }
  const repo = repoOf(c.image ?? '')
  const last = repo.split('/').slice(-2).join('/')
  const r = IMAGE_RULES.find(([re]) => re.test(last))
  if (r) vote(r[1], 2, `imagem ${last}`)
  for (const p of c.ports ?? []) {
    const why = JAVA_PORTS.get(p.containerPort)
    if (why) vote('java', 2, `porta ${p.containerPort} (${why})`)
  }
  // Por último, o nome do workload e do contêiner (peso menor).
  if (!found.size) {
    const byName = IMAGE_RULES.find(([re]) => re.test(workload) || re.test(c.name))
    if (byName) vote(byName[1], 1, `nome ${byName[0].test(workload) ? workload : c.name}`)
  }
  if (!found.size) return { tech: 'other', evidence: [] }
  const tech = [...found.entries()].sort((a, b) => b[1] - a[1])[0][0]
  return { tech, evidence: [...new Set(ev)].slice(0, 4) }
}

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
