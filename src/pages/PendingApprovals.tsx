import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, Check, ChevronRight } from 'lucide-react'
import { useFilings } from '../lib/useFilings'
import { applyFilters, emptyFilters, Filters } from '../components/Filters'
import { Card, Empty, Loading, PageHeader, Sub, Table, Td, Tr, days, stageLabel } from '../components/ui'
import { date, daysSince } from '../lib/format'
import { yearPath, type Filing, type FilingStatus } from '../lib/types'
import { signs } from '../lib/progress'

// a return stays here until the client answered the payments AND everyone signed (when it needs a DocuSign)
// by client group: the list of groups first (longest waiting on top), then one group's returns by entity
const SHOWN: FilingStatus[] = ['emailed_waiting', 'client_confirmed', 'client_modified_ach', 'client_modified_method']
const waitingSign = (f: Filing) => signs(f) && f.sign_status !== 'signed'
export function PendingApprovals() {
  const nav = useNavigate()
  const { filings: all, loading, error } = useFilings((q) => q.in('status', SHOWN).not('email_sent_at', 'is', null))
  const filings = all.filter((f) => f.status === 'emailed_waiting' || waitingSign(f))
  const [flt, setFlt] = useState(emptyFilters)
  const [sp, setSp] = useSearchParams()
  const gid = sp.get('group')
  const rows = applyFilters(filings, flt).sort((a, b) => (a.email_sent_at ?? '').localeCompare(b.email_sent_at ?? ''))

  const gKey = (f: Filing) => f.entities.client_groups?.id ?? 'none'
  const groups = [...rows.reduce((m, f) => m.set(gKey(f), [...(m.get(gKey(f)) ?? []), f]), new Map<string, Filing[]>())]
    .map(([id, list]) => ({ id, name: list[0].entities.client_groups?.name ?? 'Not in a client group', list, oldest: Math.max(...list.map((f) => daysSince(f.email_sent_at) ?? 0)),
      notAnswered: list.filter((f) => f.status === 'emailed_waiting').length, notSigned: list.filter((f) => f.status !== 'emailed_waiting' && waitingSign(f)).length }))
    .sort((a, b) => b.oldest - a.oldest || a.name.localeCompare(b.name))
  const group = groups.find((g) => g.id === gid)
  const byEntity = group ? [...group.list.reduce((m, f) => m.set(f.entities.id, [...(m.get(f.entities.id) ?? []), f]), new Map<string, Filing[]>())]
    .map(([, list]) => ({ name: list[0].entities.name, list })).sort((a, b) => a.name.localeCompare(b.name)) : []

  return (
    <>
      <PageHeader title="Client approvals" sub="Returns waiting for the client: until the payments are answered and everyone signed."
        crumbs={group ? [{ label: 'Client approvals', to: '/approvals' }, { label: group.name }] : undefined} />
      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      {!group && <Filters filings={filings} value={flt} onChange={setFlt} hideStatus hideGroup />}
      {loading ? <Card><Loading /></Card> : !rows.length ? <Card><Empty title="Nothing waiting on clients" /></Card> : group ? (
        <div className="space-y-6">
          {byEntity.map((e) => (
            <section key={e.name}>
              <div className="mb-2 flex items-center gap-3"><h2 className="text-base font-semibold">{e.name}</h2><span className="rounded-md bg-zinc-100 px-2 py-0.5 text-xs font-medium tabular-nums text-zinc-600">{e.list.length}</span></div>
              <Card>
                <Table cols={[['Year', '100px'], ['Emailed', '115px'], ['Link', '210px'], ['Payments', '170px'], ['Signatures'], ['Waiting', '90px', 'right'], ['', '95px', 'right']]}>
                  {e.list.map((f) => {
                    const link = (f.client_links ?? []).filter((l) => (l.purpose ?? 'review') === 'review').sort((x, y) => y.created_at.localeCompare(x.created_at))[0]
                    return (
                      <Tr key={f.id} onClick={() => nav(yearPath(f))}>
                        <Td><span className="font-medium tabular-nums">{f.tax_year}</span><Sub>{stageLabel(f.stage)}</Sub></Td>
                        <Td className="text-zinc-600">{date(f.email_sent_at)}</Td>
                        <Td>{link?.opened_at ? <><div>Opened {date(link.last_opened_at ?? link.opened_at)}</div><Sub>{(link.open_count ?? 0) <= 1 ? 'once' : `${link.open_count} times, first ${date(link.opened_at).replace(/, \d{4}$/, '')}`}</Sub></>
                          : link?.used_at ? <div>Opened {date(link.used_at)}</div> : <span className="text-zinc-400">Not opened</span>}</Td>
                        <Td><PaymentsCell f={f} /></Td>
                        <Td><SignCell f={f} /></Td>
                        <Td right className="tabular-nums text-zinc-600">{days(daysSince(f.email_sent_at))}</Td>
                        <Td right><span className="inline-flex items-center gap-1 text-sm font-medium text-zinc-900">Open<ArrowRight className="h-4 w-4" /></span></Td>
                      </Tr>
                    )
                  })}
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
                  <span className="text-xs text-zinc-500">{[g.notAnswered && `${g.notAnswered} not answered`, g.notSigned && `${g.notSigned} answered, not signed`].filter(Boolean).join(' · ')}</span>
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

// the client's answer on the payments
function PaymentsCell({ f }: { f: Filing }) {
  const due = f.payment_lines.filter((l) => l.direction === 'due')
  if (!due.length) return <span className="text-zinc-400">No payments</span>
  if (f.status === 'emailed_waiting') return <span className="text-amber-700">Not answered</span>
  const changed = due.filter((l) => l.response === 'modified').length
  return <><div className="flex items-center gap-1.5 text-emerald-700"><Check className="h-4 w-4" />Answered</div>{changed > 0 && <Sub>{changed} of {due.length} changed</Sub>}</>
}
// the DocuSign: not needed / not ready / who signed
function SignCell({ f }: { f: Filing }) {
  if (!signs(f)) return <span className="text-zinc-400">Not needed</span>
  const st = f.sign_status ?? 'not_sent'
  if (st === 'signed') return <span className="flex items-center gap-1.5 text-emerald-700"><Check className="h-4 w-4" />Signed{f.signed_at ? ` ${date(f.signed_at)}` : ''}</span>
  if (st === 'declined') return <span className="font-medium text-red-600">Declined</span>
  if (st === 'error') return <span className="text-amber-700">DocuSign problem</span>
  if (st !== 'ready') return <span className="text-zinc-400">DocuSign not prepared</span>
  const who = f.sign_signers ?? []
  if (!who.length) return <span className="text-amber-700">Not signed</span>
  const n = who.filter((x) => x.signed_at).length
  return (
    <>
      <div className="text-amber-700">{n === 0 ? 'Not signed' : `${n} of ${who.length} signed`}</div>
      {who.length > 1 && <Sub>{who.map((x) => `${x.name.split(/\s+/)[0]} ${x.signed_at ? '✓' : '—'}`).join(' · ')}</Sub>}
    </>
  )
}
