/**
 * Ícones do K8sVision: traço simples em 24×24, cor herdada do texto (currentColor).
 * Desenhados para o K8sVision; cada categoria da barra lateral tem o seu.
 */
import type { ReactNode } from 'react'

export type IconName =
  | 'chart'
  | 'diagram'
  | 'gateway'
  | 'restart'
  | 'copy'
  | 'pencil'
  | 'eye'
  | 'eye-off'
  | 'overview'
  | 'nodes'
  | 'workloads'
  | 'config'
  | 'autoscaling'
  | 'network'
  | 'storage'
  | 'namespaces'
  | 'events'
  | 'helm'
  | 'access'
  | 'custom'
  | 'portforwards'
  | 'settings'
  | 'ai'
  | 'info'
  | 'code'
  | 'bell'
  | 'logs'
  | 'terminal'
  | 'server-terminal'
  | 'cpu'
  | 'java'
  | 'trash'
  | 'memory'
  | 'shield'
  | 'apps'

const PATHS: Record<IconName, ReactNode> = {
  // Veleiro: mastro, vela grande, vela menor e casco. Representa o gateway.
  gateway: (
    <>
      <path d="M12 2.5v14" />
      <path d="M12 3.5L5 15.5h7" />
      <path d="M13.5 7.5l5 8h-5z" />
      <path d="M3.5 18.5h17l-2.2 3h-12.6z" />
    </>
  ),
  // Uma caixa no alto ligada a duas caixas embaixo.
  diagram: (
    <>
      <rect x="8.5" y="3" width="7" height="5" rx="1" />
      <rect x="3" y="16" width="7" height="5" rx="1" />
      <rect x="14" y="16" width="7" height="5" rx="1" />
      <path d="M12 8v4M6.5 16v-4h11v4" />
    </>
  ),
  // Eixos com uma linha de série subindo.
  chart: (
    <>
      <path d="M3.5 3.5v17h17" />
      <path d="M7 15l3.5-4 3 2.5L19 7" />
    </>
  ),
  // Seta circular.
  restart: (
    <>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
      <path d="M19.5 4v4.5H15" />
    </>
  ),
  // Duas folhas sobrepostas.
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="1.5" />
      <path d="M15.5 8.5V5.5a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 5.5V14A1.5 1.5 0 0 0 6 15.5h2.5" />
    </>
  ),
  // Chip com pinos nos quatro lados.
  cpu: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
      <rect x="9.5" y="9.5" width="5" height="5" rx=".5" />
      <path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3" />
    </>
  ),
  // Pente de memória com contatos embaixo.
  // Xícara com vapor: a JVM (Java).
  java: (
    <>
      <path d="M5 10h11v4a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z" />
      <path d="M16 11h1.5a2.5 2.5 0 0 1 0 5H16" />
      <path d="M8.5 3.5c-1 1 1 2 0 3.5M11.5 3.5c-1 1 1 2 0 3.5" />
      <path d="M4 21h14" />
    </>
  ),
  memory: (
    <>
      <rect x="2.5" y="6" width="19" height="10" rx="1.5" />
      <path d="M6.5 9.5v3M10 9.5v3M14 9.5v3M17.5 9.5v3M5 16v3M9 16v3M13 16v3M17 16v3" />
    </>
  ),
  // Lixeira com tampa e frisos.
  apps: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="3.5" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="3.5" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.4-7.5 9.5-4.3-1.1-7.5-4.9-7.5-9.5V6z" />
      <path d="M8.8 12.2l2.2 2.2 4.4-4.6" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M9.5 7V4.5h5V7" />
      <path d="M6 7l1 13h10l1-13" />
      <path d="M10 11v5.5M14 11v5.5" />
    </>
  ),
  pencil: (
    <>
      <path d="M4 20l1-4.5L15.5 5a2.1 2.1 0 013 3L8 18.5 4 20z" />
      <path d="M13.5 7l3 3" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.75" />
    </>
  ),
  'eye-off': (
    <>
      <path d="M6.2 7.4C3.9 9 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.9 0 3.5-.6 4.9-1.5M10 5.7c.6-.1 1.3-.2 2-.2 6 0 9.5 6.5 9.5 6.5s-.8 1.5-2.3 3.1" />
      <path d="M3.5 3.5l17 17" />
    </>
  ),
  // Abas do painel de detalhes.
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.01" />
    </>
  ),
  code: <path d="M8.5 7L3.5 12l5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15" />,
  bell: (
    <>
      <path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z" />
      <path d="M10 20.5a2 2 0 004 0" />
    </>
  ),
  logs: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 8h8M8 12h8M8 16h5" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 9l3 3-3 3M12.5 15H17" />
    </>
  ),
  'server-terminal': (
    <>
      <rect x="3" y="3" width="18" height="7" rx="1.5" />
      <path d="M7 6.5h.01M10 6.5h.01" />
      <rect x="3" y="13" width="18" height="8" rx="1.5" />
      <path d="M6.5 15.5l2 1.5-2 1.5M10.5 18.5h4" />
    </>
  ),
  // Controles deslizantes: preferências.
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  // Faísca de quatro pontas com uma menor ao lado: assistente de IA.
  ai: (
    <>
      <path d="M10 3l1.6 4.4L16 9l-4.4 1.6L10 15l-1.6-4.4L4 9l4.4-1.6z" />
      <path d="M18 14l.8 2.2L21 17l-2.2.8L18 20l-.8-2.2L15 17l2.2-.8z" />
    </>
  ),
  // Painel com quatro blocos de tamanhos diferentes.
  overview: (
    <>
      <rect x="3" y="3" width="8" height="10" rx="1.5" />
      <rect x="13" y="3" width="8" height="6" rx="1.5" />
      <rect x="13" y="11" width="8" height="10" rx="1.5" />
      <rect x="3" y="15" width="8" height="6" rx="1.5" />
    </>
  ),
  // Dois servidores empilhados com luzes de status.
  nodes: (
    <>
      <rect x="3" y="4" width="18" height="7" rx="1.5" />
      <rect x="3" y="13" width="18" height="7" rx="1.5" />
      <path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6" />
    </>
  ),
  // Três caixas empilhadas: cargas de trabalho.
  workloads: (
    <>
      <path d="M12 3 4 7l8 4 8-4-8-4Z" />
      <path d="m4 12 8 4 8-4" />
      <path d="m4 17 8 4 8-4" />
    </>
  ),
  // Controles deslizantes.
  config: (
    <>
      <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" />
      <circle cx="15" cy="6" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="18" r="2" />
    </>
  ),
  // Barras crescendo com seta: escalar conforme a carga.
  autoscaling: (
    <>
      <path d="M4 20V15M9 20v-7M14 20v-4M19 20V9" />
      <path d="m4 10 5-4 4 3 6-5" />
      <path d="M15 4h4v4" />
    </>
  ),
  // Três pontos ligados: rede.
  network: (
    <>
      <circle cx="12" cy="5" r="2.2" />
      <circle cx="5" cy="18" r="2.2" />
      <circle cx="19" cy="18" r="2.2" />
      <path d="M11 7 6 16M13 7l5 9M7.2 18h9.6" />
    </>
  ),
  // Cilindro de disco.
  storage: (
    <>
      <ellipse cx="12" cy="5.5" rx="7" ry="2.5" />
      <path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13" />
      <path d="M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
    </>
  ),
  // Moldura tracejada com uma área dentro: espaço isolado.
  namespaces: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 2.5" />
      <rect x="7.5" y="7.5" width="9" height="9" rx="1.5" />
    </>
  ),
  // Linha de pulso: atividade do cluster.
  events: (
    <>
      <path d="M3 12h4l2.5-6 4 12 2.5-6h5" />
    </>
  ),
  // Pacote com fita: charts e releases.
  helm: (
    <>
      <path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" />
      <path d="m3 8 9 5 9-5M12 13v8" />
      <path d="m7.5 5.5 9 5" />
    </>
  ),
  // Escudo com fechadura.
  access: (
    <>
      <path d="M12 3 5 6v5.5c0 4.3 3 7.9 7 9.5 4-1.6 7-5.2 7-9.5V6l-7-3Z" />
      <rect x="9" y="11" width="6" height="5" rx="1" />
      <path d="M10.5 11V9.5a1.5 1.5 0 0 1 3 0V11" />
    </>
  ),
  // Chaves: definições personalizadas.
  custom: (
    <>
      <path d="M8 4H7a2 2 0 0 0-2 2v3.5L3.5 12 5 14.5V18a2 2 0 0 0 2 2h1" />
      <path d="M16 4h1a2 2 0 0 1 2 2v3.5l1.5 2.5-1.5 2.5V18a2 2 0 0 1-2 2h-1" />
      <path d="M10 12h4" />
    </>
  ),
  // Setas em sentidos opostos: tráfego encaminhado.
  portforwards: (
    <>
      <path d="M4 8h14M14 4l4 4-4 4" />
      <path d="M20 16H6M10 12l-4 4 4 4" />
    </>
  )
}

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="ico"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  )
}

/** Ícone de cada grupo de recursos da barra lateral. */
export function groupIcon(group: string): IconName {
  switch (group) {
    case 'Workloads':
      return 'workloads'
    case 'Configuração':
      return 'config'
    case 'Autoscaling':
      return 'autoscaling'
    case 'Rede':
      return 'network'
    case 'Armazenamento':
      return 'storage'
    case 'Controle de acesso':
      return 'access'
    default:
      return 'custom'
  }
}

/**
 * Símbolo do K8sVision: leme de navio de seis raios num quadrado arredondado.
 * Desenho próprio, sem usar o logo oficial do Kubernetes.
 */
export function Logo({ size = 24 }: { size?: number }) {
  const id = 'k8sv-grad'
  const spokes = [0, 60, 120, 180, 240, 300]
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" aria-label="K8sVision" role="img">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2bb3a3" />
          <stop offset="1" stopColor="#2f6fd6" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="8" fill={`url(#${id})`} />
      <g stroke="#fff" strokeWidth="1.8" strokeLinecap="round" fill="none">
        <circle cx="16" cy="16" r="6.3" />
        {spokes.map((a) => (
          <line key={a} x1="16" y1="16" x2="16" y2="5.6" transform={`rotate(${a} 16 16)`} />
        ))}
      </g>
      <g fill="#fff">
        <circle cx="16" cy="16" r="2.3" />
        {spokes.map((a) => (
          <circle key={a} cx="16" cy="5.2" r="1.5" transform={`rotate(${a} 16 16)`} />
        ))}
      </g>
      <circle cx="16" cy="16" r="1" fill="#2a8fbf" />
    </svg>
  )
}
