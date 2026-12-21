import { createHash } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { dump, load } from 'js-yaml'
import type { KubeconfigPreview } from '@shared/api'

/**
 * Leitura tolerante de kubeconfig. Corrige problemas comuns de texto colado (BOM, CRLF,
 * tabulações, recuo comum, base64 quebrado em linhas), valida as referências entre
 * contextos, clusters e usuários e devolve um YAML normalizado. Nenhuma função daqui
 * registra ou devolve dados sensíveis (certificados, chaves, tokens).
 */

export interface ParsedKubeconfig {
  /** YAML normalizado, pronto para KubeConfig.loadFromString. */
  yaml: string
  preview: KubeconfigPreview
  /** Impressão digital do conteúdo, para detectar importações repetidas. */
  hash: string
}

const DATA_FIELDS = ['certificate-authority-data', 'client-certificate-data', 'client-key-data'] as const
const FILE_FIELDS = ['certificate-authority', 'client-certificate', 'client-key', 'tokenFile'] as const

/** Ajusta o texto antes do parse: BOM, quebras de linha Windows, tabs e recuo comum. */
export function normalizeText(text: string): string {
  let t = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  // Cercas de bloco de código vindas de chats (```yaml ... ```).
  t = t.replace(/^\s*```[\w-]*[ \t]*\n/, '').replace(/\n[ \t]*```\s*$/, '\n')
  // Tabs no recuo são inválidas em YAML; editores e chats às vezes as inserem.
  t = t.replace(/^[\t ]+/gm, (lead) => lead.replace(/\t/g, '  '))
  // Remove recuo comum (texto copiado de dentro de outro bloco).
  const lines = t.split('\n')
  const indents = lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length)
  const common = indents.length ? Math.min(...indents) : 0
  if (common > 0) t = lines.map((l) => l.slice(common)).join('\n')
  return t.replace(/^\n+/, '').trimEnd() + '\n'
}

function cleanBase64(value: unknown, field: string, owner: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`O campo ${field} de "${owner}" está vazio.`)
  const v = value.replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) {
    throw new Error(`O campo ${field} de "${owner}" não é base64 válido. Verifique se o valor foi colado inteiro.`)
  }
  return v
}

function decodedLooksLikePem(b64: string): boolean {
  try {
    return Buffer.from(b64, 'base64').toString('utf8').includes('-----BEGIN')
  } catch {
    return false
  }
}

function authKind(user: any): string {
  if (!user) return 'nenhuma'
  if (user['client-certificate-data'] || user['client-certificate']) return 'certificado de cliente'
  if (user.token || user.tokenFile) return 'token'
  if (user.exec) return `plugin (${user.exec.command ?? 'exec'})`
  if (user['auth-provider']) return `auth-provider (${user['auth-provider'].name ?? '?'})`
  if (user.username) return 'usuário e senha'
  return 'nenhuma'
}

/** Lê, valida e normaliza um kubeconfig. Lança Error com mensagem em português. */
export function parseKubeconfig(text: string, baseDir?: string): ParsedKubeconfig {
  if (!text || !text.trim()) throw new Error('O kubeconfig está vazio.')
  const normalized = normalizeText(text)
  let doc: any
  try {
    doc = load(normalized)
  } catch (err: any) {
    const line = err?.mark?.line != null ? ` (linha ${err.mark.line + 1})` : ''
    throw new Error(`O texto não é um YAML válido${line}: ${String(err?.reason ?? err?.message ?? err)}`)
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('O texto não parece um kubeconfig: esperado um objeto com clusters, users e contexts.')
  }
  if (doc.kind && doc.kind !== 'Config') {
    throw new Error(`Esperado "kind: Config", mas o YAML é "kind: ${doc.kind}". Isso parece um manifesto, não um kubeconfig.`)
  }

  const warnings: string[] = []
  const clusters: any[] = Array.isArray(doc.clusters) ? doc.clusters : []
  const users: any[] = Array.isArray(doc.users) ? doc.users : []
  let contexts: any[] = Array.isArray(doc.contexts) ? doc.contexts : []
  if (clusters.length === 0) throw new Error('Nenhum cluster encontrado (a lista "clusters" está vazia ou ausente).')

  const fixPaths = (obj: any) => {
    if (!baseDir || !obj) return
    for (const f of FILE_FIELDS) {
      if (typeof obj[f] === 'string' && obj[f] && !isAbsolute(obj[f])) obj[f] = resolve(baseDir, obj[f])
    }
  }

  for (const [i, c] of clusters.entries()) {
    if (!c?.name) throw new Error(`O cluster nº ${i + 1} não tem nome.`)
    if (!c.cluster?.server) throw new Error(`O cluster "${c.name}" não tem o campo server.`)
    if (c.cluster['certificate-authority-data'] != null) {
      const v = cleanBase64(c.cluster['certificate-authority-data'], 'certificate-authority-data', c.name)
      if (!decodedLooksLikePem(v)) warnings.push(`O certificate-authority-data de "${c.name}" não parece um certificado PEM.`)
      c.cluster['certificate-authority-data'] = v
    }
    fixPaths(c.cluster)
  }
  for (const [i, u] of users.entries()) {
    if (!u?.name) throw new Error(`O usuário nº ${i + 1} não tem nome.`)
    u.user = u.user ?? {}
    for (const f of DATA_FIELDS) {
      if (f === 'certificate-authority-data' || u.user[f] == null) continue
      const v = cleanBase64(u.user[f], f, u.name)
      if (!decodedLooksLikePem(v)) warnings.push(`O ${f} de "${u.name}" não parece estar em formato PEM.`)
      u.user[f] = v
    }
    if (u.user['client-certificate-data'] && !u.user['client-key-data'] && !u.user['client-key']) {
      throw new Error(`O usuário "${u.name}" tem client-certificate-data mas falta client-key-data.`)
    }
    if (typeof u.user.token === 'string') u.user.token = u.user.token.trim()
    fixPaths(u.user)
  }

  // Kubeconfig sem contextos (ex.: Rancher Desktop, alguns provedores): cria um por cluster.
  if (contexts.length === 0) {
    contexts = clusters.map((c) => {
      const user = users.find((u) => u.name === c.name) ?? users.find((u) => u.name.startsWith(c.name)) ?? users[0]
      return { name: c.name, context: { cluster: c.name, user: user?.name ?? '' } }
    })
    warnings.push('O kubeconfig não tinha contextos; criei um para cada cluster.')
  }

  const names = new Set<string>()
  for (const [i, c] of contexts.entries()) {
    if (!c?.name) throw new Error(`O contexto nº ${i + 1} não tem nome.`)
    if (names.has(c.name)) throw new Error(`O contexto "${c.name}" aparece duas vezes.`)
    names.add(c.name)
    if (!c.context?.cluster) throw new Error(`O contexto "${c.name}" não indica o cluster.`)
    if (!clusters.some((x) => x.name === c.context.cluster)) {
      throw new Error(`O contexto "${c.name}" aponta para o cluster "${c.context.cluster}", que não existe na lista de clusters.`)
    }
    if (c.context.user && !users.some((x) => x.name === c.context.user)) {
      throw new Error(`O contexto "${c.name}" aponta para o usuário "${c.context.user}", que não existe na lista de users.`)
    }
  }

  let current = doc['current-context']
  if (!current || !names.has(current)) current = contexts[0].name

  const out = {
    apiVersion: doc.apiVersion ?? 'v1',
    kind: 'Config',
    preferences: doc.preferences ?? {},
    clusters,
    users,
    contexts,
    'current-context': current
  }
  const yaml = dump(out, { noRefs: true, lineWidth: -1 })

  const preview: KubeconfigPreview = {
    currentContext: current,
    contexts: contexts.map((c) => {
      const cluster = clusters.find((x) => x.name === c.context.cluster)
      const user = users.find((x) => x.name === c.context.user)
      return {
        name: c.name,
        cluster: c.context.cluster,
        user: c.context.user ?? '',
        namespace: c.context.namespace,
        server: cluster?.cluster?.server,
        auth: authKind(user?.user)
      }
    }),
    warnings
  }
  return { yaml, preview, hash: createHash('sha256').update(yaml).digest('hex') }
}
