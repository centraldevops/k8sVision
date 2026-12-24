import { useEffect, useMemo, useState } from 'react'
import Editor from '@monaco-editor/react'
import '../monaco'
import type { HelmChart, HelmRelease, HelmRepo, HelmRevision } from '@shared/api'
import { errorText, kube } from '../util'
import { useDialog } from './Dialog'

const helm = () => kube().helm

const editorOptions = { minimap: { enabled: false }, fontSize: 12, scrollBeyondLastLine: false, tabSize: 2, automaticLayout: true }

function when(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso.replace(/ \+\d{4} \w+$/, '').replace(' ', 'T'))
  return isNaN(d.getTime()) ? iso : d.toLocaleString()
}

function statusTone(s: string): string {
  if (s === 'deployed' || s === 'superseded') return 'ok'
  if (s.startsWith('pending')) return 'warn'
  return s ? 'error' : ''
}

/** "nginx-15.1.0" → { name: "nginx", version: "15.1.0" } */
function splitChart(chart: string): { name: string; version: string } {
  const m = /^(.*)-(v?\d+\.\d+\.\d+.*)$/.exec(chart)
  return m ? { name: m[1], version: m[2] } : { name: chart, version: '' }
}

// ───────────────────────── Releases ─────────────────────────

export function HelmReleases({ namespace, nsFilter, refreshKey }: { namespace: string; nsFilter?: string[]; refreshKey: number }) {
  const [items, setItems] = useState<HelmRelease[] | null>(null)
  const [error, setError] = useState<string>()
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<HelmRelease>()
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let alive = true
    setError(undefined)
    helm()
      .listReleases(namespace || undefined)
      .then((r) => alive && setItems(r))
      .catch((err) => alive && (setError(errorText(err)), setItems([])))
    return () => {
      alive = false
    }
  }, [namespace, refreshKey, tick])

  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return (items ?? [])
      .filter((r) => !nsFilter || nsFilter.includes(r.namespace))
      .filter((r) => !q || [r.name, r.namespace, r.chart].some((s) => s.toLowerCase().includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [items, filter, nsFilter])

  const reload = () => setTick((t) => t + 1)

  return (
    <div className={`content ${selected ? 'with-details' : ''}`} style={{ height: '100%' }}>
      <div className="primary-pane">
        <div className="table-view">
          <div className="toolbar">
            <h2>Releases do Helm</h2>
            <span className="count">{items ? `${rows.length} itens` : ''}</span>
            <input className="search" placeholder="Filtrar por nome, namespace ou chart…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          {error && <div className="error-box">{error}</div>}
          {!items && !error && <div className="muted pad">Carregando…</div>}
          {items && (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Nome</th>
                    <th>Namespace</th>
                    <th>Chart</th>
                    <th>Versão do app</th>
                    <th>Revisão</th>
                    <th>Status</th>
                    <th>Atualizado</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={`${r.namespace}/${r.name}`}
                      className={selected?.name === r.name && selected.namespace === r.namespace ? 'selected' : ''}
                      onClick={() => setSelected(r)}
                    >
                      <td>{r.name}</td>
                      <td>{r.namespace}</td>
                      <td>{r.chart}</td>
                      <td>{r.appVersion}</td>
                      <td>{r.revision}</td>
                      <td className={statusTone(r.status)}>{r.status}</td>
                      <td>{when(r.updated)}</td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="muted center">
                        Nenhuma release encontrada
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      {selected && (
        <ReleaseDetails
          key={`${selected.namespace}/${selected.name}`}
          release={selected}
          onClose={() => setSelected(undefined)}
          onChanged={(gone) => {
            if (gone) setSelected(undefined)
            reload()
          }}
        />
      )}
    </div>
  )
}

function ReleaseDetails({ release, onClose, onChanged }: { release: HelmRelease; onClose(): void; onChanged(gone?: boolean): void }) {
  const dialog = useDialog()
  const [tab, setTab] = useState<'values' | 'history' | 'manifest'>('values')
  const [all, setAll] = useState(false)
  const [values, setValues] = useState<string>()
  const [history, setHistory] = useState<HelmRevision[]>()
  const [manifest, setManifest] = useState<string>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const [upgrading, setUpgrading] = useState(false)

  useEffect(() => {
    setError(undefined)
    if (tab === 'values') helm().values(release.name, release.namespace, all).then(setValues).catch((e) => setError(errorText(e)))
    if (tab === 'history') helm().history(release.name, release.namespace).then(setHistory).catch((e) => setError(errorText(e)))
    if (tab === 'manifest') helm().manifest(release.name, release.namespace).then(setManifest).catch((e) => setError(errorText(e)))
  }, [tab, all, release.name, release.namespace, release.revision])

  const rollback = async (rev: number) => {
    const ok = await dialog.confirm({
      title: `Voltar ${release.name} para a revisão ${rev}?`,
      message: 'O Helm cria uma nova revisão com o conteúdo da revisão escolhida.',
      confirmLabel: 'Fazer rollback'
    })
    if (!ok) return
    setBusy('Fazendo rollback…')
    try {
      await helm().rollback(release.name, release.namespace, rev)
      dialog.notify(`Rollback de ${release.name} para a revisão ${rev} concluído`)
      onChanged()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setBusy(undefined)
    }
  }

  const uninstall = async () => {
    const ok = await dialog.confirm({
      title: `Desinstalar ${release.name}?`,
      message: `Todos os recursos criados por esta release em ${release.namespace} serão removidos do cluster.`,
      confirmLabel: 'Desinstalar',
      danger: true
    })
    if (!ok) return
    setBusy('Desinstalando…')
    try {
      await helm().uninstall(release.name, release.namespace)
      dialog.notify(`${release.name} desinstalada`)
      onChanged(true)
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <section className="details">
      <header>
        <div>
          <div className="muted small">Release do Helm · {release.namespace}</div>
          <h2>{release.name}</h2>
          <div className="muted small">
            {release.chart} · app {release.appVersion || '—'} · revisão {release.revision} ·{' '}
            <span className={statusTone(release.status)}>{release.status}</span>
          </div>
        </div>
        <div className="actions">
          <button className="primary" disabled={!!busy} onClick={() => setUpgrading(true)}>
            Atualizar (upgrade)
          </button>
          <button className="danger" disabled={!!busy} onClick={uninstall}>
            Desinstalar
          </button>
          <button className="icon" title="Fechar" onClick={onClose}>
            ✕
          </button>
        </div>
      </header>
      <div className="tabs">
        {(
          [
            ['values', 'Values'],
            ['history', 'Histórico'],
            ['manifest', 'Manifesto']
          ] as const
        ).map(([id, label]) => (
          <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {busy && <div className="hint">{busy}</div>}
      {error && <div className="error-box">{error}</div>}
      <div className="tab-body">
        {tab === 'values' && (
          <>
            <div className="toolbar small">
              <label>
                <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Mostrar também os valores padrão do chart
              </label>
            </div>
            <div className="editor-host">
              {values !== undefined && (
                <Editor language="yaml" theme="kubora" value={values || '# Sem valores personalizados'} options={{ ...editorOptions, readOnly: true }} />
              )}
            </div>
          </>
        )}
        {tab === 'history' && (
          <table className="compact">
            <thead>
              <tr>
                <th>Revisão</th>
                <th>Status</th>
                <th>Chart</th>
                <th>App</th>
                <th>Data</th>
                <th>Descrição</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(history ?? []).map((h) => (
                <tr key={h.revision}>
                  <td>{h.revision}</td>
                  <td className={statusTone(h.status)}>{h.status}</td>
                  <td>{h.chart}</td>
                  <td>{h.appVersion}</td>
                  <td>{when(h.updated)}</td>
                  <td>{h.description}</td>
                  <td>
                    {h.revision !== release.revision && (
                      <button disabled={!!busy} onClick={() => rollback(h.revision)}>
                        Voltar para esta
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab === 'manifest' && (
          <div className="editor-host">
            {manifest !== undefined && <Editor language="yaml" theme="kubora" value={manifest} options={{ ...editorOptions, readOnly: true }} />}
          </div>
        )}
      </div>
      {upgrading && (
        <UpgradeDialog
          release={release}
          onClose={() => setUpgrading(false)}
          onDone={() => {
            setUpgrading(false)
            dialog.notify(`${release.name} atualizada`)
            onChanged()
          }}
        />
      )}
    </section>
  )
}

function UpgradeDialog({ release, onClose, onDone }: { release: HelmRelease; onClose(): void; onDone(): void }) {
  const current = splitChart(release.chart)
  const [chart, setChart] = useState('')
  const [versions, setVersions] = useState<HelmChart[]>([])
  const [version, setVersion] = useState(current.version)
  const [values, setValues] = useState<string>()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    helm().values(release.name, release.namespace, false).then(setValues).catch((e) => setError(errorText(e)))
    // Procura nos repositórios um chart com o mesmo nome para sugerir a referência.
    helm()
      .searchCharts(current.name, true)
      .then((list) => {
        const same = list.filter((c) => c.name.split('/').pop() === current.name)
        if (same.length) {
          setChart(same[0].name)
          setVersions(same.filter((c) => c.name === same[0].name))
        }
      })
      .catch(() => undefined)
  }, [])

  const submit = async () => {
    setSaving(true)
    setError(undefined)
    try {
      await helm().upgrade({ name: release.name, namespace: release.namespace, chart: chart.trim(), version: version.trim() || undefined, values: values ?? '' })
      onDone()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <div className="modal import-modal" role="dialog" aria-label="Atualizar release">
        <div className="import-head">
          <h3>Atualizar {release.name}</h3>
          <button type="button" className="icon" onClick={onClose} title="Fechar">
            ✕
          </button>
        </div>
        <p>
          Chart instalado: <span className="mono">{release.chart}</span>. Informe de onde vem o chart (repositório/nome, caminho ou oci://) e a
          versão desejada.
        </p>
        <div className="import-row">
          <label className="grow">
            <span className="field-label">Chart</span>
            <input value={chart} placeholder={`ex.: bitnami/${current.name}`} onChange={(e) => setChart(e.target.value)} />
          </label>
          <label className="grow">
            <span className="field-label">Versão</span>
            <input list="helm-versions" value={version} onChange={(e) => setVersion(e.target.value)} />
            <datalist id="helm-versions">
              {versions.map((v) => (
                <option key={v.version} value={v.version}>
                  app {v.appVersion}
                </option>
              ))}
            </datalist>
          </label>
        </div>
        <span className="field-label">Values (os valores atuais da release)</span>
        <div className="import-editor">
          {values !== undefined && <Editor language="yaml" theme="kubora" value={values} onChange={(v) => setValues(v ?? '')} options={editorOptions} />}
        </div>
        {error && <div className="error-box flush">{error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="primary" disabled={!chart.trim() || saving || values === undefined} onClick={submit}>
            {saving ? 'Atualizando…' : 'Atualizar release'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ───────────────────────── Charts e repositórios ─────────────────────────

export function HelmCharts({ namespaces, namespace }: { namespaces: string[]; namespace: string }) {
  const dialog = useDialog()
  const [repos, setRepos] = useState<HelmRepo[]>()
  const [query, setQuery] = useState('')
  const [charts, setCharts] = useState<HelmChart[]>()
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const [installing, setInstalling] = useState<HelmChart>()

  const loadRepos = () =>
    helm()
      .repos()
      .then(setRepos)
      .catch((e) => (setError(errorText(e)), setRepos([])))

  const search = (q = query) =>
    helm()
      .searchCharts(q)
      .then(setCharts)
      .catch((e) => setError(errorText(e)))

  useEffect(() => {
    void loadRepos()
    void search('')
  }, [])

  useEffect(() => {
    const t = setTimeout(() => void search(query), 300)
    return () => clearTimeout(t)
  }, [query])

  const addRepo = async () => {
    const name = await dialog.prompt({ title: 'Adicionar repositório', message: 'Nome curto do repositório (ex.: bitnami)', confirmLabel: 'Próximo' })
    if (!name) return
    const url = await dialog.prompt({ title: `URL de ${name}`, message: 'ex.: https://charts.bitnami.com/bitnami', confirmLabel: 'Adicionar' })
    if (!url) return
    setBusy(`Adicionando ${name}…`)
    try {
      await helm().addRepo(name.trim(), url.trim())
      dialog.notify(`Repositório ${name} adicionado`)
      await loadRepos()
      await search()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setBusy(undefined)
    }
  }

  const removeRepo = async (r: HelmRepo) => {
    if (!(await dialog.confirm({ title: `Remover o repositório ${r.name}?`, confirmLabel: 'Remover', danger: true }))) return
    try {
      await helm().removeRepo(r.name)
      await loadRepos()
      await search()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  const updateRepos = async () => {
    setBusy('Atualizando índices dos repositórios…')
    try {
      await helm().updateRepos()
      await search()
      dialog.notify('Repositórios atualizados')
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <div className="table-view">
      <div className="toolbar">
        <h2>Charts do Helm</h2>
        <span className="count">{charts ? `${charts.length} charts` : ''}</span>
        <input className="search" placeholder="Buscar chart nos repositórios…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="repo-bar">
        <span className="field-label">Repositórios</span>
        {(repos ?? []).map((r) => (
          <span key={r.name} className="chip" title={r.url}>
            {r.name}
            <button className="chip-x" title="Remover" onClick={() => removeRepo(r)}>
              ×
            </button>
          </span>
        ))}
        {repos?.length === 0 && <span className="muted small">nenhum ainda</span>}
        <button onClick={addRepo}>+ Repositório</button>
        <button onClick={updateRepos} disabled={!repos?.length}>
          ⟳ Atualizar índices
        </button>
      </div>
      {busy && <div className="hint" style={{ margin: '0 16px 8px' }}>{busy}</div>}
      {error && <div className="error-box">{error}</div>}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Chart</th>
              <th>Versão</th>
              <th>App</th>
              <th>Descrição</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(charts ?? []).map((c) => (
              <tr key={c.name} onClick={() => setInstalling(c)}>
                <td>{c.name}</td>
                <td>{c.version}</td>
                <td>{c.appVersion}</td>
                <td title={c.description}>{c.description}</td>
                <td>
                  <button className="primary">Instalar</button>
                </td>
              </tr>
            ))}
            {charts?.length === 0 && (
              <tr>
                <td colSpan={5} className="muted center">
                  {!repos?.length
                    ? 'Adicione um repositório para ver os charts'
                    : query
                      ? 'Nenhum chart encontrado'
                      : 'Nenhum chart no índice local. Clique em "Atualizar índices" para baixar a lista dos repositórios.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {installing && (
        <InstallDialog
          chart={installing}
          namespaces={namespaces}
          namespace={namespace}
          onClose={() => setInstalling(undefined)}
          onDone={(name) => {
            setInstalling(undefined)
            dialog.notify(`${name} instalada. Veja em Helm › Releases.`)
          }}
        />
      )}
    </div>
  )
}

function InstallDialog(props: { chart: HelmChart; namespaces: string[]; namespace: string; onClose(): void; onDone(name: string): void }) {
  const { chart, namespaces, onClose, onDone } = props
  const [name, setName] = useState(chart.name.split('/').pop() ?? '')
  const [ns, setNs] = useState(props.namespace || 'default')
  const [createNs, setCreateNs] = useState(false)
  const [version, setVersion] = useState(chart.version)
  const [versions, setVersions] = useState<HelmChart[]>([])
  const [values, setValues] = useState<string>()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    helm().searchCharts(chart.name, true).then((l) => setVersions(l.filter((c) => c.name === chart.name))).catch(() => undefined)
  }, [])

  useEffect(() => {
    setValues(undefined)
    helm().chartValues(chart.name, version || undefined).then(setValues).catch((e) => (setError(errorText(e)), setValues('')))
  }, [version])

  const submit = async () => {
    setSaving(true)
    setError(undefined)
    try {
      await helm().install({ name: name.trim(), namespace: ns.trim(), chart: chart.name, version: version || undefined, values: values ?? '', createNamespace: createNs })
      onDone(name.trim())
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  const validName = /^[a-z0-9]([-a-z0-9]{0,51}[a-z0-9])?$/.test(name.trim())

  return (
    <div className="modal-backdrop">
      <div className="modal import-modal" role="dialog" aria-label="Instalar chart">
        <div className="import-head">
          <h3>Instalar {chart.name}</h3>
          <button type="button" className="icon" onClick={onClose} title="Fechar">
            ✕
          </button>
        </div>
        {chart.description && <p>{chart.description}</p>}
        <div className="import-row">
          <label className="grow">
            <span className="field-label">Nome da release</span>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="grow">
            <span className="field-label">Namespace</span>
            <input list="helm-ns" value={ns} onChange={(e) => setNs(e.target.value)} />
            <datalist id="helm-ns">
              {namespaces.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </label>
          <label className="grow">
            <span className="field-label">Versão</span>
            <select value={version} onChange={(e) => setVersion(e.target.value)}>
              {[...new Set([chart.version, ...versions.map((v) => v.version)])].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="small">
          <input type="checkbox" checked={createNs} onChange={(e) => setCreateNs(e.target.checked)} /> Criar o namespace se não existir
        </label>
        {!validName && name && <div className="warn small">Use letras minúsculas, números e hífens (até 53 caracteres).</div>}
        <span className="field-label">Values</span>
        <div className="import-editor">
          {values === undefined ? (
            <div className="muted pad">Carregando os valores padrão do chart…</div>
          ) : (
            <Editor language="yaml" theme="kubora" value={values} onChange={(v) => setValues(v ?? '')} options={editorOptions} />
          )}
        </div>
        {error && <div className="error-box flush">{error}</div>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="primary" disabled={!validName || !ns.trim() || saving || values === undefined} onClick={submit}>
            {saving ? 'Instalando…' : 'Instalar'}
          </button>
        </div>
      </div>
    </div>
  )
}
