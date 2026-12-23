import type { Tech } from '@shared/api'
import {
  siApache,
  siApacheairflow,
  siApachecassandra,
  siApachekafka,
  siApachesolr,
  siApachetomcat,
  siArgo,
  siCilium,
  siClickhouse,
  siConsul,
  siDjango,
  siDotnet,
  siEclipseadoptium,
  siEclipsejetty,
  siElasticsearch,
  siEnvoyproxy,
  siErlang,
  siEtcd,
  siFastapi,
  siFlask,
  siGitlab,
  siGo,
  siGrafana,
  siHaproxy,
  siHarbor,
  siHelm,
  siInfluxdb,
  siIstio,
  siJaeger,
  siJenkins,
  siKeycloak,
  siKibana,
  siKubernetes,
  siLinkerd,
  siLogstash,
  siLonghorn,
  siMariadb,
  siMattermost,
  siMinio,
  siMongodb,
  siMoodle,
  siMysql,
  siNeo4j,
  siNestjs,
  siNextcloud,
  siNextdotjs,
  siNginx,
  siNodedotjs,
  siOpenjdk,
  siOpensearch,
  siOpentelemetry,
  siPhp,
  siPostgresql,
  siPrometheus,
  siPython,
  siQuarkus,
  siRabbitmq,
  siRancher,
  siRedis,
  siRuby,
  siSentry,
  siSonarqubeserver,
  siSpringboot,
  siTraefikproxy,
  siTrivy,
  siVault,
  siWordpress,
  type SimpleIcon
} from 'simple-icons'
import { TECH, TechBadge } from './Applications'
import { WILDFLY_BODY, WILDFLY_VIEWBOX } from './logos/wildfly'

/** Ícone colorido próprio (fora do simple-icons), desenhado com as cores originais. */
interface ColorLogo {
  hex: string
  viewBox: string
  body: string
}
type Logo = SimpleIcon | ColorLogo
const WILDFLY: ColorLogo = { hex: '8ea4b5', viewBox: WILDFLY_VIEWBOX, body: WILDFLY_BODY }

/**
 * Produto reconhecido pelo nome da imagem (ou do contêiner). A ordem importa: o primeiro que bater vence.
 * Os ícones vêm do pacote simple-icons (CC0); servem só para identificar o produto que roda no contêiner.
 */
const PRODUCTS: [RegExp, Logo, string][] = [
  [/wildfly|jboss|(^|[-_])eap([-_]|$)/, WILDFLY, 'WildFly / JBoss'],
  [/keycloak/, siKeycloak, 'Keycloak'],
  [/tomcat/, siApachetomcat, 'Apache Tomcat'],
  [/jetty/, siEclipsejetty, 'Eclipse Jetty'],
  [/spring/, siSpringboot, 'Spring Boot'],
  [/quarkus/, siQuarkus, 'Quarkus'],
  [/elasticsearch|^es\d*$/, siElasticsearch, 'Elasticsearch'],
  [/opensearch/, siOpensearch, 'OpenSearch'],
  [/logstash/, siLogstash, 'Logstash'],
  [/kibana/, siKibana, 'Kibana'],
  [/redis|valkey/, siRedis, 'Redis'],
  [/postgres|postgis|timescale|patroni|spilo/, siPostgresql, 'PostgreSQL'],
  [/mariadb/, siMariadb, 'MariaDB'],
  [/mysql|percona/, siMysql, 'MySQL'],
  [/mongo/, siMongodb, 'MongoDB'],
  [/cassandra/, siApachecassandra, 'Apache Cassandra'],
  [/influxdb/, siInfluxdb, 'InfluxDB'],
  [/clickhouse/, siClickhouse, 'ClickHouse'],
  [/neo4j/, siNeo4j, 'Neo4j'],
  [/solr/, siApachesolr, 'Apache Solr'],
  [/rabbitmq/, siRabbitmq, 'RabbitMQ'],
  [/kafka|strimzi/, siApachekafka, 'Apache Kafka'],
  [/etcd/, siEtcd, 'etcd'],
  [/minio/, siMinio, 'MinIO'],
  [/nginx|openresty/, siNginx, 'NGINX'],
  [/httpd|apache2?$/, siApache, 'Apache HTTP Server'],
  [/haproxy/, siHaproxy, 'HAProxy'],
  [/envoy/, siEnvoyproxy, 'Envoy'],
  [/traefik/, siTraefikproxy, 'Traefik'],
  [/grafana/, siGrafana, 'Grafana'],
  [/prometheus|alertmanager|node-exporter|kube-state-metrics/, siPrometheus, 'Prometheus'],
  [/jaeger/, siJaeger, 'Jaeger'],
  [/otel|opentelemetry/, siOpentelemetry, 'OpenTelemetry'],
  [/jenkins/, siJenkins, 'Jenkins'],
  [/sonarqube/, siSonarqubeserver, 'SonarQube'],
  [/gitlab/, siGitlab, 'GitLab'],
  [/argo/, siArgo, 'Argo'],
  [/vault/, siVault, 'Vault'],
  [/consul/, siConsul, 'Consul'],
  [/harbor/, siHarbor, 'Harbor'],
  [/longhorn/, siLonghorn, 'Longhorn'],
  [/cilium/, siCilium, 'Cilium'],
  [/istio|pilot|proxyv2/, siIstio, 'Istio'],
  [/linkerd/, siLinkerd, 'Linkerd'],
  [/rancher|fleet/, siRancher, 'Rancher'],
  [/trivy/, siTrivy, 'Trivy'],
  [/helm|tiller/, siHelm, 'Helm'],
  [/sentry/, siSentry, 'Sentry'],
  [/mattermost/, siMattermost, 'Mattermost'],
  [/wordpress/, siWordpress, 'WordPress'],
  [/nextcloud/, siNextcloud, 'Nextcloud'],
  [/moodle/, siMoodle, 'Moodle'],
  [/airflow/, siApacheairflow, 'Apache Airflow'],
  [/django/, siDjango, 'Django'],
  [/flask/, siFlask, 'Flask'],
  [/fastapi/, siFastapi, 'FastAPI'],
  [/nestjs/, siNestjs, 'NestJS'],
  [/next(js)?$/, siNextdotjs, 'Next.js'],
  [/temurin|adoptium/, siEclipseadoptium, 'Eclipse Temurin (Java)'],
  [/coredns|kube-|k8s-|pause|csi-|metrics-server/, siKubernetes, 'Kubernetes']
]

/** Linguagem detectada, quando o produto não foi reconhecido. */
const BY_TECH: Partial<Record<Tech, SimpleIcon>> = {
  java: siOpenjdk,
  python: siPython,
  node: siNodedotjs,
  go: siGo,
  dotnet: siDotnet,
  php: siPhp,
  ruby: siRuby,
  erlang: siErlang
}

const repoName = (image = '') =>
  image
    .replace(/@sha256:.*/, '')
    .replace(/:[^/:]+$/, '')
    .split('/')
    .pop()!
    .toLowerCase()

export function productOf(container: { name: string; image?: string }): { icon: Logo; label: string } | undefined {
  const repo = repoName(container.image)
  const name = container.name.toLowerCase()
  const hit = PRODUCTS.find(([re]) => re.test(repo)) ?? PRODUCTS.find(([re]) => re.test(name))
  return hit ? { icon: hit[1], label: hit[2] } : undefined
}

/** Ícone escuro demais para o fundo escuro do app: desenha claro. */
function fillFor(hex: string): string {
  const n = parseInt(hex, 16)
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
  return lum < 0.28 ? '#e6edf3' : `#${hex}`
}

/** Logotipo da tecnologia do contêiner; sem produto nem linguagem reconhecidos, cai no selo de texto. */
export function TechLogo({ container, tech, size = 34 }: { container: { name: string; image?: string }; tech: Tech; size?: number }) {
  const p = productOf(container)
  const icon = p?.icon ?? BY_TECH[tech]
  if (!icon) return <TechBadge tech={tech} size={size} />
  const label = p?.label ?? TECH[tech].label
  return (
    <span
      className="tech-logo"
      style={{ width: size, height: size, background: `#${icon.hex}1f`, borderColor: `#${icon.hex}55` }}
      title={label}
      role="img"
      aria-label={label}
    >
      {'body' in icon ? (
        // Conteúdo fixo deste repositório (logos/wildfly.ts), nunca vindo do cluster.
        <svg viewBox={icon.viewBox} width={size * 0.78} height={size * 0.78} aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon.body }} />
      ) : (
        <svg viewBox="0 0 24 24" width={size * 0.58} height={size * 0.58} fill={fillFor(icon.hex)} aria-hidden="true">
          <path d={icon.path} />
        </svg>
      )}
    </span>
  )
}
