import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type * as k8s from '@kubernetes/client-node'
import type { WebContents } from 'electron'

interface Session {
  dir: string
  kubeconfig: string
  context: string
  cwd: string
  proc?: ChildProcess
}

/**
 * Terminal local "kubectl pronto": cada linha digitada roda como um comando separado no shell
 * do sistema, com KUBECONFIG apontando para uma cópia temporária do contexto ativo. Não usa PTY
 * (que exigiria módulo nativo), então programas de tela cheia não funcionam; kubectl, helm e
 * comandos comuns sim. "cd" é tratado aqui para que o diretório persista entre comandos.
 */
export class TerminalManager {
  private sessions = new Map<string, Session>()
  private readonly kc: () => k8s.KubeConfig

  constructor(kc: () => k8s.KubeConfig) {
    this.kc = kc
  }

  open(): { id: string; context: string; cwd: string } {
    const kc = this.kc()
    const id = randomUUID()
    const dir = join(tmpdir(), `kubora-term-${id}`)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const kubeconfig = join(dir, 'kubeconfig')
    writeFileSync(kubeconfig, kc.exportConfig(), { mode: 0o600 })
    const session = { dir, kubeconfig, context: kc.getCurrentContext(), cwd: homedir() }
    this.sessions.set(id, session)
    return { id, context: session.context, cwd: session.cwd }
  }

  run(sender: WebContents, id: string, command: string): void {
    const s = this.sessions.get(id)
    if (!s) throw new Error('Sessão de terminal encerrada')
    if (s.proc) throw new Error('Ainda há um comando em execução (Ctrl+C para interromper)')
    const send = (chunk: string) => !sender.isDestroyed() && sender.send('term:data', id, chunk)
    const done = (code: number | null) => !sender.isDestroyed() && sender.send('term:exit', id, code, s.cwd)

    const cd = /^\s*cd(?:\s+(.*))?\s*$/i.exec(command)
    if (cd) {
      const target = (cd[1] ?? '').trim().replace(/^["']|["']$/g, '') || homedir()
      const next = resolve(s.cwd, target.replace(/^~(?=$|[\\/])/, homedir()))
      if (existsSync(next) && statSync(next).isDirectory()) s.cwd = next
      else send(`cd: diretório não encontrado: ${target}\r\n`)
      done(0)
      return
    }

    const env = { ...process.env, KUBECONFIG: s.kubeconfig, TERM: 'dumb', NO_COLOR: undefined }
    const proc =
      process.platform === 'win32'
        ? spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`], {
            cwd: s.cwd, env, windowsHide: true
          })
        : spawn(process.env.SHELL || '/bin/sh', ['-lc', command], { cwd: s.cwd, env })
    s.proc = proc
    const crlf = (b: Buffer) => b.toString('utf8').replace(/\r?\n/g, '\r\n')
    proc.stdout?.on('data', (b: Buffer) => send(crlf(b)))
    proc.stderr?.on('data', (b: Buffer) => send(`\x1b[31m${crlf(b)}\x1b[0m`))
    proc.on('error', (err) => {
      send(`\x1b[31m${err.message}\x1b[0m\r\n`)
      s.proc = undefined
      done(1)
    })
    proc.on('close', (code) => {
      s.proc = undefined
      done(code)
    })
  }

  /** Ctrl+C: encerra o comando em execução (e os filhos dele, no Windows). */
  interrupt(id: string): void {
    const p = this.sessions.get(id)?.proc
    if (!p?.pid) return
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { windowsHide: true })
    else p.kill('SIGINT')
  }

  close(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    this.interrupt(id)
    rmSync(s.dir, { recursive: true, force: true })
    this.sessions.delete(id)
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id)
  }
}
