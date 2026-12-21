import type { KubeManager } from './kube'
import type { HistorySample } from '@shared/api'

const INTERVAL = 30_000
const WINDOW = 60 * 60_000

/**
 * Amostra o uso do cluster ativo a cada 30 s e guarda a última hora, por cluster.
 * É a fonte da linha do tempo e dos minigráficos da Visão geral: nada é inventado,
 * o histórico começa quando o app abre o cluster.
 */
export class History {
  private samples = new Map<string, HistorySample[]>()
  private timer?: NodeJS.Timeout
  private busy = false

  constructor(private readonly kube: KubeManager) {}

  start(): void {
    if (this.timer) return
    void this.tick()
    this.timer = setInterval(() => void this.tick(), INTERVAL)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  get(): HistorySample[] {
    const key = this.kube.currentKey()
    return key ? (this.samples.get(key) ?? []) : []
  }

  /** Coleta uma amostra agora (ex.: ao trocar de cluster) sem esperar o intervalo. */
  async tick(): Promise<void> {
    const key = this.kube.currentKey()
    if (!key || this.busy) return
    this.busy = true
    try {
      const [nodes, pods] = await Promise.all([this.kube.nodeMetrics(), this.kube.runningPods().catch(() => undefined)])
      if (!nodes.length && pods == null) return
      const sample: HistorySample = {
        t: Date.now(),
        cpu: nodes.reduce((a, n) => a + n.cpu, 0),
        memory: nodes.reduce((a, n) => a + n.memory, 0),
        pods,
        nodes: Object.fromEntries(nodes.map((n) => [n.name, { cpu: n.cpu, memory: n.memory }]))
      }
      const list = (this.samples.get(key) ?? []).filter((s) => s.t > sample.t - WINDOW)
      list.push(sample)
      this.samples.set(key, list)
    } catch {
      /* cluster fora do ar: tenta de novo no próximo ciclo */
    } finally {
      this.busy = false
    }
  }
}
