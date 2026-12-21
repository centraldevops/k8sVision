export const kube = () => window.kube

/** Remove o prefixo que o Electron adiciona aos erros vindos do processo principal. */
export function errorText(err: unknown): string {
  const msg = (err as Error)?.message ?? String(err)
  return msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function formatBytes(n?: number): string {
  if (n == null) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${units[i]}`
}

/** "250m", "2" → núcleos. */
export function parseCpu(q?: string | number): number | undefined {
  if (q == null || q === '') return undefined
  const m = /^([0-9.]+)([numk]?)$/.exec(String(q))
  if (!m) return undefined
  const n = parseFloat(m[1])
  return ({ '': n, n: n / 1e9, u: n / 1e6, m: n / 1e3, k: n * 1e3 } as Record<string, number>)[m[2]]
}

/** "512Mi", "1G" → bytes. */
export function parseMemory(q?: string | number): number | undefined {
  if (q == null || q === '') return undefined
  const m = /^([0-9.e+]+)([A-Za-z]*)$/.exec(String(q))
  if (!m) return undefined
  const units: Record<string, number> = { '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, m: 1e-3 }
  return parseFloat(m[1]) * (units[m[2]] ?? 1)
}

export function formatCores(n?: number): string {
  if (n == null) return '—'
  return n < 1 ? `${Math.round(n * 1000)}m` : String(Number(n.toFixed(2)))
}
