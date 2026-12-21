import { useEffect, useState } from 'react'
import type { AiToolsState } from '@shared/api'
import { errorText, kube } from '../util'
import { useDialog } from './Dialog'

/** Preferências > Ferramentas externas: CLI de IA usada pelo "Perguntar à IA" e servidor MCP local. */
export function AiSettings({ onChanged }: { onChanged?: () => void }) {
  const [state, setState] = useState<AiToolsState>()
  const [checking, setChecking] = useState(false)
  const [custom, setCustom] = useState('')
  const dialog = useDialog()
  // Instalação em andamento: id da ferramenta e a saída do instalador.
  const [installing, setInstalling] = useState<string>()
  const [log, setLog] = useState<Record<string, string>>({})
  useEffect(() => kube().ai.onInstallLog((id, chunk) => setLog((l) => ({ ...l, [id]: ((l[id] ?? '') + chunk).slice(-6000) }))), [])

  const load = async () => {
    setChecking(true)
    try {
      const s = await kube().ai.status()
      setState(s)
      setCustom(s.customCommand)
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setChecking(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])

  const choose = async (id: string) => {
    await kube().ai.setTool(id, id === 'custom' ? custom : undefined)
    setState((s) => s && { ...s, selected: id })
    onChanged?.()
  }

  const install = async (t: AiToolsState['tools'][number]) => {
    const ok = await dialog.confirm({
      title: `Instalar ${t.name}?`,
      message: `O K8sVision vai rodar o instalador oficial neste computador:\n\n${t.install}\n\nDepois de instalada, a ferramenta pede login na conta do provedor na primeira vez que abrir.`,
      confirmLabel: 'Instalar'
    })
    if (!ok) return
    setInstalling(t.id)
    setLog((l) => ({ ...l, [t.id]: '' }))
    try {
      const res = await kube().ai.install(t.id)
      if (res.ok) {
        dialog.notify(`${t.name} instalada.`)
        await kube().ai.setTool(t.id)
        onChanged?.()
        await load()
      } else {
        dialog.notify(`A instalação de ${t.name} não terminou bem. Veja a saída abaixo.`, 'error')
        await load()
      }
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setInstalling(undefined)
    }
  }

  const toggleMcp = async () => {
    if (!state) return
    const enabling = !state.mcp.enabled
    if (enabling) {
      const ok = await dialog.confirm({
        title: 'Permitir que a IA veja e opere o K8sVision?',
        message:
          'A ferramenta de IA poderá ler recursos, YAML (inclusive Secrets), logs e eventos do cluster ativo, capturar a tela do app e abrir telas nele. ' +
          'Tudo o que ela ler é enviado ao provedor da IA. O servidor só aceita conexões deste computador, com um token gerado pelo app.',
        confirmLabel: 'Permitir'
      })
      if (!ok) return
    }
    try {
      await kube().ai.setMcp(enabling)
      await load()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  const copyConfig = async () => {
    try {
      await navigator.clipboard.writeText(await kube().ai.mcpConfig())
      dialog.notify('Configuração MCP copiada (contém o token de acesso: não compartilhe).')
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  if (!state) return <div className="muted pad">Carregando…</div>
  const found = state.tools.filter((t) => t.found).length

  const option = (id: string, title: string, sub: string, badge: string, right: React.ReactNode, disabled = false) => (
    <label key={id} className={`ai-option ${state.selected === id ? 'on' : ''} ${disabled ? 'off' : ''}`}>
      <input type="radio" name="ai-tool" checked={state.selected === id} disabled={disabled} onChange={() => void choose(id)} />
      <span className="ai-badge">{badge}</span>
      <span className="ai-text">
        <span className="ai-title">{title}</span>
        <span className="ai-sub">{sub}</span>
      </span>
      <span className="ai-right">{right}</span>
    </label>
  )

  return (
    <div className="prefs">
      <h2>Ferramentas externas</h2>

      <section>
        <div className="prefs-head">
          <h3>Assistente de IA</h3>
          <span className="muted">
            {found} de {state.tools.length} encontradas neste computador ·{' '}
            <button className="link" onClick={() => void load()} disabled={checking}>
              {checking ? 'procurando…' : 'procurar de novo'}
            </button>
          </span>
        </div>
        <p className="muted">
          A ferramenta escolhida abre num terminal novo pelo botão <b>Perguntar à IA</b>, já com o KUBECONFIG do cluster ativo e um resumo do que está aberto no
          app.
        </p>
        <div className="ai-list">
          {state.tools.map((t) => [
            option(
              t.id,
              t.name,
              t.found ? `Comando "${t.command}" encontrado em ${t.path}` : `Comando "${t.command}" não está no PATH.`,
              t.name.slice(0, 2).toUpperCase(),
              t.found ? (
                <span className="tag ok">instalada</span>
              ) : (
                <span className="ai-actions">
                  <button className="link" title="Documentação oficial" onClick={(e) => (e.preventDefault(), void kube().openExternal(t.installUrl))}>
                    docs
                  </button>
                  <button disabled={!!installing} onClick={(e) => (e.preventDefault(), void install(t))}>
                    {installing === t.id ? 'Instalando…' : 'Instalar'}
                  </button>
                </span>
              ),
              !t.found
            ),
            log[t.id] !== undefined && (installing === t.id || !t.found) ? (
              <pre key={`log:${t.id}`} className="ai-log">
                {log[t.id] || 'Iniciando o instalador…'}
              </pre>
            ) : null
          ])}
          {option(
            'custom',
            'Comando personalizado',
            'Roda o comando que você definir abaixo.',
            '>_',
            <span className="tag">próprio</span>
          )}
          {state.selected === 'custom' && (
            <div className="ai-custom">
              <input
                className="mono"
                placeholder="ex.: aider --model sonnet"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                onBlur={() => void kube().ai.setTool('custom', custom)}
              />
            </div>
          )}
          {option('none', 'Nenhuma', 'O K8sVision não abre ferramenta de IA.', '–', null)}
        </div>
      </section>

      <section>
        <div className="prefs-head">
          <h3>Acesso da IA ao K8sVision (MCP)</h3>
          <button className={`switch ${state.mcp.enabled ? 'on' : ''}`} role="switch" aria-checked={state.mcp.enabled} onClick={() => void toggleMcp()}>
            <span />
          </button>
        </div>
        <p className="muted">
          Liga um servidor MCP local para a ferramenta de IA ler o cluster ativo (recursos, YAML, logs, eventos), ver a tela do app e abrir telas nele. Ela não
          altera recursos por este caminho.
        </p>
        <div className="warn-box">
          Tudo o que a IA lê vai para o provedor por trás dela, incluindo nomes, logs e o conteúdo de Secrets. Deixe desligado em clusters com dados sensíveis.
        </div>
        {state.mcp.enabled && (
          <div className="mcp-info">
            <div>
              Endereço: <span className="mono">{state.mcp.url ?? 'não iniciado'}</span>
            </div>
            <div className="muted">
              Claude Code, Gemini CLI e OpenCode abertos pelo botão já recebem esta configuração. Para outras ferramentas, copie a configuração e cole nas
              definições de MCP delas.
            </div>
            <button onClick={() => void copyConfig()}>Copiar configuração MCP</button>
          </div>
        )}
      </section>
    </div>
  )
}
