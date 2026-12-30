import { randomBytes } from 'node:crypto'
import * as k8s from '@kubernetes/client-node'
import type { NodeMemoryReport } from '@shared/api'
import { resolveNodeImage } from './nodeimage'

/**
 * Raio-x da memória de um nó: o que está fora dos pods. O metrics-server só traz o total do nó,
 * então o app cria um pod temporário e privilegiado no nó (como o Shell do nó), lê /proc/meminfo,
 * o RSS de cada processo e a memória de cada cgroup do host, e apaga o pod em seguida.
 * Só o nome do processo é lido (não a linha de comando), para não trazer senhas passadas por argumento.
 */
const SCRIPT = [
  "echo '##MEMINFO'; cat /proc/meminfo",
  "echo '##PS'",
  'for p in /proc/[0-9]*; do r=$(awk \'/^VmRSS/{print $2}\' $p/status 2>/dev/null); [ -n "$r" ] && [ "$r" -gt 0 ] && echo "$r ${p#/proc/} $(cat $p/comm 2>/dev/null)"; done | sort -rn | head -300',
  "echo '##CG'",
  'if [ -f /sys/fs/cgroup/cgroup.controllers ]; then for d in /sys/fs/cgroup/*.slice /sys/fs/cgroup/*.slice/*.service /sys/fs/cgroup/*.slice/*.scope; do [ -f $d/memory.current ] && echo "$(cat $d/memory.current) ${d#/sys/fs/cgroup/}"; done;' +
    ' else for d in /sys/fs/cgroup/memory/*.slice /sys/fs/cgroup/memory/*.slice/*.service /sys/fs/cgroup/memory/kubepods* /sys/fs/cgroup/memory/docker; do [ -f $d/memory.usage_in_bytes ] && echo "$(cat $d/memory.usage_in_bytes) ${d#/sys/fs/cgroup/memory/}"; done; fi',
  "echo '##END'"
].join('\n')

export async function inspectNodeMemory(kc: k8s.KubeConfig, node: string, preferred: string): Promise<NodeMemoryReport> {
  const image = await resolveNodeImage(kc, node, preferred)
  const core = kc.makeApiClient(k8s.CoreV1Api)
  const namespace = 'kube-system'
  const name = `k8svision-node-mem-${randomBytes(4).toString('hex')}`
  await core.createNamespacedPod({
    namespace,
    body: {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name, namespace, labels: { 'app.kubernetes.io/managed-by': 'k8svision', 'k8svision/node-memory': 'true' } },
      spec: {
        nodeName: node,
        hostPID: true,
        restartPolicy: 'Never',
        terminationGracePeriodSeconds: 0,
        activeDeadlineSeconds: 180,
        tolerations: [{ operator: 'Exists' }],
        containers: [
          {
            name: 'inspect',
            image,
            command: ['nsenter', '-t', '1', '-m', '-u', '-i', '-n', '-p', '--', 'sh', '-c', SCRIPT],
            securityContext: { privileged: true },
            resources: { requests: { cpu: '10m', memory: '16Mi' }, limits: { memory: '64Mi' } }
          }
        ]
      }
    }
  })
  try {
    const startedAt = Date.now()
    const deadline = startedAt + 120_000
    for (;;) {
      const pod = await core.readNamespacedPod({ namespace, name })
      const phase = pod.status?.phase
      if (phase === 'Succeeded') break
      const waiting = pod.status?.containerStatuses?.[0]?.state?.waiting
      const reason = waiting?.reason ?? ''
      // ErrImagePull pode ser passageiro (o kubelet tenta de novo); só desiste depois de 30 s ou em erros definitivos.
      const fatal = /InvalidImageName|CreateContainerError|CreateContainerConfigError/.test(reason)
      const pull = /ErrImagePull|ImagePullBackOff/.test(reason)
      if (fatal || (pull && Date.now() - startedAt > 30_000)) {
        const why = (waiting?.message ?? '').replace(/\s+/g, ' ').slice(0, 220)
        throw new Error(
          `O pod de análise não iniciou no nó ${node}: ${reason}${why ? ` (${why})` : ''}. ` +
            `A imagem ${image} não pôde ser baixada nesse nó. Em Preferências › Shell do nó, troque a imagem por uma do registro interno do cluster que tenha "nsenter" (alpine ou busybox espelhado).`
        )
      }
      if (phase === 'Failed') throw new Error('O pod de análise terminou com erro (a imagem tem "nsenter"?).')
      if (Date.now() > deadline) throw new Error('A análise não terminou em 2 minutos.')
      await new Promise((r) => setTimeout(r, 1000))
    }
    const log = await core.readNamespacedPodLog({ namespace, name, container: 'inspect' })
    return parse(String(log))
  } finally {
    core.deleteNamespacedPod({ namespace, name, gracePeriodSeconds: 0 }).catch(() => undefined)
  }
}

function parse(text: string): NodeMemoryReport {
  const section: Record<string, string[]> = {}
  let cur = ''
  for (const line of text.split('\n')) {
    const m = /^##(\w+)/.exec(line)
    if (m) cur = m[1]
    else if (cur && line.trim()) (section[cur] ??= []).push(line.trim())
  }
  if (!section.MEMINFO) throw new Error('Não foi possível ler /proc/meminfo do nó.')
  const meminfo: Record<string, number> = {}
  for (const l of section.MEMINFO) {
    const m = /^([\w()]+):\s+(\d+)(\s*kB)?/.exec(l)
    if (m) meminfo[m[1]] = Number(m[2]) * (m[3] ? 1024 : 1)
  }
  const processes = (section.PS ?? [])
    .map((l) => /^(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ rss: Number(m[1]) * 1024, pid: Number(m[2]), name: m[3] || '?' }))
  const groups = new Map<string, { name: string; rss: number; count: number }>()
  for (const p of processes) {
    const g = groups.get(p.name) ?? { name: p.name, rss: 0, count: 0 }
    g.rss += p.rss
    g.count++
    groups.set(p.name, g)
  }
  const cgroups = (section.CG ?? [])
    .map((l) => /^(\d+)\s+(.+)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ path: m[2], bytes: Number(m[1]) }))
    .sort((a, b) => b.bytes - a.bytes)
  return {
    at: Date.now(),
    meminfo,
    processes: processes.slice(0, 20),
    byName: [...groups.values()].sort((a, b) => b.rss - a.rss).slice(0, 15),
    cgroups
  }
}
