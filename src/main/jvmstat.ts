import { Writable } from 'node:stream'
import * as k8s from '@kubernetes/client-node'
import type { JvmSample } from '@shared/api'

/**
 * Métricas da JVM lidas dentro do pod, sem Prometheus.
 *
 * A JVM HotSpot publica seus contadores de desempenho em /tmp/hsperfdata_<usuário>/<pid>.
 * É esse arquivo que o jstat lê. O K8sVision faz o mesmo: copia o arquivo pelo exec do
 * Kubernetes e lê os contadores aqui, então funciona até em imagens só com JRE (sem jstat).
 */

/** Executa um comando no contêiner e devolve a saída padrão (binária). */
export function execCapture(kc: k8s.KubeConfig, ns: string, pod: string, container: string, cmd: string[], timeout = 10_000): Promise<Buffer> {
  const out: Buffer[] = []
  const err: Buffer[] = []
  const sink = (list: Buffer[]) =>
    new Writable({
      write(chunk, _enc, cb) {
        list.push(Buffer.from(chunk))
        cb()
      }
    })
  return new Promise((resolve, reject) => {
    let ws: { close(): void } | undefined
    const timer = setTimeout(() => {
      ws?.close()
      reject(new Error('tempo esgotado'))
    }, timeout)
    new k8s.Exec(kc)
      .exec(ns, pod, container, cmd, sink(out), sink(err), null, false, (status) => {
        clearTimeout(timer)
        if (status.status === 'Success') resolve(Buffer.concat(out))
        else reject(new Error(Buffer.concat(err).toString('utf8').trim() || status.message || 'falhou'))
      })
      .then((w) => (ws = w as unknown as { close(): void }))
      .catch((e) => {
        clearTimeout(timer)
        reject(e)
      })
  })
}

/** Lê o formato hsperfdata (PerfData v2 da HotSpot) e devolve os contadores numéricos e textos. */
export function parsePerfData(buf: Buffer): { longs: Map<string, number>; strings: Map<string, string> } {
  if (buf.length < 32 || buf.readUInt32BE(0) !== 0xcafec0c0) throw new Error('arquivo hsperfdata inválido')
  const le = buf[4] === 1
  const i32 = (o: number) => (le ? buf.readInt32LE(o) : buf.readInt32BE(o))
  const i64 = (o: number) => Number(le ? buf.readBigInt64LE(o) : buf.readBigInt64BE(o))
  const entryOffset = i32(24)
  const numEntries = i32(28)
  const longs = new Map<string, number>()
  const strings = new Map<string, string>()
  let off = entryOffset
  for (let n = 0; n < numEntries && off + 20 <= buf.length; n++) {
    const len = i32(off)
    if (len <= 0) break
    const nameOff = i32(off + 4)
    const vecLen = i32(off + 8)
    const type = String.fromCharCode(buf[off + 12])
    const dataOff = i32(off + 16)
    const nameEnd = buf.indexOf(0, off + nameOff)
    const name = buf.toString('utf8', off + nameOff, nameEnd)
    if (type === 'J' && vecLen === 0) longs.set(name, i64(off + dataOff))
    else if (type === 'B' && vecLen > 0) {
      const s = off + dataOff
      const e = buf.indexOf(0, s)
      strings.set(name, buf.toString('utf8', s, e < 0 || e > s + vecLen ? s + vecLen : e))
    }
    off += len
  }
  return { longs, strings }
}

/** Soma os contadores cujo nome bate com o padrão. */
const sumOf = (m: Map<string, number>, re: RegExp) => {
  let total = 0
  let found = false
  for (const [k, v] of m) if (re.test(k)) ((total += v), (found = true))
  return found ? total : undefined
}

const files = new Map<string, { path: string; at: number }>()

/** Encontra o arquivo hsperfdata da JVM no contêiner (guarda por 5 min). */
async function findPerfFile(kc: k8s.KubeConfig, ns: string, pod: string, container: string): Promise<string> {
  const key = `${ns}/${pod}/${container}`
  const hit = files.get(key)
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.path
  let listing: string
  try {
    listing = (
      await execCapture(kc, ns, pod, container, ['sh', '-c', 'for f in /tmp/hsperfdata_*/* /tmp/*/hsperfdata_*/*; do [ -f "$f" ] && echo "$f"; done; true'])
    ).toString('utf8')
  } catch (e) {
    const msg = String((e as Error).message ?? e)
    if (/executable file not found|no such file|not found/i.test(msg)) throw new Error('a imagem não tem shell (sh), então não dá para localizar a JVM dentro do contêiner')
    if (/forbidden/i.test(msg)) throw new Error('sem permissão de exec neste pod')
    throw new Error(msg.slice(0, 200))
  }
  const paths = listing
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => /\/\d+$/.test(s))
  if (!paths.length) {
    throw new Error(
      'a JVM não publica contadores de desempenho neste contêiner (sem /tmp/hsperfdata). Pode ser -XX:-UsePerfData, -XX:+PerfDisableSharedMem ou /tmp sem gravação.'
    )
  }
  // Mais de uma JVM: fica com a de maior PID (normalmente a aplicação, não um script de início).
  const path = paths.sort((a, b) => Number(b.split('/').pop()) - Number(a.split('/').pop()))[0]
  files.set(key, { path, at: Date.now() })
  return path
}

/** Lê uma amostra da JVM do pod. */
export async function readJvm(kc: k8s.KubeConfig, ns: string, pod: string, container: string): Promise<JvmSample> {
  const path = await findPerfFile(kc, ns, pod, container)
  let raw: Buffer
  try {
    raw = await execCapture(kc, ns, pod, container, ['cat', path])
  } catch (e) {
    files.delete(`${ns}/${pod}/${container}`)
    throw e
  }
  const { longs, strings } = parsePerfData(raw)
  const freq = longs.get('sun.os.hrt.frequency') || 1e9
  const gens = [...new Set([...longs.keys()].map((k) => /^sun\.gc\.generation\.(\d+)\./.exec(k)?.[1]).filter(Boolean))] as string[]
  const genUsed = (g: string) => sumOf(longs, new RegExp(`^sun\\.gc\\.generation\\.${g}\\.space\\.\\d+\\.used$`)) ?? 0
  const collectors = [...new Set([...longs.keys()].map((k) => /^sun\.gc\.collector\.(\d+)\./.exec(k)?.[1]).filter(Boolean))] as string[]
  const coll = (c: string) => ({
    name: strings.get(`sun.gc.collector.${c}.name`) ?? `coletor ${c}`,
    count: longs.get(`sun.gc.collector.${c}.invocations`) ?? 0,
    time: (longs.get(`sun.gc.collector.${c}.time`) ?? 0) / freq
  })
  // Heap máximo. No G1 as gerações não têm tamanho fixo: o maxCapacity de cada uma (jovem e
  // antiga) já é o heap máximo inteiro, então somar dobraria o valor. Nos coletores com gerações
  // de tamanho fixo (Parallel, Serial), o máximo é a soma das gerações.
  const gcPolicy = strings.get('sun.gc.policy.name')
  const g1 = /garbage.?first|g1/i.test(gcPolicy ?? '') || collectors.some((c) => /g1/i.test(strings.get(`sun.gc.collector.${c}.name`) ?? ''))
  const genMax = gens.map((g) => longs.get(`sun.gc.generation.${g}.maxCapacity`) ?? 0)
  const heapMax = g1 ? Math.max(0, ...genMax) : genMax.reduce((a, b) => a + b, 0)
  return {
    t: Date.now(),
    pod,
    heapUsed: sumOf(longs, /^sun\.gc\.generation\.\d+\.space\.\d+\.used$/) ?? 0,
    heapCommitted: sumOf(longs, /^sun\.gc\.generation\.\d+\.capacity$/) ?? 0,
    heapMax,
    young: gens.includes('0') ? genUsed('0') : undefined,
    old: gens.includes('1') ? genUsed('1') : undefined,
    metaspace: longs.get('sun.gc.metaspace.used'),
    threads: longs.get('java.threads.live'),
    collectors: collectors.map(coll),
    uptime: (longs.get('sun.os.hrt.ticks') ?? 0) / freq,
    javaVersion: strings.get('java.property.java.version') ?? strings.get('java.vm.specification.version'),
    vm: strings.get('java.property.java.vm.name') ?? strings.get('java.vm.name'),
    gcPolicy,
    // Só as opções de tamanho do heap: a linha de comando pode ter senhas em -D, que não são lidas.
    heapFlags: (strings.get('java.rt.vmArgs') ?? '').match(/-Xmx\S+|-Xms\S+|-XX:(?:Max|Initial|Min)RAMPercentage=\S+|-XX:MaxHeapSize=\S+|-XX:[+-]UseContainerSupport/g)?.join(' ')
  }
}

/** Histórico das amostras da JVM por aplicação (última hora), guardado pelo app. */
const jvmHistory = new Map<string, JvmSample[]>()

export async function sampleJvm(kc: k8s.KubeConfig, key: string, ns: string, pods: string[], container: string): Promise<JvmSample[]> {
  const list = (jvmHistory.get(key) ?? []).filter((s) => s.t > Date.now() - 3600_000)
  let last: unknown
  for (const pod of pods.slice(0, 3)) {
    try {
      list.push(await readJvm(kc, ns, pod, container))
      jvmHistory.set(key, list)
      return list
    } catch (e) {
      last = e
    }
  }
  throw last ?? new Error('nenhum pod')
}
