// One tax year of one client, for everyone: the tax and every payment by department, the year's
// payment plans, and where the extension and return work stands. The admin opens the work from here.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowRight, Check } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { date, method, money } from '../lib/format'
import type { FilingStatus } from '../lib/types'
import { Badge, Card, Empty, Loading, PageHeader, SectionTitle, StatusBadge } from '../components/ui'
import { PlansList } from '../components/Plans'
import { HOW, ORDER, paidTo } from '../components/YearPayments'

type Info = { name: string; client_id: string | null; client_groups: { id: string; name: string } | null; filings: { id: string; tax_year: number; stage: 'extension' | 'return'; status: FilingStatus }[] }
type Line = { key: string; to: string; when: string | null; what: string; detail?: string; amount: number; how: string; status: ReactNode; counts: boolean; refund?: boolean }

const TAX_DEPT: Record<string, string> = { IRS: 'Federal', NYS: 'New York State', NYC: 'New York City', NJ: 'New Jersey' }
const today = () => new Date().toISOString().slice(0, 10)

export function YearPage() {
  const { id, year } = useParams()
  const y = Number(year)
  const { profile } = useAuth()
  const isAdmin = profile?.role === 'admin'
  const [info, setInfo] = useState<Info | null>(null)
  const [data, setData] = useState<{ tax: Record<string, number>; lines: Line[] } | null>(null)
  const [key, setKey] = useState(0)

  useEffect(() => {
    supabase.from('entities').select('name, client_id, client_groups(id, name), filings(id, tax_year, stage, status)').eq('id', id!).single()
      .then(({ data }) => setInfo(data as unknown as Info))
  }, [id])

  const load = useCallback(async () => {
    const [ta, pp, rp, pl, ex] = await Promise.all([
      supabase.from('prior_year_amounts').select('department, tax_type, amount').eq('entity_id', id!).eq('tax_year', y).in('tax_type', ['Total tax', 'UBT tax']),
      supabase.from('plan_payments').select('id, seq, due_date, amount, status, who_pays, confirmation_received, payment_plans!inner(entity_id, tax_year, department, bank_accounts(last4), plan_payments(id))')
        .eq('payment_plans.entity_id', id!).eq('payment_plans.tax_year', y),
      supabase.from('recorded_payments').select('id, department, paid_on, amount, method, note').eq('entity_id', id!).eq('tax_year', y),
      supabase.from('payment_lines').select('id, department, tax_type, direction, amount, method, payment_date, bank_last4, response, payment_status, client_paid_response, filings!inner(entity_id, tax_year, stage)')
        .eq('filings.entity_id', id!).eq('filings.tax_year', y),
      supabase.from('prior_year_amounts').select('department, amount').eq('entity_id', id!).eq('tax_year', y).eq('tax_type', 'Extension payment'),
    ])
    // tax: each department's total tax (UBT tax when there's no total)
    const tax: Record<string, number> = {}
    const picked: Record<string, string> = {}
    for (const r of (ta.data ?? []) as { department: string; tax_type: string; amount: number }[]) {
      const d = TAX_DEPT[r.department] ?? r.department
      if (r.tax_type === 'Total tax' || !picked[d]) { tax[d] = Number(r.amount); picked[d] = r.tax_type }
    }
    const lines: Line[] = []
    type PP = { id: string; seq: number; due_date: string; amount: number; status: string; who_pays: string; confirmation_received: boolean; payment_plans: { department: string; bank_accounts: { last4: string } | null; plan_payments: { id: string }[] } }
    for (const p of (pp.data ?? []) as unknown as PP[]) {
      const late = p.status === 'missed' || (p.status === 'scheduled' && p.due_date < today())
      lines.push({
        key: p.id, to: paidTo(p.payment_plans.department), when: p.due_date, what: 'Plan payment', detail: `${p.seq} of ${p.payment_plans.plan_payments.length}`,
        amount: Number(p.amount), how: p.who_pays === 'client' ? 'Client pays' : `Direct debit${p.payment_plans.bank_accounts ? ` ·${p.payment_plans.bank_accounts.last4}` : ''}`,
        status: p.status === 'made' ? <Paid ok={p.who_pays !== 'client' || p.confirmation_received} /> : p.status === 'skipped' ? <Badge>Skipped</Badge> : late ? <Badge tone="red">Missed</Badge> : <Badge tone="blue">Scheduled</Badge>,
        counts: p.status === 'made',
      })
    }
    for (const r of (rp.data ?? []) as { id: string; department: string; paid_on: string; amount: number; method: string; note: string | null }[]) {
      lines.push({ key: r.id, to: paidTo(r.department), when: r.paid_on, what: 'One-time', detail: r.note ?? undefined, amount: Number(r.amount), how: HOW[r.method] ?? r.method, status: <Paid ok />, counts: true })
    }
    type PL = { id: string; department: string; tax_type: string; direction: string; amount: number; method: string; payment_date: string | null; bank_last4: string | null; response: string | null; payment_status: string; client_paid_response: string | null; filings: { stage: string } }
    const plines = (pl.data ?? []) as unknown as PL[]
    for (const l of plines) {
      const refund = l.direction === 'refund'
      lines.push({
        key: l.id, to: paidTo(l.department), when: l.payment_date, what: refund ? 'Refund' : l.filings.stage === 'extension' ? 'Extension' : 'With return', detail: /extension payment|balance due/i.test(l.tax_type) ? undefined : l.tax_type,
        amount: Number(l.amount), how: refund ? '—' : `${method(l.method)}${l.bank_last4 ? ` ·${l.bank_last4}` : ''}`,
        status: refund ? <span className="text-zinc-300">—</span> : lineStatus(l),
        counts: !refund, refund,
      })
    }
    // the extension payment from loaded data, when no extension was pulled on the site
    if (!plines.some((l) => l.filings.stage === 'extension')) {
      for (const a of (ex.data ?? []) as { department: string; amount: number }[]) {
        if (Number(a.amount) > 0) lines.push({ key: `ex-${a.department}`, to: paidTo(a.department), when: null, what: 'Extension', detail: 'From loaded data', amount: Number(a.amount), how: '—', status: <span className="text-zinc-300">—</span>, counts: true })
      }
    }
    lines.sort((a, b) => (a.when ?? '').localeCompare(b.when ?? ''))
    setData({ tax, lines })
  }, [id, y])
  useEffect(() => { load() }, [load, key])

  if (!info || !data) return <Card><Loading /></Card>
  const depts = [...new Set([...Object.keys(data.tax), ...data.lines.map((l) => l.to)])].sort((a, b) => idx(a) - idx(b))
  const paidIn = (d?: string) => data.lines.filter((l) => l.counts && (!d || l.to === d)).reduce((s, l) => s + l.amount, 0)
  const taxIn = (d?: string) => (d ? data.tax[d] : Object.keys(data.tax).length ? Object.values(data.tax).reduce((s, n) => s + n, 0) : undefined)

  return (
    <>
      <PageHeader crumbs={[
        { label: 'Clients', to: '/clients' },
        { label: info.client_groups?.name ?? 'Not in a client group', to: `/clients/${info.client_groups?.id ?? 'none'}` },
        { label: info.name, to: `/entity/${id}` },
        { label: String(year) },
      ]} title={`${info.name} · ${year}`} />

      <div className="space-y-8">
        <div className="grid grid-cols-2 gap-4">
          {(['extension', 'return'] as const).map((st) => {
            const f = info.filings.find((x) => x.tax_year === y && x.stage === st)
            return (
              <Card key={st} className="flex h-16 items-center justify-between px-5">
                <span className="flex items-center gap-3 text-sm"><span className="w-20 text-zinc-500">{st === 'extension' ? 'Extension' : 'Return'}</span>
                  {f ? <StatusBadge status={f.status} /> : <span className="text-zinc-400">Not in yet</span>}</span>
                {isAdmin && <Link to={`/entity/${id}/${year}/work?stage=${st}`} className="flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-zinc-50">Open<ArrowRight className="h-4 w-4" /></Link>}
              </Card>
            )
          })}
        </div>

        <Totals tax={taxIn()} paid={paidIn()} />

        <section>
          <SectionTitle>Tax and payments</SectionTitle>
          {!depts.length ? <Card><Empty title={`Nothing for ${year} yet`}>The tax shows once the return is pulled; payments show as they're scheduled or made.</Empty></Card> : (
            <div className="space-y-4">
              {depts.map((d) => {
                const lines = data.lines.filter((l) => l.to === d)
                return (
                  <Card key={d}>
                    <div className="flex h-14 items-center justify-between border-b border-zinc-100 px-5">
                      <span className="text-base font-semibold">{d}</span>
                      <span className="flex items-center gap-6 text-sm">
                        <span><span className="text-zinc-500">Tax </span><span className="font-semibold tabular-nums">{data.tax[d] != null ? money(data.tax[d]) : '—'}</span></span>
                        <span><span className="text-zinc-500">Paid </span><span className="font-semibold tabular-nums">{money(paidIn(d))}</span></span>
                        <Diff tax={taxIn(d)} paid={paidIn(d)} />
                      </span>
                    </div>
                    {!lines.length ? <div className="px-5 py-4 text-sm text-zinc-400">No payments</div> : (
                      <table className="w-full table-fixed text-sm">
                        <colgroup><col style={{ width: '140px' }} /><col /><col style={{ width: '130px' }} /><col style={{ width: '170px' }} /><col style={{ width: '200px' }} /></colgroup>
                        <thead><tr className="h-9 bg-zinc-50/70 text-xs text-zinc-500">
                          <th className="px-5 text-left font-medium">Date</th><th className="px-4 text-left font-medium">Payment</th><th className="px-4 text-right font-medium">Amount</th>
                          <th className="px-4 text-left font-medium">How</th><th className="px-4 text-left font-medium">Status</th>
                        </tr></thead>
                        <tbody className="divide-y divide-zinc-100">
                          {lines.map((l) => (
                            <tr key={l.key} className="h-12">
                              <td className="whitespace-nowrap px-5 tabular-nums">{l.when ? date(l.when) : <span className="text-zinc-300">—</span>}</td>
                              <td className="truncate px-4">{l.what}{l.detail && <span className="text-zinc-400"> · {l.detail}</span>}</td>
                              <td className={`px-4 text-right tabular-nums ${l.refund ? 'text-emerald-700' : 'font-medium'}`}>{l.refund ? '−' : ''}{money(l.amount)}</td>
                              <td className="truncate px-4 text-zinc-600">{l.how}</td>
                              <td className="px-4">{l.status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </Card>
                )
              })}
            </div>
          )}
        </section>

        <section><PlansList entityId={id!} year={y} refreshKey={key} onChanged={() => setKey((k) => k + 1)} /></section>
      </div>
    </>
  )
}

const idx = (d: string) => { const i = ORDER.indexOf(d); return i < 0 ? 99 : i }

function Totals({ tax, paid }: { tax?: number; paid: number }) {
  return (
    <div className="grid grid-cols-3 divide-x divide-zinc-200 rounded-lg border border-zinc-200 bg-white">
      {([['Tax', tax != null ? money(tax) : '—', 'All departments'], ['Paid', money(paid), 'Made, extension and with return'], ['Difference', null, '']] as const).map(([label, value, sub]) => (
        <div key={label} className="px-5 py-3">
          <div className="text-xs text-zinc-500">{label}</div>
          <div className="mt-0.5 text-lg font-semibold leading-7 tabular-nums">{value ?? <Diff tax={tax} paid={paid} big />}</div>
          <div className="h-5 text-xs leading-5 text-zinc-500">{label === 'Difference' ? (tax == null ? 'Shows once the tax is in' : '') : sub}</div>
        </div>
      ))}
    </div>
  )
}

function Diff({ tax, paid, big }: { tax?: number; paid: number; big?: boolean }) {
  if (tax == null) return big ? <span className="text-zinc-300">—</span> : null
  const d = Math.round((tax - paid) * 100) / 100
  const cls = big ? '' : 'text-sm'
  if (d > 0) return <span className={`${cls} font-semibold text-amber-700`}>Short {money(d)}</span>
  if (d < 0) return <span className={`${cls} font-semibold text-emerald-700`}>Over {money(-d)}</span>
  return <span className={`${cls} font-semibold text-emerald-700`}>Covered</span>
}

// Paid, with a check once the payment is confirmed: always when we pay, when the client pays only once he confirmed it
function Paid({ ok, label = 'Paid' }: { ok?: boolean; label?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge tone="green">{label}</Badge>
      {ok && <span title="Confirmed"><Check className="h-4 w-4 text-emerald-600" strokeWidth={2.5} /></span>}
    </span>
  )
}

// extension / return payment: before it's paid, the client's answer on the payments; after, paid with the check
const WE_PAY = ['efw', 'eft']
function lineStatus(l: { method: string; response: string | null; payment_status: string; client_paid_response: string | null }) {
  const paid = l.payment_status !== 'pending' || l.client_paid_response === 'paid'
  if (paid) return <Paid label={l.payment_status === 'verified' ? 'Verified' : 'Paid'} ok={WE_PAY.includes(l.method) || l.payment_status === 'verified' || l.client_paid_response === 'paid'} />
  if (l.client_paid_response === 'not_paid') return <Badge tone="red">Not paid</Badge>
  return l.response === 'confirmed' ? <Badge tone="blue">Client confirmed</Badge> : l.response === 'modified' ? <Badge tone="amber">Client changed</Badge> : <Badge>Waiting for client</Badge>
}
