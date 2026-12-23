import type { Tech } from './api'

/** O mínimo de um contêiner que a detecção olha (V1Container serve). Das variáveis, só o nome. */
export interface ContainerLike {
  name: string
  image?: string
  env?: { name: string }[]
  command?: string[]
  args?: string[]
  ports?: { containerPort: number }[]
}

/** Padrões no nome da imagem. A ordem importa: o primeiro que bater vence. */
const IMAGE_RULES: [RegExp, Tech][] = [
  [
    /(^|[/_-])(openjdk|temurin|eclipse-temurin|jdk|jre|java|corretto|zulu|liberica|semeru|graalvm|tomcat|jboss|wildfly|payara|glassfish|jetty|keycloak|spring|quarkus|micronaut|elasticsearch|opensearch|logstash|kafka|zookeeper|jenkins|sonarqube|nexus|cassandra|solr|activemq|artemis|flink|spark|hadoop|trino|neo4j|camunda|metabase)([/:_-]|$)/i,
    'java'
  ],
  [/(^|[/_-])(python|pypy|django|flask|fastapi|gunicorn|uvicorn|airflow|jupyter|odoo|superset|celery|streamlit)([/:_-]|$)/i, 'python'],
  [/(^|[/_-])(node|nodejs|next|nuxt|express|nestjs|strapi|ghost|n8n|deno|bun)([/:_-]|$)/i, 'node'],
  [/(^|[/_-])(dotnet|aspnet|mssql-tools)([/:_-]|$)|mcr\.microsoft\.com\/dotnet/i, 'dotnet'],
  [/(^|[/_-])(php|php-fpm|wordpress|laravel|drupal|moodle|nextcloud|joomla|magento|glpi|zabbix-web)([/:_-]|$)/i, 'php'],
  [/(^|[/_-])(ruby|rails|gitlab|redmine|discourse|mastodon)([/:_-]|$)/i, 'ruby'],
  [/(^|[/_-])(rabbitmq|elixir|erlang|emqx|couchdb)([/:_-]|$)/i, 'erlang'],
  [
    /(^|[/_-])(postgres|postgresql|mysql|mariadb|mongo|mongodb|redis|valkey|memcached|oracle|mssql|influxdb|clickhouse|timescaledb|cockroach|etcd)([/:_-]|$)/i,
    'database'
  ],
  [
    /(^|[/_-])(golang|go|prometheus|alertmanager|node-exporter|kube-state-metrics|grafana|coredns|traefik|metrics-server|calico|cilium|flannel|cert-manager|argocd|argo|minio|loki|promtail|tempo|mimir|thanos|metallb|speaker|controller|trivy|velero|vault|consul|nats|harbor|registry|kube-[a-z-]+|rancher|fleet|longhorn|csi-[a-z-]+|external-dns|external-secrets|kyverno|gatekeeper|istio|linkerd|jaeger|otel|opentelemetry|k8s-[a-z-]+)([/:_-]|$)/i,
    'go'
  ],
  [/(^|[/_-])(nginx|ingress-nginx|httpd|apache|caddy|haproxy|envoy|openresty|lighttpd|varnish|squid)([/:_-]|$)/i, 'web']
]

const ENV_RULES: [RegExp, Tech][] = [
  [
    /^(JAVA_HOME|JAVA_OPTS|JAVA_TOOL_OPTIONS|JDK_JAVA_OPTIONS|JAVA_VERSION|CATALINA_[A-Z_]+|SPRING_[A-Z_]+|JVM_[A-Z_]+|QUARKUS_[A-Z_]+|MAVEN_[A-Z_]+)$/,
    'java'
  ],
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

export function detect(c: ContainerLike, workload: string): { tech: Tech; evidence: string[] } {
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
