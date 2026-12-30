import { randomUUID } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { PassThrough, Writable } from 'node:stream'
import * as k8s from '@kubernetes/client-node'
import { resolveNodeImage } from './nodeimage'
import type { WebContents } from 'electron'
import type { PortForwardInfo } from '@shared/api'
import { errorMessage } from './kube'

/** Writable que repassa os dados ao renderer e informa o tamanho do terminal (para o TTY remoto). */
class TerminalOutput extends Writable {
  columns: number
  rows: number
  constructor(private send: (chunk: string) => void, cols: number, rows: number) {
    super()
    this.columns = cols
    this.rows = rows
  }
  _write(chunk: Buffer, _enc: BufferEncoding, cb: () => void): void {
    this.send(chunk.toString('utf8'))
    cb()
  }
  resize(cols: number, rows: number): void {
    this.columns = cols
    this.rows = rows
    this.emit('resize')
  }
}

interface ExecSession {
  stdin: PassThrough
  stdout: TerminalOutput
  ws?: { close(): void }
}

interface Forward {
  info: PortForwardInfo
  server: Server
  sockets: Set<Socket>
}

export class StreamManager {
  private logs = new Map<string, AbortController>()
  private execs = new Map<string, ExecSession>()
  private forwards = new Map<string, Forward>()

  constructor(private getKc: () => k8s.KubeConfig) {}

  /**
   * Abre o stream de logs. O id vem do renderer, que já escuta esse id antes da chamada:
   * assim as primeiras linhas (o "tail") não se perdem enquanto a resposta da IPC volta.
   */
  async startLogs(
    sender: WebContents,
    opts: { id?: string; namespace: string; pod: string; container: string; tailLines?: number; previous?: boolean; timestamps?: boolean }
  ): Promise<string> {
    const id = opts.id ?? randomUUID()
    const stopped = () => this.stoppedLogs.has(id)
    const out = new Writable({
      write(chunk, _enc, cb) {
        if (!sender.isDestroyed() && !stopped()) sender.send('logs:data', id, chunk.toString('utf8'))
        cb()
      }
    })
    // Encerrar o stream de propósito gera AbortError: não é erro para mostrar.
    out.on('error', () => undefined)
    const done = (err?: unknown) => {
      this.logs.delete(id)
      const aborted = stopped() || (err as any)?.name === 'AbortError'
      this.stoppedLogs.delete(id)
      if (!sender.isDestroyed()) sender.send('logs:end', id, err && !aborted ? errorMessage(err) : undefined)
    }
    const ctrl = await new k8s.Log(this.getKc()).log(opts.namespace, opts.pod, opts.container, out, done, {
      follow: !opts.previous,
      tailLines: opts.tailLines ?? 500,
      previous: opts.previous,
      timestamps: opts.timestamps
    })
    // A tela pode ter fechado enquanto o stream abria.
    if (stopped()) {
      this.abortQuietly(ctrl)
      return id
    }
    this.logs.set(id, ctrl)
    return id
  }

  private stoppedLogs = new Set<string>()

  private abortQuietly(ctrl: AbortController): void {
    try {
      ctrl.abort()
    } catch {
      // Em versões recentes do Node, abort() pode relançar o AbortError de quem escuta o sinal.
    }
  }

  stopLogs(id: string): void {
    this.stoppedLogs.add(id)
    const ctrl = this.logs.get(id)
    this.logs.delete(id)
    if (ctrl) this.abortQuietly(ctrl)
    // Limpa a marca depois de um tempo, caso o stream nunca tenha chegado a abrir.
    setTimeout(() => this.stoppedLogs.delete(id), 60_000)
  }

  async startExec(
    sender: WebContents,
    opts: { id?: string; namespace: string; pod: string; container: string; cols: number; rows: number; command?: string[] }
  ): Promise<string> {
    const id = opts.id ?? randomUUID()
    const send = (chunk: string) => {
      if (!sender.isDestroyed()) sender.send('exec:data', id, chunk)
    }
    const stdin = new PassThrough()
    const stdout = new TerminalOutput(send, opts.cols, opts.rows)
    const session: ExecSession = { stdin, stdout }
    this.execs.set(id, session)
    // Usa bash quando existir; senão, sh.
    const command = opts.command ?? ['/bin/sh', '-c', 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi']
    const ws = await new k8s.Exec(this.getKc()).exec(
      opts.namespace, opts.pod, opts.container, command, stdout, stdout, stdin, true,
      (status) => {
        const reason = status.status === 'Success' ? undefined : status.message
        if (!sender.isDestroyed()) sender.send('exec:exit', id, reason)
        this.execs.delete(id)
        this.removeNodeShellPod(id)
      }
    )
    session.ws = ws
    // A tela foi fechada enquanto a conexão abria.
    if (!this.execs.has(id)) {
      ws.close()
      this.removeNodeShellPod(id)
      return id
    }
    ws.on('close', () => {
      if (this.execs.has(id)) {
        this.execs.delete(id)
        if (!sender.isDestroyed()) sender.send('exec:exit', id)
      }
      this.removeNodeShellPod(id)
    })
    return id
  }

  writeExec(id: string, data: string): void {
    this.execs.get(id)?.stdin.write(data)
  }

  resizeExec(id: string, cols: number, rows: number): void {
    this.execs.get(id)?.stdout.resize(cols, rows)
  }

  stopExec(id: string): void {
    const s = this.execs.get(id)
    this.removeNodeShellPod(id)
    if (!s) return
    s.stdin.end()
    s.ws?.close()
    this.execs.delete(id)
  }

  /** Pods auxiliares de shell no nó, por id de sessão; guardam o KubeConfig do cluster onde foram criados. */
  private nodeShellPods = new Map<string, { namespace: string; name: string; kc: k8s.KubeConfig; created: boolean; cancelled: boolean }>()

  /**
   * Shell no nó: cria um pod privilegiado (hostPID/hostNetwork) preso ao nó, entra no
   * namespace do processo 1 do host com nsenter e apaga o pod quando a sessão termina.
   */
  async startNodeShell(
    sender: WebContents,
    opts: { id?: string; node: string; image: string; cols: number; rows: number }
  ): Promise<string> {
    const id = opts.id ?? randomUUID()
    const kc = this.getKc()
    const core = kc.makeApiClient(k8s.CoreV1Api)
    const namespace = 'kube-system'
    const name = `k8svision-node-shell-${id.slice(0, 8)}`
    // Marca a sessão já agora: se a tela fechar durante a espera, o pod é apagado.
    const record = { namespace, name, kc, created: false, cancelled: false }
    this.nodeShellPods.set(id, record)
    try {
      const image = await resolveNodeImage(kc, opts.node, opts.image)
      await core.createNamespacedPod({
        namespace,
        body: {
          apiVersion: 'v1',
          kind: 'Pod',
          metadata: { name, namespace, labels: { 'app.kubernetes.io/managed-by': 'k8svision', 'k8svision/node-shell': 'true' } },
          spec: {
            nodeName: opts.node,
            hostPID: true,
            hostNetwork: true,
            hostIPC: true,
            restartPolicy: 'Never',
            terminationGracePeriodSeconds: 0,
            // Se o app fechar sem apagar o pod, ele se encerra sozinho em 4 horas.
            activeDeadlineSeconds: 4 * 3600,
            tolerations: [{ operator: 'Exists' }],
            containers: [
              { name: 'shell', image, command: ['sleep', '14400'], stdin: true, tty: true, securityContext: { privileged: true } }
            ]
          }
        }
      })
    } catch (err) {
      this.nodeShellPods.delete(id)
      throw err
    }
    record.created = true
    // A sessão foi encerrada enquanto o pod era criado: apaga agora.
    if (record.cancelled) {
      this.removeNodeShellPod(id)
      return id
    }
    try {
      const deadline = Date.now() + 120_000
      for (;;) {
        if (record.cancelled || !this.nodeShellPods.has(id)) return id // a tela foi fechada
        const pod = await core.readNamespacedPod({ namespace, name })
        if (pod.status?.phase === 'Running') break
        const waiting = pod.status?.containerStatuses?.[0]?.state?.waiting
        if (waiting && /ErrImagePull|ImagePullBackOff|InvalidImageName|CreateContainerError/.test(waiting.reason ?? '')) {
          throw new Error(`O pod não iniciou: ${waiting.reason}${waiting.message ? ` (${waiting.message})` : ''}. Em Preferências › Shell do nó, informe uma imagem com "nsenter" que o cluster consiga baixar (do registro interno, por exemplo).`)
        }
        if (pod.status?.phase === 'Failed' || pod.status?.phase === 'Succeeded') throw new Error(`O pod terminou (${pod.status?.phase}).`)
        if (Date.now() > deadline) throw new Error('O pod não ficou pronto em 2 minutos.')
        await new Promise((r) => setTimeout(r, 1000))
      }
      await this.startExec(sender, {
        id,
        namespace,
        pod: name,
        container: 'shell',
        cols: opts.cols,
        rows: opts.rows,
        command: ['nsenter', '-t', '1', '-m', '-u', '-i', '-n', '-p', '--', 'sh', '-c', 'export TERM=xterm-256color; if command -v bash >/dev/null 2>&1; then export SHELL=/bin/bash; exec bash -l; else export SHELL=/bin/sh; exec sh -l; fi']
      })
      return id
    } catch (err) {
      this.removeNodeShellPod(id)
      throw err
    }
  }

  private removeNodeShellPod(id: string): void {
    const p = this.nodeShellPods.get(id)
    if (!p) return
    p.cancelled = true
    // Ainda sendo criado: quem cria apaga assim que a criação terminar.
    if (!p.created) return
    this.nodeShellPods.delete(id)
    p.kc
      .makeApiClient(k8s.CoreV1Api)
      .deleteNamespacedPod({ namespace: p.namespace, name: p.name, gracePeriodSeconds: 0 })
      .catch((err) => console.error('Não foi possível apagar o pod de shell do nó:', errorMessage(err)))
  }

  async startPortForward(opts: { namespace: string; pod: string; remotePort: number; localPort?: number }): Promise<PortForwardInfo> {
    const pf = new k8s.PortForward(this.getKc())
    const sockets = new Set<Socket>()
    const server = createServer((socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      pf.portForward(opts.namespace, opts.pod, [opts.remotePort], socket, null, socket).catch((err) => {
        console.error('port-forward:', errorMessage(err))
        socket.destroy()
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(opts.localPort ?? 0, '127.0.0.1', () => resolve())
    })
    const address = server.address()
    const info: PortForwardInfo = {
      id: randomUUID(),
      namespace: opts.namespace,
      pod: opts.pod,
      remotePort: opts.remotePort,
      localPort: typeof address === 'object' && address ? address.port : opts.localPort ?? 0
    }
    this.forwards.set(info.id, { info, server, sockets })
    return info
  }

  async startServicePortForward(opts: { namespace: string; service: string; port: number; localPort?: number }): Promise<PortForwardInfo> {
    const kc = this.getKc()
    const core = kc.makeApiClient(k8s.CoreV1Api)
    const svc = await core.readNamespacedService({ name: opts.service, namespace: opts.namespace })
    const sp = svc.spec?.ports?.find((p) => p.port === opts.port)
    if (!sp) throw new Error(`O Service ${opts.service} não tem a porta ${opts.port}.`)
    const selector = svc.spec?.selector
    if (!selector || !Object.keys(selector).length) {
      throw new Error(`O Service ${opts.service} não tem selector (aponta para endpoints manuais), então não há pod para encaminhar.`)
    }
    const labelSelector = Object.entries(selector)
      .map(([k, v]) => `${k}=${v}`)
      .join(',')
    // Escolhe um pod pronto e resolve a targetPort (número ou nome da porta do contêiner).
    const resolve = async (): Promise<{ pod: string; port: number }> => {
      const pods = await core.listNamespacedPod({ namespace: opts.namespace, labelSelector })
      const ready = pods.items.filter(
        (p) => p.status?.phase === 'Running' && !p.metadata?.deletionTimestamp && p.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True')
      )
      const pod = ready[0]
      if (!pod) throw new Error(`Nenhum pod pronto atrás do Service ${opts.service}.`)
      const tp = sp.targetPort ?? sp.port
      let port = typeof tp === 'number' ? tp : Number(tp)
      if (!Number.isFinite(port)) {
        port = (pod.spec?.containers ?? []).flatMap((c) => c.ports ?? []).find((p) => p.name === tp)?.containerPort ?? NaN
        if (!Number.isFinite(port)) throw new Error(`A porta "${tp}" não existe nos contêineres do pod ${pod.metadata!.name}.`)
      }
      return { pod: pod.metadata!.name!, port }
    }
    let target = await resolve()
    let resolvedAt = Date.now()
    const pf = new k8s.PortForward(kc)
    const sockets = new Set<Socket>()
    const info: PortForwardInfo = {
      id: randomUUID(),
      namespace: opts.namespace,
      pod: target.pod,
      remotePort: target.port,
      localPort: 0,
      service: opts.service,
      servicePort: opts.port
    }
    const server = createServer((socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      void (async () => {
        try {
          // Reescolhe o pod a cada 30 s ou quando o anterior falhar (rollout, reinício).
          if (Date.now() - resolvedAt > 30_000) {
            target = await resolve()
            resolvedAt = Date.now()
            info.pod = target.pod
            info.remotePort = target.port
          }
          await pf.portForward(opts.namespace, target.pod, [target.port], socket, null, socket)
        } catch (err) {
          console.error('port-forward do service:', errorMessage(err))
          resolvedAt = 0
          socket.destroy()
        }
      })()
    })
    await new Promise<void>((res, rej) => {
      server.once('error', rej)
      server.listen(opts.localPort ?? 0, '127.0.0.1', () => res())
    })
    const address = server.address()
    info.localPort = typeof address === 'object' && address ? address.port : opts.localPort ?? 0
    this.forwards.set(info.id, { info, server, sockets })
    return info
  }

  stopPortForward(id: string): void {
    const f = this.forwards.get(id)
    if (!f) return
    for (const s of f.sockets) s.destroy()
    f.server.close()
    this.forwards.delete(id)
  }

  listPortForwards(): PortForwardInfo[] {
    return [...this.forwards.values()].map((f) => f.info)
  }

  /** Encerra tudo ao trocar de cluster ou fechar o app. */
  stopAll(): void {
    for (const id of [...this.logs.keys()]) this.stopLogs(id)
    for (const id of [...this.execs.keys()]) this.stopExec(id)
    for (const id of [...this.nodeShellPods.keys()]) this.removeNodeShellPod(id)
    for (const id of [...this.forwards.keys()]) this.stopPortForward(id)
  }
}
