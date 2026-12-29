import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Kubeconfig importado (colado ou copiado de um arquivo) e guardado no armazenamento do app. */
export interface ImportedKubeconfig {
  id: string
  label: string
  addedAt: string
  /** Arquivo de onde veio, quando importado de um arquivo. */
  origin?: string
}

export interface Settings {
  /** Arquivos kubeconfig vinculados (lidos no lugar, versões antigas do app). */
  kubeconfigs?: string[]
  /** Kubeconfigs importados, guardados em <userData>/kubeconfigs/<id>.yaml. */
  imported?: ImportedKubeconfig[]
  /** Chave do último contexto usado ("<origem>::<contexto>") ou só o nome, em versões antigas. */
  lastContext?: string
  /** Ferramenta de IA escolhida: id do catálogo, 'custom' ou 'none'. */
  aiTool?: string
  aiCustomCommand?: string
  /** Ler o kubeconfig do sistema (KUBECONFIG ou ~/.kube/config). Desligado por padrão: o app começa vazio. */
  readSystemKubeconfig?: boolean
  /** Servidor MCP local para a IA ver e operar o app. Desligado por padrão. */
  aiMcpEnabled?: boolean
  /** Histórico de eventos guardado pelo app. Desligado por padrão. */
  eventLog?: EventLogSettings
}

export interface EventLogSettings {
  enabled?: boolean
  /** Pasta escolhida; sem valor, usa a sugerida (dados\eventos na pasta de instalação). */
  dir?: string
  /** Por quantos dias guardar cada evento depois da última vez que aconteceu. */
  days?: number
}

const file = () => join(app.getPath('userData'), 'settings.json')

/** Pasta onde o app guarda os kubeconfigs importados. Nada é mesclado em ~/.kube/config. */
export const importsDir = () => join(app.getPath('userData'), 'kubeconfigs')

export function loadSettings(): Settings {
  try {
    if (existsSync(file())) return JSON.parse(readFileSync(file(), 'utf8'))
  } catch (err) {
    console.error('Falha ao ler configurações:', (err as Error).message)
  }
  return {}
}

export function saveSettings(settings: Settings): void {
  mkdirSync(dirname(file()), { recursive: true })
  writeFileSync(file(), JSON.stringify(settings, null, 2))
}
