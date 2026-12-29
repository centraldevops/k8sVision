import { useEffect, useState } from 'react'
import type { EventLogConfig } from '@shared/api'
import { errorText, formatBytes, kube } from '../util'
import { useDialog } from './Dialog'

/**
 * Preferência: histórico de eventos. Liga ou desliga, escolhe a pasta (sugerida: dados\eventos na
 * pasta de instalação) e por quantos dias guardar. Mostra o espaço usado e permite limpar.
 */
export function EventLogPrefs() {
  const dialog = useDialog()
  const [cfg, setCfg] = useState<EventLogConfig>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const load = () =>
    kube()
      .eventLogConfig()
      .then(setCfg)
      .catch((err) => setError(errorText(err)))
  useEffect(() => {
    void load()
    const t = setInterval(load, 30_000)
    return () => clearInterval(t)
  }, [])
  const apply = async (fn: () => Promise<EventLogConfig>) => {
    setBusy(true)
    setError(undefined)
    try {
      setCfg(await fn())
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const pick = async () => {
    const dir = await kube().pickEventLogDir()
    if (!dir || !cfg || dir === cfg.dir) return
    const ok = await dialog.confirm({
      title: 'Mudar a pasta do histórico?',
      message: cfg.clusters ? `O histórico já guardado (${formatBytes(cfg.bytes)}) vai para ${dir} e sai de ${cfg.dir}.` : `O histórico passa a ser guardado em ${dir}.`,
      confirmLabel: 'Mudar'
    })
    if (ok) await apply(() => kube().setEventLogConfig({ dir }))
  }
  const useSuggested = async () => {
    if (!cfg) return
    const ok = await dialog.confirm({
      title: 'Voltar para a pasta sugerida?',
      message: `O histórico já guardado vai para ${cfg.suggested} e sai de ${cfg.dir}.`,
      confirmLabel: 'Voltar'
    })
    if (ok) await apply(() => kube().setEventLogConfig({ dir: null }))
  }
  const clear = async () => {
    const ok = await dialog.confirm({
      title: 'Apagar o histórico de eventos?',
      message: `Os eventos guardados (${cfg ? formatBytes(cfg.bytes) : ''}) de todos os clusters serão apagados desta pasta. Eventos que ainda estão no cluster continuam aparecendo.`,
      confirmLabel: 'Apagar',
      danger: true
    })
    if (ok) await apply(() => kube().clearEventLog())
  }

  return (
    <div className="prefs">
      <h2>Histórico de eventos</h2>
      <section>
        <div className="prefs-head">
          <h3>Guardar eventos do cluster</h3>
          {cfg && (
            <button
              className={`switch ${cfg.enabled ? 'on' : ''}`}
              onClick={() => void apply(() => kube().setEventLogConfig({ enabled: !cfg.enabled }))}
              disabled={busy}
              aria-pressed={cfg.enabled}
              title={cfg.enabled ? 'Desligar' : 'Ligar'}
            >
              <span />
            </button>
          )}
        </div>
        <p className="muted">
          O Kubernetes apaga eventos depois de cerca de 1 hora. Com esta opção ligada, o K8sVision lê os eventos do cluster aberto a cada minuto e guarda no
          seu computador. Na aba Eventos e no Describe, os que já sumiram do cluster aparecem marcados como “guardado”. Só fica registrado o que acontece com
          o app aberto.
        </p>
        {cfg && (
          <div className={`evlog ${cfg.enabled ? '' : 'off'}`}>
            <div className="evlog-row">
              <span className="evlog-k">Pasta</span>
              <div className="evlog-v">
                <code className="evlog-dir" title={cfg.dir}>
                  {cfg.dir}
                </code>
                <span className="muted small">
                  {cfg.custom ? 'escolhida por você' : cfg.packaged ? 'sugerida: dentro da pasta de instalação do K8sVision' : 'pasta de dados do app (versão de desenvolvimento)'}
                </span>
                {!cfg.writable && <div className="hint warn-hint small">Esta pasta não aceita gravação. Escolha outra.</div>}
                <div className="evlog-actions">
                  <button className="small" disabled={busy} onClick={() => void pick()}>
                    Escolher pasta…
                  </button>
                  {cfg.custom && (
                    <button className="small" disabled={busy} onClick={() => void useSuggested()}>
                      Usar a sugerida
                    </button>
                  )}
                  <button className="small" onClick={() => void kube().openEventLogDir()}>
                    Abrir pasta
                  </button>
                </div>
              </div>
            </div>
            <div className="evlog-row">
              <span className="evlog-k">Guardar por</span>
              <div className="evlog-v">
                <select value={cfg.days} disabled={busy} onChange={(e) => void apply(() => kube().setEventLogConfig({ days: Number(e.target.value) }))}>
                  {cfg.dayOptions.map((d) => (
                    <option key={d} value={d}>
                      {d === 1 ? '1 dia' : `${d} dias`}
                    </option>
                  ))}
                </select>
                <span className="muted small">contados da última vez que o evento aconteceu; os mais antigos são apagados</span>
              </div>
            </div>
            <div className="evlog-row">
              <span className="evlog-k">Espaço usado</span>
              <div className="evlog-v">
                <span>
                  {formatBytes(cfg.bytes)} · {cfg.clusters} {cfg.clusters === 1 ? 'cluster' : 'clusters'}
                </span>
                <button className="small danger" disabled={busy || !cfg.clusters} onClick={() => void clear()}>
                  Limpar histórico
                </button>
              </div>
            </div>
          </div>
        )}
        {cfg?.packaged && !cfg.custom && (
          <p className="muted small">Ao atualizar o K8sVision o histórico continua na pasta; ao desinstalar, ele é apagado junto com a instalação.</p>
        )}
        {error && <div className="error-box">{error}</div>}
      </section>
    </div>
  )
}
