import { app } from 'electron'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { EventLogConfig, ResourceRef } from '@shared/api'
import type { KubeObject } from '@shared/resources'
import type { KubeManager } from './kube'
import { loadSettings, saveSettings } from './settings'

const INTERVAL = 60_000
export const EVENT_LOG_DAYS = [1, 3, 7, 15, 30, 90]
const DEFAULT_DAYS = 7
/** Teto por cluster, para o arquivo não crescer sem limite em clusters muito agitados. */
const MAX = 30_000

/** Evento guardado no computador: só o que a aba Eventos e o Describe mostram. */
interface Saved {
  uid: string
  type?: string
  reason?: string
  message?: string
  count?: number
  first?: string
  last?: string
  from?: string
  obj: { kind?: string; name?: string; namespace?: string }
}

const timeOf = (e: KubeObject) => e.lastTimestamp ?? e.eventTime ?? e.series?.lastObservedTime ?? e.metadata?.creationTimestamp

/** Confere se dá para criar e gravar arquivos na pasta. */
function writable(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true })
    const probe = join(dir, '.gravavel')
    writeFileSync(probe, '')
    rmSync(probe, { force: true })
    return true
  } catch {
    return false
  }
}

/**
 * Histórico de eventos. O Kubernetes apaga eventos depois de cerca de 1 hora; com o histórico ligado
 * em Preferências, o app lê os eventos do cluster ativo a cada minuto e guarda, por cluster, os dos
 * últimos dias na pasta escolhida. Ao pedir os eventos de um objeto, os que já sumiram do cluster
 * voltam marcados como guardados pelo K8sVision.
 */
export class EventLog {
  private store = new Map<string, Map<string, Saved>>()
  private timer?: NodeJS.Timeout
  private busy = false
  private dirty = new Set<string>()

  constructor(private readonly kube: KubeManager) {}

  start(): void {
    if (this.timer) return
    void this.tick()
    this.timer = setInterval(() => void this.tick(), INTERVAL)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.flush()
  }

  /**
   * Pasta sugerida: "dados\eventos" dentro da pasta onde o K8sVision foi instalado (o instalador
   * mantém "dados" ao atualizar). Em desenvolvimento, a pasta de dados do app.
   */
  suggested(): string {
    return app.isPackaged ? join(dirname(app.getPath('exe')), 'dados', 'eventos') : join(app.getPath('userData'), 'events')
  }

  private settings() {
    const s = loadSettings().eventLog ?? {}
    return { enabled: !!s.enabled, dir: s.dir || this.suggested(), days: s.days ?? DEFAULT_DAYS, custom: !!s.dir }
  }

  private dir() {
    return this.settings().dir
  }

  private file(key: string, dir = this.dir()) {
    return join(dir, createHash('sha1').update(key).digest('hex').slice(0, 16) + '.json')
  }

  private load(key: string): Map<string, Saved> {
    let m = this.store.get(key)
    if (m) return m
    m = new Map()
    try {
      const f = this.file(key)
      if (existsSync(f)) for (const e of JSON.parse(readFileSync(f, 'utf8')) as Saved[]) m.set(e.uid, e)
    } catch {
      /* arquivo corrompido: começa de novo */
    }
    this.store.set(key, m)
    return m
  }

  flush(): void {
    const dir = this.dir()
    for (const key of this.dirty) {
      try {
        mkdirSync(dir, { recursive: true })
        writeFileSync(this.file(key, dir), JSON.stringify([...(this.store.get(key)?.values() ?? [])]))
      } catch {
        /* sem permissão de gravação: Preferências mostra o problema */
      }
    }
    this.dirty.clear()
  }

  /** Arquivos do histórico na pasta (um por cluster). */
  private files(dir = this.dir()): string[] {
    try {
      return readdirSync(dir).filter((f) => /^[0-9a-f]{16}\.json$/.test(f))
    } catch {
      return []
    }
  }

  /** Estado para a tela de Preferências. */
  config(): EventLogConfig {
    const s = this.settings()
    const files = this.files(s.dir)
    let bytes = 0
    let events = 0
    for (const f of files) {
      try {
        bytes += statSync(join(s.dir, f)).size
      } catch {
        /* ignorado */
      }
    }
    for (const m of this.store.values()) events += m.size
    return {
      enabled: s.enabled,
      dir: s.dir,
      suggested: this.suggested(),
      custom: s.custom,
      days: s.days,
      dayOptions: EVENT_LOG_DAYS,
      writable: writable(s.dir),
      clusters: files.length,
      bytes,
      eventsLoaded: events,
      packaged: app.isPackaged
    }
  }

  /**
   * Muda a configuração. Ao trocar de pasta, o histórico já guardado é copiado para a nova e
   * removido da antiga; se a nova não aceitar gravação, nada muda.
   */
  setConfig(next: { enabled?: boolean; dir?: string | null; days?: number }): EventLogConfig {
    const all = loadSettings()
    const cur = all.eventLog ?? {}
    const oldDir = this.dir()
    const upd = { ...cur }
    if (next.enabled !== undefined) upd.enabled = next.enabled
    if (next.days !== undefined) {
      if (!EVENT_LOG_DAYS.includes(next.days)) throw new Error('Período inválido.')
      upd.days = next.days
    }
    if (next.dir !== undefined) {
      const target = next.dir || this.suggested()
      if (target !== oldDir) {
        if (!writable(target)) throw new Error(`Não foi possível gravar em ${target}. Escolha outra pasta.`)
        this.flush()
        for (const f of this.files(oldDir)) {
          copyFileSync(join(oldDir, f), join(target, f))
          rmSync(join(oldDir, f), { force: true })
        }
        this.store.clear()
      }
      upd.dir = next.dir || undefined
    }
    saveSettings({ ...all, eventLog: upd })
    if (upd.enabled) void this.tick()
    return this.config()
  }

  /** Apaga todo o histórico guardado na pasta atual. */
  clear(): EventLogConfig {
    for (const f of this.files()) rmSync(join(this.dir(), f), { force: true })
    this.store.clear()
    this.dirty.clear()
    return this.config()
  }

  /** Lê os eventos do cluster ativo agora e atualiza o histórico. */
  async tick(): Promise<void> {
    const s = this.settings()
    const key = this.kube.currentKey()
    if (!s.enabled || !key || this.busy) return
    this.busy = true
    try {
      const events = await this.kube.allEvents()
      const m = this.load(key)
      for (const e of events) {
        const uid = e.metadata?.uid
        if (!uid) continue
        const io = e.involvedObject ?? e.regarding ?? {}
        m.set(uid, {
          uid,
          type: e.type,
          reason: e.reason,
          message: e.message ?? e.note,
          count: e.count ?? e.series?.count,
          first: e.firstTimestamp ?? e.eventTime ?? e.metadata?.creationTimestamp,
          last: timeOf(e),
          from: e.source?.component ?? e.reportingComponent ?? e.reportingController,
          obj: { kind: io.kind, name: io.name, namespace: io.namespace }
        })
      }
      // Apaga os que passaram do período e mantém o teto, ficando com os mais recentes.
      const cut = Date.now() - s.days * 24 * 3600_000
      for (const [uid, e] of m) if (!e.last || Date.parse(e.last) < cut) m.delete(uid)
      if (m.size > MAX) {
        const old = [...m.values()].sort((a, b) => Date.parse(a.last ?? '') - Date.parse(b.last ?? '')).slice(0, m.size - MAX)
        for (const e of old) m.delete(e.uid)
      }
      this.dirty.add(key)
      this.flush()
    } catch {
      /* cluster fora do ar ou sem permissão para listar eventos: tenta no próximo ciclo */
    } finally {
      this.busy = false
    }
  }

  /** Junta aos eventos vivos do objeto os guardados que já sumiram do cluster. */
  merge(ref: ResourceRef, live: KubeObject[]): KubeObject[] {
    const key = this.kube.currentKey()
    if (!key || !this.settings().enabled) return live
    const have = new Set(live.map((e) => e.metadata?.uid))
    const saved = [...this.load(key).values()].filter(
      (e) => !have.has(e.uid) && e.obj.kind === ref.kind && e.obj.name === ref.name && (!ref.namespace || e.obj.namespace === ref.namespace)
    )
    const back = saved.map(
      (e) =>
        ({
          apiVersion: 'v1',
          kind: 'Event',
          metadata: { uid: e.uid, name: e.uid, namespace: e.obj.namespace, creationTimestamp: e.first },
          type: e.type,
          reason: e.reason,
          message: e.message,
          count: e.count,
          firstTimestamp: e.first,
          lastTimestamp: e.last,
          source: e.from ? { component: e.from } : undefined,
          involvedObject: e.obj,
          k8svisionSaved: true
        }) as unknown as KubeObject
    )
    const t = (e: KubeObject) => Date.parse(timeOf(e) ?? '') || 0
    return [...live, ...back].sort((a, b) => t(b) - t(a))
  }
}
