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

export function formatCores(n?: number): string {
  if (n == null) return '—'
  return n < 1 ? `${Math.round(n * 1000)}m` : n.toFixed(2)
}
