import * as k8s from '@kubernetes/client-node'

export const DEFAULT_NODE_IMAGE = 'docker.io/alpine:3.19'

/**
 * Imagens com sh e nsenter, por preferência: alpine e busybox (nsenter do busybox), debian e
 * ubuntu (util-linux), e imagens de sistema baseadas em alpine que quase todo nó já tem
 * (flannel, que roda como DaemonSet, e rke-tools).
 */
const CANDIDATES = [
  /(^|\/)alpine(:[\w.-]+)?$/,
  /(^|\/)busybox(:[\w.-]+)?$/,
  /(^|\/)(debian|ubuntu)(:[\w.-]+)?$/,
  /(^|\/)(mirrored-flannelcni-)?flannel(:[\w.-]+)?$/,
  /(^|\/)rke-tools(:[\w.-]+)?$/
]

/**
 * Imagem do pod auxiliar do nó. Se a pessoa escolheu uma em Preferências, usa essa.
 * Senão, procura uma dessas imagens que o nó já tenha baixado (funciona em cluster sem
 * internet) e, se não houver, usa a padrão.
 */
export async function resolveNodeImage(kc: k8s.KubeConfig, node: string, preferred?: string): Promise<string> {
  const chosen = preferred?.trim()
  if (chosen) return chosen
  try {
    const n = await kc.makeApiClient(k8s.CoreV1Api).readNode({ name: node })
    const names = (n.status?.images ?? []).flatMap((i) => i.names ?? []).filter((x) => !x.includes('@'))
    for (const re of CANDIDATES) {
      // entre iguais, a tag mais nova
      const hit = names.filter((x) => re.test(x)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0]
      if (hit) return hit
    }
  } catch {
    // sem permissão para ler o nó: segue com a padrão
  }
  return DEFAULT_NODE_IMAGE
}
