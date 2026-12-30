import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { KubeApi, ResourceRef } from '@shared/api'
import { inspectNodeMemory } from './nodemem'
import { errorMessage, KubeManager } from './kube'
import { HelmManager } from './helm'
import { StreamManager } from './streams'
import { TerminalManager } from './terminal'
import { AiTools } from './aitools'
import { History } from './history'
import { EventLog } from './eventlog'
import { podTcp } from './podnet'
import { appMetrics, listApplications, podHistory, serviceTraffic } from './apps'

// Apps abertos pelo Finder/Dock não herdam o PATH do terminal. Plugins de autenticação
// (aws, gke-gcloud-auth-plugin, kubelogin...) normalmente ficam nestas pastas.
if (process.platform !== 'win32') {
  const extra = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', join(homedir(), '.local', 'bin'), join(homedir(), 'bin')]
  const current = (process.env.PATH ?? '').split(delimiter)
  process.env.PATH = [...current, ...extra.filter((p) => !current.includes(p))].join(delimiter)
}

// Encerrar streams (logs, exec) cancela requisições em andamento; o AbortError resultante
// às vezes escapa da biblioteca. Não é falha: não deve abrir a caixa de erro do Electron.
const isAbort = (err: unknown) => (err as any)?.name === 'AbortError' || (err as any)?.code === 'ABORT_ERR'
process.on('uncaughtException', (err) => {
  if (isAbort(err)) return
  console.error('Erro não tratado no processo principal:', err)
  dialog.showErrorBox('Erro no K8sVision', String((err as Error)?.stack ?? err))
})
process.on('unhandledRejection', (reason) => {
  if (!isAbort(reason)) console.error('Promise rejeitada sem tratamento:', reason)
})

const here = fileURLToPath(new URL('.', import.meta.url))
let kube: KubeManager
let history: History
let eventLog: EventLog
let streams: StreamManager
let helm: HelmManager
let terminals: TerminalManager
let ai: AiTools
let mainWindow: BrowserWindow | undefined

function createWindow(): void {
  const win = (mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: `K8sVision v${app.getVersion()}`,
    backgroundColor: '#0f1419',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  }))
  // Mantém a versão no título: a página não sobrescreve com o <title> dela.
  win.on('page-title-updated', (e) => e.preventDefault())
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = undefined
  })

  // Links externos abrem no navegador padrão.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(here, '../renderer/index.html'))
  }
}

/** Registra um handler IPC devolvendo mensagens de erro legíveis ao renderer. */
function handle<A extends unknown[], R>(channel: string, fn: (event: Electron.IpcMainInvokeEvent, ...args: A) => R | Promise<R>): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...(args as A))
    } catch (err) {
      let msg = errorMessage(err)
      // Mostra para qual endereço a conexão falhou: ajuda a ver se é o servidor certo.
      if (msg.startsWith('Não foi possível conectar ao cluster')) {
        try {
          const server = kube.kc.getCurrentCluster()?.server
          if (server) msg += ` Endereço: ${server}`
        } catch {
          /* sem cluster ativo */
        }
      }
      throw new Error(msg)
    }
  })
}

function registerIpc(): void {
  handle('contexts:list', () => kube.listContexts())
  handle('contexts:use', (_e, id: string) => {
    streams.stopAll()
    kube.useContext(id)
    void history.tick()
    void eventLog.tick()
  })
  handle('kubeconfig:pickFile', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const kubeDir = join(homedir(), '.kube')
    const opts: Electron.OpenDialogOptions = {
      title: 'Escolher arquivo kubeconfig',
      properties: ['openFile', 'showHiddenFiles'],
      defaultPath: existsSync(kubeDir) ? kubeDir : homedir()
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || res.filePaths.length === 0) return null
    const path = res.filePaths[0]
    if (statSync(path).size > 2 * 1024 * 1024) throw new Error('O arquivo é grande demais para ser um kubeconfig.')
    return { text: readFileSync(path, 'utf8'), path, name: basename(path) }
  })
  handle('kubeconfig:inspect', (_e, text: string) => kube.inspectKubeconfig(text))
  handle('kubeconfig:import', (_e, text: string, opts: { label: string; origin?: string }) => {
    streams.stopAll()
    return kube.importKubeconfig(text, opts)
  })
  handle('kubeconfig:remove', (_e, sourceId: string) => {
    streams.stopAll()
    kube.removeSource(sourceId)
  })
  handle('kubeconfig:systemGet', () => kube.systemKubeconfig())
  handle('kubeconfig:systemSet', (_e, enabled: boolean) => {
    streams.stopAll()
    kube.setSystemKubeconfig(enabled)
  })
  handle('kubeconfig:rename', (_e, sourceId: string, label: string) => kube.renameSource(sourceId, label))

  handle('ns:list', () => kube.listNamespaces())
  handle('res:list', (_e, apiVersion: string, kind: string, namespace?: string) => kube.list(apiVersion, kind, namespace))
  handle('res:get', (_e, ref: ResourceRef) => kube.get(ref))
  handle('res:yaml', (_e, ref: ResourceRef) => kube.getYaml(ref))
  handle('res:apply', (_e, text: string) => kube.applyYaml(text))
  handle('res:create', (_e, text: string, ns?: string) => kube.createYaml(text, ns))
  handle('res:delete', (_e, ref: ResourceRef) => kube.remove(ref))
  handle('res:scale', (_e, ref: ResourceRef, replicas: number) => kube.scale(ref, replicas))
  handle('res:restart', (_e, ref: ResourceRef) => kube.restart(ref))
  handle('res:suspend', (_e, ref: ResourceRef, suspend: boolean) => kube.setSuspend(ref, suspend))
  handle('res:trigger', (_e, ref: ResourceRef) => kube.triggerCronJob(ref))
  handle('res:cordon', (_e, node: string, value: boolean) => kube.cordon(node, value))
  handle('res:drain', (_e, node: string) => kube.drain(node))
  handle('res:podsOnNode', (_e, node: string) => kube.podsOnNode(node))
  handle('cluster:nodeMetrics', () => kube.nodeMetrics())
  handle('pod:tcp', (_e, ns: string, pod: string, containers: string[]) => podTcp(kube.kc, ns, pod, containers))
  handle('events:config', () => eventLog.config())
  handle('events:setConfig', (_e, next: { enabled?: boolean; dir?: string | null; days?: number }) => eventLog.setConfig(next))
  handle('events:clear', () => eventLog.clear())
  handle('events:openDir', () => shell.openPath(eventLog.config().dir))
  handle('events:pickDir', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = { title: 'Pasta do histórico de eventos', defaultPath: eventLog.config().dir, properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return res.canceled ? undefined : res.filePaths[0]
  })
  handle('res:events', async (_e, ref: ResourceRef) => eventLog.merge(ref, await kube.eventsFor(ref)))

  handle('cluster:overview', () => kube.overview())
  handle('cluster:capacity', () => kube.capacity())
  handle('cluster:history', () => history.get())
  handle('cluster:workloads', () => kube.workloads())
  handle('cluster:security', () => kube.security())
  handle('apps:list', () => listApplications(kube.kc))
  handle('apps:metrics', (_e, app: Parameters<typeof appMetrics>[2]) => {
    // Nomes vão para a URL do proxy: aceita só nomes válidos do Kubernetes.
    const dns = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/
    if (!dns.test(app?.namespace) || !dns.test(app?.name) || !Array.isArray(app.pods) || !app.pods.every((p) => dns.test(p)) || (app.container && !dns.test(app.container))) {
      throw new Error('Aplicação inválida')
    }
    return appMetrics(kube.kc, kube.currentKey() ?? '', app)
  })
  handle('pod:history', (_e, namespace: string, pod: string, hours: number, container?: string) => {
    const dns = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/
    if (!dns.test(namespace) || !dns.test(pod) || ![1, 6, 24].includes(hours) || (container && !dns.test(container))) throw new Error('Pod inválido')
    return podHistory(kube.kc, kube.currentKey() ?? '', namespace, pod, hours, container)
  })
  handle('cluster:podMetrics', (_e, ns?: string) => kube.podMetrics(ns))
  handle('traffic:services', (_e, services: { namespace: string; name: string }[]) => {
    // Os nomes entram na consulta do Prometheus: aceita só nomes válidos do Kubernetes.
    const dns = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/
    if (!Array.isArray(services) || services.length > 200 || !services.every((s) => dns.test(s?.namespace) && dns.test(s?.name))) {
      throw new Error('Lista de services inválida')
    }
    return serviceTraffic(kube.kc, kube.currentKey() ?? '', services)
  })
  handle('diagram:exportPng', async (e, rect: { x: number; y: number; width: number; height: number }, suggestedName: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    if (!win) return undefined
    const r = Object.fromEntries(['x', 'y', 'width', 'height'].map((k) => [k, Math.max(0, Math.round(Number((rect as any)?.[k]) || 0))])) as typeof rect
    if (r.width < 10 || r.height < 10) throw new Error('Área inválida para exportar')
    const img = await win.webContents.capturePage(r)
    const name = String(suggestedName || 'diagrama').replace(/[^\w.-]+/g, '-').slice(0, 80)
    const res = await dialog.showSaveDialog(win, {
      title: 'Exportar diagrama',
      defaultPath: join(app.getPath('downloads'), `${name}.png`),
      filters: [{ name: 'Imagem PNG', extensions: ['png'] }]
    })
    if (res.canceled || !res.filePath) return undefined
    writeFileSync(res.filePath, img.toPNG())
    return res.filePath
  })

  handle('logs:start', (e, opts: Parameters<KubeApi['startLogs']>[0]) => streams.startLogs(e.sender, opts))
  handle('logs:stop', (_e, id: string) => streams.stopLogs(id))

  handle('exec:start', (e, opts: Parameters<KubeApi['startExec']>[0]) => streams.startExec(e.sender, opts))
  handle('exec:stop', (_e, id: string) => streams.stopExec(id))
  handle('node:inspectMemory', (_e, node: string, image: string) => {
    if (!/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(String(node))) throw new Error('Nome de nó inválido')
    if (image && !/^[\w.\-/:@]+$/.test(String(image))) throw new Error('Imagem inválida')
    return inspectNodeMemory(kube.kc, node, image)
  })
  handle('exec:nodeShell', (e, opts: Parameters<KubeApi['startNodeShell']>[0]) => streams.startNodeShell(e.sender, opts))
  ipcMain.on('exec:write', (_e, id: string, data: string) => streams.writeExec(id, data))
  ipcMain.on('exec:resize', (_e, id: string, cols: number, rows: number) => streams.resizeExec(id, cols, rows))

  handle('pf:start', (_e, opts: Parameters<KubeApi['startPortForward']>[0]) => streams.startPortForward(opts))
  handle('pf:startService', (_e, opts: Parameters<KubeApi['startServicePortForward']>[0]) => streams.startServicePortForward(opts))
  handle('pf:stop', (_e, id: string) => streams.stopPortForward(id))
  handle('pf:list', () => streams.listPortForwards())

  handle('ai:status', () => ai.status())
  handle('ai:setTool', (_e, selected: string, custom?: string) => ai.setTool(selected, custom))
  handle('ai:setMcp', (_e, enabled: boolean) => ai.setMcp(enabled))
  handle('ai:mcpConfig', () => ai.mcpConfig())
  handle('ai:install', (e, id: string) => ai.install(id, (chunk) => !e.sender.isDestroyed() && e.sender.send('ai:installLog', id, chunk)))
  handle('ai:launch', (e, opts: { question?: string; cols?: number; rows?: number }) =>
    ai.launch({
      ...(opts ?? {}),
      onData: (id, d) => !e.sender.isDestroyed() && e.sender.send('ai:data', id, d),
      onExit: (id, code) => !e.sender.isDestroyed() && e.sender.send('ai:exit', id, code)
    })
  )
  ipcMain.on('ai:write', (_e, id: string, data: string) => ai.write(id, data))
  ipcMain.on('ai:resize', (_e, id: string, cols: number, rows: number) => ai.resize(id, cols, rows))
  handle('ai:stop', (_e, id: string) => ai.stop(id))
  ipcMain.on('ai:state', (_e, state) => ai.reportState(state))

  handle('term:open', () => terminals.open())
  handle('term:run', (e, id: string, command: string) => terminals.run(e.sender, id, command))
  handle('term:interrupt', (_e, id: string) => terminals.interrupt(id))
  handle('term:close', (_e, id: string) => terminals.close(id))

  const HELM_METHODS = [
    'version', 'listReleases', 'history', 'values', 'manifest', 'rollback', 'uninstall', 'upgrade', 'install',
    'repos', 'addRepo', 'removeRepo', 'updateRepos', 'searchCharts', 'chartValues'
  ] as const
  for (const m of HELM_METHODS) {
    handle(`helm:${m}`, (_e, ...args: unknown[]) => (helm[m] as (...a: unknown[]) => Promise<unknown>).apply(helm, args))
  }

  handle('shell:open', (_e, url: string) => {
    if (!/^https?:\/\//.test(url)) throw new Error('URL não permitida')
    return shell.openExternal(url)
  })
}

// O app se chamava Kubora: mantém a mesma pasta de dados para não perder os clusters importados.
app.setPath('userData', join(app.getPath('appData'), 'Kubora'))

app.whenReady().then(() => {
  kube = new KubeManager()
  streams = new StreamManager(() => kube.kc)
  helm = new HelmManager(() => kube.kc)
  terminals = new TerminalManager(() => kube.kc)
  ai = new AiTools(kube, () => mainWindow)
  history = new History(kube)
  history.start()
  eventLog = new EventLog(kube)
  eventLog.start()
  void ai.init()
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  eventLog?.stop()
  streams?.stopAll()
  terminals?.closeAll()
  ai?.dispose()
  history?.stop()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
