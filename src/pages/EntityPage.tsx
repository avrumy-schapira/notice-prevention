import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { CalendarRange, ChevronRight, Landmark, Wallet } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { money, person } from '../lib/format'
import type { FilingStatus } from '../lib/types'
import { Card, Loading, PageHeader, SectionTitle, StatusBadge } from '../components/ui'
import { Tabs, useTab } from '../components/Tabs'
import { PlansList } from '../components/Plans'
import { EntityBankInfo } from '../components/BankInfo'
import { ReturnPayments } from '../components/ReturnPayments'
import { YearPayments, loadYearSums, sumAll, type Sums } from '../components/YearPayments'

type E = {
  id: string; name: string; client_id: string | null; return_type: string | null; assigned_preparer: string | null
  karbon_status: string | null; email: string | null; phone: string | null
  client_groups: { id: string; name: string } | null
  filings: { id: string; tax_year: number; stage: 'extension' | 'return'; status: FilingStatus }[]
}
const TABS = ['years', 'payments', 'bank'] as const

export function EntityPage() {
  const { id } = useParams()
  const [e, setE] = useState<E | null>(null)
  const [tab, setTab] = useTab(TABS)
  const [paidKey, setPaidKey] = useState(0)
  const [paid, setPaid] = useState<Record<number, Sums> | null>(null)
  const [tax, setTax] = useState<Record<number, number>>({})

  useEffect(() => {
    supabase.from('entities').select('id, name, client_id, return_type, assigned_preparer, karbon_status, email, phone, client_groups(id, name), filings(id, tax_year, stage, status)')
      .eq('id', id!).single().then(({ data }) => setE(data as unknown as E))
  }, [id])
  useEffect(() => { loadYearSums(id!).then((r) => setPaid(r.byYear)) }, [id, paidKey])
  // the year's tax: each department's total tax (UBT tax when there's no total)
  useEffect(() => {
    supabase.from('prior_year_amounts').select('tax_year, department, tax_type, amount').eq('entity_id', id!).in('tax_type', ['Total tax', 'UBT tax'])
      .then(({ data }) => {
        const pick: Record<string, number> = {}
        for (const r of (data ?? []) as { tax_year: number; department: string; tax_type: string; amount: number }[]) {
          const k = `${r.tax_year}|${r.department}`
          if (r.tax_type === 'Total tax' || !(k in pick)) pick[k] = Number(r.amount)
        }
        const t: Record<number, number> = {}
        for (const [k, v] of Object.entries(pick)) t[Number(k.split('|')[0])] = (t[Number(k.split('|')[0])] ?? 0) + v
        setTax(t)
      })
  }, [id])

  if (!e) return <Card><Loading /></Card>
  // 2026 through next year, plus any older year that has a filing
  const next = new Date().getFullYear() + 1
  const years = [...new Set([...Array.from({ length: next - 2025 }, (_, i) => 2026 + i), ...e.filings.map((f) => f.tax_year)])].sort((a, b) => b - a)
  const group = e.client_groups

  return (
    <>
      <PageHeader crumbs={[{ label: 'Clients', to: '/clients' }, { label: group?.name ?? 'Not in a client group', to: `/clients/${group?.id ?? 'none'}` }, { label: e.name }]}
        title={e.name}
        sub={[e.client_id, e.return_type, person(e.assigned_preparer)].filter((x) => x && x !== '—').join('  ·  ')} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'years', label: 'Tax years', icon: <CalendarRange />, count: years.length },
        { id: 'payments', label: 'Payments', icon: <Wallet /> },
        { id: 'bank', label: 'Bank & info', icon: <Landmark /> },
      ]} />

      {tab === 'years' && (
        <Card>
          <div className="grid h-10 grid-cols-[100px_1fr_1fr_1fr_1fr_24px] items-center gap-4 border-b border-zinc-100 px-5 text-xs text-zinc-500">
            <span>Year</span><span className="text-center">Tax</span><span className="text-center">Paid for the year</span><span className="text-center">Extension</span><span className="text-center">Return</span><span />
          </div>
          <ul className="divide-y divide-zinc-100">
            {years.map((y) => {
              const ext = e.filings.find((f) => f.tax_year === y && f.stage === 'extension')
              const ret = e.filings.find((f) => f.tax_year === y && f.stage === 'return')
              const p = sumAll(paid?.[y])
              return (
                <li key={y}>
                  <Link to={`/entity/${e.id}/${y}`} className="group grid h-14 grid-cols-[100px_1fr_1fr_1fr_1fr_24px] items-center gap-4 px-5 text-sm hover:bg-zinc-50">
                    <span className="text-base font-semibold tabular-nums">{y}</span>
                    <span className="text-center tabular-nums">{tax[y] != null ? money(tax[y]) : <span className="text-zinc-300">—</span>}</span>
                    <span className="text-center tabular-nums">{paid == null ? '' : p ? money(p) : <span className="text-zinc-300">—</span>}</span>
                    <span className="text-center">{ext ? <StatusBadge status={ext.status} /> : <span className="text-zinc-300">—</span>}</span>
                    <span className="text-center">{ret ? <StatusBadge status={ret.status} /> : <span className="text-zinc-300">—</span>}</span>
                    <ChevronRight className="h-4 w-4 text-zinc-300 group-hover:text-zinc-600" />
                  </Link>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
      {tab === 'payments' && (
        <div className="space-y-8">
          <YearPayments entityId={e.id} returnType={e.return_type} refreshKey={paidKey} onChanged={() => setPaidKey((k) => k + 1)} />
          <section><SectionTitle>Return payments</SectionTitle><ReturnPayments entityIds={[e.id]} /></section>
          <section><PlansList entityId={e.id} refreshKey={paidKey} onChanged={() => setPaidKey((k) => k + 1)} /></section>
        </div>
      )}
      {tab === 'bank' && <EntityBankInfo entity={e} />}
    </>
  )
}
