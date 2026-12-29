import type * as k8s from '@kubernetes/client-node'
import type { PodTcpConn, PodTcpResult } from '@shared/api'
import { execCapture } from './jvmstat'

const STATES: Record<string, PodTcpConn['state']> = { '01': 'established', '02': 'syn-sent', '06': 'time-wait', '08': 'close-wait' }

/** Converte o endereço hexadecimal de /proc/net/tcp(6) em IP legível. */
function ipOf(hex: string): string {
  if (hex.length === 8) {
    const b = Buffer.from(hex, 'hex')
    return `${b[3]}.${b[2]}.${b[1]}.${b[0]}`
  }
  // IPv6: quatro palavras de 32 bits, cada uma em little-endian.
  const words = hex.match(/.{8}/g) ?? []
  const bytes = Buffer.concat(words.map((w) => Buffer.from(w, 'hex').reverse()))
  if (bytes.subarray(0, 10).every((x) => x === 0) && bytes[10] === 0xff && bytes[11] === 0xff) return `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`
  const parts: string[] = []
  for (let i = 0; i < 16; i += 2) parts.push(bytes.readUInt16BE(i).toString(16))
  return parts.join(':').replace(/(^|:)0(:0)+(:|$)/, '::')
}

export function parseProcNetTcp(text: string): PodTcpConn[] {
  const out: PodTcpConn[] = []
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/)
    if (f.length < 4 || !/^\d+:$/.test(f[0])) continue
    const state = STATES[f[3]]
    if (!state) continue // LISTEN e outros estados não são conexões de saída
    const [lip, lport] = f[1].split(':')
    const [rip, rport] = f[2].split(':')
    out.push({ localIp: ipOf(lip), localPort: parseInt(lport, 16), remoteIp: ipOf(rip), remotePort: parseInt(rport, 16), state })
  }
  return out
}

/**
 * Lê as conexões TCP abertas no pod, do ponto de vista do próprio pod. Só lê /proc/net/tcp e
 * tcp6 (os contêineres do pod compartilham a rede, então qualquer um serve): não abre conexão
 * nova nem usa credencial. Tenta o contêiner principal e depois os outros.
 */
export async function podTcp(kc: k8s.KubeConfig, ns: string, pod: string, containers: string[]): Promise<PodTcpResult> {
  let last = ''
  for (const c of containers) {
    try {
      const buf = await execCapture(kc, ns, pod, c, ['cat', '/proc/net/tcp', '/proc/net/tcp6'], 8_000)
      return { ok: true, container: c, conns: parseProcNetTcp(buf.toString('utf8')), at: new Date().toISOString() }
    } catch (e) {
      last = String((e as Error)?.message ?? e)
    }
  }
  return { ok: false, error: last || 'nenhum contêiner disponível', conns: [], at: new Date().toISOString() }
}
