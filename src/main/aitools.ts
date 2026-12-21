import { execFile, spawn } from 'node:child_process'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import * as k8s from '@kubernetes/client-node'
import * as pty from '@lydell/node-pty'
import { app, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import type { AiAppState, AiNavigate, AiToolsState } from '@shared/api'
import { RESOURCES } from '@shared/resources'
import type { KubeManager } from './kube'
import { loadSettings, saveSettings } from './settings'

/** CLIs de IA conhecidas. O app só procura o executável no PATH; não instala nada. */
// install: comando oficial de instalação, rodado só depois que o usuário confirma no app.
const WIN = process.platform === 'win32'
const CATALOG = [
  {
    id: 'claude', name: 'Claude Code', command: 'claude', installUrl: 'https://code.claude.com/docs/en/setup',
    install: WIN ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash'
  },
  { id: 'copilot', name: 'GitHub Copilot CLI', command: 'copilot', installUrl: 'https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli', install: 'npm install -g @github/copilot' },
  { id: 'codex', name: 'Codex CLI', command: 'codex', installUrl: 'https://github.com/openai/codex', install: 'npm install -g @openai/codex' },
  { id: 'gemini', name: 'Gemini CLI', command: 'gemini', installUrl: 'https://github.com/google-gemini/gemini-cli', install: 'npm install -g @google/gemini-cli' },
  { id: 'opencode', name: 'OpenCode', command: 'opencode', installUrl: 'https://opencode.ai/docs', install: 'npm install -g opencode-ai' }
]

// Pastas onde os instaladores colocam os executáveis; o app aberto antes da instalação
// não as tem no PATH, então elas entram aqui para a detecção funcionar sem reiniciar.
function extendPath(): void {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? ''
  const extra = WIN
    ? [join(process.env.APPDATA ?? '', 'npm'), join(home, '.local', 'bin')]
    : [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), '/usr/local/bin']
  const sep = WIN ? ';' : ':'
  const cur = (process.env.PATH ?? '').split(sep)
  process.env.PATH = [...cur, ...extra.filter((p) => p && !cur.includes(p))].join(sep)
}
extendPath()

const which = (cmd: string): Promise<string | undefined> =>
  new Promise((resolve) => {
    const [bin, args] = process.platform === 'win32' ? ['where.exe', [cmd]] : ['/bin/sh', ['-lc', `command -v ${cmd}`]]
    execFile(bin, args, { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve(err ? undefined : stdout.split(/\r?\n/)[0]?.trim() || undefined))
  })

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

/**
 * Ferramentas de IA externas: detecta CLIs no PATH, abre a escolhida num terminal do sistema já
 * apontado para o cluster ativo e, se o usuário ligar, expõe um servidor MCP local (só 127.0.0.1,
 * com token) para a IA ler o cluster, ver a tela e navegar no app.
 */
export class AiTools {
  private server?: Server
  private port?: number
  private token = ''
  private state: AiAppState = {}
  private dirs: string[] = []

  constructor(
    private readonly kube: KubeManager,
    private readonly window: () => BrowserWindow | undefined
  ) {}

  /** Liga o MCP na inicialização se o usuário deixou ligado. */
  async init(): Promise<void> {
    if (loadSettings().aiMcpEnabled) await this.startServer().catch((err) => console.error('MCP do K8sVision não iniciou:', err.message))
  }

  reportState(state: AiAppState): void {
    this.state = state
  }

  async status(): Promise<AiToolsState> {
    const s = loadSettings()
    const tools = await Promise.all(CATALOG.map(async (t) => ({ ...t, path: await which(t.command) })))
    return {
      tools: tools.map((t) => ({ id: t.id, name: t.name, command: t.command, installUrl: t.installUrl, install: t.install, found: !!t.path, path: t.path })),
      selected: s.aiTool ?? 'none',
      customCommand: s.aiCustomCommand ?? '',
      mcp: { enabled: !!s.aiMcpEnabled, running: !!this.server, url: this.url() }
    }
  }

  private installing = new Set<string>()

  /** Roda o instalador oficial da ferramenta e repassa a saída ao renderer. */
  async install(id: string, onData: (chunk: string) => void): Promise<{ ok: boolean; path?: string }> {
    const tool = CATALOG.find((t) => t.id === id)
    if (!tool) throw new Error('Ferramenta desconhecida')
    if (this.installing.has(id)) throw new Error('A instalação já está em andamento')
    if (tool.install.startsWith('npm ') && !(await which('npm'))) {
      throw new Error('O npm não foi encontrado. Instale o Node.js (https://nodejs.org) e tente de novo.')
    }
    this.installing.add(id)
    try {
      onData(`> ${tool.install}\r\n`)
      const code = await new Promise<number | null>((resolve) => {
        const p = WIN
          ? spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${tool.install}`], { windowsHide: true })
          : spawn('/bin/sh', ['-lc', tool.install])
        const fwd = (b: Buffer) => onData(b.toString('utf8').replace(/\r?\n/g, '\r\n'))
        p.stdout?.on('data', fwd)
        p.stderr?.on('data', fwd)
        p.on('error', (err) => {
          onData(`${err.message}\r\n`)
          resolve(1)
        })
        p.on('close', resolve)
      })
      extendPath()
      const path = await which(tool.command)
      return { ok: code === 0 && !!path, path }
    } finally {
      this.installing.delete(id)
    }
  }

  setTool(selected: string, customCommand?: string): void {
    const s = loadSettings()
    s.aiTool = selected
    if (customCommand !== undefined) s.aiCustomCommand = customCommand
    saveSettings(s)
  }

  async setMcp(enabled: boolean): Promise<void> {
    const s = loadSettings()
    s.aiMcpEnabled = enabled
    saveSettings(s)
    if (enabled) await this.startServer()
    else this.stopServer()
  }

  /** Configuração MCP para colar em outra ferramenta. Contém o token: não vai para logs. */
  mcpConfig(): string {
    if (!this.server) throw new Error('Ligue "Permitir que a IA veja e opere o K8sVision" primeiro.')
    return JSON.stringify({ mcpServers: { k8svision: { type: 'http', url: this.url(), headers: { Authorization: `Bearer ${this.token}` } } } }, null, 2)
  }

  /** Abre a ferramenta escolhida num terminal novo, com KUBECONFIG do contexto ativo. */
  private sessions = new Map<string, pty.IPty>()

  async launch(opts: {
    question?: string
    cols?: number
    rows?: number
    onData: (id: string, data: string) => void
    onExit: (id: string, code: number) => void
  }): Promise<{ id: string; tool: string; context: string }> {
    const s = loadSettings()
    const sel = s.aiTool ?? 'none'
    let command: string
    if (sel === 'custom') {
      command = (s.aiCustomCommand ?? '').trim()
      if (!command) throw new Error('Defina o comando personalizado em Preferências > Ferramentas externas.')
    } else {
      const tool = CATALOG.find((t) => t.id === sel)
      if (!tool) throw new Error('Escolha uma ferramenta de IA em Preferências > Ferramentas externas.')
      if (!(await which(tool.command))) throw new Error(`O comando "${tool.command}" não foi encontrado no PATH. Instale ${tool.name} e tente de novo.`)
      command = tool.command
    }

    const kc = this.kube.kc
    const context = kc.getCurrentContext()
    // Pasta fixa por cluster: a ferramenta lembra a confiança na pasta e o histórico entre conversas.
    const slug = context.replace(/[^a-zA-Z0-9_.-]+/g, '-').slice(0, 40) + '-' + createHash('sha1').update(context).digest('hex').slice(0, 6)
    const dir = join(app.getPath('userData'), 'ia', slug)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.dirs.push(dir)
    const kubeconfig = join(dir, 'kubeconfig')
    writeFileSync(kubeconfig, kc.exportConfig(), { mode: 0o600 })

    // Instruções lidas pelas CLIs (CLAUDE.md, AGENTS.md, GEMINI.md). Sem credenciais.
    const ns = this.state.namespace || 'todos'
    const focus = this.state.selected ? `\nObjeto aberto no app: ${this.state.selected.kind} ${this.state.selected.namespace ? this.state.selected.namespace + '/' : ''}${this.state.selected.name}.` : ''
    const brief = [
      '# Contexto do K8sVision',
      '',
      `Você foi aberto pelo K8sVision para ajudar com o cluster Kubernetes "${context}".`,
      `A variável KUBECONFIG já aponta para esse cluster: use kubectl e helm normalmente. Namespace selecionado no app: ${ns}.${focus}`,
      this.server ? '\nO servidor MCP "k8svision" está configurado nesta pasta: use-o para ler recursos, logs e eventos, ver a tela e abrir telas no app.' : '',
      '\nPeça confirmação antes de qualquer comando que altere o cluster (apply, delete, scale, drain, rollout).',
      opts.question ? `\nPergunta inicial do usuário: ${opts.question}` : ''
    ].join('\n')
    for (const f of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) writeFileSync(join(dir, f), brief)

    if (this.server) {
      const auth = { Authorization: `Bearer ${this.token}` }
      const secret = (path: string, data: unknown) => {
        writeFileSync(path, JSON.stringify(data, null, 2), { mode: 0o600 })
        try {
          chmodSync(path, 0o600)
        } catch {
          /* Windows */
        }
      }
      secret(join(dir, '.mcp.json'), { mcpServers: { k8svision: { type: 'http', url: this.url(), headers: auth } } })
      secret(join(dir, 'opencode.json'), { $schema: 'https://opencode.ai/config.json', mcp: { k8svision: { type: 'remote', url: this.url(), headers: auth } } })
      mkdirSync(join(dir, '.gemini'), { recursive: true })
      secret(join(dir, '.gemini', 'settings.json'), { mcpServers: { k8svision: { httpUrl: this.url(), headers: auth } } })
    }

    const env = { ...process.env, KUBECONFIG: kubeconfig, K8SVISION_CONTEXT: context, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>
    // Roda dentro do app, num terminal real (PTY) mostrado no painel de IA.
    const [file, args] = WIN ? ['cmd.exe', ['/d', '/c', command]] : [process.env.SHELL || '/bin/sh', ['-lc', command]]
    const proc = pty.spawn(file, args, { name: 'xterm-256color', cols: opts.cols ?? 100, rows: opts.rows ?? 30, cwd: dir, env })
    const id = randomUUID()
    const label = sel === 'custom' ? command : CATALOG.find((t) => t.id === sel)!.name
    this.sessions.set(id, proc)
    proc.onData((d) => opts.onData(id, d))
    proc.onExit(({ exitCode }) => {
      this.sessions.delete(id)
      opts.onExit(id, exitCode)
    })
    return { id, tool: label, context }
  }

  write(id: string, data: string): void {
    this.sessions.get(id)?.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    try {
      this.sessions.get(id)?.resize(Math.max(cols, 10), Math.max(rows, 4))
    } catch {
      /* processo já terminou */
    }
  }

  stop(id: string): void {
    const p = this.sessions.get(id)
    this.sessions.delete(id)
    try {
      p?.kill()
    } catch {
      /* já terminou */
    }
  }

  dispose(): void {
    for (const id of [...this.sessions.keys()]) this.stop(id)
    this.stopServer()
    // Só o kubeconfig (credenciais) sai; instruções e configuração ficam para a próxima conversa.
    for (const d of this.dirs) rmSync(join(d, 'kubeconfig'), { force: true })
  }

  // ---------------------------------------------------------------- MCP

  private url(): string | undefined {
    return this.port ? `http://127.0.0.1:${this.port}/mcp` : undefined
  }

  private async startServer(): Promise<void> {
    if (this.server) return
    this.token = randomBytes(24).toString('hex')
    const server = createServer((req, res) => void this.onRequest(req, res))
    const listen = (port: number) =>
      new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => resolve())
      })
    // Porta fixa para a configuração não mudar a cada abertura; outra livre se estiver ocupada.
    await listen(47613).catch(() => listen(0))
    this.port = (server.address() as AddressInfo).port
    this.server = server
  }

  private stopServer(): void {
    this.server?.close()
    this.server = undefined
    this.port = undefined
    this.token = ''
  }

  private authorized(req: IncomingMessage): boolean {
    const got = Buffer.from(String(req.headers.authorization ?? ''))
    const want = Buffer.from(`Bearer ${this.token}`)
    return got.length === want.length && timingSafeEqual(got, want)
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (code: number, body?: unknown) => {
      res.writeHead(code, body === undefined ? {} : { 'Content-Type': 'application/json' })
      res.end(body === undefined ? undefined : JSON.stringify(body))
    }
    // Páginas da web não podem chamar este servidor (proteção contra DNS rebinding).
    if (req.headers.origin) return reply(403, { error: 'Origem não permitida' })
    if (req.url?.split('?')[0] !== '/mcp') return reply(404, { error: 'Não encontrado' })
    if (!this.authorized(req)) return reply(401, { error: 'Token inválido' })
    if (req.method === 'DELETE') return reply(200)
    if (req.method !== 'POST') return reply(405)

    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 1_000_000) return reply(413)
    }
    let msg: any
    try {
      msg = JSON.parse(raw)
    } catch {
      return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } })
    }
    if (Array.isArray(msg)) {
      const out = (await Promise.all(msg.map((m) => this.rpc(m)))).filter(Boolean)
      return out.length ? reply(200, out) : reply(202)
    }
    const out = await this.rpc(msg)
    return out ? reply(200, out) : reply(202)
  }

  private async rpc(msg: any): Promise<unknown> {
    if (msg?.id === undefined) return undefined // notificação
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result })
    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params?.protocolVersion
        return ok({
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'k8svision', version: '0.1.0' },
          instructions:
            'Servidor do app K8sVision. Lê o cluster Kubernetes ativo no app, mostra a tela atual e abre telas no app. Não altera recursos do cluster.'
        })
      }
      case 'ping':
        return ok({})
      case 'tools/list':
        return ok({ tools: TOOLS })
      case 'tools/call':
        try {
          return ok(await this.call(msg.params?.name, msg.params?.arguments ?? {}))
        } catch (err) {
          return ok({ isError: true, content: [{ type: 'text', text: (err as Error).message }] })
        }
      default:
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Método desconhecido: ${msg.method}` } }
    }
  }

  private async call(name: string, a: Record<string, any>): Promise<{ content: unknown[] }> {
    const text = (v: unknown) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }] })
    const kind = (k: string) => {
      const q = String(k ?? '').toLowerCase()
      const found = RESOURCES.find((r) => [r.id, r.kind.toLowerCase(), r.label.toLowerCase()].includes(q))
      if (!found) throw new Error(`Tipo desconhecido: ${k}. Exemplos: pods, deployments, services, nodes, configmaps.`)
      return found
    }
    switch (name) {
      case 'estado_do_app': {
        const { contexts, current } = this.kube.listContexts()
        return text({ cluster: contexts.find((c) => c.id === current)?.name, ...this.state })
      }
      case 'listar_clusters':
        return text(this.kube.listContexts().contexts.map((c) => ({ nome: c.name, origem: c.sourceLabel, ativo: c.id === this.kube.listContexts().current })))
      case 'listar_recursos': {
        const k = kind(a.tipo)
        const items = await this.kube.list(k.apiVersion, k.kind, k.namespaced ? a.namespace || undefined : undefined)
        const rows = items.slice(0, 300).map((o) => {
          const row: Record<string, unknown> = { nome: o.metadata.name }
          for (const c of k.columns) row[c.title] = c.value(o)
          return row
        })
        return text({ tipo: k.kind, total: items.length, itens: rows })
      }
      case 'ler_yaml': {
        const k = kind(a.tipo)
        return text(await this.kube.getYaml({ apiVersion: k.apiVersion, kind: k.kind, name: a.nome, namespace: k.namespaced ? a.namespace : undefined }))
      }
      case 'ler_logs': {
        const api = this.kube.kc.makeApiClient(k8s.CoreV1Api)
        const log = await api.readNamespacedPodLog({
          name: a.pod, namespace: a.namespace, container: a.container || undefined,
          tailLines: Math.min(Number(a.linhas) || 200, 2000), previous: !!a.anterior
        })
        return text(String(log ?? ''))
      }
      case 'listar_eventos': {
        const items = await this.kube.list('v1', 'Event', a.namespace || undefined)
        const rows = items
          .filter((e) => !a.apenas_avisos || e.type === 'Warning')
          .sort((x, y) => String(y.lastTimestamp ?? y.eventTime ?? '').localeCompare(String(x.lastTimestamp ?? x.eventTime ?? '')))
          .slice(0, 100)
          .map((e) => ({ tipo: e.type, motivo: e.reason, objeto: `${e.involvedObject?.kind}/${e.involvedObject?.name}`, namespace: e.metadata.namespace, mensagem: e.message, visto: e.lastTimestamp ?? e.eventTime }))
        return text(rows)
      }
      case 'ver_tela': {
        const win = this.window()
        if (!win) throw new Error('A janela do app não está aberta.')
        const img = await win.webContents.capturePage()
        const small = img.getSize().width > 1400 ? img.resize({ width: 1400 }) : img
        return { content: [{ type: 'image', data: small.toPNG().toString('base64'), mimeType: 'image/png' }] }
      }
      case 'abrir_no_app': {
        const win = this.window()
        if (!win) throw new Error('A janela do app não está aberta.')
        const k = kind(a.tipo)
        const nav: AiNavigate = { kindId: k.id, name: a.nome || undefined, namespace: a.namespace || undefined }
        win.webContents.send('ai:navigate', nav)
        return text(`Aberto no K8sVision: ${k.label}${a.nome ? ` / ${a.nome}` : ''}`)
      }
      default:
        throw new Error(`Ferramenta desconhecida: ${name}`)
    }
  }
}

const str = (description: string) => ({ type: 'string', description })
const TOOLS = [
  { name: 'estado_do_app', description: 'Cluster, namespace, tela e objeto abertos agora no K8sVision.', inputSchema: { type: 'object', properties: {} } },
  { name: 'listar_clusters', description: 'Clusters configurados no K8sVision e qual está ativo.', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'listar_recursos',
    description: 'Lista recursos do cluster ativo com as mesmas colunas da tabela do app.',
    inputSchema: { type: 'object', properties: { tipo: str('Ex.: pods, deployments, services, nodes, ingresses, configmaps'), namespace: str('Opcional; vazio = todos') }, required: ['tipo'] }
  },
  {
    name: 'ler_yaml',
    description: 'YAML completo de um recurso. Atenção: Secrets vêm com os dados.',
    inputSchema: { type: 'object', properties: { tipo: str('Tipo do recurso'), nome: str('Nome'), namespace: str('Namespace, se o tipo tiver') }, required: ['tipo', 'nome'] }
  },
  {
    name: 'ler_logs',
    description: 'Últimas linhas de log de um pod.',
    inputSchema: {
      type: 'object',
      properties: { namespace: str('Namespace'), pod: str('Pod'), container: str('Opcional'), linhas: { type: 'number', description: 'Padrão 200, máximo 2000' }, anterior: { type: 'boolean', description: 'Logs do container anterior (após reinício)' } },
      required: ['namespace', 'pod']
    }
  },
  {
    name: 'listar_eventos',
    description: 'Eventos recentes do cluster (até 100, mais novos primeiro).',
    inputSchema: { type: 'object', properties: { namespace: str('Opcional'), apenas_avisos: { type: 'boolean', description: 'Só eventos Warning' } } }
  },
  { name: 'ver_tela', description: 'Captura de tela da janela do K8sVision.', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'abrir_no_app',
    description: 'Abre uma lista (e opcionalmente um objeto) no K8sVision para o usuário ver.',
    inputSchema: { type: 'object', properties: { tipo: str('Tipo do recurso'), nome: str('Opcional: abre os detalhes deste objeto'), namespace: str('Namespace do objeto') }, required: ['tipo'] }
  }
]
