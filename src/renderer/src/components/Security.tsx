import { Fragment, useEffect, useMemo, useState } from 'react'
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState
} from '@tanstack/react-table'
import type { AuditReport, ImageScan, SecurityData, SevCount, Severity, Vuln } from '@shared/api'
import { age } from '@shared/resources'
import { errorText, kube } from '../util'
import { Icon } from './icons'

export type SecurityTab = 'overview' | 'images' | 'resources' | 'roles'

export const SECURITY_TABS: { id: SecurityTab; label: string }[] = [
  { id: 'overview', label: 'Visão geral' },
  { id: 'images', label: 'Imagens' },
  { id: 'resources', label: 'Configuração' },
  { id: 'roles', label: 'Permissões (RBAC)' }
]

const SEVS: { key: keyof SevCount; sev: Severity; label: string; color: string }[] = [
  { key: 'critical', sev: 'CRITICAL', label: 'Crítica', color: '#f05252' },
  { key: 'high', sev: 'HIGH', label: 'Alta', color: '#ff8a4c' },
  { key: 'medium', sev: 'MEDIUM', label: 'Média', color: '#e3a008' },
  { key: 'low', sev: 'LOW', label: 'Baixa', color: '#60a5fa' },
  { key: 'unknown', sev: 'UNKNOWN', label: 'Desconhecida', color: '#8b95a1' }
]
const SEV_LABEL: Record<Severity, string> = { CRITICAL: 'Crítica', HIGH: 'Alta', MEDIUM: 'Média', LOW: 'Baixa', UNKNOWN: 'Desconhecida' }
const SEV_RANK: Record<Severity, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 }
const zero = (): SevCount => ({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0 })
const add = (a: SevCount, b: SevCount): SevCount => ({
  critical: a.critical + b.critical,
  high: a.high + b.high,
  medium: a.medium + b.medium,
  low: a.low + b.low,
  unknown: a.unknown + b.unknown
})
const total = (s: SevCount) => s.critical + s.high + s.medium + s.low + s.unknown
const fromChecks = (checks: { severity: Severity }[]): SevCount => {
  const s = zero()
  for (const c of checks) s[SEVS.find((x) => x.sev === c.severity)!.key]++
  return s
}

const INSTALL = `helm repo add aqua https://aquasecurity.github.io/helm-charts/
helm repo update
helm install trivy-operator aqua/trivy-operator \\
  --namespace trivy-system --create-namespace`

/**
 * Central de segurança: mostra os relatórios do Trivy Operator que já estão no cluster
 * (vulnerabilidades das imagens, configuração dos recursos e permissões RBAC).
 * O K8sVision só lê; quem faz as varreduras é o Trivy Operator.
 */
export function Security({ tab, refreshKey }: { tab: SecurityTab; refreshKey: number }) {
  const [data, setData] = useState<SecurityData>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    setLoading(true)
    Promise.resolve()
      .then(() => kube().security())
      .then((d) => alive && (setData(d), setError(undefined)))
      .catch((e) => alive && setError(errorText(e)))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [refreshKey, reload])

  const title = SECURITY_TABS.find((t) => t.id === tab)!.label
  return (
    <div className="sec">
      <div className="sec-title">
        <Icon name="shield" size={20} />
        <h2>Segurança · {title}</h2>
        <span className="muted small">relatórios do Trivy Operator</span>
        <button className="sec-reload" onClick={() => setReload((n) => n + 1)} disabled={loading}>
          {loading ? 'Lendo…' : '⟳ Recarregar'}
        </button>
      </div>
      {error && <div className="error-box">{error}</div>}
      {!data && !error && <div className="muted pad">Lendo relatórios de segurança…</div>}
      {data && !data.installed && <NotInstalled />}
      {data?.installed && (
        <>
          {data.errors.length > 0 && <div className="hint">Alguns relatórios não puderam ser lidos: {data.errors.join(' · ')}</div>}
          {tab === 'overview' && <SecOverview d={data} />}
          {tab === 'images' && <Images images={data.images} />}
          {tab === 'resources' && (
            <Audit reports={data.configs} empty="Nenhum relatório de configuração ainda. O Trivy Operator gera um por workload depois da primeira varredura." />
          )}
          {tab === 'roles' && <Audit reports={data.roles} empty="Nenhum relatório de RBAC ainda. O Trivy Operator gera um por Role e ClusterRole." />}
        </>
      )}
    </div>
  )
}

function NotInstalled() {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  return (
    <>
      <div className="sec-banner">
        <Icon name="shield" size={18} />
        <span>
          O <b>Trivy Operator</b> não está instalado neste cluster. Ele faz as varreduras de vulnerabilidades e de configuração que esta área mostra.
        </span>
        <button className="primary" onClick={() => setOpen(true)}>
          Como instalar
        </button>
      </div>
      <div className="sec-empty">
        <div className="sec-empty-grid">
          {['Vulnerabilidades nas imagens', 'Configuração dos recursos', 'Permissões (RBAC)'].map((t) => (
            <div key={t} className="ov-card ghost">
              <div className="ov-card-head">{t}</div>
              <div className="ghost-ring" />
            </div>
          ))}
        </div>
        <p className="muted">
          Depois de instalado, o Trivy Operator analisa cada workload sozinho e grava os resultados no próprio cluster. O K8sVision só lê esses
          relatórios: não envia nada para fora e não precisa de nenhuma ferramenta extra no seu computador.
        </p>
      </div>
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div className="modal sec-modal" onClick={(e) => e.stopPropagation()}>
            <h3>Instalar o Trivy Operator</h3>
            <p>
              Rode os comandos abaixo num terminal com acesso ao cluster. É preciso permissão de administrador do cluster. O operador baixa as
              imagens dele e a base de vulnerabilidades da internet, então os nós precisam conseguir acessar os registros públicos.
            </p>
            <pre className="sec-code">{INSTALL}</pre>
            <p className="muted small">
              Também dá para instalar pela área Helm do K8sVision, com o repositório aqua e o chart trivy-operator no namespace trivy-system.
            </p>
            <div className="modal-actions">
              <button onClick={() => setOpen(false)}>Fechar</button>
              <button
                className="primary"
                onClick={() => void navigator.clipboard.writeText(INSTALL).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
              >
                {copied ? 'Copiado ✓' : 'Copiar comandos'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// Visão geral
// ---------------------------------------------------------------------------

/** Junta os relatórios por imagem: a mesma imagem pode rodar em vários workloads. */
interface ImageGroup {
  image: string
  os?: string
  workloads: { namespace: string; owner: string; container: string }[]
  summary: SevCount
  updated?: string
  vulns: Vuln[]
}

function groupImages(images: ImageScan[]): ImageGroup[] {
  const map = new Map<string, ImageGroup>()
  for (const s of images) {
    const g = map.get(s.image)
    const w = { namespace: s.namespace, owner: s.owner, container: s.container }
    if (!g) map.set(s.image, { image: s.image, os: s.os, workloads: [w], summary: s.summary, updated: s.updated, vulns: s.vulns })
    else {
      g.workloads.push(w)
      if ((s.updated ?? '') > (g.updated ?? '')) g.updated = s.updated
    }
  }
  return [...map.values()]
}

function SecOverview({ d }: { d: SecurityData }) {
  const groups = useMemo(() => groupImages(d.images), [d.images])
  const vulnSum = groups.reduce((a, g) => add(a, g.summary), zero())
  const cfgSum = d.configs.reduce((a, r) => add(a, fromChecks(r.checks)), zero())
  const rbacSum = d.roles.reduce((a, r) => add(a, fromChecks(r.checks)), zero())
  const fixable = groups.reduce((n, g) => n + g.vulns.filter((v) => v.fixed && SEV_RANK[v.severity] >= 3).length, 0)
  const worst = [...groups].sort((a, b) => b.summary.critical - a.summary.critical || b.summary.high - a.summary.high).slice(0, 8)
  // CVEs críticas que aparecem em mais imagens.
  const cves = new Map<string, { v: Vuln; images: Set<string> }>()
  for (const g of groups)
    for (const v of g.vulns)
      if (v.severity === 'CRITICAL') {
        const c = cves.get(v.id) ?? { v, images: new Set<string>() }
        c.images.add(g.image)
        cves.set(v.id, c)
      }
  const topCves = [...cves.values()].sort((a, b) => b.images.size - a.images.size).slice(0, 8)
  return (
    <div className="sec-ov">
      <div className="sec-cards">
        <SevCard title="Vulnerabilidades nas imagens" sub={`${groups.length} imagens analisadas`} s={vulnSum} />
        <SevCard title="Configuração dos recursos" sub={`${d.configs.length} recursos · ${total(cfgSum)} falhas`} s={cfgSum} />
        <SevCard title="Permissões (RBAC)" sub={`${d.roles.length} roles · ${total(rbacSum)} falhas`} s={rbacSum} />
        <div className="ov-card sec-facts">
          <div className="ov-card-head">Resumo</div>
          <div className="fact">
            <b className={fixable ? 'warn' : 'ok'}>{fixable}</b> vulnerabilidades críticas ou altas já têm correção (atualizar a imagem resolve)
          </div>
          <div className="fact">
            <b className={d.secrets.length ? 'error' : 'ok'}>{d.secrets.length}</b> segredos expostos dentro de imagens
          </div>
          <div className="fact">
            <b>{groups.filter((g) => g.summary.critical > 0).length}</b> imagens com pelo menos uma vulnerabilidade crítica
          </div>
        </div>
      </div>
      <div className="sec-two">
        <div className="ov-card">
          <div className="ov-card-head">Imagens mais expostas</div>
          <table className="compact">
            <thead>
              <tr>
                <th>Imagem</th>
                <th>Workloads</th>
                <th className="num">Crít.</th>
                <th className="num">Alta</th>
                <th>Análise</th>
              </tr>
            </thead>
            <tbody>
              {worst.map((g) => (
                <tr key={g.image}>
                  <td className="mono ellipsis-cell" title={g.image}>{g.image}</td>
                  <td>{g.workloads.length}</td>
                  <td className="num"><SevNum n={g.summary.critical} sev="CRITICAL" /></td>
                  <td className="num"><SevNum n={g.summary.high} sev="HIGH" /></td>
                  <td>{g.updated ? age(g.updated) : '—'}</td>
                </tr>
              ))}
              {worst.length === 0 && (
                <tr><td colSpan={5} className="muted center">Nenhuma imagem analisada ainda.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="ov-card">
          <div className="ov-card-head">Vulnerabilidades críticas mais comuns</div>
          <table className="compact">
            <thead>
              <tr>
                <th>CVE</th>
                <th>Pacote</th>
                <th className="num">Imagens</th>
                <th>Correção</th>
              </tr>
            </thead>
            <tbody>
              {topCves.map(({ v, images }) => (
                <tr key={v.id}>
                  <td><CveLink v={v} /></td>
                  <td className="mono">{v.pkg}</td>
                  <td className="num">{images.size}</td>
                  <td className="mono">{v.fixed ?? <span className="muted">sem correção</span>}</td>
                </tr>
              ))}
              {topCves.length === 0 && (
                <tr><td colSpan={4} className="muted center">Nenhuma vulnerabilidade crítica.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {d.secrets.length > 0 && (
        <div className="ov-card">
          <div className="ov-card-head">Segredos expostos em imagens</div>
          <p className="muted small">O K8sVision mostra só o tipo e o arquivo; o valor encontrado nunca é exibido.</p>
          <table className="compact">
            <thead>
              <tr><th>Severidade</th><th>Tipo</th><th>Arquivo</th><th>Imagem</th><th>Workload</th></tr>
            </thead>
            <tbody>
              {d.secrets.map((s, i) => (
                <tr key={i}>
                  <td><SevBadge sev={s.severity} /></td>
                  <td>{s.title}</td>
                  <td className="mono">{s.target}</td>
                  <td className="mono ellipsis-cell" title={s.image}>{s.image}</td>
                  <td>{s.namespace}/{s.owner}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/** Cartão com anel segmentado por severidade. */
function SevCard({ title, sub, s }: { title: string; sub: string; s: SevCount }) {
  const t = total(s)
  const R = 40
  const len = 2 * Math.PI * R
  let off = 0
  return (
    <div className="ov-card">
      <div className="ov-card-head">{title}</div>
      <div className="rc-body">
        <svg width="100" height="100" viewBox="0 0 100 100">
          <circle cx="50" cy="50" r={R} fill="none" stroke="var(--line)" strokeWidth="10" />
          {t > 0 &&
            SEVS.map((x) => {
              const part = (s[x.key] / t) * len
              const el = (
                <circle
                  key={x.key}
                  cx="50"
                  cy="50"
                  r={R}
                  fill="none"
                  stroke={x.color}
                  strokeWidth="10"
                  strokeDasharray={`${part} ${len}`}
                  strokeDashoffset={-off}
                  transform="rotate(-90 50 50)"
                />
              )
              off += part
              return el
            })}
          <text x="50" y="52" textAnchor="middle" className="ring-center">{t}</text>
          <text x="50" y="66" textAnchor="middle" className="ring-sub">{t === 1 ? 'item' : 'itens'}</text>
        </svg>
        <ul className="legend">
          {SEVS.filter((x) => x.key !== 'unknown' || s.unknown > 0).map((x) => (
            <li key={x.key}>
              <i style={{ background: x.color }} /> {x.label} <b>{s[x.key]}</b>
            </li>
          ))}
        </ul>
      </div>
      <div className="muted small">{sub}</div>
    </div>
  )
}

function SevBadge({ sev }: { sev: Severity }) {
  return <span className={`sev-badge s-${sev.toLowerCase()}`}>{SEV_LABEL[sev]}</span>
}
function SevNum({ n, sev }: { n: number; sev: Severity }) {
  return <span className={n ? `sev-num s-${sev.toLowerCase()}` : 'muted'}>{n}</span>
}
function CveLink({ v }: { v: Vuln }) {
  return v.link && /^https:\/\//.test(v.link) ? (
    <a className="mono" href={v.link} onClick={(e) => (e.preventDefault(), void kube().openExternal(v.link!))} title={v.title}>
      {v.id}
    </a>
  ) : (
    <span className="mono" title={v.title}>{v.id}</span>
  )
}

// ---------------------------------------------------------------------------
// Imagens
// ---------------------------------------------------------------------------

const imgCol = createColumnHelper<ImageGroup>()

function Images({ images }: { images: ImageScan[] }) {
  const data = useMemo(() => groupImages(images), [images])
  const [search, setSearch] = useState('')
  const [sorting, setSorting] = useState<SortingState>([{ id: 'critical', desc: true }])
  const [open, setOpen] = useState<string>()
  const columns = useMemo(
    () =>
      [
        imgCol.accessor('image', { header: 'Imagem', cell: (c) => <span className="mono" title={c.getValue()}>{c.getValue()}</span> }),
        imgCol.accessor((g) => g.workloads.map((w) => `${w.namespace}/${w.owner}`).join(' '), {
          id: 'workloads',
          header: 'Workloads',
          cell: (c) => {
            const w = c.row.original.workloads
            return (
              <span title={w.map((x) => `${x.namespace}/${x.owner} (${x.container})`).join('\n')}>
                {w[0].namespace}/{w[0].owner}
                {w.length > 1 && <span className="muted"> +{w.length - 1}</span>}
              </span>
            )
          }
        }),
        ...SEVS.slice(0, 4).map((x) =>
          imgCol.accessor((g) => g.summary[x.key], {
            id: x.key,
            header: x.label,
            cell: (c) => <SevNum n={c.getValue()} sev={x.sev} />
          })
        ),
        imgCol.accessor((g) => g.updated ?? '', { id: 'updated', header: 'Análise', cell: (c) => (c.getValue() ? age(c.getValue()) : '—') })
      ] as ColumnDef<ImageGroup, any>[],
    []
  )
  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    globalFilterFn: 'includesString'
  })
  if (!data.length) return <div className="muted pad">Nenhuma imagem analisada ainda. O Trivy Operator analisa as imagens dos workloads em execução.</div>
  return (
    <div className="ov-card">
      <div className="ov-card-head">
        <span>{data.length} imagens</span>
        <input className="at-search" placeholder="Buscar imagem ou workload…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <SortTable table={table} open={open} setOpen={setOpen} rowKey={(g) => g.image} detail={(g) => <VulnList vulns={g.vulns} os={g.os} />} />
    </div>
  )
}

const vCol = createColumnHelper<Vuln>()

function VulnList({ vulns, os }: { vulns: Vuln[]; os?: string }) {
  const [sev, setSev] = useState<Severity | 'all'>('all')
  const [onlyFix, setOnlyFix] = useState(false)
  const [search, setSearch] = useState('')
  const [sorting, setSorting] = useState<SortingState>([{ id: 'severity', desc: true }])
  const data = useMemo(() => vulns.filter((v) => (sev === 'all' || v.severity === sev) && (!onlyFix || v.fixed)), [vulns, sev, onlyFix])
  const columns = useMemo(
    () =>
      [
        vCol.accessor('severity', {
          header: 'Severidade',
          sortingFn: (a, b) => SEV_RANK[a.original.severity] - SEV_RANK[b.original.severity] || (a.original.score ?? 0) - (b.original.score ?? 0),
          cell: (c) => <SevBadge sev={c.getValue()} />
        }),
        vCol.accessor('id', { header: 'ID', cell: (c) => <CveLink v={c.row.original} /> }),
        vCol.accessor('pkg', { header: 'Pacote', cell: (c) => <span className="mono">{c.getValue()}</span> }),
        vCol.accessor('installed', { header: 'Instalada', cell: (c) => <span className="mono">{c.getValue()}</span> }),
        vCol.accessor((v) => v.fixed ?? '', {
          id: 'fixed',
          header: 'Corrigida em',
          cell: (c) => (c.getValue() ? <span className="mono ok">{c.getValue()}</span> : <span className="muted">—</span>)
        }),
        vCol.accessor((v) => v.title ?? '', { id: 'title', header: 'Descrição', cell: (c) => <span className="msg" title={c.getValue()}>{c.getValue()}</span> })
      ] as ColumnDef<Vuln, any>[],
    []
  )
  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    globalFilterFn: 'includesString'
  })
  const count = (s: Severity) => vulns.filter((v) => v.severity === s).length
  return (
    <div className="sec-detail">
      <div className="sec-detail-tools">
        <div className="seg">
          <button className={sev === 'all' ? 'on' : ''} onClick={() => setSev('all')}>Todas ({vulns.length})</button>
          {SEVS.slice(0, 4).map((x) => (
            <button key={x.sev} className={sev === x.sev ? 'on' : ''} onClick={() => setSev(x.sev)}>
              {x.label} ({count(x.sev)})
            </button>
          ))}
        </div>
        <label className="small">
          <input type="checkbox" checked={onlyFix} onChange={(e) => setOnlyFix(e.target.checked)} /> só com correção
        </label>
        <input className="at-search" placeholder="Buscar CVE ou pacote…" value={search} onChange={(e) => setSearch(e.target.value)} />
        {os && <span className="muted small">Sistema: {os}</span>}
      </div>
      <div className="sec-detail-scroll">
        <SortTable table={table} />
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Configuração e RBAC
// ---------------------------------------------------------------------------

const aCol = createColumnHelper<AuditReport>()

function Audit({ reports, empty }: { reports: AuditReport[]; empty: string }) {
  const [search, setSearch] = useState('')
  const [onlyFail, setOnlyFail] = useState(true)
  const [sorting, setSorting] = useState<SortingState>([{ id: 'critical', desc: true }])
  const [open, setOpen] = useState<string>()
  const data = useMemo(() => (onlyFail ? reports.filter((r) => r.checks.length > 0) : reports), [reports, onlyFail])
  const columns = useMemo(
    () =>
      [
        aCol.accessor((r) => `${r.kind}/${r.name}`, {
          id: 'name',
          header: 'Recurso',
          cell: (c) => (
            <span>
              <span className="muted">{c.row.original.kind}</span> {c.row.original.name}
            </span>
          )
        }),
        aCol.accessor((r) => r.namespace ?? '', { id: 'namespace', header: 'Namespace', cell: (c) => c.getValue() || <span className="muted">cluster</span> }),
        ...SEVS.slice(0, 4).map((x) =>
          aCol.accessor((r) => r.checks.filter((k) => k.severity === x.sev).length, {
            id: x.key,
            header: x.label,
            cell: (c) => <SevNum n={c.getValue()} sev={x.sev} />
          })
        ),
        aCol.accessor((r) => r.updated ?? '', { id: 'updated', header: 'Análise', cell: (c) => (c.getValue() ? age(c.getValue()) : '—') })
      ] as ColumnDef<AuditReport, any>[],
    []
  )
  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    globalFilterFn: 'includesString'
  })
  if (!reports.length) return <div className="muted pad">{empty}</div>
  const key = (r: AuditReport) => `${r.namespace}/${r.kind}/${r.name}`
  return (
    <div className="ov-card">
      <div className="ov-card-head">
        <span>{data.length} recursos{onlyFail ? ' com falhas' : ''}</span>
        <div className="at-tools">
          <label className="small">
            <input type="checkbox" checked={onlyFail} onChange={(e) => setOnlyFail(e.target.checked)} /> só com falhas
          </label>
          <input className="at-search" placeholder="Buscar recurso ou namespace…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>
      <SortTable
        table={table}
        open={open}
        setOpen={setOpen}
        rowKey={key}
        detail={(r) => (
          <div className="sec-detail checks">
            {r.checks.length === 0 && <div className="muted small">Nenhuma falha neste recurso.</div>}
            {[...r.checks]
              .sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity])
              .map((c) => (
                <div key={c.id} className="check">
                  <div className="check-head">
                    <SevBadge sev={c.severity} />
                    <b>{c.title}</b>
                    <span className="muted small mono">{c.id}</span>
                  </div>
                  {c.description && <div className="small">{c.description}</div>}
                  {c.messages?.map((m, i) => <div key={i} className="small muted">• {m}</div>)}
                  {c.remediation && (
                    <div className="small check-fix">
                      <b>Como corrigir:</b> {c.remediation}
                    </div>
                  )}
                </div>
              ))}
          </div>
        )}
      />
    </div>
  )
}

/** Tabela TanStack com ordenação no cabeçalho e linha expansível opcional. */
function SortTable<T>({
  table,
  open,
  setOpen,
  rowKey,
  detail
}: {
  table: ReturnType<typeof useReactTable<T>>
  open?: string
  setOpen?: (k?: string) => void
  rowKey?: (r: T) => string
  detail?: (r: T) => React.ReactNode
}) {
  const cols = table.getAllLeafColumns().length
  return (
    <table className="compact sec-table">
      <thead>
        {table.getHeaderGroups().map((hg) => (
          <tr key={hg.id}>
            {detail && <th style={{ width: 18 }} />}
            {hg.headers.map((h) => (
              <th key={h.id} onClick={h.column.getToggleSortingHandler()}>
                {flexRender(h.column.columnDef.header, h.getContext())}
                {{ asc: ' ▲', desc: ' ▼' }[h.column.getIsSorted() as string] ?? ''}
              </th>
            ))}
          </tr>
        ))}
      </thead>
      <tbody>
        {table.getRowModel().rows.map((r) => {
          const k = rowKey?.(r.original) ?? r.id
          const isOpen = detail && open === k
          return (
            <Fragment key={k}>
              <tr className={detail ? `clickable ${isOpen ? 'open' : ''}` : ''} onClick={() => detail && setOpen?.(isOpen ? undefined : k)}>
                {detail && <td className="muted">{isOpen ? '▾' : '▸'}</td>}
                {r.getVisibleCells().map((c) => (
                  <td key={c.id}>{flexRender(c.column.columnDef.cell, c.getContext())}</td>
                ))}
              </tr>
              {isOpen && (
                <tr className="detail-row">
                  <td colSpan={cols + 1}>{detail!(r.original)}</td>
                </tr>
              )}
            </Fragment>
          )
        })}
        {table.getRowModel().rows.length === 0 && (
          <tr>
            <td colSpan={cols + (detail ? 1 : 0)} className="muted center">Nada encontrado.</td>
          </tr>
        )}
      </tbody>
    </table>
  )
}
