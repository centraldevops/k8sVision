import { useEffect, useMemo, useState } from 'react'
import type { PodMetric } from '@shared/api'
import type { KubeObject, ResourceKind } from '@shared/resources'
import { errorText, formatBytes, formatCores, kube } from '../util'
import { useDialog } from './Dialog'
import { Icon } from './icons'
import { NODE_INSPECT_EVENT } from './NodeTopology'

interface Props {
  kind: ResourceKind
  namespace: string
  /** Vários namespaces marcados: a lista junta os itens de cada um. */
  nsFilter?: string[]
  selectedUid?: string
  refreshKey: number
  onSelect(o: KubeObject): void
  onCreate?(): void
  /** Conteúdo abaixo da tabela (ex.: painel de saúde em Nós). */
  footer?: React.ReactNode
}

const POLL_MS = 5000

function UsageBar({ fraction, text }: { fraction?: number; text: string | number }) {
  if (fraction == null) return <>{text}</>
  const pct = Math.min(100, Math.round(fraction * 100))
  return (
    <span className="usage">
      <span className="usage-track">
        <span className={`usage-fill ${pct >= 85 ? 'hot' : pct >= 65 ? 'warm' : ''}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="usage-text">
        {pct}% <span className="muted">· {text}</span>
      </span>
    </span>
  )
}

/** Mesmas conversões do processo principal ("250m" → 0.25 núcleo, "4Gi" → bytes). */
function parseCpu(q?: string): number {
  const m = q ? /^([0-9.]+)([numk]?)$/.exec(q) : null
  if (!m) return 0
  const n = parseFloat(m[1])
  return ({ '': n, n: n / 1e9, u: n / 1e6, m: n / 1e3, k: n * 1e3 } as Record<string, number>)[m[2]] ?? n
}
function parseMemory(q?: string): number {
  const m = q ? /^([0-9.e+]+)([A-Za-z]*)$/.exec(q) : null
  if (!m) return 0
  const u: Record<string, number> = { '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, m: 1e-3 }
  return parseFloat(m[1]) * (u[m[2]] ?? 1)
}

export function ResourceTable({ kind, namespace, nsFilter, selectedUid, refreshKey, onSelect, onCreate, footer }: Props) {
  const [items, setItems] = useState<KubeObject[] | null>(null)
  const [metrics, setMetrics] = useState<Map<string, PodMetric>>(new Map())
  const [nodeMetrics, setNodeMetrics] = useState<Map<string, { cpu: number; memory: number }>>(new Map())
  const [error, setError] = useState<string>()
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<{ col: string | null; dir: 1 | -1 }>({ col: null, dir: 1 })
  const dialog = useDialog()
  // Nó aberto na gaveta da topologia (tela Nós): a linha dele fica destacada.
  const [inspected, setInspected] = useState<string>()
  useEffect(() => {
    if (kind.kind !== 'Node') return
    const on = (e: Event) => setInspected((e as CustomEvent<string | undefined>).detail)
    window.addEventListener(NODE_INSPECT_EVENT, on)
    return () => window.removeEventListener(NODE_INSPECT_EVENT, on)
  }, [kind.kind])

  useEffect(() => {
    let alive = true
    setItems(null)
    setError(undefined)
    const ns = kind.namespaced ? namespace : undefined
    // Recurso de CRD que o cluster não tem (ex.: Gateway API não instalada): nada a buscar.
    if (kind.missing) return
    const load = async () => {
      try {
        const many = kind.namespaced && nsFilter?.length ? nsFilter : undefined
        const list = many ? (await Promise.all(many.map((n) => kube().list(kind.apiVersion, kind.kind, n)))).flat() : await kube().list(kind.apiVersion, kind.kind, ns)
        if (!alive) return
        setItems(list)
        setError(undefined)
        if (kind.kind === 'Pod') {
          const m = many ? (await Promise.all(many.map((n) => kube().podMetrics(n).catch(() => [])))).flat() : await kube().podMetrics(ns)
          if (alive) setMetrics(new Map(m.map((x) => [`${x.namespace}/${x.name}`, x])))
        }
        if (kind.kind === 'Node') {
          const m = await kube().nodeMetrics()
          if (alive) setNodeMetrics(new Map(m.map((x) => [x.name, x])))
        }
      } catch (err) {
        if (alive) setError(errorText(err))
      }
    }
    void load()
    const timer = setInterval(load, POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [kind, namespace, nsFilter?.join(','), refreshKey])

  const columns = useMemo(() => {
    const cols = [{ title: 'Nome', value: (o: KubeObject) => o.metadata.name } as (typeof kind.columns)[number], ...kind.columns]
    if (kind.kind === 'Pod' && metrics.size > 0) {
      const key = (o: KubeObject) => `${o.metadata.namespace}/${o.metadata.name}`
      cols.splice(cols.length - 1, 0,
        { title: 'CPU', value: (o) => formatCores(metrics.get(key(o))?.cpu) },
        { title: 'Memória', value: (o) => formatBytes(metrics.get(key(o))?.memory) }
      )
    }
    if (kind.kind === 'Node') {
      const use = (o: KubeObject) => nodeMetrics.get(o.metadata.name)
      const cpuAlloc = (o: KubeObject) => parseCpu(o.status?.allocatable?.cpu)
      const memAlloc = (o: KubeObject) => parseMemory(o.status?.allocatable?.memory)
      const frac = (u: number | undefined, a: number) => (u != null && a > 0 ? u / a : undefined)
      cols.splice(1, 0,
        {
          title: 'CPU',
          value: (o) => (use(o) ? `${formatCores(use(o)!.cpu)} / ${formatCores(cpuAlloc(o))}` : formatCores(cpuAlloc(o))),
          bar: (o) => frac(use(o)?.cpu, cpuAlloc(o))
        },
        {
          title: 'Memória',
          value: (o) => (use(o) ? `${formatBytes(use(o)!.memory)} / ${formatBytes(memAlloc(o))}` : formatBytes(memAlloc(o))),
          bar: (o) => frac(use(o)?.memory, memAlloc(o))
        },
        { title: 'Disco', value: (o) => formatBytes(parseMemory(o.status?.allocatable?.['ephemeral-storage'])) }
      )
    }
    return cols
  }, [kind, metrics, nodeMetrics])

  // Colunas escolhidas pela pessoa (guardadas por tipo de recurso). "Nome" sempre aparece.
  const colsKey = `kubora.hiddenCols.${kind.id}`
  const [hidden, setHidden] = useState<string[]>(() => JSON.parse(localStorage.getItem(colsKey) ?? '[]'))
  useEffect(() => setHidden(JSON.parse(localStorage.getItem(colsKey) ?? '[]')), [colsKey])
  const toggleCol = (title: string) => {
    const next = hidden.includes(title) ? hidden.filter((h) => h !== title) : [...hidden, title]
    setHidden(next)
    localStorage.setItem(colsKey, JSON.stringify(next))
  }
  const visible = columns.filter((c) => c.title === 'Nome' || !hidden.includes(c.title))
  const [showCols, setShowCols] = useState(false)

  const rowKey = (o: KubeObject) => o.metadata.uid ?? `${o.metadata.namespace}/${o.metadata.name}`
  const [checked, setChecked] = useState<Set<string>>(new Set())
  useEffect(() => setChecked(new Set()), [kind, namespace, nsFilter?.join(',')])

  const rows = useMemo(() => {
    if (!items) return []
    const q = filter.trim().toLowerCase()
    const filtered = q
      ? items.filter((o) =>
          [o.metadata.name, o.metadata.namespace ?? '', ...Object.entries(o.metadata.labels ?? {}).map(([k, v]) => `${k}=${v}`)]
            .some((s) => s.toLowerCase().includes(q))
        )
      : items
    const col = columns.find((c) => c.title === sort.col)
    if (!col) return [...filtered].sort((a, b) => a.metadata.name.localeCompare(b.metadata.name))
    if (col.title === 'Idade') {
      // Ordena pela data real, não pelo texto.
      const t = (o: KubeObject) => new Date(o.metadata.creationTimestamp ?? 0).getTime()
      return [...filtered].sort((a, b) => (t(b) - t(a)) * sort.dir)
    }
    return [...filtered].sort((a, b) => {
      const fa = col.bar?.(a)
      const fb = col.bar?.(b)
      if (fa != null || fb != null) return ((fa ?? -1) - (fb ?? -1)) * sort.dir
      const va = col.value(a)
      const vb = col.value(b)
      const r = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true })
      return r * sort.dir
    })
  }, [items, filter, sort, columns])

  const checkedRows = rows.filter((o) => checked.has(rowKey(o)))
  const allChecked = rows.length > 0 && checkedRows.length === rows.length
  const toggleAll = () => setChecked(allChecked ? new Set() : new Set(rows.map(rowKey)))
  const toggleRow = (o: KubeObject) => {
    const next = new Set(checked)
    if (next.has(rowKey(o))) next.delete(rowKey(o))
    else next.add(rowKey(o))
    setChecked(next)
  }

  const deleteChecked = async () => {
    const names = checkedRows.map((o) => (o.metadata.namespace ? `${o.metadata.namespace}/` : '') + o.metadata.name)
    const ok = await dialog.confirm({
      title: `Excluir ${names.length} ${kind.label}?`,
      message: names.slice(0, 8).join(', ') + (names.length > 8 ? ` e mais ${names.length - 8}` : '') + '. Esta ação não pode ser desfeita.',
      confirmLabel: `Excluir ${names.length}`,
      danger: true
    })
    if (!ok) return
    const failures: string[] = []
    for (const o of checkedRows) {
      try {
        await kube().remove({ apiVersion: kind.apiVersion, kind: kind.kind, name: o.metadata.name, namespace: o.metadata.namespace })
      } catch (err) {
        failures.push(`${o.metadata.name}: ${errorText(err)}`)
      }
    }
    setChecked(new Set())
    dialog.notify(
      failures.length ? `${names.length - failures.length} excluído(s), ${failures.length} falha(s). ${failures[0]}` : `${names.length} excluído(s)`,
      failures.length ? 'error' : 'info'
    )
  }

  return (
    <div className={`table-view ${footer ? 'with-footer' : ''}`}>
      <div className="toolbar">
        <h2>{kind.label}</h2>
        <span className="count">{items ? `${rows.length} itens` : ''}</span>
        {checkedRows.length > 0 && (
          <>
            <span className="selection-pill">{checkedRows.length} selecionado(s)</span>
            <button className="danger icon-btn" onClick={deleteChecked} title="Excluir selecionados" aria-label="Excluir selecionados">
              <Icon name="trash" size={16} />
            </button>
            <button className="link" onClick={() => setChecked(new Set())}>
              limpar
            </button>
          </>
        )}
        <input className="search" placeholder="Filtrar por nome, namespace ou label…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <div className="menu-wrap">
          <button onClick={() => setShowCols(!showCols)} title="Escolher colunas" aria-expanded={showCols}>
            ☰ Colunas
          </button>
          {showCols && (
            <div className="col-menu" onMouseLeave={() => setShowCols(false)}>
              {columns
                .filter((c) => c.title !== 'Nome')
                .map((c) => (
                  <label key={c.title}>
                    <input type="checkbox" checked={!hidden.includes(c.title)} onChange={() => toggleCol(c.title)} /> {c.title}
                  </label>
                ))}
            </div>
          )}
        </div>
        {onCreate && (
          <button className="primary" onClick={onCreate} title={`Criar ${kind.label}`}>
            + Novo
          </button>
        )}
      </div>
      {kind.missing && (
        <div className="hint pad-x">
          {kind.subgroup ? `A ${kind.subgroup} não está instalada` : 'Este recurso não está instalado'} neste cluster: o CRD{' '}
          <span className="mono">{kind.crds?.[0]}</span> não foi encontrado.
        </div>
      )}
      {error && <div className="error-box">{error}</div>}
      {!items && !error && !kind.missing && <div className="muted pad">Carregando…</div>}
      {items && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th className="check-col" onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" checked={allChecked} onChange={toggleAll} title="Selecionar todos" />
                </th>
                {visible.map((c) => (
                  <th key={c.title} onClick={() => setSort({ col: c.title, dir: sort.col === c.title ? (-sort.dir as 1 | -1) : 1 })}>
                    {c.title}
                    {sort.col === c.title ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr
                  key={rowKey(o)}
                  className={`${o.metadata.uid === selectedUid ? 'selected' : ''} ${checked.has(rowKey(o)) ? 'checked' : ''} ${kind.kind === 'Node' && inspected === o.metadata.name ? 'inspected' : ''}`}
                  onClick={() => onSelect(o)}
                >
                  <td className="check-col" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={checked.has(rowKey(o))} onChange={() => toggleRow(o)} />
                  </td>
                  {visible.map((c) => (
                    <td key={c.title} className={c.tone?.(o) ?? ''} title={String(c.value(o))}>
                      {c.bar ? <UsageBar fraction={c.bar(o)} text={c.value(o)} /> : c.value(o)}
                    </td>
                  ))}
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={visible.length + 1} className="muted center">
                    Nenhum recurso encontrado
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {footer}
    </div>
  )
}