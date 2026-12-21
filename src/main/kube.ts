import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import * as k8s from '@kubernetes/client-node'
import { dump, load, loadAll } from 'js-yaml'
import type { SecurityData, AuditReport, SevCount, Severity, WorkloadSummary, ClusterCapacity, ClusterOverview, ContextInfo, NodeCapacity, KubeconfigPreview, KubeconfigSourceInfo, PodMetric, ResourceRef, SourceKind } from '@shared/api'
import type { KubeObject } from '@shared/resources'
import { parseKubeconfig } from './kubeconfig'
import { importsDir, loadSettings, saveSettings } from './settings'

const MAX_KUBECONFIG_BYTES = 2 * 1024 * 1024

interface Source {
  id: string
  label: string
  kind: SourceKind
  path: string
  kc?: k8s.KubeConfig
  error?: string
}

const keyOf = (sourceId: string, context: string) => `${sourceId}::${context}`

/** Converte quantidades de CPU do Kubernetes ("250m", "2", "1500000n") em núcleos. */
export function parseCpu(q?: string): number {
  if (!q) return 0
  const m = /^([0-9.]+)([numk]?)$/.exec(q)
  if (!m) return 0
  const n = parseFloat(m[1])
  return { '': n, n: n / 1e9, u: n / 1e6, m: n / 1e3, k: n * 1e3 }[m[2]] ?? n
}

/** Converte quantidades de memória ("512Mi", "1G", "1024Ki") em bytes. */
export function parseMemory(q?: string): number {
  if (!q) return 0
  const m = /^([0-9.e+]+)([A-Za-z]*)$/.exec(q)
  if (!m) return 0
  const n = parseFloat(m[1])
  const units: Record<string, number> = {
    '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15,
    Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5, m: 1e-3
  }
  return n * (units[m[2]] ?? 1)
}

/** Extrai uma mensagem legível de erros da API do Kubernetes. */
export function errorMessage(err: unknown): string {
  const e = err as any
  if (e?.body) {
    try {
      const body = typeof e.body === 'string' ? JSON.parse(e.body) : e.body
      if (body?.message) return body.message
    } catch {
      /* corpo não é JSON */
    }
  }
  // "fetch failed" esconde a causa real (rede, TLS, certificado) em err.cause.
  const cause = e?.cause ?? e?.error?.cause
  if (cause && /fetch failed/i.test(e?.message ?? '')) {
    const code = cause.code ?? cause.cause?.code
    const hints: Record<string, string> = {
      ECONNREFUSED: 'o servidor recusou a conexão',
      ETIMEDOUT: 'tempo esgotado: o servidor não respondeu (VPN desligada ou rede bloqueada?)',
      UND_ERR_CONNECT_TIMEOUT: 'tempo esgotado: o servidor não respondeu (VPN desligada ou rede bloqueada?)',
      ENOTFOUND: 'o endereço do servidor não foi encontrado (DNS)',
      EHOSTUNREACH: 'o servidor está inacessível nesta rede (VPN desligada?)',
      ENETUNREACH: 'a rede do servidor está inacessível (VPN desligada?)',
      DEPTH_ZERO_SELF_SIGNED_CERT: 'certificado do servidor não confiável',
      UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'não foi possível validar o certificado do servidor',
      ERR_TLS_CERT_ALTNAME_INVALID: 'o certificado do servidor não vale para esse endereço'
    }
    const detail = (code && hints[code]) || cause.message || code
    return `Não foi possível conectar ao cluster: ${detail}${code && hints[code] ? ` (${code})` : ''}`
  }
  if (/fetch failed/i.test(e?.message ?? '')) {
    return 'Não foi possível conectar ao cluster: o servidor não respondeu. Verifique se a VPN está ligada e se o endereço do server está acessível desta máquina.'
  }
  return e?.message ?? String(err)
}

/**
 * Converte o objeto tipado do cliente em JSON puro (datas viram strings ISO, campos
 * indefinidos somem) e remove managedFields, que só polui a visualização.
 */
function clean<T extends KubeObject>(o: T): T {
  const plain = JSON.parse(JSON.stringify(o)) as T
  if (plain?.metadata) delete (plain.metadata as any).managedFields
  return plain
}

export class KubeManager {
  private sources: Source[] = []
  private active?: { source: Source; context: string }

  constructor() {
    this.reload()
  }

  /**
   * Carrega, em grupos separados: o kubeconfig do sistema (KUBECONFIG ou ~/.kube/config),
   * arquivos vinculados em versões antigas e os kubeconfigs importados para o armazenamento do app.
   * Nada é mesclado: cada origem tem seu próprio KubeConfig, e contextos com o mesmo nome convivem.
   */
  /** Caminhos do kubeconfig do sistema e se a leitura automática está ligada. */
  systemKubeconfig(): { enabled: boolean; paths: { path: string; exists: boolean }[] } {
    const defaults = process.env.KUBECONFIG
      ? process.env.KUBECONFIG.split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
      : [join(homedir(), '.kube', 'config')]
    return { enabled: !!loadSettings().readSystemKubeconfig, paths: defaults.map((path) => ({ path, exists: existsSync(path) })) }
  }

  setSystemKubeconfig(enabled: boolean): void {
    const settings = loadSettings()
    settings.readSystemKubeconfig = enabled
    saveSettings(settings)
    this.reload()
  }

  reload(): void {
    const previous = this.active ? keyOf(this.active.source.id, this.active.context) : undefined
    this.sources = []
    const settings = loadSettings()
    const defaults = process.env.KUBECONFIG
      ? process.env.KUBECONFIG.split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
      : [join(homedir(), '.kube', 'config')]
    const defaultSet = new Set(defaults.map((p) => resolve(p).toLowerCase()))

    for (const path of settings.readSystemKubeconfig ? defaults : []) {
      if (existsSync(path)) this.sources.push(this.load({ id: `system:${path}`, label: defaults.length > 1 ? `Sistema (${basename(path)})` : 'Sistema (~/.kube/config)', kind: 'system', path }))
    }
    for (const path of new Set(settings.kubeconfigs ?? [])) {
      if (defaultSet.has(resolve(path).toLowerCase())) continue
      if (!existsSync(path)) continue
      this.sources.push(this.load({ id: `linked:${path}`, label: basename(path), kind: 'linked', path }))
    }
    for (const imp of settings.imported ?? []) {
      const path = join(importsDir(), `${imp.id}.yaml`)
      this.sources.push(this.load({ id: `imported:${imp.id}`, label: imp.label, kind: 'imported', path }))
    }

    this.active = undefined
    const pick =
      this.findContext(previous) ??
      this.findContext(settings.lastContext) ??
      this.sources.filter((s) => s.kc).map((s) => this.findContext(keyOf(s.id, s.kc!.getCurrentContext())))[0]
    if (pick) this.activate(pick.source, pick.context)
  }

  private load(source: Source): Source {
    try {
      if (!existsSync(source.path)) throw new Error('arquivo não encontrado')
      if (statSync(source.path).size > MAX_KUBECONFIG_BYTES) throw new Error('arquivo grande demais para um kubeconfig')
      const parsed = parseKubeconfig(readFileSync(source.path, 'utf8'), dirname(source.path))
      const kc = new k8s.KubeConfig()
      kc.loadFromString(parsed.yaml)
      source.kc = kc
    } catch (err) {
      // Só a mensagem: o erro pode carregar trechos do arquivo.
      source.error = (err as Error).message
      console.error(`Falha ao ler o kubeconfig "${source.label}": ${source.error}`)
    }
    return source
  }

  /** Valida o texto sem salvar nada. */
  inspectKubeconfig(text: string): KubeconfigPreview {
    const parsed = parseKubeconfig(text)
    // Confere também com o cliente oficial, que é quem vai usar a configuração.
    new k8s.KubeConfig().loadFromString(parsed.yaml)
    return parsed.preview
  }

  /** Guarda um kubeconfig no armazenamento do app e ativa o contexto atual dele. */
  importKubeconfig(text: string, opts: { label: string; origin?: string }) {
    const parsed = parseKubeconfig(text, opts.origin ? dirname(opts.origin) : undefined)
    new k8s.KubeConfig().loadFromString(parsed.yaml)
    const settings = loadSettings()
    settings.imported = settings.imported ?? []
    for (const imp of settings.imported) {
      const path = join(importsDir(), `${imp.id}.yaml`)
      try {
        if (existsSync(path) && parseKubeconfig(readFileSync(path, 'utf8')).hash === parsed.hash) {
          throw new Error(`Este kubeconfig já foi importado como "${imp.label}".`)
        }
      } catch (err) {
        if ((err as Error).message.startsWith('Este kubeconfig')) throw err
      }
    }
    const id = randomUUID()
    mkdirSync(importsDir(), { recursive: true })
    writeFileSync(join(importsDir(), `${id}.yaml`), parsed.yaml, { mode: 0o600 })
    const label = opts.label.trim() || parsed.preview.contexts[0]?.cluster || 'Kubeconfig importado'
    settings.imported.push({ id, label, addedAt: new Date().toISOString(), origin: opts.origin })
    saveSettings(settings)
    this.reload()
    const sourceId = `imported:${id}`
    const activated = keyOf(sourceId, parsed.preview.currentContext)
    this.useContext(activated)
    return { added: parsed.preview.contexts.length, sourceId, activated, warnings: parsed.preview.warnings }
  }

  /**
   * Procura kubeconfigs que o Lens/OpenLens guardou na pasta dele, para importar no K8sVision.
   * Devolve só nomes, endereços e o tipo de autenticação, nunca credenciais.
   */
  findLensKubeconfigs(): { path: string; file: string; preview?: KubeconfigPreview; error?: string; imported?: string }[] {
    const base = process.env.APPDATA ?? join(homedir(), process.platform === 'darwin' ? 'Library/Application Support' : '.config')
    const dirs = ['Lens', 'OpenLens', 'Freelens'].map((d) => join(base, d, 'kubeconfigs'))
    const settings = loadSettings()
    const importedHashes = new Map<string, string>()
    for (const imp of settings.imported ?? []) {
      try {
        importedHashes.set(parseKubeconfig(readFileSync(join(importsDir(), `${imp.id}.yaml`), 'utf8')).hash, imp.label)
      } catch {
        /* ignorado */
      }
    }
    const out: { path: string; file: string; preview?: KubeconfigPreview; error?: string; imported?: string }[] = []
    const seen = new Set<string>()
    for (const dir of dirs) {
      if (!existsSync(dir)) continue
      for (const file of readdirSync(dir)) {
        const path = join(dir, file)
        try {
          if (!statSync(path).isFile() || statSync(path).size > MAX_KUBECONFIG_BYTES) continue
          const text = readFileSync(path, 'utf8')
          if (!/clusters\s*:/.test(text)) continue
          const parsed = parseKubeconfig(text, dir)
          if (seen.has(parsed.hash)) continue
          seen.add(parsed.hash)
          out.push({ path, file, preview: parsed.preview, imported: importedHashes.get(parsed.hash) })
        } catch (err) {
          out.push({ path, file, error: (err as Error).message })
        }
      }
    }
    return out
  }

  /** Importa um kubeconfig encontrado por findLensKubeconfigs (só aceita arquivos dessas pastas). */
  importLensKubeconfig(path: string, label: string) {
    const allowed = this.findLensKubeconfigs().some((k) => k.path === path && k.preview)
    if (!allowed) throw new Error('Arquivo não encontrado entre os kubeconfigs do Lens.')
    return this.importKubeconfig(readFileSync(path, 'utf8'), { label, origin: path })
  }

  removeSource(sourceId: string): void {
    const settings = loadSettings()
    if (sourceId.startsWith('imported:')) {
      const id = sourceId.slice('imported:'.length)
      settings.imported = (settings.imported ?? []).filter((i) => i.id !== id)
      rmSync(join(importsDir(), `${id}.yaml`), { force: true })
    } else if (sourceId.startsWith('linked:')) {
      const path = sourceId.slice('linked:'.length)
      settings.kubeconfigs = (settings.kubeconfigs ?? []).filter((p) => p !== path)
    } else {
      throw new Error('O kubeconfig do sistema não pode ser removido pelo app.')
    }
    if (settings.lastContext?.startsWith(`${sourceId}::`)) delete settings.lastContext
    saveSettings(settings)
    if (this.active?.source.id === sourceId) this.active = undefined
    this.reload()
  }

  renameSource(sourceId: string, label: string): void {
    const settings = loadSettings()
    const imp = (settings.imported ?? []).find((i) => `imported:${i.id}` === sourceId)
    if (!imp) throw new Error('Só kubeconfigs importados podem ser renomeados.')
    if (!label.trim()) throw new Error('O nome não pode ficar vazio.')
    imp.label = label.trim()
    saveSettings(settings)
    this.reload()
  }

  /** Aceita a chave "<origem>::<contexto>" ou, por compatibilidade, só o nome do contexto. */
  private findContext(key?: string): { source: Source; context: string } | undefined {
    if (!key) return undefined
    const sep = key.lastIndexOf('::')
    for (const source of this.sources) {
      if (!source.kc) continue
      const names = source.kc.getContexts().map((c) => c.name)
      if (sep > 0 && key.slice(0, sep) === source.id && names.includes(key.slice(sep + 2))) {
        return { source, context: key.slice(sep + 2) }
      }
    }
    for (const source of this.sources) {
      if (source.kc?.getContexts().some((c) => c.name === key)) return { source, context: key }
    }
    return undefined
  }

  private activate(source: Source, context: string): void {
    source.kc!.setCurrentContext(context)
    this.active = { source, context }
  }

  listContexts(): { contexts: ContextInfo[]; sources: KubeconfigSourceInfo[]; current?: string } {
    const contexts: ContextInfo[] = []
    for (const s of this.sources) {
      if (!s.kc) continue
      for (const c of s.kc.getContexts()) {
        contexts.push({
          id: keyOf(s.id, c.name),
          name: c.name,
          cluster: c.cluster,
          user: c.user,
          namespace: c.namespace,
          server: s.kc.getCluster(c.cluster)?.server,
          source: s.path,
          sourceId: s.id,
          sourceLabel: s.label,
          sourceKind: s.kind
        })
      }
    }
    const sources = this.sources.map((s) => ({
      id: s.id,
      label: s.label,
      kind: s.kind,
      path: s.path,
      removable: s.kind !== 'system',
      error: s.error
    }))
    return { contexts, sources, current: this.active ? keyOf(this.active.source.id, this.active.context) : undefined }
  }

  useContext(key: string): void {
    const found = this.findContext(key)
    if (!found) throw new Error(`Contexto "${key.split('::').pop()}" não encontrado`)
    this.activate(found.source, found.context)
    const settings = loadSettings()
    settings.lastContext = keyOf(found.source.id, found.context)
    saveSettings(settings)
  }

  get kc(): k8s.KubeConfig {
    if (!this.active) throw new Error('Nenhum cluster selecionado. Adicione um kubeconfig pelo botão + na barra lateral.')
    return this.active.source.kc!
  }

  private get objects() {
    return k8s.KubernetesObjectApi.makeApiClient(this.kc)
  }

  /** Chave do cluster ativo, usada para separar o histórico por cluster. */
  currentKey(): string | undefined {
    return this.active ? keyOf(this.active.source.id, this.active.context) : undefined
  }

  /** Quantos pods estão em execução agora. */
  async runningPods(): Promise<number> {
    const res = await this.core.listPodForAllNamespaces({ fieldSelector: 'status.phase=Running' })
    return res.items.length
  }

  async workloads(): Promise<WorkloadSummary> {
    const apps = this.kc.makeApiClient(k8s.AppsV1Api)
    const batch = this.kc.makeApiClient(k8s.BatchV1Api)
    const empty = { items: [] as never[] }
    const [deps, sts, dss, jobs, svcs] = await Promise.all([
      apps.listDeploymentForAllNamespaces().catch(() => empty),
      apps.listStatefulSetForAllNamespaces().catch(() => empty),
      apps.listDaemonSetForAllNamespaces().catch(() => empty),
      batch.listJobForAllNamespaces().catch(() => empty),
      this.core.listServiceForAllNamespaces().catch(() => empty)
    ])
    return {
      deployments: { total: deps.items.length, ready: (deps.items as k8s.V1Deployment[]).filter((d) => (d.status?.readyReplicas ?? 0) >= (d.spec?.replicas ?? 1)).length },
      statefulsets: { total: sts.items.length, ready: (sts.items as k8s.V1StatefulSet[]).filter((s) => (s.status?.readyReplicas ?? 0) >= (s.spec?.replicas ?? 1)).length },
      daemonsets: {
        total: dss.items.length,
        ready: (dss.items as k8s.V1DaemonSet[]).filter((d) => (d.status?.numberReady ?? 0) >= (d.status?.desiredNumberScheduled ?? 0)).length
      },
      jobs: {
        succeeded: (jobs.items as k8s.V1Job[]).filter((j) => (j.status?.succeeded ?? 0) > 0).length,
        failed: (jobs.items as k8s.V1Job[]).filter((j) => (j.status?.failed ?? 0) > 0 && !(j.status?.succeeded ?? 0)).length,
        active: (jobs.items as k8s.V1Job[]).filter((j) => (j.status?.active ?? 0) > 0).length
      },
      services: svcs.items.length
    }
  }

  /** Lê os relatórios do Trivy Operator (aquasecurity.github.io/v1alpha1), se estiver instalado. */
  async security(): Promise<SecurityData> {
    const api = this.kc.makeApiClient(k8s.CustomObjectsApi)
    const group = 'aquasecurity.github.io'
    const version = 'v1alpha1'
    const errors: string[] = []
    const list = async (plural: string): Promise<any[] | undefined> => {
      try {
        const res = (await api.listClusterCustomObject({ group, version, plural })) as { items?: any[] }
        return res.items ?? []
      } catch (e: any) {
        const code = e?.code ?? e?.statusCode ?? e?.response?.statusCode
        if (code === 404) return undefined
        errors.push(`${plural}: ${code === 403 ? 'sem permissão para ler' : String(e?.message ?? e).slice(0, 160)}`)
        return []
      }
    }
    const sev = (s: any): Severity => (['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(s) ? s : 'UNKNOWN')
    const sum = (s: any): SevCount => ({
      critical: s?.criticalCount ?? 0,
      high: s?.highCount ?? 0,
      medium: s?.mediumCount ?? 0,
      low: s?.lowCount ?? 0,
      unknown: s?.unknownCount ?? 0
    })
    const owner = (o: any) => {
      const l = o.metadata?.labels ?? {}
      return `${l['trivy-operator.resource.kind'] ?? ''}/${l['trivy-operator.resource.name'] ?? o.metadata?.name}`
    }
    const audit = (o: any): AuditReport => {
      const l = o.metadata?.labels ?? {}
      return {
        kind: l['trivy-operator.resource.kind'] ?? '',
        name: l['trivy-operator.resource.name'] ?? o.metadata?.name,
        namespace: l['trivy-operator.resource.namespace'] ?? o.metadata?.namespace,
        summary: sum(o.report?.summary),
        updated: o.report?.updateTimestamp ?? o.metadata?.creationTimestamp,
        checks: (o.report?.checks ?? [])
          .filter((c: any) => c.success === false)
          .map((c: any) => ({
            id: c.checkID,
            title: c.title ?? c.checkID,
            severity: sev(c.severity),
            category: c.category,
            description: c.description,
            remediation: c.remediation,
            messages: c.messages
          }))
      }
    }
    const [vr, car, rar, crar, esr] = await Promise.all([
      list('vulnerabilityreports'),
      list('configauditreports'),
      list('rbacassessmentreports'),
      list('clusterrbacassessmentreports'),
      list('exposedsecretreports')
    ])
    if (vr === undefined && car === undefined && rar === undefined) {
      return { installed: false, images: [], configs: [], roles: [], secrets: [], errors: [] }
    }
    const image = (r: any) => {
      const a = r?.artifact ?? {}
      const reg = r?.registry?.server
      return `${reg && reg !== 'index.docker.io' ? reg + '/' : ''}${a.repository ?? '?'}${a.tag ? ':' + a.tag : a.digest ? '@' + String(a.digest).slice(0, 19) : ''}`
    }
    return {
      installed: true,
      images: (vr ?? []).map((o) => ({
        image: image(o.report),
        namespace: o.metadata?.namespace ?? '',
        owner: owner(o),
        container: o.metadata?.labels?.['trivy-operator.container.name'] ?? '',
        os: o.report?.os ? `${o.report.os.family ?? ''} ${o.report.os.name ?? ''}`.trim() : undefined,
        summary: sum(o.report?.summary),
        updated: o.report?.updateTimestamp ?? o.metadata?.creationTimestamp,
        vulns: (o.report?.vulnerabilities ?? []).map((v: any) => ({
          id: v.vulnerabilityID,
          pkg: v.resource,
          installed: v.installedVersion,
          fixed: v.fixedVersion || undefined,
          severity: sev(v.severity),
          title: v.title,
          link: v.primaryLink,
          score: v.score
        }))
      })),
      configs: (car ?? []).map(audit),
      roles: [...(rar ?? []), ...(crar ?? [])].map(audit),
      // O campo "match" (o valor encontrado) nunca sai do processo principal.
      secrets: (esr ?? []).flatMap((o) =>
        (o.report?.secrets ?? []).map((s: any) => ({
          image: image(o.report),
          namespace: o.metadata?.namespace ?? '',
          owner: owner(o),
          title: s.title ?? s.ruleID,
          severity: sev(s.severity),
          target: s.target ?? ''
        }))
      ),
      errors
    }
  }

  private get core() {
    return this.kc.makeApiClient(k8s.CoreV1Api)
  }

  async listNamespaces(): Promise<string[]> {
    try {
      const res = await this.core.listNamespace()
      return res.items.map((n) => n.metadata!.name!).sort()
    } catch {
      // Sem permissão para listar namespaces: usa o namespace do contexto.
      const ctx = this.kc.getContextObject(this.kc.getCurrentContext())
      return [ctx?.namespace ?? 'default']
    }
  }

  async list(apiVersion: string, kind: string, namespace?: string): Promise<KubeObject[]> {
    const res = await this.objects.list<any>(apiVersion, kind, namespace || undefined)
    return (res.items as KubeObject[]).map((item) => clean({ ...item, apiVersion, kind }))
  }

  async get(ref: ResourceRef): Promise<KubeObject> {
    const obj = await this.objects.read<any>({
      apiVersion: ref.apiVersion,
      kind: ref.kind,
      metadata: { name: ref.name, namespace: ref.namespace }
    })
    return clean(obj as KubeObject)
  }

  async getYaml(ref: ResourceRef): Promise<string> {
    const obj = await this.get(ref)
    return dump(obj, { noRefs: true, lineWidth: -1 })
  }

  async applyYaml(text: string): Promise<KubeObject> {
    const spec = load(text) as KubeObject
    if (!spec?.kind || !spec?.apiVersion || !spec?.metadata?.name) {
      throw new Error('O YAML precisa ter apiVersion, kind e metadata.name')
    }
    try {
      return clean((await this.objects.replace<any>(spec)) as KubeObject)
    } catch (err: any) {
      if (err?.code === 404) return clean((await this.objects.create<any>(spec)) as KubeObject)
      throw err
    }
  }

  /**
   * Cria um ou mais recursos a partir de YAML (vários documentos separados por ---).
   * Recursos com namespace que não indicam um usam `defaultNamespace`.
   * Para no primeiro erro e informa o que já foi criado.
   */
  async createYaml(text: string, defaultNamespace?: string): Promise<{ created: string[] }> {
    let docs: KubeObject[]
    try {
      docs = (loadAll(text) as KubeObject[]).filter((d) => d && typeof d === 'object')
    } catch (err: any) {
      const line = err?.mark?.line != null ? ` (linha ${err.mark.line + 1})` : ''
      throw new Error(`YAML inválido${line}: ${err?.reason ?? err?.message}`)
    }
    if (docs.length === 0) throw new Error('Nenhum recurso no YAML.')
    docs.forEach((d, i) => {
      if (!d.apiVersion || !d.kind || !d.metadata?.name) {
        throw new Error(`O documento nº ${i + 1} precisa ter apiVersion, kind e metadata.name.`)
      }
    })
    const created: string[] = []
    for (const doc of docs) {
      const label = `${doc.kind}/${doc.metadata.name}`
      try {
        // resource() é protegido no cliente, mas é o jeito confiável de saber se o tipo tem namespace.
        const res: k8s.V1APIResource | undefined = await (this.objects as any).resource(doc.apiVersion, doc.kind)
        if (!res) throw new Error(`O cluster não conhece o tipo ${doc.apiVersion} ${doc.kind}.`)
        if (res.namespaced && !doc.metadata.namespace) doc.metadata.namespace = defaultNamespace || 'default'
        if (!res.namespaced) delete (doc.metadata as any).namespace
        await this.objects.create<any>(doc)
        created.push(doc.metadata.namespace ? `${label} em ${doc.metadata.namespace}` : label)
      } catch (err) {
        const done = created.length ? ` Já criados: ${created.join(', ')}.` : ''
        throw new Error(`Falha ao criar ${label}: ${errorMessage(err)}.${done}`)
      }
    }
    return { created }
  }

  async remove(ref: ResourceRef): Promise<void> {
    await this.objects.delete(
      { apiVersion: ref.apiVersion, kind: ref.kind, metadata: { name: ref.name, namespace: ref.namespace } },
      undefined, undefined, undefined, undefined, 'Background'
    )
  }

  private async mergePatch(ref: ResourceRef, patch: Record<string, unknown>): Promise<void> {
    await this.objects.patch(
      { apiVersion: ref.apiVersion, kind: ref.kind, metadata: { name: ref.name, namespace: ref.namespace }, ...patch },
      undefined, undefined, 'kubora', undefined, k8s.PatchStrategy.MergePatch
    )
  }

  async scale(ref: ResourceRef, replicas: number): Promise<void> {
    if (!Number.isInteger(replicas) || replicas < 0) throw new Error('Número de réplicas inválido')
    await this.mergePatch(ref, { spec: { replicas } })
  }

  /** Equivalente a "kubectl rollout restart". */
  async restart(ref: ResourceRef): Promise<void> {
    await this.mergePatch(ref, {
      spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } }
    })
  }

  async setSuspend(ref: ResourceRef, suspend: boolean): Promise<void> {
    await this.mergePatch(ref, { spec: { suspend } })
  }

  /** Cria um Job a partir de um CronJob, como "kubectl create job --from=cronjob/x". */
  async triggerCronJob(ref: ResourceRef): Promise<string> {
    const cron = await this.get(ref)
    const name = `${ref.name}-manual-${Math.floor(Date.now() / 1000)}`.slice(0, 63)
    const template = cron.spec?.jobTemplate ?? {}
    await this.objects.create({
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: {
        name,
        namespace: ref.namespace,
        labels: template.metadata?.labels,
        annotations: { ...(template.metadata?.annotations ?? {}), 'cronjob.kubernetes.io/instantiate': 'manual' },
        ownerReferences: [
          { apiVersion: 'batch/v1', kind: 'CronJob', name: ref.name, uid: cron.metadata.uid!, controller: true }
        ]
      },
      spec: template.spec
    } as any)
    return name
  }

  async cordon(node: string, unschedulable: boolean): Promise<void> {
    await this.mergePatch({ apiVersion: 'v1', kind: 'Node', name: node }, { spec: { unschedulable } })
  }

  /**
   * Esvazia um nó como "kubectl drain --ignore-daemonsets --delete-emptydir-data": isola o nó
   * e pede a remoção (eviction) dos pods, respeitando PodDisruptionBudgets.
   * Pods de DaemonSet e pods estáticos (mirror) ficam.
   */
  async drain(node: string): Promise<{ evicted: number; skipped: number; failed: string[] }> {
    await this.cordon(node, true)
    const pods = await this.core.listPodForAllNamespaces({ fieldSelector: `spec.nodeName=${node}` })
    let evicted = 0
    let skipped = 0
    const failed: string[] = []
    for (const p of pods.items) {
      const owner = p.metadata?.ownerReferences?.[0]?.kind
      const mirror = p.metadata?.annotations?.['kubernetes.io/config.mirror']
      const done = p.status?.phase === 'Succeeded' || p.status?.phase === 'Failed'
      if (owner === 'DaemonSet' || mirror || done) {
        skipped++
        continue
      }
      const name = p.metadata!.name!
      const namespace = p.metadata!.namespace!
      try {
        await this.core.createNamespacedPodEviction({
          name,
          namespace,
          body: { apiVersion: 'policy/v1', kind: 'Eviction', metadata: { name, namespace } }
        })
        evicted++
      } catch (err) {
        failed.push(`${namespace}/${name}: ${errorMessage(err)}`)
      }
    }
    return { evicted, skipped, failed }
  }

  /** Pods agendados em um nó, de todos os namespaces. */
  async podsOnNode(node: string): Promise<KubeObject[]> {
    const res = await this.core.listPodForAllNamespaces({ fieldSelector: `spec.nodeName=${node}` })
    return res.items.map((p) => ({ ...p, apiVersion: 'v1', kind: 'Pod' }) as unknown as KubeObject)
  }

  async nodeMetrics(): Promise<{ name: string; cpu: number; memory: number }[]> {
    try {
      const res = await new k8s.Metrics(this.kc).getNodeMetrics()
      return res.items.map((m) => ({ name: m.metadata.name, cpu: parseCpu(m.usage.cpu), memory: parseMemory(m.usage.memory) }))
    } catch {
      return []
    }
  }

  async eventsFor(ref: ResourceRef): Promise<KubeObject[]> {
    const fieldSelector = `involvedObject.name=${ref.name},involvedObject.kind=${ref.kind}`
    const res = ref.namespace
      ? await this.core.listNamespacedEvent({ namespace: ref.namespace, fieldSelector })
      : await this.core.listEventForAllNamespaces({ fieldSelector })
    return (res.items as unknown as KubeObject[])
      .map(clean)
      .sort((a, b) => timeOf(b) - timeOf(a))
  }

  /** Capacidade por nó: alocável, soma de requests/limits dos pods ativos e uso real (metrics-server). */
  async capacity(): Promise<ClusterCapacity> {
    const [nodes, pods] = await Promise.all([this.core.listNode(), this.core.listPodForAllNamespaces()])
    let usage = new Map<string, { cpu: number; memory: number }>()
    let metricsAvailable = false
    try {
      const m = await new k8s.Metrics(this.kc).getNodeMetrics()
      usage = new Map(m.items.map((x) => [x.metadata.name, { cpu: parseCpu(x.usage.cpu), memory: parseMemory(x.usage.memory) }]))
      metricsAvailable = true
    } catch {
      /* sem metrics-server */
    }
    const active = pods.items.filter((p) => p.status?.phase !== 'Succeeded' && p.status?.phase !== 'Failed')
    // Request efetivo do pod: maior entre a soma dos containers e cada init container.
    const podRes = (p: k8s.V1Pod, kind: 'requests' | 'limits', res: 'cpu' | 'memory') => {
      const parse = res === 'cpu' ? parseCpu : parseMemory
      const val = (c: k8s.V1Container) => parse((c.resources?.[kind] as Record<string, string> | undefined)?.[res])
      const main = (p.spec?.containers ?? []).reduce((a, c) => a + val(c), 0)
      const init = Math.max(0, ...(p.spec?.initContainers ?? []).map(val))
      return Math.max(main, init)
    }
    const byNode = new Map<string, k8s.V1Pod[]>()
    for (const p of active) {
      const n = p.spec?.nodeName
      if (n) byNode.set(n, [...(byNode.get(n) ?? []), p])
    }
    const sum = (list: k8s.V1Pod[], kind: 'requests' | 'limits', res: 'cpu' | 'memory') => list.reduce((a, p) => a + podRes(p, kind, res), 0)
    const result: NodeCapacity[] = nodes.items.map((n) => {
      const name = n.metadata?.name ?? ''
      const list = byNode.get(name) ?? []
      const conds = n.status?.conditions ?? []
      const labels = n.metadata?.labels ?? {}
      return {
        name,
        roles: Object.keys(labels).filter((k) => k.startsWith('node-role.kubernetes.io/')).map((k) => k.split('/')[1] || labels[k]).filter(Boolean),
        ready: conds.some((c) => c.type === 'Ready' && c.status === 'True'),
        unschedulable: !!n.spec?.unschedulable,
        pressures: conds.filter((c) => c.type !== 'Ready' && c.status === 'True').map((c) => c.type),
        tainted: (n.spec?.taints ?? []).some((t) => t.effect === 'NoSchedule' || t.effect === 'NoExecute'),
        cpu: { allocatable: parseCpu(n.status?.allocatable?.cpu), requests: sum(list, 'requests', 'cpu'), limits: sum(list, 'limits', 'cpu'), usage: usage.get(name)?.cpu },
        memory: { allocatable: parseMemory(n.status?.allocatable?.memory), requests: sum(list, 'requests', 'memory'), limits: sum(list, 'limits', 'memory'), usage: usage.get(name)?.memory },
        pods: { allocatable: Number(n.status?.allocatable?.pods ?? 0), count: list.length }
      }
    })
    const pending = active
      .filter((p) => p.status?.phase === 'Pending')
      .map((p) => {
        const sched = p.status?.conditions?.find((c) => c.type === 'PodScheduled' && c.status === 'False')
        const waiting = p.status?.containerStatuses?.find((c) => c.state?.waiting)?.state?.waiting?.reason
        return { name: p.metadata?.name ?? '', namespace: p.metadata?.namespace ?? '', reason: sched?.message || sched?.reason || waiting || 'Aguardando' }
      })
    const podMemory: ClusterCapacity['podMemory'] = []
    if (metricsAvailable) {
      try {
        const pm = await new k8s.Metrics(this.kc).getPodMetrics()
        const byKey = new Map(active.map((p) => [`${p.metadata?.namespace}/${p.metadata?.name}`, p]))
        for (const m of pm.items) {
          const p = byKey.get(`${m.metadata.namespace}/${m.metadata.name}`)
          if (!p?.spec?.nodeName) continue
          podMemory.push({
            namespace: m.metadata.namespace ?? '',
            name: m.metadata.name,
            node: p.spec.nodeName,
            usage: m.containers.reduce((a, c) => a + parseMemory(c.usage.memory), 0),
            request: podRes(p, 'requests', 'memory'),
            limit: (p.spec.containers ?? []).every((c) => (c.resources?.limits as Record<string, string> | undefined)?.memory)
              ? podRes(p, 'limits', 'memory')
              : 0
          })
        }
      } catch {
        /* sem métricas de pods */
      }
    }
    return { nodes: result, pending, podMemory, metricsAvailable }
  }

  async overview(): Promise<ClusterOverview> {
    const [nodes, pods, namespaces, events] = await Promise.all([
      this.core.listNode(),
      this.core.listPodForAllNamespaces(),
      this.core.listNamespace().catch(() => ({ items: [] })),
      this.core.listEventForAllNamespaces({ fieldSelector: 'type=Warning' }).catch(() => ({ items: [] }))
    ])
    let version: string | undefined
    try {
      version = (await this.kc.makeApiClient(k8s.VersionApi).getCode()).gitVersion
    } catch {
      /* ignorado */
    }
    const sum = (f: (n: k8s.V1Node) => number) => nodes.items.reduce((acc, n) => acc + f(n), 0)
    const result: ClusterOverview = {
      version,
      nodes: {
        total: nodes.items.length,
        ready: nodes.items.filter((n) => n.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True')).length
      },
      pods: {
        total: pods.items.length,
        running: pods.items.filter((p) => p.status?.phase === 'Running').length,
        pending: pods.items.filter((p) => p.status?.phase === 'Pending').length,
        failed: pods.items.filter((p) => p.status?.phase === 'Failed').length
      },
      namespaces: namespaces.items.length,
      cpu: {
        capacity: sum((n) => parseCpu(n.status?.capacity?.cpu)),
        allocatable: sum((n) => parseCpu(n.status?.allocatable?.cpu))
      },
      memory: {
        capacity: sum((n) => parseMemory(n.status?.capacity?.memory)),
        allocatable: sum((n) => parseMemory(n.status?.allocatable?.memory))
      },
      warnings: (events.items as unknown as KubeObject[]).map(clean).sort((a, b) => timeOf(b) - timeOf(a)).slice(0, 50),
      metricsAvailable: false
    }
    try {
      const metrics = await new k8s.Metrics(this.kc).getNodeMetrics()
      result.cpu.usage = metrics.items.reduce((acc, m) => acc + parseCpu(m.usage.cpu), 0)
      result.memory.usage = metrics.items.reduce((acc, m) => acc + parseMemory(m.usage.memory), 0)
      result.metricsAvailable = true
    } catch {
      // metrics-server não instalado
    }
    return result
  }

  async podMetrics(namespace?: string): Promise<PodMetric[]> {
    try {
      const res = await new k8s.Metrics(this.kc).getPodMetrics(namespace || undefined)
      return res.items.map((p) => ({
        namespace: p.metadata.namespace,
        name: p.metadata.name,
        cpu: p.containers.reduce((acc, c) => acc + parseCpu(c.usage.cpu), 0),
        memory: p.containers.reduce((acc, c) => acc + parseMemory(c.usage.memory), 0),
        containers: p.containers.map((c) => ({ name: c.name, cpu: parseCpu(c.usage.cpu), memory: parseMemory(c.usage.memory) }))
      }))
    } catch {
      return []
    }
  }
}

function timeOf(e: KubeObject): number {
  const t = e.lastTimestamp ?? e.eventTime ?? e.metadata?.creationTimestamp
  return t ? new Date(t).getTime() : 0
}
