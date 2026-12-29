import { NamespacePicker } from './components/NamespacePicker'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ContextInfo, KubeconfigSourceInfo } from '@shared/api'
import { kindFromCrd, resolveCatalog, RESOURCES, type KubeObject, type ResourceKind } from '@shared/resources'
import { DetailsPanel } from './components/DetailsPanel'
import { AiSettings } from './components/AiSettings'
import { AiPanel } from './components/AiPanel'
import { ClusterPrefs } from './components/ClusterPrefs'
import { Icon } from './components/icons'
import { DialogProvider, useDialog } from './components/Dialog'
import { CommandPalette } from './components/CommandPalette'
import { CreateResource } from './components/CreateResource'
import { Dock, type DockTab } from './components/Dock'
import { HelmCharts, HelmReleases } from './components/Helm'
import { ImportKubeconfig, type ImportRequest } from './components/ImportKubeconfig'
import { LensImport } from './components/LensImport'
import { Security } from './components/Security'
import { Applications } from './components/Applications'
import { Overview } from './components/Overview'
import { PortForwards } from './components/PortForwards'
import { ResourceTable } from './components/ResourceTable'
import { NodeTopology } from './components/NodeTopology'
import { Sidebar, type View } from './components/Sidebar'
import { errorText, kube } from './util'

function Main() {
  const dialog = useDialog()
  const [contexts, setContexts] = useState<ContextInfo[]>([])
  const [sources, setSources] = useState<KubeconfigSourceInfo[]>([])
  const [importReq, setImportReq] = useState<ImportRequest | null>(null)
  const [createFor, setCreateFor] = useState<{ kind?: string } | null>(null)
  const [dockTabs, setDockTabs] = useState<DockTab[]>([])
  const [dockActive, setDockActive] = useState<string>()
  const [dockOpen, setDockOpen] = useState(false)
  const [dockHeight, setDockHeight] = useState(280)
  const newTerminal = () => {
    const ctx = contexts.find((c) => c.id === current)
    const key = `t${Date.now()}`
    setDockTabs((t) => [...t, { key, title: `${ctx?.name ?? 'terminal'} #${t.length + 1}` }])
    setDockActive(key)
    setDockOpen(true)
  }
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [lensOpen, setLensOpen] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'k' || (e.shiftKey && e.key.toLowerCase() === 'p'))) {
        e.preventDefault()
        setPaletteOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const closeTerminal = (key: string) => {
    setDockTabs((t) => {
      const rest = t.filter((x) => x.key !== key)
      if (dockActive === key) setDockActive(rest[rest.length - 1]?.key)
      if (rest.length === 0) setDockOpen(false)
      return rest
    })
  }
  const [current, setCurrent] = useState<string>()
  const currentCtx = contexts.find((c) => c.id === current)
  const [namespaces, setNamespaces] = useState<string[]>([])
  // Namespaces marcados no seletor do topo; nenhum = todos. Com um só, as listas são pedidas
  // já filtradas ao cluster; com vários, cada tela junta e filtra os marcados.
  const [selNs, setSelNs] = useState<string[]>([])
  const namespace = selNs.length === 1 ? selNs[0] : ''
  const nsFilter = selNs.length > 1 ? selNs : undefined
  const setNamespace = (n: string) => setSelNs(n ? [n] : [])
  const [crdKinds, setCrdKinds] = useState<ResourceKind[]>([])
  const [baseKinds, setBaseKinds] = useState<ResourceKind[]>(RESOURCES)
  const [view, setView] = useState<View>({ type: 'overview' })
  const [selected, setSelected] = useState<KubeObject>()
  const [refreshKey, setRefreshKey] = useState(0)
  const [loading, setLoading] = useState(true)

  const loadContexts = useCallback(async () => {
    const res = await kube().listContexts()
    setContexts(res.contexts)
    setSources(res.sources)
    setCurrent(res.current)
    setLoading(false)
  }, [])

  useEffect(() => {
    void loadContexts()
  }, [loadContexts])

  // Ao trocar de cluster: recarrega namespaces e CRDs.
  useEffect(() => {
    if (!current) return
    setSelected(undefined)
    setNamespace(contexts.find((c) => c.id === current)?.namespace ?? '')
    kube()
      .listNamespaces()
      .then(setNamespaces)
      .catch(() => setNamespaces([]))
    kube()
      .list('apiextensions.k8s.io/v1', 'CustomResourceDefinition')
      .then((crds) => {
        const { kinds: resolved, covered } = resolveCatalog(crds)
        setBaseKinds(resolved)
        setCrdKinds(
          crds
            .filter((c) => !covered.has(c.metadata.name))
            .map(kindFromCrd)
            .sort((a, b) => a.label.localeCompare(b.label))
        )
      })
      .catch(() => {
        setBaseKinds(resolveCatalog([]).kinds)
        setCrdKinds([])
      })
  }, [current])

  const kinds = useMemo(() => [...baseKinds, ...crdKinds], [baseKinds, crdKinds])

  const switchContext = async (name: string) => {
    try {
      await kube().useContext(name)
      setCurrent(name)
      setRefreshKey((k) => k + 1)
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  const addPaste = () => setImportReq({ mode: 'paste', text: '', label: '' })

  const addFile = async () => {
    try {
      const f = await kube().pickKubeconfigFile()
      if (f) setImportReq({ mode: 'file', text: f.text, label: f.name, origin: f.path })
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  const onImported = async (res: { added: number; activated?: string; warnings: string[]; label: string }) => {
    setImportReq(null)
    dialog.notify(`${res.added} cluster(s) adicionado(s) em "${res.label}"`)
    await loadContexts()
    setRefreshKey((k) => k + 1)
  }

  const removeSource = async (s: KubeconfigSourceInfo) => {
    const ok = await dialog.confirm({
      title: `Remover "${s.label}"?`,
      message:
        s.kind === 'imported'
          ? 'Os clusters deste grupo saem do K8sVision e a cópia guardada pelo app é apagada. Nenhum arquivo seu é alterado.'
          : 'O arquivo deixa de ser lido pelo K8sVision. O arquivo em si não é apagado.',
      confirmLabel: 'Remover',
      danger: true
    })
    if (!ok) return
    try {
      await kube().removeKubeconfigSource(s.id)
      await loadContexts()
      setRefreshKey((k) => k + 1)
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  const renameSource = async (s: KubeconfigSourceInfo) => {
    const label = await dialog.prompt({ title: 'Renomear grupo', value: s.label, confirmLabel: 'Salvar' })
    if (!label) return
    try {
      await kube().renameKubeconfigSource(s.id, label)
      await loadContexts()
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  // Ferramenta de IA escolhida em Preferências (mostra o botão "Perguntar à IA").
  const [aiTool, setAiTool] = useState('none')
  const loadAi = () => kube().ai.status().then((s) => setAiTool(s.selected)).catch(() => undefined)
  useEffect(() => {
    void loadAi()
  }, [])
  // Painel lateral da IA: abrir de novo com ele aberto só traz o foco; "Nova conversa" reinicia.
  const [aiOpen, setAiOpen] = useState(false)
  const [aiSession, setAiSession] = useState(0)
  const [aiWidth, setAiWidth] = useState(Math.round(Math.min(720, window.innerWidth * 0.4)))
  const askAi = () => {
    if (!aiOpen) setAiSession((s) => s + 1)
    setAiOpen(true)
  }
  // Informa ao processo principal o que está na tela, para a IA (MCP) saber o contexto.
  useEffect(() => {
    kube().ai.reportState({
      namespace: namespace || (nsFilter ? nsFilter.join(',') : undefined),
      view: view.type === 'resource' ? view.kind.label : view.type,
      selected: selected ? { kind: selected.kind, name: selected.metadata.name, namespace: selected.metadata.namespace } : undefined
    })
  }, [selNs, view, selected])
  // A IA pediu para abrir uma tela (ferramenta abrir_no_app do MCP).
  useEffect(
    () =>
      kube().ai.onNavigate(async (nav) => {
        const k = kinds.find((x) => x.id === nav.kindId)
        if (!k) return
        setView({ type: 'resource', kind: k })
        setSelected(undefined)
        if (nav.name) {
          try {
            setSelected(await kube().get({ apiVersion: k.apiVersion, kind: k.kind, name: nav.name, namespace: k.namespaced ? nav.namespace : undefined }))
          } catch (err) {
            dialog.notify(errorText(err), 'error')
          }
        }
      }),
    [kinds]
  )

  /** Abre um objeto vindo da Visão geral (alertas, nós) na tela do recurso. */
  const openObject = async (ref: { kind: string; apiVersion?: string; name: string; namespace?: string }) => {
    const k = kinds.find((x) => x.kind === ref.kind && (!ref.apiVersion || x.apiVersion === ref.apiVersion)) ?? kinds.find((x) => x.kind === ref.kind)
    if (!k) return
    setView({ type: 'resource', kind: k })
    setSelected(undefined)
    try {
      setSelected(await kube().get({ apiVersion: k.apiVersion, kind: k.kind, name: ref.name, namespace: k.namespaced ? ref.namespace : undefined }))
    } catch (err) {
      dialog.notify(errorText(err), 'error')
    }
  }

  const changeView = (v: View) => {
    setView(v)
    setSelected(undefined)
  }

  const selectedKind = view.type === 'resource' ? view.kind : undefined

  return (
    <div className="app">
      <Sidebar
        contexts={contexts}
        sources={sources}
        current={current}
        onContext={switchContext}
        onAddPaste={addPaste}
        onAddFile={addFile}
        onImportLens={() => setLensOpen(true)}
        onRemoveSource={removeSource}
        onRenameSource={renameSource}
        kinds={kinds}
        view={view}
        onView={changeView}
      />
      <main>
        <div className="topbar">
          <div className="crumb">
            <span className="muted">{currentCtx ? `${currentCtx.sourceLabel} / ` : ''}</span>
            <strong>{currentCtx?.name ?? 'sem cluster'}</strong>
          </div>
          <button className="palette-btn" onClick={() => setPaletteOpen(true)} title="Paleta de comandos">
            🔍 Buscar ações <kbd>Ctrl K</kbd>
          </button>
          <NamespacePicker namespaces={namespaces} selected={selNs} onChange={setSelNs} />
          <button onClick={() => setRefreshKey((k) => k + 1)} title="Atualizar">
            ⟳ Atualizar
          </button>
          <button
            disabled={!current}
            onClick={() => (dockTabs.length && !dockOpen ? setDockOpen(true) : newTerminal())}
            title="Terminal local com kubectl apontado para este cluster"
          >
            ⌨ Terminal{dockTabs.length && !dockOpen ? ` (${dockTabs.length})` : ''}
          </button>
          {aiTool !== 'none' && (
            <button className="ai-btn" disabled={!current} onClick={askAi} title="Abrir o assistente de IA ao lado, já apontado para este cluster">
              <Icon name="ai" size={15} /> Perguntar à IA
            </button>
          )}
          <button className="primary" disabled={!current} onClick={() => setCreateFor({ kind: selectedKind?.kind })} title="Criar recurso a partir de YAML">
            + Novo recurso
          </button>
        </div>
        <div className={`content ${selected ? 'with-details' : ''}`}>
          {loading ? (
            <div className="muted pad">Carregando…</div>
          ) : contexts.length === 0 && view.type === 'settings' ? (
            <div className="primary-pane">
              <ClusterPrefs onChanged={() => void loadContexts()} />
            </div>
          ) : contexts.length === 0 ? (
            <div className="empty">
              <h2>Nenhum cluster ainda</h2>
              <p className="muted">
                Cole um kubeconfig ou escolha um arquivo para começar. Para usar os clusters do kubeconfig deste computador (~/.kube/config), ligue a opção em Preferências.
              </p>
              <div className="empty-actions">
                <button className="primary" onClick={addPaste}>
                  Colar kubeconfig
                </button>
                <button onClick={addFile}>Abrir arquivo…</button>
                <button onClick={() => setView({ type: 'settings' })}>Preferências</button>
              </div>
            </div>
          ) : (
            <>
              <div className="primary-pane">
                {view.type === 'overview' && <Overview refreshKey={refreshKey} onOpen={(r) => void openObject(r)} />}
                {view.type === 'portforwards' && <PortForwards />}
                {view.type === 'apps' && <Applications namespace={namespace} nsFilter={nsFilter} refreshKey={refreshKey} onOpenPod={(ns, name) => void openObject({ kind: 'Pod', apiVersion: 'v1', name, namespace: ns })} />}
                {view.type === 'security' && <Security tab={view.tab} refreshKey={refreshKey} />}
                {view.type === 'settings' && (
                  <div className="prefs-scroll">
                    <ClusterPrefs onChanged={() => void loadContexts()} />
                    <AiSettings onChanged={() => void loadAi()} />
                  </div>
                )}
                {view.type === 'helm-releases' && <HelmReleases namespace={namespace} nsFilter={nsFilter} refreshKey={refreshKey} />}
                {view.type === 'helm-charts' && <HelmCharts namespaces={namespaces} namespace={namespace} />}
                {view.type === 'resource' && (
                  <ResourceTable
                    kind={view.kind}
                    namespace={namespace}
                    nsFilter={nsFilter}
                    refreshKey={refreshKey}
                    selectedUid={selected?.metadata.uid}
                    onSelect={setSelected}
                    onCreate={view.kind.kind === 'Event' ? undefined : () => setCreateFor({ kind: view.kind.kind })}
                    footer={
                      view.kind.kind === 'Node' ? (
                        <NodeTopology
                          onOpenNode={setSelected}
                          onOpenPod={(p) => void openObject({ kind: 'Pod', apiVersion: 'v1', name: p.metadata.name, namespace: p.metadata.namespace })}
                        />
                      ) : undefined
                    }
                  />
                )}
              </div>
              {selected && selectedKind && (
                <DetailsPanel
                  key={selected.metadata.uid}
                  kind={selectedKind}
                  object={selected}
                  onClose={() => setSelected(undefined)}
                  onChanged={() => setRefreshKey((k) => k + 1)}
                  onOpenObject={(r) => void openObject(r)}
                  onOpenPod={(pod) => {
                    const pods = kinds.find((k) => k.id === 'pods')
                    if (!pods) return
                    setView({ type: 'resource', kind: pods })
                    setSelected(pod)
                  }}
                />
              )}
            </>
          )}
        </div>
        {dockTabs.length > 0 && (
          <div style={{ display: dockOpen ? 'block' : 'none' }}>
            <Dock
              tabs={dockTabs}
              active={dockActive}
              height={dockHeight}
              onSelect={setDockActive}
              onClose={closeTerminal}
              onNew={newTerminal}
              onHide={() => setDockOpen(false)}
              onResize={setDockHeight}
            />
          </div>
        )}
      </main>
      {aiOpen && (
        <AiPanel
          key={aiSession}
          session={aiSession}
          width={aiWidth}
          onResize={setAiWidth}
          onClose={() => setAiOpen(false)}
          onNewSession={() => setAiSession((s) => s + 1)}
        />
      )}
      {importReq && <ImportKubeconfig request={importReq} onClose={() => setImportReq(null)} onImported={onImported} />}
      {lensOpen && (
        <LensImport
          onClose={() => setLensOpen(false)}
          onImported={async (count) => {
            setLensOpen(false)
            dialog.notify(`${count} kubeconfig(s) importado(s) do Lens`)
            await loadContexts()
            setRefreshKey((k) => k + 1)
          }}
        />
      )}
      {paletteOpen && (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          commands={[
            { id: 'go:overview', label: 'Ir para Visão geral', hint: 'navegar', run: () => changeView({ type: 'overview' }) },
            { id: 'go:pf', label: 'Ir para Port-forwards', hint: 'navegar', run: () => changeView({ type: 'portforwards' }) },
            { id: 'go:helm', label: 'Ir para Releases do Helm', hint: 'Helm', run: () => changeView({ type: 'helm-releases' }) },
            { id: 'go:charts', label: 'Ir para Charts do Helm', hint: 'Helm', run: () => changeView({ type: 'helm-charts' }) },
            ...kinds.map((k) => ({ id: `kind:${k.id}`, label: `Ir para ${k.label}`, hint: k.group, run: () => changeView({ type: 'resource', kind: k }) })),
            { id: 'new', label: 'Novo recurso (YAML)', hint: 'criar', run: () => setCreateFor({ kind: selectedKind?.kind }) },
            ...kinds
              .filter((k) => ['Deployment', 'Service', 'ConfigMap', 'Secret', 'Job', 'CronJob', 'Ingress', 'Namespace', 'PersistentVolumeClaim'].includes(k.kind))
              .map((k) => ({ id: `new:${k.id}`, label: `Criar ${k.label}`, hint: 'criar', run: () => setCreateFor({ kind: k.kind }) })),
            { id: 'term', label: 'Abrir terminal local (kubectl)', hint: 'terminal', run: newTerminal },
            { id: 'ai', label: 'Perguntar à IA', hint: 'IA', run: askAi },
            { id: 'prefs', label: 'Preferências: ferramentas externas de IA', hint: 'preferências', run: () => changeView({ type: 'settings' }) },
            { id: 'refresh', label: 'Atualizar dados', hint: 'F5', run: () => setRefreshKey((k) => k + 1) },
            { id: 'import:paste', label: 'Adicionar kubeconfig colando o texto', hint: 'clusters', run: addPaste },
            { id: 'import:file', label: 'Adicionar kubeconfig de um arquivo', hint: 'clusters', run: () => void addFile() },
            { id: 'import:lens', label: 'Importar clusters do Lens', hint: 'clusters', run: () => setLensOpen(true) },
            ...contexts.map((c) => ({ id: `ctx:${c.id}`, label: `Trocar para o cluster ${c.name}`, hint: c.sourceLabel, run: () => void switchContext(c.id) })),
            { id: 'ns:all', label: 'Namespace: todos', hint: 'namespace', run: () => setNamespace('') },
            ...namespaces.map((n) => ({ id: `ns:${n}`, label: `Namespace: ${n}`, hint: 'namespace', run: () => setNamespace(n) }))
          ]}
        />
      )}
      {createFor && (
        <CreateResource
          kind={createFor.kind}
          namespaces={namespaces}
          namespace={namespace}
          onClose={() => setCreateFor(null)}
          onCreated={(created) => {
            setCreateFor(null)
            dialog.notify(created.length === 1 ? `Criado: ${created[0]}` : `${created.length} recursos criados`)
            setRefreshKey((k) => k + 1)
          }}
        />
      )}
    </div>
  )
}

export default function App() {
  return (
    <DialogProvider>
      <Main />
    </DialogProvider>
  )
}
