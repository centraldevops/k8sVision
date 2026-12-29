import type { KubeObject } from './resources'

export type SourceKind = 'system' | 'linked' | 'imported'

export interface ContextInfo {
  /** Chave única: "<origem>::<contexto>". Dois kubeconfigs podem ter contextos com o mesmo nome. */
  id: string
  name: string
  cluster: string
  user: string
  namespace?: string
  server?: string
  /** Caminho do arquivo lido. */
  source: string
  sourceId: string
  sourceLabel: string
  sourceKind: SourceKind
}

export interface KubeconfigSourceInfo {
  id: string
  label: string
  kind: SourceKind
  path: string
  removable: boolean
  error?: string
}

export interface KubeconfigPreview {
  currentContext: string
  contexts: { name: string; cluster: string; user: string; namespace?: string; server?: string; auth: string }[]
  warnings: string[]
}

export interface ResourceRef {
  apiVersion: string
  kind: string
  name: string
  namespace?: string
}

export interface ClusterOverview {
  version?: string
  nodes: { total: number; ready: number }
  pods: { total: number; running: number; pending: number; failed: number }
  namespaces: number
  cpu: { capacity: number; allocatable: number; usage?: number }
  memory: { capacity: number; allocatable: number; usage?: number }
  warnings: KubeObject[]
  metricsAvailable: boolean
}

/** Capacidade de um nó: alocável, o que os pods reservam (requests/limits) e o uso real. */
export interface NodeCapacity {
  name: string
  roles: string[]
  ready: boolean
  unschedulable: boolean
  /** Condições de pressão ativas (MemoryPressure, DiskPressure, PIDPressure, NetworkUnavailable). */
  pressures: string[]
  /** Nó com taint NoSchedule/NoExecute (ex.: control-plane): não recebe pods comuns. */
  tainted: boolean
  cpu: { allocatable: number; requests: number; limits: number; usage?: number }
  memory: { allocatable: number; requests: number; limits: number; usage?: number }
  pods: { allocatable: number; count: number }
}

export interface ClusterCapacity {
  nodes: NodeCapacity[]
  pending: { name: string; namespace: string; reason: string }[]
  /** Uso de memória por pod comparado ao request e ao limit (só com metrics-server). */
  podMemory: { namespace: string; name: string; node: string; usage: number; request: number; limit: number }[]
  metricsAvailable: boolean
}

export type Tech = 'java' | 'python' | 'node' | 'go' | 'dotnet' | 'php' | 'ruby' | 'erlang' | 'web' | 'database' | 'other'

/** Aplicação (workload) com a tecnologia detectada e o consumo atual. */
export interface AppInfo {
  namespace: string
  name: string
  kind: string
  tech: Tech
  /** Por que a tecnologia foi detectada (ex.: "imagem eclipse-temurin", "variável JAVA_OPTS"). */
  evidence: string[]
  image: string
  /** Contêiner principal (onde a aplicação roda). */
  container: string
  pods: string[]
  replicas: { ready: number; total: number }
  cpu: { usage?: number; request: number; limit: number }
  memory: { usage?: number; request: number; limit: number }
  restarts: number
  oomKilled: boolean
  /** Configuração da JVM lida dos argumentos e de JAVA_OPTS (só os números, nunca o texto). */
  jvm?: { xmx?: number; xms?: number; maxRamPct?: number }
}

/** Uma leitura dos contadores da JVM no pod (os mesmos que o jstat mostra). */
export interface JvmSample {
  t: number
  pod: string
  heapUsed: number
  heapCommitted: number
  heapMax: number
  young?: number
  old?: number
  metaspace?: number
  threads?: number
  /** Coletores de lixo: quantas coletas e o tempo total em segundos desde que a JVM subiu. */
  collectors: { name: string; count: number; time: number }[]
  uptime: number
  javaVersion?: string
  vm?: string
  gcPolicy?: string
  /** Opções de heap da linha de comando da JVM (-Xmx, -Xms, MaxRAMPercentage), sem as demais. */
  heapFlags?: string
}

export type Series = [number, number][]
/** Histórico de um pod pelo Prometheus: CPU em cores, memória em bytes, rede e disco em bytes/s. */
export interface PodHistory {
  source: 'prometheus' | 'none'
  detail: string
  cpu?: Series
  memory?: Series
  netRx?: Series
  netTx?: Series
  fsRead?: Series
  fsWrite?: Series
}
export interface AppMetrics {
  source: 'prometheus' | 'pod' | 'none'
  /** De onde vieram os números, para mostrar na tela. */
  detail: string
  cpu?: Series
  memory?: Series
  heapUsed?: Series
  heapMax?: Series
  nonHeap?: Series
  gc?: Series
  threads?: Series
  /** As séries da JVM são leituras pontuais do pod (a tela acumula); gc é o contador total em segundos. */
  jvmLive?: boolean
  /** Amostras da JVM lidas no pod (hsperfdata, a fonte do jstat), da última hora. */
  jvm?: JvmSample[]
  /** Por que a leitura da JVM no pod não funcionou. */
  jvmError?: string
  note?: string
}

export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN'
export interface SevCount { critical: number; high: number; medium: number; low: number; unknown: number }

/** Uma vulnerabilidade encontrada pelo Trivy numa imagem. */
export interface Vuln {
  id: string
  pkg: string
  installed: string
  fixed?: string
  severity: Severity
  title?: string
  link?: string
  score?: number
}

/** Relatório de vulnerabilidades de um contêiner (VulnerabilityReport). */
export interface ImageScan {
  image: string
  namespace: string
  owner: string
  container: string
  os?: string
  summary: SevCount
  updated?: string
  vulns: Vuln[]
}

/** Item de verificação de configuração ou RBAC que falhou. */
export interface AuditCheck {
  id: string
  title: string
  severity: Severity
  category?: string
  description?: string
  remediation?: string
  messages?: string[]
}

/** Relatório de configuração (ConfigAuditReport) ou de RBAC (Rbac/ClusterRbacAssessmentReport). */
export interface AuditReport {
  kind: string
  name: string
  namespace?: string
  summary: SevCount
  updated?: string
  checks: AuditCheck[]
}

export interface SecurityData {
  /** O Trivy Operator está instalado (as CRDs existem). */
  installed: boolean
  images: ImageScan[]
  configs: AuditReport[]
  roles: AuditReport[]
  /** Segredos expostos em imagens: só título e local, nunca o valor encontrado. */
  secrets: { image: string; namespace: string; owner: string; title: string; severity: Severity; target: string }[]
  errors: string[]
}

/** Amostra do histórico coletado pelo app (a cada 30 s, última hora). */
export interface HistorySample {
  t: number
  cpu: number
  memory: number
  pods?: number
  nodes: Record<string, { cpu: number; memory: number }>
}

/** Resumo dos workloads do cluster: prontos × total. */
export interface WorkloadSummary {
  deployments: { ready: number; total: number }
  statefulsets: { ready: number; total: number }
  daemonsets: { ready: number; total: number }
  jobs: { succeeded: number; failed: number; active: number }
  services: number
}

export interface TrafficSample {
  /** Requisições por segundo (média dos últimos 2 minutos). */
  rps: number
  /** Fração de respostas 5xx (0 a 1). */
  errorRate?: number
  /** Latência mediana em milissegundos. */
  p50?: number
}

export interface ServiceTraffic {
  source: 'istio' | 'none'
  detail: string
  /** Chave "namespace/service". */
  services: Record<string, TrafficSample>
  /** Chave "namespace/pod". */
  pods: Record<string, TrafficSample>
}

export interface PodMetric {
  namespace: string
  name: string
  cpu: number
  memory: number
  /** Uso por container (núcleos e bytes). */
  containers?: { name: string; cpu: number; memory: number }[]
}

/** Memória de um nó lida no próprio host (pod temporário): meminfo em bytes, processos e cgroups. */
export interface NodeMemoryReport {
  at: number
  meminfo: Record<string, number>
  processes: { pid: number; name: string; rss: number }[]
  byName: { name: string; rss: number; count: number }[]
  cgroups: { path: string; bytes: number }[]
}

export interface PodTcpConn {
  localIp: string
  localPort: number
  remoteIp: string
  remotePort: number
  state: 'established' | 'syn-sent' | 'time-wait' | 'close-wait'
}

export interface PodTcpResult {
  ok: boolean
  /** Contêiner onde a leitura funcionou. */
  container?: string
  error?: string
  conns: PodTcpConn[]
  at: string
}

/** Estado do histórico de eventos para a tela de Preferências. */
export interface EventLogConfig {
  enabled: boolean
  /** Pasta em uso. */
  dir: string
  /** Pasta sugerida (dados\eventos na pasta de instalação). */
  suggested: string
  /** true quando a pessoa escolheu outra pasta. */
  custom: boolean
  days: number
  dayOptions: number[]
  writable: boolean
  /** Clusters com histórico na pasta. */
  clusters: number
  bytes: number
  eventsLoaded: number
  packaged: boolean
}

export interface PortForwardInfo {
  id: string
  namespace: string
  pod: string
  remotePort: number
  localPort: number
  /** Port-forward aberto por um Service: a conexão vai para um pod pronto dele. */
  service?: string
  /** Porta do Service (a remotePort é a porta do contêiner). */
  servicePort?: number
}

export interface HelmRelease {
  name: string
  namespace: string
  revision: number
  updated: string
  status: string
  chart: string
  appVersion: string
}

export interface HelmRevision {
  revision: number
  updated: string
  status: string
  chart: string
  appVersion: string
  description: string
}

export interface HelmRepo {
  name: string
  url: string
}

export interface HelmChart {
  name: string
  version: string
  appVersion: string
  description: string
}

export interface HelmApi {
  version(): Promise<string>
  listReleases(namespace?: string): Promise<HelmRelease[]>
  history(name: string, namespace: string): Promise<HelmRevision[]>
  values(name: string, namespace: string, all: boolean): Promise<string>
  manifest(name: string, namespace: string): Promise<string>
  rollback(name: string, namespace: string, revision: number): Promise<void>
  uninstall(name: string, namespace: string): Promise<void>
  upgrade(opts: { name: string; namespace: string; chart: string; version?: string; values: string }): Promise<void>
  install(opts: { name: string; namespace: string; chart: string; version?: string; values: string; createNamespace: boolean }): Promise<void>
  repos(): Promise<HelmRepo[]>
  addRepo(name: string, url: string): Promise<void>
  removeRepo(name: string): Promise<void>
  updateRepos(): Promise<void>
  searchCharts(query: string, allVersions?: boolean): Promise<HelmChart[]>
  chartValues(chart: string, version?: string): Promise<string>
}

/** O que a tela mostra agora; o renderer informa ao processo principal para a IA saber. */
export interface AiAppState {
  namespace?: string
  view?: string
  selected?: { kind?: string; name: string; namespace?: string }
}

/** Pedido da IA (via MCP) para abrir uma tela no app. */
export interface AiNavigate {
  kindId: string
  name?: string
  namespace?: string
}

export interface AiToolsState {
  tools: { id: string; name: string; command: string; installUrl: string; install: string; found: boolean; path?: string }[]
  selected: string
  customCommand: string
  mcp: { enabled: boolean; running: boolean; url?: string }
}

/** Interface exposta ao renderer pelo preload (window.kube). */
export interface KubeApi {
  // Clusters e contextos
  listContexts(): Promise<{ contexts: ContextInfo[]; sources: KubeconfigSourceInfo[]; current?: string }>
  /** Recebe o id do contexto (ContextInfo.id). */
  useContext(id: string): Promise<void>
  /** Abre o seletor de arquivos e devolve o texto do arquivo escolhido (não importa ainda). */
  pickKubeconfigFile(): Promise<{ text: string; path: string; name: string } | null>
  /** Valida o texto e mostra o que será importado, sem salvar nada. */
  inspectKubeconfig(text: string): Promise<KubeconfigPreview>
  /** Valida e guarda o kubeconfig no armazenamento do app (não mexe em ~/.kube/config). */
  importKubeconfig(text: string, opts: { label: string; origin?: string }): Promise<{ added: number; sourceId: string; activated?: string; warnings: string[] }>
  removeKubeconfigSource(sourceId: string): Promise<void>
  renameKubeconfigSource(sourceId: string, label: string): Promise<void>
  /** Leitura automática do kubeconfig do sistema (desligada por padrão). */
  getSystemKubeconfig(): Promise<{ enabled: boolean; paths: { path: string; exists: boolean }[] }>
  setSystemKubeconfig(enabled: boolean): Promise<void>
  // Recursos
  listNamespaces(): Promise<string[]>
  list(apiVersion: string, kind: string, namespace?: string): Promise<KubeObject[]>
  get(ref: ResourceRef): Promise<KubeObject>
  getYaml(ref: ResourceRef): Promise<string>
  applyYaml(yaml: string): Promise<KubeObject>
  /** Cria recursos (aceita vários documentos). Namespace padrão para os que não indicam um. */
  createYaml(yaml: string, defaultNamespace?: string): Promise<{ created: string[] }>
  remove(ref: ResourceRef): Promise<void>
  scale(ref: ResourceRef, replicas: number): Promise<void>
  restart(ref: ResourceRef): Promise<void>
  setSuspend(ref: ResourceRef, suspend: boolean): Promise<void>
  triggerCronJob(ref: ResourceRef): Promise<string>
  cordon(node: string, unschedulable: boolean): Promise<void>
  /** Isola o nó e remove os pods dele (exceto DaemonSets e pods estáticos). */
  drain(node: string): Promise<{ evicted: number; skipped: number; failed: string[] }>
  nodeMetrics(): Promise<{ name: string; cpu: number; memory: number }[]>
  /** Cria um pod temporário e privilegiado no nó para ler a memória do host, e o apaga em seguida. */
  inspectNodeMemory(node: string, image: string): Promise<NodeMemoryReport>
  eventsFor(ref: ResourceRef): Promise<KubeObject[]>
  /** Conexões TCP abertas no pod (lidas de /proc/net/tcp dentro dele, só leitura). */
  podTcp(ns: string, pod: string, containers: string[]): Promise<PodTcpResult>
  /** Histórico de eventos (Preferências). */
  eventLogConfig(): Promise<EventLogConfig>
  setEventLogConfig(next: { enabled?: boolean; dir?: string | null; days?: number }): Promise<EventLogConfig>
  clearEventLog(): Promise<EventLogConfig>
  openEventLogDir(): Promise<string>
  pickEventLogDir(): Promise<string | undefined>
  // Painel
  overview(): Promise<ClusterOverview>
  /** Dados para o painel de saúde e capacidade da tela de Nós. */
  capacity(): Promise<ClusterCapacity>
  /** Histórico da última hora (amostrado pelo app). */
  history(): Promise<HistorySample[]>
  workloads(): Promise<WorkloadSummary>
  /** Relatórios do Trivy Operator (Central de segurança). */
  security(): Promise<SecurityData>
  /** Aplicações por namespace, com a tecnologia detectada. */
  applications(): Promise<AppInfo[]>
  /** Métricas da última hora de uma aplicação (Prometheus do cluster ou o próprio pod). */
  appMetrics(app: { namespace: string; name: string; kind: string; tech: Tech; pods: string[]; container: string }): Promise<AppMetrics>
  podMetrics(namespace?: string): Promise<PodMetric[]>
  /** CPU, memória, rede e disco de um pod nas últimas horas (Prometheus do cluster). */
  podHistory(namespace: string, pod: string, hours: number, container?: string): Promise<PodHistory>
  /** Tráfego (req/s, erros, latência) dos services pelas métricas do Istio no Prometheus. */
  serviceTraffic(services: { namespace: string; name: string }[]): Promise<ServiceTraffic>
  /** Salva como PNG a área da janela indicada (em pixels CSS). Devolve o caminho, ou nada se cancelado. */
  exportPng(rect: { x: number; y: number; width: number; height: number }, suggestedName: string): Promise<string | undefined>
  // Logs (stream)
  startLogs(opts: { id?: string; namespace: string; pod: string; container: string; tailLines?: number; previous?: boolean; timestamps?: boolean }): Promise<string>
  stopLogs(id: string): Promise<void>
  onLogs(cb: (id: string, chunk: string) => void): () => void
  onLogsEnd(cb: (id: string, error?: string) => void): () => void
  // Shell no pod
  startExec(opts: { id?: string; namespace: string; pod: string; container: string; cols: number; rows: number }): Promise<string>
  writeExec(id: string, data: string): void
  resizeExec(id: string, cols: number, rows: number): void
  stopExec(id: string): Promise<void>
  /** Cria um pod privilegiado no nó e abre um shell no host; o pod é apagado ao fim da sessão. */
  startNodeShell(opts: { id?: string; node: string; image: string; cols: number; rows: number }): Promise<string>
  podsOnNode(node: string): Promise<KubeObject[]>
  onExecData(cb: (id: string, chunk: string) => void): () => void
  onExecExit(cb: (id: string, reason?: string) => void): () => void
  // Port-forward
  startPortForward(opts: { namespace: string; pod: string; remotePort: number; localPort?: number }): Promise<PortForwardInfo>
  /** Port-forward de um Service: escolhe um pod pronto do selector a cada conexão. */
  startServicePortForward(opts: { namespace: string; service: string; port: number; localPort?: number }): Promise<PortForwardInfo>
  stopPortForward(id: string): Promise<void>
  listPortForwards(): Promise<PortForwardInfo[]>
  openExternal(url: string): Promise<void>
  /** Ferramentas de IA externas (CLIs) e servidor MCP local. */
  ai: {
    status(): Promise<AiToolsState>
    setTool(selected: string, customCommand?: string): Promise<void>
    setMcp(enabled: boolean): Promise<void>
    mcpConfig(): Promise<string>
    /** Roda o instalador oficial (o renderer confirma antes). A saída chega por onInstallLog. */
    install(id: string): Promise<{ ok: boolean; path?: string }>
    onInstallLog(cb: (id: string, chunk: string) => void): () => void
    /** Abre a ferramenta escolhida num terminal (PTY) dentro do app. */
    launch(opts: { question?: string; cols?: number; rows?: number }): Promise<{ id: string; tool: string; context: string }>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): void
    stop(id: string): Promise<void>
    onData(cb: (id: string, data: string) => void): () => void
    onExit(cb: (id: string, code: number) => void): () => void
    reportState(state: AiAppState): void
    onNavigate(cb: (nav: AiNavigate) => void): () => void
  }
  helm: HelmApi
  /** Terminal local com KUBECONFIG apontando para o cluster ativo. */
  terminal: {
    open(): Promise<{ id: string; context: string; cwd: string }>
    run(id: string, command: string): Promise<void>
    interrupt(id: string): Promise<void>
    close(id: string): Promise<void>
    onData(cb: (id: string, chunk: string) => void): () => void
    onExit(cb: (id: string, code: number | null, cwd: string) => void): () => void
  }
}
