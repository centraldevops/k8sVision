// Catálogo de tipos de recurso exibidos na barra lateral.
// As colunas são calculadas no renderer a partir do objeto bruto vindo da API.

export interface KubeObject {
  apiVersion?: string
  kind?: string
  metadata: {
    name: string
    namespace?: string
    uid?: string
    creationTimestamp?: string
    labels?: Record<string, string>
    annotations?: Record<string, string>
    ownerReferences?: { kind: string; name: string }[]
    [key: string]: unknown
  }
  spec?: any
  status?: any
  [key: string]: any
}

export interface Column {
  title: string
  value: (o: KubeObject) => string | number
  /** Classe de cor opcional para destacar estados. */
  tone?: (o: KubeObject) => 'ok' | 'warn' | 'error' | undefined
  /** Fração de 0 a 1 desenhada como barra de uso ao lado do texto. */
  bar?: (o: KubeObject) => number | undefined
}

export interface ResourceKind {
  id: string
  label: string
  group: string
  apiVersion: string
  kind: string
  namespaced: boolean
  columns: Column[]
  /** Permite escalar réplicas pelo app. */
  scalable?: boolean
  /** Permite reiniciar (rollout restart). */
  restartable?: boolean
  /** Subtítulo dentro do grupo da barra lateral (ex.: "Gateway API" em Rede). */
  subgroup?: string
  /**
   * Recurso que vem de um CRD (ex.: Gateway API). Nomes de CRD aceitos, em ordem de preferência;
   * a versão da API é lida do CRD instalado no cluster.
   */
  crds?: string[]
  /** Preenchido no app: o CRD não está instalado neste cluster. */
  missing?: boolean
}

export const GROUPS = ['Workloads', 'Configuração', 'Autoscaling', 'Rede', 'Armazenamento', 'Controle de acesso', 'Recursos personalizados'] as const

export function age(ts?: string): string {
  if (!ts) return ''
  const s = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

const nsCol: Column = { title: 'Namespace', value: (o) => o.metadata.namespace ?? '' }
const ageCol: Column = { title: 'Idade', value: (o) => age(o.metadata.creationTimestamp) }

export function podPhase(o: KubeObject): string {
  if (o.metadata.deletionTimestamp) return 'Terminating'
  const waiting = (o.status?.containerStatuses ?? []).find((c: any) => c.state?.waiting?.reason)
  if (waiting) return waiting.state.waiting.reason
  const terminated = (o.status?.containerStatuses ?? []).find((c: any) => c.state?.terminated?.reason)
  if (terminated && o.status?.phase !== 'Succeeded') return terminated.state.terminated.reason
  return o.status?.phase ?? ''
}

export function phaseTone(p: string): 'ok' | 'warn' | 'error' | undefined {
  if (['Running', 'Succeeded', 'Bound', 'Active', 'Ready', 'Completed'].includes(p)) return 'ok'
  if (['Pending', 'ContainerCreating', 'Terminating', 'PodInitializing'].includes(p)) return 'warn'
  if (p) return 'error'
  return undefined
}

const readyReplicas = (o: KubeObject) => `${o.status?.readyReplicas ?? 0}/${o.spec?.replicas ?? 0}`
const replicasTone = (o: KubeObject) => ((o.status?.readyReplicas ?? 0) >= (o.spec?.replicas ?? 0) ? 'ok' : 'warn')


// ---- Gateway API (CRDs gateway.networking.k8s.io) ----
const GW = 'gateway.networking.k8s.io'
const GWX = 'gateway.networking.x-k8s.io'
const cond = (o: KubeObject, type: string): string => {
  const all = [...(o.status?.conditions ?? []), ...((o.status?.parents ?? []).flatMap((p: any) => p.conditions ?? []))]
  const c = all.find((x: any) => x.type === type)
  return c ? (c.status === 'True' ? 'Sim' : c.reason || 'Não') : ''
}
const condTone = (o: KubeObject, type: string) => {
  const v = cond(o, type)
  return v === 'Sim' ? 'ok' : v ? 'warn' : undefined
}
const parents = (o: KubeObject) => (o.spec?.parentRefs ?? []).map((r: any) => (r.namespace ? r.namespace + '/' : '') + r.name).join(', ')
const hostnames = (o: KubeObject) => (o.spec?.hostnames ?? []).join(', ')
const routeCols = (withHosts: boolean): Column[] => [
  nsCol,
  ...(withHosts ? [{ title: 'Hostnames', value: hostnames }] : []),
  { title: 'Gateways', value: parents },
  { title: 'Aceita', value: (o) => cond(o, 'Accepted'), tone: (o) => condTone(o, 'Accepted') },
  { title: 'Refs resolvidas', value: (o) => cond(o, 'ResolvedRefs'), tone: (o) => condTone(o, 'ResolvedRefs') },
  ageCol
]
const gwKind = (id: string, label: string, kind: string, plural: string, namespaced: boolean, columns: Column[], group = GW): ResourceKind => ({
  id, label, group: 'Rede', subgroup: 'Gateway API', apiVersion: `${group}/v1`, kind, namespaced, columns,
  crds: [`${plural}.${group}`]
})

const GATEWAY_API: ResourceKind[] = [
  gwKind('gatewayclasses', 'Gateway Classes', 'GatewayClass', 'gatewayclasses', false, [
    { title: 'Controller', value: (o) => o.spec?.controllerName ?? '' },
    { title: 'Aceita', value: (o) => cond(o, 'Accepted'), tone: (o) => condTone(o, 'Accepted') },
    ageCol
  ]),
  gwKind('gateways', 'Gateways', 'Gateway', 'gateways', true, [
    nsCol,
    { title: 'Classe', value: (o) => o.spec?.gatewayClassName ?? '' },
    { title: 'Endereços', value: (o) => (o.status?.addresses ?? []).map((a: any) => a.value).join(', ') },
    { title: 'Listeners', value: (o) => (o.spec?.listeners ?? []).map((l: any) => `${l.name}:${l.port}/${l.protocol}`).join(', ') },
    { title: 'Programado', value: (o) => cond(o, 'Programmed'), tone: (o) => condTone(o, 'Programmed') },
    ageCol
  ]),
  { ...gwKind('listenersets', 'Listener Sets', 'ListenerSet', 'listenersets', true, [
      nsCol,
      { title: 'Gateway', value: (o) => o.spec?.parentRef?.name ?? '' },
      { title: 'Listeners', value: (o) => (o.spec?.listeners ?? []).length },
      ageCol
    ]),
    // Ainda experimental em várias versões: aceita também o nome antigo XListenerSet.
    crds: [`listenersets.${GW}`, `xlistenersets.${GWX}`]
  },
  gwKind('httproutes', 'HTTP Routes', 'HTTPRoute', 'httproutes', true, routeCols(true)),
  gwKind('grpcroutes', 'gRPC Routes', 'GRPCRoute', 'grpcroutes', true, routeCols(true)),
  gwKind('tlsroutes', 'TLS Routes', 'TLSRoute', 'tlsroutes', true, routeCols(true)),
  gwKind('tcproutes', 'TCP Routes', 'TCPRoute', 'tcproutes', true, routeCols(false)),
  gwKind('udproutes', 'UDP Routes', 'UDPRoute', 'udproutes', true, routeCols(false)),
  gwKind('backendtlspolicies', 'Backend TLS Policies', 'BackendTLSPolicy', 'backendtlspolicies', true, [
    nsCol,
    { title: 'Alvos', value: (o) => (o.spec?.targetRefs ?? (o.spec?.targetRef ? [o.spec.targetRef] : [])).map((r: any) => `${r.kind}/${r.name}`).join(', ') },
    { title: 'Hostname', value: (o) => o.spec?.validation?.hostname ?? '' },
    ageCol
  ]),
  gwKind('referencegrants', 'Reference Grants', 'ReferenceGrant', 'referencegrants', true, [
    nsCol,
    { title: 'De', value: (o) => (o.spec?.from ?? []).map((f: any) => `${f.kind} (${f.namespace})`).join(', ') },
    { title: 'Para', value: (o) => (o.spec?.to ?? []).map((x: any) => x.kind + (x.name ? '/' + x.name : '')).join(', ') },
    ageCol
  ])
]

export const RESOURCES: ResourceKind[] = [
  {
    id: 'pods', label: 'Pods', group: 'Workloads', apiVersion: 'v1', kind: 'Pod', namespaced: true,
    columns: [
      nsCol,
      {
        title: 'Prontos',
        value: (o) => {
          const cs = o.status?.containerStatuses ?? []
          return `${cs.filter((c: any) => c.ready).length}/${o.spec?.containers?.length ?? 0}`
        }
      },
      {
        title: 'Reinícios',
        value: (o) => (o.status?.containerStatuses ?? []).reduce((n: number, c: any) => n + (c.restartCount ?? 0), 0)
      },
      { title: 'Nó', value: (o) => o.spec?.nodeName ?? '' },
      { title: 'Status', value: podPhase, tone: (o) => phaseTone(podPhase(o)) },
      ageCol
    ]
  },
  {
    id: 'deployments', label: 'Deployments', group: 'Workloads', apiVersion: 'apps/v1', kind: 'Deployment', namespaced: true,
    scalable: true, restartable: true,
    columns: [nsCol, { title: 'Prontos', value: readyReplicas, tone: replicasTone }, { title: 'Atualizados', value: (o) => o.status?.updatedReplicas ?? 0 }, ageCol]
  },
  {
    id: 'statefulsets', label: 'StatefulSets', group: 'Workloads', apiVersion: 'apps/v1', kind: 'StatefulSet', namespaced: true,
    scalable: true, restartable: true,
    columns: [nsCol, { title: 'Prontos', value: readyReplicas, tone: replicasTone }, ageCol]
  },
  {
    id: 'daemonsets', label: 'DaemonSets', group: 'Workloads', apiVersion: 'apps/v1', kind: 'DaemonSet', namespaced: true,
    restartable: true,
    columns: [
      nsCol,
      { title: 'Desejados', value: (o) => o.status?.desiredNumberScheduled ?? 0 },
      {
        title: 'Prontos', value: (o) => o.status?.numberReady ?? 0,
        tone: (o) => ((o.status?.numberReady ?? 0) >= (o.status?.desiredNumberScheduled ?? 0) ? 'ok' : 'warn')
      },
      ageCol
    ]
  },
  {
    id: 'replicasets', label: 'ReplicaSets', group: 'Workloads', apiVersion: 'apps/v1', kind: 'ReplicaSet', namespaced: true,
    scalable: true,
    columns: [nsCol, { title: 'Prontos', value: readyReplicas, tone: replicasTone }, ageCol]
  },
  {
    id: 'jobs', label: 'Jobs', group: 'Workloads', apiVersion: 'batch/v1', kind: 'Job', namespaced: true,
    columns: [
      nsCol,
      { title: 'Concluídos', value: (o) => `${o.status?.succeeded ?? 0}/${o.spec?.completions ?? 1}` },
      { title: 'Falhas', value: (o) => o.status?.failed ?? 0, tone: (o) => (o.status?.failed ? 'error' : undefined) },
      ageCol
    ]
  },
  {
    id: 'cronjobs', label: 'CronJobs', group: 'Workloads', apiVersion: 'batch/v1', kind: 'CronJob', namespaced: true,
    columns: [
      nsCol,
      { title: 'Agenda', value: (o) => o.spec?.schedule ?? '' },
      { title: 'Suspenso', value: (o) => (o.spec?.suspend ? 'Sim' : 'Não') },
      { title: 'Última execução', value: (o) => age(o.status?.lastScheduleTime) },
      ageCol
    ]
  },
  {
    id: 'services', label: 'Services', group: 'Rede', apiVersion: 'v1', kind: 'Service', namespaced: true,
    columns: [
      nsCol,
      { title: 'Tipo', value: (o) => o.spec?.type ?? '' },
      { title: 'Cluster IP', value: (o) => o.spec?.clusterIP ?? '' },
      {
        title: 'Portas',
        value: (o) => (o.spec?.ports ?? []).map((p: any) => `${p.port}${p.nodePort ? ':' + p.nodePort : ''}/${p.protocol}`).join(', ')
      },
      ageCol
    ]
  },
  {
    id: 'ingresses', label: 'Ingresses', group: 'Rede', apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', namespaced: true,
    columns: [
      nsCol,
      { title: 'Hosts', value: (o) => (o.spec?.rules ?? []).map((r: any) => r.host).filter(Boolean).join(', ') },
      { title: 'Endereço', value: (o) => (o.status?.loadBalancer?.ingress ?? []).map((i: any) => i.ip ?? i.hostname).join(', ') },
      ageCol
    ]
  },
  {
    id: 'endpoints', label: 'Endpoints', group: 'Rede', apiVersion: 'v1', kind: 'Endpoints', namespaced: true,
    columns: [
      nsCol,
      {
        title: 'Endereços',
        value: (o) =>
          (o.subsets ?? [])
            .flatMap((s: any) => (s.addresses ?? []).flatMap((a: any) => (s.ports ?? [{}]).map((p: any) => (p.port ? `${a.ip}:${p.port}` : a.ip))))
            .slice(0, 6)
            .join(', ')
      },
      ageCol
    ]
  },
  {
    id: 'endpointslices', label: 'EndpointSlices', group: 'Rede', apiVersion: 'discovery.k8s.io/v1', kind: 'EndpointSlice', namespaced: true,
    columns: [nsCol, { title: 'Endpoints', value: (o) => (o.endpoints ?? []).length }, ageCol]
  },
  {
    id: 'ingressclasses', label: 'IngressClasses', group: 'Rede', apiVersion: 'networking.k8s.io/v1', kind: 'IngressClass', namespaced: false,
    columns: [
      { title: 'Controller', value: (o) => o.spec?.controller ?? '' },
      { title: 'Padrão', value: (o) => (o.metadata.annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true' ? 'Sim' : '') },
      ageCol
    ]
  },
  {
    id: 'networkpolicies', label: 'NetworkPolicies', group: 'Rede', apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', namespaced: true,
    columns: [nsCol, ageCol]
  },
  ...GATEWAY_API,
  {
    id: 'configmaps', label: 'ConfigMaps', group: 'Configuração', apiVersion: 'v1', kind: 'ConfigMap', namespaced: true,
    columns: [nsCol, { title: 'Chaves', value: (o) => Object.keys(o.data ?? {}).length }, ageCol]
  },
  {
    id: 'secrets', label: 'Secrets', group: 'Configuração', apiVersion: 'v1', kind: 'Secret', namespaced: true,
    columns: [nsCol, { title: 'Tipo', value: (o) => o.type ?? '' }, { title: 'Chaves', value: (o) => Object.keys(o.data ?? {}).length }, ageCol]
  },
  {
    id: 'hpas', label: 'HPAs', group: 'Autoscaling', apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler', namespaced: true,
    columns: [
      nsCol,
      { title: 'Alvo', value: (o) => `${o.spec?.scaleTargetRef?.kind}/${o.spec?.scaleTargetRef?.name}` },
      { title: 'Mín/Máx', value: (o) => `${o.spec?.minReplicas ?? 1}/${o.spec?.maxReplicas}` },
      { title: 'Réplicas', value: (o) => o.status?.currentReplicas ?? 0 },
      ageCol
    ]
  },
  {
    id: 'pdbs', label: 'PodDisruptionBudgets', group: 'Configuração', apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', namespaced: true,
    columns: [
      nsCol,
      { title: 'Mín. disponíveis', value: (o) => o.spec?.minAvailable ?? '—' },
      { title: 'Máx. indisponíveis', value: (o) => o.spec?.maxUnavailable ?? '—' },
      {
        title: 'Interrupções permitidas', value: (o) => o.status?.disruptionsAllowed ?? 0,
        tone: (o) => (o.status?.disruptionsAllowed ? 'ok' : 'warn')
      },
      ageCol
    ]
  },
  {
    id: 'resourcequotas', label: 'ResourceQuotas', group: 'Configuração', apiVersion: 'v1', kind: 'ResourceQuota', namespaced: true,
    columns: [
      nsCol,
      {
        title: 'Uso',
        value: (o) => Object.entries(o.status?.used ?? {}).map(([k, v]) => `${k}: ${v}/${o.status?.hard?.[k] ?? '?'}`).join(', ')
      },
      ageCol
    ]
  },
  {
    id: 'limitranges', label: 'LimitRanges', group: 'Configuração', apiVersion: 'v1', kind: 'LimitRange', namespaced: true,
    columns: [nsCol, ageCol]
  },
  {
    id: 'priorityclasses', label: 'PriorityClasses', group: 'Configuração', apiVersion: 'scheduling.k8s.io/v1', kind: 'PriorityClass', namespaced: false,
    columns: [
      { title: 'Valor', value: (o) => o.value ?? 0 },
      { title: 'Padrão global', value: (o) => (o.globalDefault ? 'Sim' : 'Não') },
      ageCol
    ]
  },
  {
    id: 'runtimeclasses', label: 'RuntimeClasses', group: 'Configuração', apiVersion: 'node.k8s.io/v1', kind: 'RuntimeClass', namespaced: false,
    columns: [{ title: 'Handler', value: (o) => o.handler ?? '' }, ageCol]
  },
  {
    id: 'leases', label: 'Leases', group: 'Configuração', apiVersion: 'coordination.k8s.io/v1', kind: 'Lease', namespaced: true,
    columns: [nsCol, { title: 'Dono', value: (o) => o.spec?.holderIdentity ?? '' }, ageCol]
  },
  {
    id: 'mutatingwebhooks', label: 'Webhooks de mutação', group: 'Configuração', apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'MutatingWebhookConfiguration', namespaced: false,
    columns: [{ title: 'Webhooks', value: (o) => (o.webhooks ?? []).length }, ageCol]
  },
  {
    id: 'validatingwebhooks', label: 'Webhooks de validação', group: 'Configuração', apiVersion: 'admissionregistration.k8s.io/v1',
    kind: 'ValidatingWebhookConfiguration', namespaced: false,
    columns: [{ title: 'Webhooks', value: (o) => (o.webhooks ?? []).length }, ageCol]
  },
  {
    id: 'pvcs', label: 'PersistentVolumeClaims', group: 'Armazenamento', apiVersion: 'v1', kind: 'PersistentVolumeClaim', namespaced: true,
    columns: [
      nsCol,
      { title: 'Status', value: (o) => o.status?.phase ?? '', tone: (o) => phaseTone(o.status?.phase ?? '') },
      { title: 'Capacidade', value: (o) => o.status?.capacity?.storage ?? '' },
      { title: 'StorageClass', value: (o) => o.spec?.storageClassName ?? '' },
      ageCol
    ]
  },
  {
    id: 'pvs', label: 'PersistentVolumes', group: 'Armazenamento', apiVersion: 'v1', kind: 'PersistentVolume', namespaced: false,
    columns: [
      { title: 'Capacidade', value: (o) => o.spec?.capacity?.storage ?? '' },
      { title: 'Status', value: (o) => o.status?.phase ?? '', tone: (o) => phaseTone(o.status?.phase ?? '') },
      { title: 'Claim', value: (o) => (o.spec?.claimRef ? `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}` : '') },
      ageCol
    ]
  },
  {
    id: 'storageclasses', label: 'StorageClasses', group: 'Armazenamento', apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass', namespaced: false,
    columns: [{ title: 'Provisioner', value: (o) => o.provisioner ?? '' }, ageCol]
  },
  {
    id: 'serviceaccounts', label: 'ServiceAccounts', group: 'Controle de acesso', apiVersion: 'v1', kind: 'ServiceAccount', namespaced: true,
    columns: [nsCol, ageCol]
  },
  {
    id: 'roles', label: 'Roles', group: 'Controle de acesso', apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'Role', namespaced: true,
    columns: [nsCol, ageCol]
  },
  {
    id: 'rolebindings', label: 'RoleBindings', group: 'Controle de acesso', apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', namespaced: true,
    columns: [nsCol, { title: 'Role', value: (o) => o.roleRef?.name ?? '' }, ageCol]
  },
  {
    id: 'clusterroles', label: 'ClusterRoles', group: 'Controle de acesso', apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRole', namespaced: false,
    columns: [ageCol]
  },
  {
    id: 'clusterrolebindings', label: 'ClusterRoleBindings', group: 'Controle de acesso', apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRoleBinding', namespaced: false,
    columns: [{ title: 'Role', value: (o) => o.roleRef?.name ?? '' }, ageCol]
  },
  {
    id: 'nodes', label: 'Nós', group: 'Cluster', apiVersion: 'v1', kind: 'Node', namespaced: false,
    columns: [
      {
        title: 'Status',
        value: (o) => {
          const ready = (o.status?.conditions ?? []).find((c: any) => c.type === 'Ready')
          return ready?.status === 'True' ? (o.spec?.unschedulable ? 'Ready (cordon)' : 'Ready') : 'NotReady'
        },
        tone: (o) => ((o.status?.conditions ?? []).find((c: any) => c.type === 'Ready')?.status === 'True' ? 'ok' : 'error')
      },
      {
        title: 'Papéis',
        value: (o) =>
          Object.keys(o.metadata.labels ?? {})
            .filter((k) => k.startsWith('node-role.kubernetes.io/'))
            .map((k) => k.slice('node-role.kubernetes.io/'.length) || 'node')
            .join(', ') || o.metadata.labels?.['kubernetes.io/role'] || '—'
      },
      { title: 'Taints', value: (o) => (o.spec?.taints ?? []).length, tone: (o) => ((o.spec?.taints ?? []).length ? 'warn' : undefined) },
      {
        title: 'Condições',
        // Pressões ativas (memória, disco, PIDs, rede) além do Ready.
        value: (o) =>
          (o.status?.conditions ?? [])
            .filter((c: any) => c.type !== 'Ready' && c.status === 'True')
            .map((c: any) => c.type)
            .join(', ') || 'OK',
        tone: (o) => ((o.status?.conditions ?? []).some((c: any) => c.type !== 'Ready' && c.status === 'True') ? 'error' : 'ok')
      },
      { title: 'Versão', value: (o) => o.status?.nodeInfo?.kubeletVersion ?? '' },
      { title: 'IP interno', value: (o) => (o.status?.addresses ?? []).find((a: any) => a.type === 'InternalIP')?.address ?? '' },
      ageCol
    ]
  },
  {
    id: 'namespaces', label: 'Namespaces', group: 'Cluster', apiVersion: 'v1', kind: 'Namespace', namespaced: false,
    columns: [{ title: 'Status', value: (o) => o.status?.phase ?? '', tone: (o) => phaseTone(o.status?.phase ?? '') }, ageCol]
  },
  {
    id: 'events', label: 'Eventos', group: 'Cluster', apiVersion: 'v1', kind: 'Event', namespaced: true,
    columns: [
      nsCol,
      { title: 'Tipo', value: (o) => o.type ?? '', tone: (o) => (o.type === 'Warning' ? 'warn' : undefined) },
      { title: 'Motivo', value: (o) => o.reason ?? '' },
      { title: 'Objeto', value: (o) => `${o.involvedObject?.kind}/${o.involvedObject?.name}` },
      { title: 'Mensagem', value: (o) => o.message ?? '' },
      { title: 'Visto', value: (o) => age(o.lastTimestamp ?? o.eventTime ?? o.metadata.creationTimestamp) }
    ]
  },
  {
    id: 'crds', label: 'Definições (CRDs)', group: 'Recursos personalizados', apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition', namespaced: false,
    columns: [
      { title: 'Grupo', value: (o) => o.spec?.group ?? '' },
      { title: 'Escopo', value: (o) => o.spec?.scope ?? '' },
      ageCol
    ]
  }
]

/** Versão servida e preferida (a de armazenamento) de um CRD. */
function crdVersion(crd: KubeObject): string {
  const versions = (crd.spec?.versions ?? []).filter((v: any) => v.served !== false)
  return (versions.find((v: any) => v.storage) ?? versions[0])?.name ?? 'v1'
}

/**
 * Ajusta o catálogo ao cluster: tipos que vêm de CRD (Gateway API) usam a versão instalada
 * ou ficam marcados como ausentes; os CRDs já cobertos não se repetem nos grupos "CRD · …".
 */
export function resolveCatalog(crds: KubeObject[]): { kinds: ResourceKind[]; covered: Set<string> } {
  const byName = new Map(crds.map((c) => [c.metadata.name, c]))
  const covered = new Set<string>()
  const kinds = RESOURCES.map((k) => {
    if (!k.crds) return k
    k.crds.forEach((n) => covered.add(n))
    const crd = k.crds.map((n) => byName.get(n)).find(Boolean)
    if (!crd) return { ...k, missing: true }
    return { ...k, missing: false, apiVersion: `${crd.spec?.group}/${crdVersion(crd)}`, kind: crd.spec?.names?.kind ?? k.kind }
  })
  return { kinds, covered }
}

/** Cria uma entrada de catálogo para um recurso customizado a partir do seu CRD. */
export function kindFromCrd(crd: KubeObject): ResourceKind {
  const version =
    (crd.spec?.versions ?? []).find((v: any) => v.storage)?.name ?? crd.spec?.versions?.[0]?.name ?? 'v1'
  const namespaced = crd.spec?.scope === 'Namespaced'
  return {
    id: `crd:${crd.metadata.name}`,
    label: crd.spec?.names?.kind ?? crd.metadata.name,
    group: `CRD · ${crd.spec?.group}`,
    apiVersion: `${crd.spec?.group}/${version}`,
    kind: crd.spec?.names?.kind,
    namespaced,
    columns: namespaced ? [nsCol, ageCol] : [ageCol]
  }
}
