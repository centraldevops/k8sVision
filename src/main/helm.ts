import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type * as k8s from '@kubernetes/client-node'
import type { HelmChart, HelmRelease, HelmRepo, HelmRevision } from '@shared/api'

/**
 * Integração com o Helm pela linha de comando (helm v3). Cada chamada recebe um kubeconfig
 * temporário só com o contexto ativo, gravado com permissão restrita e apagado em seguida.
 * Argumentos vão como lista (sem shell), então nomes digitados não viram comandos.
 */
export class HelmManager {
  private binary?: string
  private readonly kc: () => k8s.KubeConfig

  constructor(kc: () => k8s.KubeConfig) {
    this.kc = kc
  }

  private findBinary(): string {
    if (this.binary) return this.binary
    const exe = process.platform === 'win32' ? 'helm.exe' : 'helm'
    const dirs = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')
    const candidates = [
      ...dirs.map((d) => join(d, exe)),
      'C:\\ProgramData\\chocolatey\\bin\\helm.exe',
      '/usr/local/bin/helm',
      '/opt/homebrew/bin/helm'
    ]
    const found = candidates.find((p) => p && existsSync(p))
    if (!found) throw new Error('Helm não encontrado. Instale o Helm 3 (https://helm.sh) e reabra o K8sVision.')
    this.binary = found
    return found
  }

  private run(args: string[], opts: { cluster?: boolean; input?: { name: string; text: string } } = {}): Promise<string> {
    const dir = join(tmpdir(), `kubora-helm-${randomUUID()}`)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const full = [...args]
    try {
      if (opts.cluster !== false) {
        const kc = this.kc()
        const file = join(dir, 'kubeconfig')
        writeFileSync(file, kc.exportConfig(), { mode: 0o600 })
        full.push('--kubeconfig', file, '--kube-context', kc.getCurrentContext())
      }
      if (opts.input) {
        const file = join(dir, opts.input.name)
        writeFileSync(file, opts.input.text, { mode: 0o600 })
        full.push('-f', file)
      }
    } catch (err) {
      rmSync(dir, { recursive: true, force: true })
      throw err
    }
    return new Promise((resolve, reject) => {
      execFile(this.findBinary(), full, { timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
        rmSync(dir, { recursive: true, force: true })
        if (err) {
          const msg = (stderr || err.message).replace(/--kubeconfig\s+\S+/g, '').trim()
          reject(new Error(msg.replace(/^Error:\s*/i, 'Helm: ')))
        } else resolve(stdout)
      })
    })
  }

  private async json<T>(args: string[], opts?: Parameters<HelmManager['run']>[1]): Promise<T> {
    const out = await this.run([...args, '-o', 'json'], opts)
    return (out.trim() ? JSON.parse(out) : []) as T
  }

  async version(): Promise<string> {
    return (await this.run(['version', '--short'], { cluster: false })).trim()
  }

  async listReleases(namespace?: string): Promise<HelmRelease[]> {
    const ns = namespace ? ['-n', namespace] : ['-A']
    const list = await this.json<any[]>(['list', ...ns, '--all', '--max', '2000'])
    return list.map((r) => ({
      name: r.name,
      namespace: r.namespace,
      revision: Number(r.revision),
      updated: r.updated,
      status: r.status,
      chart: r.chart,
      appVersion: r.app_version
    }))
  }

  async history(name: string, namespace: string): Promise<HelmRevision[]> {
    const list = await this.json<any[]>(['history', name, '-n', namespace, '--max', '50'])
    return list
      .map((r) => ({
        revision: Number(r.revision),
        updated: r.updated,
        status: r.status,
        chart: r.chart,
        appVersion: r.app_version,
        description: r.description
      }))
      .sort((a, b) => b.revision - a.revision)
  }

  async values(name: string, namespace: string, all: boolean): Promise<string> {
    const out = await this.run(['get', 'values', name, '-n', namespace, '-o', 'yaml', ...(all ? ['--all'] : [])])
    return out.trim() === 'null' ? '' : out
  }

  async manifest(name: string, namespace: string): Promise<string> {
    return this.run(['get', 'manifest', name, '-n', namespace])
  }

  async rollback(name: string, namespace: string, revision: number): Promise<void> {
    await this.run(['rollback', name, String(revision), '-n', namespace, '--wait', '--timeout', '5m'])
  }

  async uninstall(name: string, namespace: string): Promise<void> {
    await this.run(['uninstall', name, '-n', namespace])
  }

  async upgrade(opts: { name: string; namespace: string; chart: string; version?: string; values: string }): Promise<void> {
    await this.run(
      ['upgrade', opts.name, opts.chart, '-n', opts.namespace, ...(opts.version ? ['--version', opts.version] : [])],
      { input: { name: 'values.yaml', text: opts.values || '{}' } }
    )
  }

  async install(opts: { name: string; namespace: string; chart: string; version?: string; values: string; createNamespace: boolean }): Promise<void> {
    await this.run(
      [
        'install', opts.name, opts.chart, '-n', opts.namespace,
        ...(opts.createNamespace ? ['--create-namespace'] : []),
        ...(opts.version ? ['--version', opts.version] : [])
      ],
      { input: { name: 'values.yaml', text: opts.values || '{}' } }
    )
  }

  async repos(): Promise<HelmRepo[]> {
    try {
      return await this.json<HelmRepo[]>(['repo', 'list'], { cluster: false })
    } catch (err) {
      // "no repositories to show" sai como erro no helm.
      if (/no repositories/i.test((err as Error).message)) return []
      throw err
    }
  }

  async addRepo(name: string, url: string): Promise<void> {
    if (!/^https?:\/\/|^oci:\/\//.test(url)) throw new Error('A URL do repositório deve começar com https://, http:// ou oci://')
    await this.run(['repo', 'add', name, url], { cluster: false })
  }

  async removeRepo(name: string): Promise<void> {
    await this.run(['repo', 'remove', name], { cluster: false })
  }

  async updateRepos(): Promise<void> {
    await this.run(['repo', 'update'], { cluster: false })
  }

  async searchCharts(query: string, allVersions = false): Promise<HelmChart[]> {
    const q = query.trim()
    const list = await this.json<any[]>(['search', 'repo', ...(q ? [q] : []), ...(allVersions ? ['--versions'] : [])], { cluster: false })
    return list.map((c) => ({ name: c.name, version: c.version, appVersion: c.app_version, description: c.description }))
  }

  async chartValues(chart: string, version?: string): Promise<string> {
    return this.run(['show', 'values', chart, ...(version ? ['--version', version] : [])], { cluster: false })
  }
}
