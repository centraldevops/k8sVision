import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { KubeApi } from '@shared/api'

function subscribe<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]) => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: KubeApi = {
  listContexts: () => ipcRenderer.invoke('contexts:list'),
  useContext: (id) => ipcRenderer.invoke('contexts:use', id),
  pickKubeconfigFile: () => ipcRenderer.invoke('kubeconfig:pickFile'),
  inspectKubeconfig: (text) => ipcRenderer.invoke('kubeconfig:inspect', text),
  importKubeconfig: (text, opts) => ipcRenderer.invoke('kubeconfig:import', text, opts),
  removeKubeconfigSource: (id) => ipcRenderer.invoke('kubeconfig:remove', id),
  renameKubeconfigSource: (id, label) => ipcRenderer.invoke('kubeconfig:rename', id, label),
  getSystemKubeconfig: () => ipcRenderer.invoke('kubeconfig:systemGet'),
  setSystemKubeconfig: (enabled) => ipcRenderer.invoke('kubeconfig:systemSet', enabled),

  listNamespaces: () => ipcRenderer.invoke('ns:list'),
  list: (apiVersion, kind, namespace) => ipcRenderer.invoke('res:list', apiVersion, kind, namespace),
  get: (ref) => ipcRenderer.invoke('res:get', ref),
  getYaml: (ref) => ipcRenderer.invoke('res:yaml', ref),
  applyYaml: (yaml) => ipcRenderer.invoke('res:apply', yaml),
  createYaml: (yaml, ns) => ipcRenderer.invoke('res:create', yaml, ns),
  remove: (ref) => ipcRenderer.invoke('res:delete', ref),
  scale: (ref, replicas) => ipcRenderer.invoke('res:scale', ref, replicas),
  restart: (ref) => ipcRenderer.invoke('res:restart', ref),
  setSuspend: (ref, suspend) => ipcRenderer.invoke('res:suspend', ref, suspend),
  triggerCronJob: (ref) => ipcRenderer.invoke('res:trigger', ref),
  cordon: (node, value) => ipcRenderer.invoke('res:cordon', node, value),
  drain: (node) => ipcRenderer.invoke('res:drain', node),
  nodeMetrics: () => ipcRenderer.invoke('cluster:nodeMetrics'),
  inspectNodeMemory: (node, image) => ipcRenderer.invoke('node:inspectMemory', node, image),
  eventsFor: (ref) => ipcRenderer.invoke('res:events', ref),
  podTcp: (ns, pod, containers) => ipcRenderer.invoke('pod:tcp', ns, pod, containers),
  eventLogConfig: () => ipcRenderer.invoke('events:config'),
  setEventLogConfig: (next) => ipcRenderer.invoke('events:setConfig', next),
  clearEventLog: () => ipcRenderer.invoke('events:clear'),
  openEventLogDir: () => ipcRenderer.invoke('events:openDir'),
  pickEventLogDir: () => ipcRenderer.invoke('events:pickDir'),

  overview: () => ipcRenderer.invoke('cluster:overview'),
  capacity: () => ipcRenderer.invoke('cluster:capacity'),
  history: () => ipcRenderer.invoke('cluster:history'),
  workloads: () => ipcRenderer.invoke('cluster:workloads'),
  security: () => ipcRenderer.invoke('cluster:security'),
  applications: () => ipcRenderer.invoke('apps:list'),
  appMetrics: (app) => ipcRenderer.invoke('apps:metrics', app),
  podMetrics: (ns) => ipcRenderer.invoke('cluster:podMetrics', ns),
  podHistory: (namespace, pod, hours, container) => ipcRenderer.invoke('pod:history', namespace, pod, hours, container),
  serviceTraffic: (services) => ipcRenderer.invoke('traffic:services', services),
  exportPng: (rect, suggestedName) => ipcRenderer.invoke('diagram:exportPng', rect, suggestedName),

  startLogs: (opts) => ipcRenderer.invoke('logs:start', opts),
  stopLogs: (id) => ipcRenderer.invoke('logs:stop', id),
  onLogs: (cb) => subscribe('logs:data', cb),
  onLogsEnd: (cb) => subscribe('logs:end', cb),

  startExec: (opts) => ipcRenderer.invoke('exec:start', opts),
  writeExec: (id, data) => ipcRenderer.send('exec:write', id, data),
  resizeExec: (id, cols, rows) => ipcRenderer.send('exec:resize', id, cols, rows),
  stopExec: (id) => ipcRenderer.invoke('exec:stop', id),
  startNodeShell: (opts) => ipcRenderer.invoke('exec:nodeShell', opts),
  podsOnNode: (node) => ipcRenderer.invoke('res:podsOnNode', node),
  onExecData: (cb) => subscribe('exec:data', cb),
  onExecExit: (cb) => subscribe('exec:exit', cb),

  startPortForward: (opts) => ipcRenderer.invoke('pf:start', opts),
  startServicePortForward: (opts) => ipcRenderer.invoke('pf:startService', opts),
  stopPortForward: (id) => ipcRenderer.invoke('pf:stop', id),
  listPortForwards: () => ipcRenderer.invoke('pf:list'),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    setTool: (selected, custom) => ipcRenderer.invoke('ai:setTool', selected, custom),
    setMcp: (enabled) => ipcRenderer.invoke('ai:setMcp', enabled),
    mcpConfig: () => ipcRenderer.invoke('ai:mcpConfig'),
    install: (id) => ipcRenderer.invoke('ai:install', id),
    onInstallLog: (cb) => subscribe('ai:installLog', cb),
    launch: (opts) => ipcRenderer.invoke('ai:launch', opts),
    write: (id, data) => ipcRenderer.send('ai:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('ai:resize', id, cols, rows),
    stop: (id) => ipcRenderer.invoke('ai:stop', id),
    onData: (cb) => subscribe('ai:data', cb),
    onExit: (cb) => subscribe('ai:exit', cb),
    reportState: (state) => ipcRenderer.send('ai:state', state),
    onNavigate: (cb) => subscribe('ai:navigate', cb)
  },
  terminal: {
    open: () => ipcRenderer.invoke('term:open'),
    run: (id, command) => ipcRenderer.invoke('term:run', id, command),
    interrupt: (id) => ipcRenderer.invoke('term:interrupt', id),
    close: (id) => ipcRenderer.invoke('term:close', id),
    onData: (cb) => subscribe('term:data', cb),
    onExit: (cb) => subscribe('term:exit', cb)
  },
  helm: {
    version: () => ipcRenderer.invoke('helm:version'),
    listReleases: (ns) => ipcRenderer.invoke('helm:listReleases', ns),
    history: (name, ns) => ipcRenderer.invoke('helm:history', name, ns),
    values: (name, ns, all) => ipcRenderer.invoke('helm:values', name, ns, all),
    manifest: (name, ns) => ipcRenderer.invoke('helm:manifest', name, ns),
    rollback: (name, ns, rev) => ipcRenderer.invoke('helm:rollback', name, ns, rev),
    uninstall: (name, ns) => ipcRenderer.invoke('helm:uninstall', name, ns),
    upgrade: (opts) => ipcRenderer.invoke('helm:upgrade', opts),
    install: (opts) => ipcRenderer.invoke('helm:install', opts),
    repos: () => ipcRenderer.invoke('helm:repos'),
    addRepo: (name, url) => ipcRenderer.invoke('helm:addRepo', name, url),
    removeRepo: (name) => ipcRenderer.invoke('helm:removeRepo', name),
    updateRepos: () => ipcRenderer.invoke('helm:updateRepos'),
    searchCharts: (q, all) => ipcRenderer.invoke('helm:searchCharts', q, all),
    chartValues: (chart, version) => ipcRenderer.invoke('helm:chartValues', chart, version)
  }
}

contextBridge.exposeInMainWorld('kube', api)
