import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { date, money, nameMatch } from '../lib/format'
import { deptLabel } from '../lib/plans'
import { markPayment, type PlanPayment } from '../components/Plans'
import { Button, Card, Empty, Loading, Main, PageHeader, SearchBox, Select, Sub, Table, Td, Tr } from '../components/ui'
import { Modal } from '../components/Modal'

type Row = PlanPayment & { payment_plans: { id: string; department: string; tax_year: number; entity_id: string; bank_accounts: { last4: string; account_type?: string | null } | null; entities: { name: string; client_groups: { name: string } | null } } }

export function UpcomingPayments() {
  const { session } = useAuth()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [dept, setDept] = useState('')
  const [q, setQ] = useState('')
  const [range, setRange] = useState('30')
  useEffect(() => { supabase.from('app_settings').select('value').eq('key', 'upcoming_range').maybeSingle().then(({ data }) => { if (data && ['7', '30', '90', '400'].includes(data.value)) setRange(data.value) }) }, [])

  const load = useCallback(async () => {
    const until = new Date(Date.now() + Number(range) * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
    const { data } = await supabase.from('plan_payments')
      .select('*, payment_plans!inner(id, department, tax_year, entity_id, bank_accounts(last4, account_type), entities(name, client_groups(name)))')
      .eq('status', 'scheduled').eq('who_pays', 'richelle').lte('due_date', until).order('due_date')
    setRows((data as unknown as Row[]) ?? [])
  }, [range])
  useEffect(() => { load() }, [load])

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
  const filtered = useMemo(() => (rows ?? []).filter((r) =>
    (!dept || r.payment_plans.department === dept) &&
    (!q || nameMatch([r.payment_plans.entities.name, r.payment_plans.entities.client_groups?.name], q))), [rows, dept, q])
  const groups = [
    { title: 'Late', tone: 'text-red-700', list: filtered.filter((r) => r.due_date < today) },
    { title: 'Due today', tone: 'text-amber-700', list: filtered.filter((r) => r.due_date === today) },
    { title: 'Coming up', tone: 'text-zinc-900', list: filtered.filter((r) => r.due_date > today) },
  ].filter((g) => g.list.length)
  const depts = [...new Set((rows ?? []).map((r) => r.payment_plans.department))].sort()
  const act = async (p: Row, s: 'made' | 'missed') => { if (await markPayment(p, s, session?.user.id)) { setView(null); load() } }
  // a payment clicked: its full details (NYS / NYC for PTET), Paid / Missed, and shortcuts to the plan and the year page
  const [view, setView] = useState<Row | null>(null)

  return (
    <>
      <PageHeader title="Upcoming payments" sub="Estimated payments we make from the client’s account. Payments the client makes himself are not listed." />
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={setQ} placeholder="Search client" width="w-64" />
        <Select value={dept} onChange={setDept} width="w-48"><option value="">All Departments</option>{depts.map((d) => <option key={d} value={d}>{deptLabel(d)}</option>)}</Select>
        <Select value={range} onChange={setRange} width="w-44"><option value="7">Next 7 Days</option><option value="30">Next 30 Days</option><option value="90">Next 90 Days</option><option value="400">Rest of the Year</option></Select>
      </div>
      {!rows ? <Card><Loading /></Card> : !groups.length ? <Card><Empty title="No payments due">Plans are set up on an entity’s year page.</Empty></Card> : (
        <div className="space-y-8">
          {groups.map((g) => (
            <section key={g.title}>
              <div className="mb-3 flex h-8 items-center gap-3">
                <h2 className={`text-base font-semibold ${g.tone}`}>{g.title}</h2>
                <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-xs font-medium tabular-nums text-zinc-600">{g.list.length}</span>
              </div>
              <Card>
                <Table cols={[['Client'], ['Payment', '170px'], ['Amount', '150px', 'right'], ['Date', '130px'], ['From', '120px'], ['', '200px', 'right']]}>
                  {g.list.map((r) => (
                    <Tr key={r.id} onClick={() => setView(r)}>
                      <Td><Main>{r.payment_plans.entities.name}</Main><Sub>{r.payment_plans.entities.client_groups?.name ?? 'Not in a client group'}</Sub></Td>
                      <Td><Main>{deptLabel(r.payment_plans.department)}</Main><Sub>{r.payment_plans.tax_year} estimate</Sub></Td>
                      <Td right className="whitespace-nowrap font-medium tabular-nums">{money(r.amount)}</Td>
                      <Td className="whitespace-nowrap text-zinc-600">{date(r.due_date)}</Td>
                      <Td className="text-zinc-600">{r.payment_plans.bank_accounts ? `•••• ${r.payment_plans.bank_accounts.last4}` : 'No bank set'}</Td>
                      <Td right>
                        <span className="inline-flex gap-2">
                          {r.due_date <= today && <Button onClick={() => act(r, 'missed')}>Missed</Button>}
                          <Button variant="primary" onClick={() => act(r, 'made')}>Paid</Button>
                        </span>
                      </Td>
                    </Tr>
                  ))}
                </Table>
              </Card>
            </section>
          ))}
        </div>
      )}
      {view && (() => {
        const v = view, pl = v.payment_plans, nyc = Number(v.nyc_amount ?? 0)
        const line = (k: string, val: React.ReactNode) => <div className="flex justify-between gap-4 border-b border-zinc-100 py-2.5 text-sm"><span className="text-zinc-500">{k}</span><span className="text-right">{val}</span></div>
        return (
          <Modal title={pl.entities.name} onClose={() => setView(null)}>
            {line('Client group', pl.entities.client_groups?.name ?? 'Not in a client group')}
            {line('Payment', `${deptLabel(pl.department)} · ${pl.tax_year} estimate`)}
            {line('Date', date(v.due_date))}
            {line('From', pl.bank_accounts ? `${pl.bank_accounts.account_type === 'savings' ? 'Savings' : 'Checking'} •••• ${pl.bank_accounts.last4}` : 'No bank set')}
            <div className="mt-4 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50 text-sm">
              {nyc > 0 && <>
                <div className="flex justify-between border-b border-zinc-200 px-4 py-2.5"><span>NYS PTET</span><b className="tabular-nums">{money(Number(v.amount) - nyc)}</b></div>
                <div className="flex justify-between border-b border-zinc-200 px-4 py-2.5"><span>NYC PTET</span><b className="tabular-nums">{money(nyc)}</b></div>
              </>}
              <div className="flex justify-between bg-white px-4 py-2.5"><span>{nyc > 0 ? 'Total' : 'Amount'}</span><b className="tabular-nums">{money(v.amount)}</b></div>
            </div>
            <div className="mt-4 flex flex-col gap-1.5 text-sm">
              <Link to={`/entity/${pl.entity_id}?tab=bank`} className="font-medium underline-offset-2 hover:underline">Open bank info →</Link>
              <Link to={`/entity/${pl.entity_id}/${pl.tax_year}`} className="text-zinc-600 underline-offset-2 hover:underline">Open the client’s {pl.tax_year} page →</Link>
            </div>
            <div className="mt-6 flex justify-end gap-2 border-t border-zinc-100 pt-4">
              {v.due_date <= today && <Button onClick={() => act(v, 'missed')}>Missed</Button>}
              <Button variant="primary" onClick={() => act(v, 'made')}>Paid</Button>
            </div>
          </Modal>
        )
      })()}
    </>
  )
}
