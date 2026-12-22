import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ContextInfo, KubeconfigSourceInfo } from '@shared/api'
import { GROUPS, type ResourceKind } from '@shared/resources'
import { Icon, Logo, groupIcon, type IconName } from './icons'
import { SECURITY_TABS, type SecurityTab } from './Security'

/** Duas letras para o avatar do cluster: "rancher-desktop" → "RD", "dev" → "DE". */
function initials(name: string): string {
  const parts = name.split(/[-_@.:/\s]+/).filter(Boolean)
  const s = parts.length >= 2 ? parts[0][0] + parts[1][0] : (parts[0] ?? name).slice(0, 2)
  return s.toUpperCase()
}

/** Cor estável por nome, para reconhecer o cluster de relance. */
function avatarColor(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360
  return `hsl(${h} 45% 34%)`
}

function hostOf(server?: string): string {
  if (!server) return ''
  try {
    return new URL(server).host
  } catch {
    return server
  }
}

export type View =
  | { type: 'overview' }
  | { type: 'resource'; kind: ResourceKind }
  | { type: 'portforwards' }
  | { type: 'helm-releases' }
  | { type: 'helm-charts' }
  | { type: 'settings' }
  | { type: 'security'; tab: SecurityTab }
  | { type: 'apps' }

interface Props {
  contexts: ContextInfo[]
  sources: KubeconfigSourceInfo[]
  current?: string
  onContext(id: string): void
  onAddPaste(): void
  onAddFile(): void
  onImportLens(): void
  onRemoveSource(source: KubeconfigSourceInfo): void
  onRenameSource(source: KubeconfigSourceInfo): void
  kinds: ResourceKind[]
  view: View
  onView(v: View): void
}

const KIND_LABEL: Record<KubeconfigSourceInfo['kind'], string> = {
  system: 'sistema',
  linked: 'arquivo',
  imported: 'importado'
}

/** Menu suspenso simples que fecha ao clicar fora ou apertar Esc. */
function Menu({ trigger, title, children }: { trigger: ReactNode; title: string; children: (close: () => void) => ReactNode }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const open = pos !== null
  const setOpen = (v: boolean) => {
    if (!v) return setPos(null)
    // Posição fixa: o menu não é cortado pela barra lateral nem pela lista com rolagem.
    const r = ref.current!.getBoundingClientRect()
    setPos({
      top: r.bottom + 4,
      left: Math.max(8, Math.min(r.left, window.innerWidth - 300))
    })
  }
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="icon-btn" title={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {open && (
        <div className="menu" role="menu" style={{ top: pos!.top, left: pos!.left }}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}

export function Sidebar(props: Props) {
  const {
    contexts,
    sources,
    current,
    onContext,
    onAddPaste,
    onAddFile,
    onImportLens,
    onRemoveSource,
    onRenameSource,
    kinds,
    view,
    onView
  } = props
  // Grupos vindos dos CRDs do cluster (ex.: "CRD · cert-manager.io"), depois dos grupos fixos.
  const crdGroups = [...new Set(kinds.map((k) => k.group))]
    .filter((g) => !(GROUPS as readonly string[]).includes(g) && g !== 'Cluster')
    .sort()
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [clusterFilter, setClusterFilter] = useState('')
  const clustersRef = useRef<HTMLDivElement>(null)
  // Ao trocar de cluster (ou abrir o app), mostra o cluster conectado na lista.
  useEffect(() => {
    clustersRef.current?.querySelector('[data-current]')?.scrollIntoView({ block: 'nearest' })
  }, [current, contexts.length])
  // Grupos começam recolhidos; o grupo da tela aberta fica expandido.
  const activeGroup =
    view.type === 'resource'
      ? view.kind.group
      : view.type.startsWith('helm')
        ? 'Helm'
        : view.type === 'portforwards'
          ? 'Rede'
          : view.type === 'security'
            ? 'Segurança'
            : undefined
  const isCollapsed = (g: string) =>
    toggled[g] ?? !(g === activeGroup || (g === 'Recursos personalizados' && !!activeGroup?.startsWith('CRD · ')))
  const active = (v: View) =>
    v.type === view.type &&
    (v.type !== 'resource' || (view.type === 'resource' && view.kind.id === v.kind.id)) &&
    (v.type !== 'security' || (view.type === 'security' && view.tab === v.tab))

  // O menu do cluster abre logo abaixo do cartão do cluster conectado; clicar no cartão recolhe/expande.
  const [navOpen, setNavOpen] = useState(true)
  useEffect(() => setNavOpen(true), [current])

  const topItem = (v: View, icon: IconName, label: string, key?: string) => (
    <button key={key} className={`nav-item top ${active(v) ? 'active' : ''}`} onClick={() => onView(v)}>
      <Icon name={icon} />
      <span className="ellipsis">{label}</span>
    </button>
  )
  const kindItem = (id: string, icon: IconName) => {
    const k = kinds.find((x) => x.id === id)
    return k ? topItem({ type: 'resource', kind: k }, icon, k.label, id) : null
  }
  const subItem = (key: string, v: View, label: string, extra = '') => (
    <button key={key} className={`nav-item sub ${extra} ${active(v) ? 'active' : ''}`} onClick={() => onView(v)}>
      <span className="ellipsis">{label}</span>
    </button>
  )
  const group = (name: string, icon: IconName, children: ReactNode[], label = name) => {
    const collapsed = isCollapsed(name)
    return (
      <div key={name} className="nav-group">
        <button className="nav-group-title" aria-expanded={!collapsed} onClick={() => setToggled({ ...toggled, [name]: !collapsed })}>
          <Icon name={icon} />
          <span className="ellipsis">{label}</span>
          <span className={`chev ${collapsed ? '' : 'open'}`}>›</span>
        </button>
        {!collapsed && children}
      </div>
    )
  }
  const resourceGroup = (g: string) => {
    const items = kinds.filter((k) => k.group === g)
    if (items.length === 0) return null
    const children: ReactNode[] = []
    let sub: string | undefined
    for (const k of items) {
      if (k.subgroup && k.subgroup !== sub)
        children.push(
          <div key={`sub:${k.subgroup}`} className="nav-subtitle">
            {k.subgroup}
          </div>
        )
      sub = k.subgroup
      children.push(subItem(k.id, { type: 'resource', kind: k }, k.label))
    }
    // Grupos de API dos CRDs ficam dentro de "Recursos personalizados", cada um recolhível.
    if (g === 'Recursos personalizados') {
      for (const cg of crdGroups) {
        const cItems = kinds.filter((k) => k.group === cg)
        const collapsed = isCollapsed(cg)
        children.push(
          <div key={cg} className="nav-nested">
            <button
              className="nav-item sub nav-nested-title"
              aria-expanded={!collapsed}
              onClick={() => setToggled({ ...toggled, [cg]: !collapsed })}
            >
              <span className="ellipsis">{cg.replace(/^CRD · /, '')}</span>
              <span className={`chev ${collapsed ? '' : 'open'}`}>›</span>
            </button>
            {!collapsed && cItems.map((k) => subItem(k.id, { type: 'resource', kind: k }, k.label, 'deep'))}
          </div>
        )
      }
    }
    // Port-forwards fica dentro de Rede, depois das NetworkPolicies e antes da Gateway API.
    if (g === 'Rede') {
      const at = items.findIndex((k) => k.subgroup)
      const pf = subItem('portforwards', { type: 'portforwards' }, 'Port-forwards')
      const idx = at < 0 ? children.length : children.findIndex((c: any) => c?.key === `sub:${items[at].subgroup}`)
      children.splice(idx, 0, pf)
    }
    return group(g, groupIcon(g), children, g.startsWith('CRD · ') ? g.slice(6) : g)
  }

  const navMenu = (
    <nav className="cluster-nav" aria-label="Menu do cluster">
      {topItem({ type: 'overview' }, 'overview', 'Visão geral')}
      {topItem({ type: 'apps' }, 'apps', 'Aplicações')}
      {kindItem('nodes', 'nodes')}
      {['Workloads', 'Configuração', 'Autoscaling', 'Rede', 'Armazenamento'].map(resourceGroup)}
      {kindItem('namespaces', 'namespaces')}
      {kindItem('events', 'events')}
      {group('Helm', 'helm', [
        subItem('helm-releases', { type: 'helm-releases' }, 'Releases'),
        subItem('helm-charts', { type: 'helm-charts' }, 'Charts')
      ])}
      {['Controle de acesso', 'Recursos personalizados'].map(resourceGroup)}
      {group(
        'Segurança',
        'shield',
        SECURITY_TABS.map((t) => subItem(`sec-${t.id}`, { type: 'security', tab: t.id }, t.label))
      )}
    </nav>
  )

  return (
    <aside className="sidebar">
      <div className="brand">
        <Logo size={26} />
        <span>
          K8s<b>Vision</b>
        </span>
      </div>
      <div className="clusters">
        <div className="clusters-head">
          <span>Clusters</span>
          <Menu trigger="+" title="Adicionar clusters">
            {(close) => (
              <>
                <button role="menuitem" onClick={() => (close(), onAddPaste())}>
                  <span className="menu-ico">⎘</span> Adicionar kubeconfig colando o texto
                </button>
                <button role="menuitem" onClick={() => (close(), onAddFile())}>
                  <span className="menu-ico">📄</span> Adicionar kubeconfig de um arquivo
                </button>
                <button role="menuitem" onClick={() => (close(), onImportLens())}>
                  <span className="menu-ico">⇪</span> Importar clusters do Lens
                </button>
              </>
            )}
          </Menu>
        </div>
        {contexts.length > 4 && (
          <input
            className="cluster-filter"
            placeholder="Filtrar clusters…"
            value={clusterFilter}
            onChange={(e) => setClusterFilter(e.target.value)}
          />
        )}
        <div className="clusters-list" ref={clustersRef}>
          {sources.length === 0 && <div className="muted small pad-x">Nenhum kubeconfig. Use o + para adicionar.</div>}
          {sources.map((s) => {
            const q = clusterFilter.trim().toLowerCase()
            const items = contexts.filter(
              (c) => c.sourceId === s.id && (!q || `${c.name} ${c.server ?? ''} ${s.label}`.toLowerCase().includes(q))
            )
            if (q && items.length === 0) return null
            // Sem cabeçalho de grupo: só os cartões. As opções do kubeconfig ficam no "⋯" de cada cartão.
            const options = s.removable && (
              <Menu trigger="⋯" title={`Opções de "${s.label}"`}>
                {(close) => (
                  <>
                    <div className="menu-note">
                      {s.label} · {KIND_LABEL[s.kind]}
                    </div>
                    {s.kind === 'imported' && (
                      <button role="menuitem" onClick={() => (close(), onRenameSource(s))}>
                        Renomear
                      </button>
                    )}
                    <button role="menuitem" className="danger" onClick={() => (close(), onRemoveSource(s))}>
                      Remover do K8sVision
                    </button>
                  </>
                )}
              </Menu>
            )
            return (
              <div key={s.id} className="source">
                {s.error && (
                  <div className="source-error small" title={s.path}>
                    <span>
                      {s.label}: não foi possível ler ({s.error})
                    </span>
                    {options}
                  </div>
                )}
                {items.map((c) => {
                  const on = c.id === current
                  const expanded = on && navOpen
                  return (
                    <div key={c.id} className="cluster-block">
                      <div className={`cluster-card ${on ? 'active' : ''}`} data-current={on || undefined}>
                        <button
                          className="cluster-main"
                          title={`${c.name}\n${c.server ?? ''}\nKubeconfig: ${s.label}`}
                          aria-expanded={on ? expanded : undefined}
                          onClick={() => (on ? setNavOpen(!navOpen) : onContext(c.id))}
                        >
                          <span className={`chev ${expanded ? 'open' : ''}`} aria-hidden="true">
                            ›
                          </span>
                          <span className="avatar" style={{ background: avatarColor(c.name) }}>
                            {initials(c.name)}
                            <span className={`status ${on ? 'on' : ''}`} />
                          </span>
                          <span className="cluster-text">
                            <span className="cluster-name">{c.name}</span>
                            <span className="cluster-sub">{on ? 'Conectado' : hostOf(c.server) || 'Clique para conectar'}</span>
                          </span>
                        </button>
                        {options}
                      </div>
                      {expanded && navMenu}
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
      <div className="sidebar-foot">{topItem({ type: 'settings' }, 'settings', 'Preferências')}</div>
    </aside>
  )
}
