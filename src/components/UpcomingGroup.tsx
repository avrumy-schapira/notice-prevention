// A group's payments scheduled in the next 3 months: plan payments and payments with an extension or return
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { date, method, money } from '../lib/format'
import { Card, Empty, Loading, SectionTitle, Table, Td, Tr } from './ui'
import { paidTo } from './YearPayments'

type Row = { key: string; entityId: string; entity: string; year: number; when: string; to: string; what: string; amount: number; how: string }
// New York date (the whole site runs on Eastern time)
const iso = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

export function UpcomingGroup({ entityIds }: { entityIds: string[] }) {
  const nav = useNavigate()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [months, setMonths] = useState(3)
  useEffect(() => {
    if (!entityIds.length) { setRows([]); return }
    (async () => {
    const { data: gm } = await supabase.from('app_settings').select('value').eq('key', 'group_months').maybeSingle()
    const n = Math.max(1, Number(gm?.value) || 3); setMonths(n)
    const from = iso(new Date()), end = new Date(); end.setMonth(end.getMonth() + n); const to = iso(end)
    await Promise.all([
      supabase.from('plan_payments').select('id, due_date, amount, who_pays, payment_plans!inner(entity_id, tax_year, department, bank_accounts(last4), entities(name))')
        .in('payment_plans.entity_id', entityIds).eq('status', 'scheduled').gte('due_date', from).lte('due_date', to),
      supabase.from('payment_lines').select('id, department, amount, method, bank_last4, payment_date, filings!inner(entity_id, tax_year, stage, entities(name))')
        .in('filings.entity_id', entityIds).eq('direction', 'due').eq('payment_status', 'pending').gte('payment_date', from).lte('payment_date', to),
    ]).then(([pp, pl]) => {
      type PP = { id: string; due_date: string; amount: number; who_pays: string; payment_plans: { entity_id: string; tax_year: number; department: string; bank_accounts: { last4: string } | null; entities: { name: string } | null } }
      type PL = { id: string; department: string; amount: number; method: string; bank_last4: string | null; payment_date: string; filings: { entity_id: string; tax_year: number; stage: string; entities: { name: string } | null } }
      const r: Row[] = [
        ...((pp.data ?? []) as unknown as PP[]).map((p) => ({ key: p.id, entityId: p.payment_plans.entity_id, entity: p.payment_plans.entities?.name ?? '—', year: p.payment_plans.tax_year, when: p.due_date,
          to: paidTo(p.payment_plans.department), what: 'Plan payment', amount: Number(p.amount),
          how: p.who_pays === 'client' ? 'Client pays' : `Direct debit${p.payment_plans.bank_accounts ? ` ·${p.payment_plans.bank_accounts.last4}` : ''}` })),
        ...((pl.data ?? []) as unknown as PL[]).map((l) => ({ key: l.id, entityId: l.filings.entity_id, entity: l.filings.entities?.name ?? '—', year: l.filings.tax_year, when: l.payment_date,
          to: paidTo(l.department), what: l.filings.stage === 'extension' ? 'Extension' : 'With return', amount: Number(l.amount), how: `${method(l.method)}${l.bank_last4 ? ` ·${l.bank_last4}` : ''}` })),
      ].sort((a, b) => a.when.localeCompare(b.when) || a.entity.localeCompare(b.entity))
      setRows(r)
    })
    })()
  }, [entityIds])

  return (
    <section>
      <SectionTitle>Scheduled in the next {months} {months === 1 ? 'month' : 'months'}</SectionTitle>
      <Card>
        {!rows ? <Loading rows={3} /> : !rows.length ? <Empty title={`Nothing scheduled in the next ${months} ${months === 1 ? 'month' : 'months'}`} /> : (
          <Table cols={[['Date', '140px'], ['Entity'], ['Paid to', '170px'], ['Payment', '140px'], ['Amount', '140px', 'right'], ['How', '180px']]}>
            {rows.map((r) => (
              <Tr key={r.key} onClick={() => nav(`/entity/${r.entityId}/${r.year}`)}>
                <Td className="tabular-nums">{date(r.when)}</Td>
                <Td className="font-medium">{r.entity}</Td>
                <Td>{r.to}</Td>
                <Td className="text-zinc-600">{r.what}</Td>
                <Td right className="font-medium tabular-nums">{money(r.amount)}</Td>
                <Td className="text-zinc-600">{r.how}</Td>
              </Tr>
            ))}
          </Table>
        )}
      </Card>
    </section>
  )
}
