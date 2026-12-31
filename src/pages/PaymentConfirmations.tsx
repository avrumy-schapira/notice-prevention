import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { useFilings } from '../lib/useFilings'
import { supabase } from '../lib/supabase'
import { applyFilters, emptyFilters, Filters } from '../components/Filters'
import { Button, Card, Dot, Empty, Loading, Main, PageHeader, Sub, Table, Td, Tr, stageLabel } from '../components/ui'
import { date, method, money } from '../lib/format'
import { yearPath, type Filing, type PaymentLine } from '../lib/types'

type Row = { filing: Filing; line: PaymentLine }
const notPaid = (l: PaymentLine) => l.manual_payment_needed || l.client_paid_response === 'not_paid'
const rank = (l: PaymentLine) => (notPaid(l) ? 0 : l.client_paid_response == null ? 1 : 2)

export function PaymentConfirmations() {
  const nav = useNavigate()
  const { filings, loading, error, reload } = useFilings()
  const [flt, setFlt] = useState(emptyFilters)
  const [busy, setBusy] = useState<string | null>(null)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

  const rows: Row[] = applyFilters(filings, flt)
    .flatMap((filing) => filing.payment_lines.map((line) => ({ filing, line })))
    .filter(({ line }) => line.direction === 'due' && line.payment_status === 'pending' && line.payment_date != null && line.payment_date < today)
    .sort((a, b) => rank(a.line) - rank(b.line) || (a.line.payment_date ?? '').localeCompare(b.line.payment_date ?? ''))

  const mark = async (id: string, status: 'verified' | 'manual_paid') => {
    setBusy(id)
    const { error } = await supabase.rpc('set_payment_status', { p_line: id, p_status: status })
    if (error) alert(error.message)
    setBusy(null); reload()
  }

  // by client group: the list of groups first, then one group's payments by entity
  const [sp, setSp] = useSearchParams()
  const gid = sp.get('group')
  const gKey = (r: Row) => r.filing.entities.client_groups?.id ?? 'none'
  const gName = (r: Row) => r.filing.entities.client_groups?.name ?? 'Not in a client group'
  const groups = [...rows.reduce((m, r) => m.set(gKey(r), [...(m.get(gKey(r)) ?? []), r]), new Map<string, Row[]>())]
    .map(([id, list]) => ({ id, name: gName(list[0]), list, notPaid: list.filter((r) => notPaid(r.line)).length }))
    .sort((a, b) => (b.notPaid > 0 ? 1 : 0) - (a.notPaid > 0 ? 1 : 0) || a.name.localeCompare(b.name))
  const group = groups.find((g) => g.id === gid)
  const byEntity = group ? [...group.list.reduce((m, r) => m.set(r.filing.entities.id, [...(m.get(r.filing.entities.id) ?? []), r]), new Map<string, Row[]>())]
    .map(([, list]) => ({ name: list[0].filing.entities.name, list })).sort((a, b) => a.name.localeCompare(b.name)) : []

  const table = (list: Row[]) => (
    <Table cols={[['Payment'], ['Amount', '130px', 'right'], ['Date', '130px'], ['Client says', '140px'], ['', '200px', 'right']]}>
      {list.map(({ filing, line }) => (
        <Tr key={line.id} onClick={() => nav(yearPath(filing))}>
          <Td><Main>{line.department} · {filing.tax_year} {stageLabel(filing.stage).toLowerCase()}</Main><Sub>{method(line.new_method ?? line.method)}{(line.new_last4 ?? line.bank_last4) ? ` · •••• ${line.new_last4 ?? line.bank_last4}` : ''}</Sub></Td>
          <Td right className="font-medium tabular-nums">{money(line.amount)}</Td>
          <Td className="text-zinc-600">{date(line.payment_date)}</Td>
          <Td>{notPaid(line) ? <Dot tone="red">Not paid</Dot> : line.client_paid_response === 'paid' ? <Dot tone="green">Paid</Dot> : <Dot tone="zinc">No answer</Dot>}</Td>
          <Td right>
            {notPaid(line)
              ? <Button disabled={busy === line.id} onClick={() => mark(line.id, 'manual_paid')}>Paid manually</Button>
              : <Button disabled={busy === line.id} onClick={() => mark(line.id, 'verified')}>Verified on site</Button>}
          </Td>
        </Tr>
      ))}
    </Table>
  )

  return (
    <>
      <PageHeader title="Payment confirmations" sub="Extension and return payments whose date has passed, to confirm they went through."
        crumbs={group ? [{ label: 'Payment confirmations', to: '/payments' }, { label: group.name }] : undefined} />
      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      {!group && <Filters filings={filings} value={flt} onChange={setFlt} hideStatus hideGroup />}
      {loading ? <Card><Loading /></Card> : !rows.length ? <Card><Empty title="All payments are confirmed" /></Card> : group ? (
        <div className="space-y-6">
          {byEntity.map((e) => (
            <section key={e.name}>
              <div className="mb-2 flex items-center gap-3"><h2 className="text-base font-semibold">{e.name}</h2><span className="rounded-md bg-zinc-100 px-2 py-0.5 text-xs font-medium tabular-nums text-zinc-600">{e.list.length}</span></div>
              <Card>{table(e.list)}</Card>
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
                  {g.notPaid > 0 && <Dot tone="red">{g.notPaid} not paid</Dot>}
                  <span className="w-28 text-right text-sm tabular-nums text-zinc-500">{g.list.length} {g.list.length === 1 ? 'payment' : 'payments'}</span>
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
