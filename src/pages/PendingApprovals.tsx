import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, ChevronRight } from 'lucide-react'
import { useFilings } from '../lib/useFilings'
import { applyFilters, emptyFilters, Filters } from '../components/Filters'
import { Card, Empty, Loading, PageHeader, Sub, Table, Td, Tr, days, stageLabel } from '../components/ui'
import { date, daysSince } from '../lib/format'
import { yearPath, type Filing, type FilingStatus } from '../lib/types'
import { progress } from '../lib/progress'
import { ProgressLabel } from '../components/Progress'

// only returns still waiting for the client's answer; once the client answers, the return moves on (Work list / return page)
// by client group: the list of groups first (longest waiting on top), then one group's returns by entity
const SHOWN: FilingStatus[] = ['emailed_waiting']
export function PendingApprovals() {
  const nav = useNavigate()
  const { filings, loading, error } = useFilings((q) => q.in('status', SHOWN))
  const [flt, setFlt] = useState(emptyFilters)
  const [sp, setSp] = useSearchParams()
  const gid = sp.get('group')
  const rows = applyFilters(filings, flt).sort((a, b) => (a.email_sent_at ?? '').localeCompare(b.email_sent_at ?? ''))

  const gKey = (f: Filing) => f.entities.client_groups?.id ?? 'none'
  const groups = [...rows.reduce((m, f) => m.set(gKey(f), [...(m.get(gKey(f)) ?? []), f]), new Map<string, Filing[]>())]
    .map(([id, list]) => ({ id, name: list[0].entities.client_groups?.name ?? 'Not in a client group', list, oldest: Math.max(...list.map((f) => daysSince(f.email_sent_at) ?? 0)) }))
    .sort((a, b) => b.oldest - a.oldest || a.name.localeCompare(b.name))
  const group = groups.find((g) => g.id === gid)
  const byEntity = group ? [...group.list.reduce((m, f) => m.set(f.entities.id, [...(m.get(f.entities.id) ?? []), f]), new Map<string, Filing[]>())]
    .map(([, list]) => ({ name: list[0].entities.name, list })).sort((a, b) => a.name.localeCompare(b.name)) : []

  return (
    <>
      <PageHeader title="Client approvals" sub="Returns waiting for the client to answer the email."
        crumbs={group ? [{ label: 'Client approvals', to: '/approvals' }, { label: group.name }] : undefined} />
      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      {!group && <Filters filings={filings} value={flt} onChange={setFlt} hideStatus hideGroup />}
      {loading ? <Card><Loading /></Card> : !rows.length ? <Card><Empty title="Nothing waiting on clients" /></Card> : group ? (
        <div className="space-y-6">
          {byEntity.map((e) => (
            <section key={e.name}>
              <div className="mb-2 flex items-center gap-3"><h2 className="text-base font-semibold">{e.name}</h2><span className="rounded-md bg-zinc-100 px-2 py-0.5 text-xs font-medium tabular-nums text-zinc-600">{e.list.length}</span></div>
              <Card>
                <Table cols={[['Year'], ['Emailed', '140px'], ['Waiting', '110px', 'right'], ['Status', '300px'], ['', '90px', 'right']]}>
                  {e.list.map((f) => (
                    <Tr key={f.id} onClick={() => nav(yearPath(f))}>
                      <Td><span className="font-medium tabular-nums">{f.tax_year}</span><Sub>{stageLabel(f.stage)}</Sub></Td>
                      <Td className="text-zinc-600">{date(f.email_sent_at)}</Td>
                      <Td right className="tabular-nums text-zinc-600">{days(daysSince(f.email_sent_at))}</Td>
                      <Td><ProgressLabel p={progress(f)} /></Td>
                      <Td right><span className="inline-flex items-center gap-1 text-sm font-medium text-zinc-900">Open<ArrowRight className="h-4 w-4" /></span></Td>
                    </Tr>
                  ))}
                </Table>
              </Card>
            </section>
          ))}
        </div>
      ) : (
        <Card>
          <ul className="divide-y divide-zinc-100">
            {groups.map((g) => (
              <li key={g.id}>
                <button onClick={() => setSp({ group: g.id })} className="group flex h-14 w-full items-center gap-4 px-5 text-left hover:bg-zinc-50">
                  <span className="flex-1 truncate text-sm font-medium">{g.name}</span>
                  <span className="w-44 text-right text-sm tabular-nums text-zinc-500">waiting up to {days(g.oldest).toLowerCase()}</span>
                  <span className="w-24 text-right text-sm tabular-nums text-zinc-500">{g.list.length} {g.list.length === 1 ? 'return' : 'returns'}</span>
                  <ChevronRight className="h-4 w-4 text-zinc-300 group-hover:text-zinc-600" />
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  )
}
