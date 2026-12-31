// Every payment of a tax year for one client: plan payments made, one-time payments recorded by hand,
// the extension payment and the payment with the return. "Record payment" adds a one-time payment.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { date, money } from '../lib/format'
import { DEPARTMENTS, deptLabel, deptsFor } from '../lib/plans'
import { Button, Card, Empty, SectionTitle, Select } from './ui'
import { Field, inputCls, Modal } from './Modal'

// plan departments and return departments -> who it's paid to
const PAID_TO: Record<string, string> = { IRS: 'Federal', NY: 'New York State', NYS: 'New York State', NYC: 'New York City', 'NYC UBT': 'New York City',
  NJ: 'New Jersey', 'NJ CBT': 'New Jersey', 'NJ NR': 'New Jersey', 'PTET NY': 'PTET (New York)', 'BAIT NJ': 'BAIT (New Jersey)' }
export const ORDER = ['Federal', 'New York State', 'New York City', 'New Jersey', 'PTET (New York)', 'BAIT (New Jersey)']
export const paidTo = (d: string) => PAID_TO[d] ?? d
export const HOW: Record<string, string> = { efw: 'Direct debit', check: 'Check', credit_card: 'Credit card', other: 'Other' }

type Recorded = { id: string; tax_year: number; department: string; paid_on: string; amount: number; method: string; note: string | null; lowered_plan: boolean }
type Col = 'plan' | 'oneTime' | 'extension' | 'ret'

export type Sums = Record<string, Record<Col, number>>
// Every payment of every tax year for one client, summed by who it's paid to.
export async function loadYearSums(entityId: string) {
  const [pp, rp, pl, py] = await Promise.all([
    supabase.from('plan_payments').select('amount, status, payment_plans!inner(entity_id, tax_year, department)').eq('payment_plans.entity_id', entityId),
    supabase.from('recorded_payments').select('*').eq('entity_id', entityId).order('paid_on'),
    supabase.from('payment_lines').select('department, amount, direction, actual_amount, actual_removed, filings!inner(entity_id, tax_year, stage)').eq('filings.entity_id', entityId).eq('direction', 'due'),
    supabase.from('prior_year_amounts').select('tax_year, department, amount').eq('entity_id', entityId).eq('tax_type', 'Extension payment'),
  ])
  type PP = { amount: number; status: string; payment_plans: { tax_year: number; department: string } }
  type PL = { department: string; amount: number; actual_amount: number | null; actual_removed: boolean; filings: { tax_year: number; stage: string } }
  const byYear: Record<number, Sums> = {}
  const years = new Set<number>()
  const add = (y: number, dept: string, col: Col, n: number) => { years.add(y); const k = paidTo(dept); ((byYear[y] ??= {})[k] ??= { plan: 0, oneTime: 0, extension: 0, ret: 0 })[col] += Number(n) }
  for (const p of (pp.data ?? []) as unknown as PP[]) { years.add(p.payment_plans.tax_year); if (p.status === 'made') add(p.payment_plans.tax_year, p.payment_plans.department, 'plan', p.amount) }
  const recorded = (rp.data ?? []) as Recorded[]
  for (const r of recorded) add(r.tax_year, r.department, 'oneTime', r.amount)
  const lines = (pl.data ?? []) as unknown as PL[]
  // a payment changed or removed on the year page counts as changed
  for (const l of lines) if (!l.actual_removed) add(l.filings.tax_year, l.department, l.filings.stage === 'extension' ? 'extension' : 'ret', l.actual_amount ?? l.amount)
  // the extension payment from last year's data, when the site has no extension pulled for that year
  for (const a of (py.data ?? []) as { tax_year: number; department: string; amount: number }[]) {
    years.add(a.tax_year)
    const hasExt = lines.some((l) => l.filings.tax_year === a.tax_year && l.filings.stage === 'extension')
    if (!hasExt && Number(a.amount) > 0) add(a.tax_year, a.department, 'extension', a.amount)
  }
  return { byYear, recorded, years: [...years] }
}
export const sumAll = (s: Sums | undefined) => Object.values(s ?? {}).reduce((t, v) => t + v.plan + v.oneTime + v.extension + v.ret, 0)

export function YearPayments({ entityId, returnType, refreshKey, onChanged }: { entityId: string; returnType: string | null; refreshKey?: number; onChanged?: () => void }) {
  const [year, setYear] = useState(String(new Date().getFullYear()))
  const [data, setData] = useState<{ sums: Record<string, Record<Col, number>>; recorded: Recorded[]; years: number[] } | null>(null)
  const [recording, setRecording] = useState(false)

  const load = useCallback(async () => {
    const y = Number(year)
    const all = await loadYearSums(entityId)
    setData({ sums: all.byYear[y] ?? {}, recorded: all.recorded.filter((r) => r.tax_year === y), years: [...new Set([y, ...all.years])].sort((a, b) => b - a) })
  }, [entityId, year])
  useEffect(() => { load() }, [load, refreshKey])

  const rows = useMemo(() => Object.entries(data?.sums ?? {}).sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0])), [data])
  const tot = (c: Col | 'all') => rows.reduce((s, [, v]) => s + (c === 'all' ? v.plan + v.oneTime + v.extension + v.ret : v[c]), 0)
  const del = async (r: Recorded) => {
    if (!confirm(`Delete the ${money(r.amount)} payment of ${date(r.paid_on)}?${r.lowered_plan ? ' The plan payments it lowered stay as they are.' : ''}`)) return
    const { error } = await supabase.from('recorded_payments').delete().eq('id', r.id)
    if (error) return alert(error.message)
    load(); onChanged?.()
  }
  const cell = (n: number) => n ? money(n) : <span className="text-zinc-300">—</span>

  return (
    <section>
      <SectionTitle right={<div className="flex items-center gap-2">
        <Select value={year} onChange={setYear} width="w-28">{(data?.years ?? [Number(year)]).map((y) => <option key={y} value={y}>{y}</option>)}</Select>
        <Button variant="primary" onClick={() => setRecording(true)}><Plus />Record payment</Button></div>}>Payments for the year</SectionTitle>
      <Card>
        {!data ? null : !rows.length ? <Empty title={`No payments for ${year} yet`}>Plan payments marked made, one-time payments, and the extension and return payments show here.</Empty> : (
          <table className="w-full text-sm">
            <thead><tr className="h-10 border-b border-zinc-200 text-left text-xs text-zinc-500">
              <th className="pl-5 font-normal">Paid to</th><th className="pr-4 text-right font-normal">Plan payments</th><th className="pr-4 text-right font-normal">One-time</th>
              <th className="pr-4 text-right font-normal">Extension</th><th className="pr-4 text-right font-normal">With return</th><th className="pr-5 text-right font-normal">Total</th>
            </tr></thead>
            <tbody className="divide-y divide-zinc-100 tabular-nums">
              {rows.map(([k, v]) => (
                <tr key={k} className="h-11">
                  <td className="pl-5 font-medium">{k}</td>
                  <td className="pr-4 text-right">{cell(v.plan)}</td><td className="pr-4 text-right">{cell(v.oneTime)}</td>
                  <td className="pr-4 text-right">{cell(v.extension)}</td><td className="pr-4 text-right">{cell(v.ret)}</td>
                  <td className="pr-5 text-right font-semibold">{money(v.plan + v.oneTime + v.extension + v.ret)}</td>
                </tr>
              ))}
              <tr className="h-11 bg-zinc-50 font-semibold">
                <td className="pl-5">Total {year}</td><td className="pr-4 text-right">{money(tot('plan'))}</td><td className="pr-4 text-right">{money(tot('oneTime'))}</td>
                <td className="pr-4 text-right">{money(tot('extension'))}</td><td className="pr-4 text-right">{money(tot('ret'))}</td><td className="pr-5 text-right">{money(tot('all'))}</td>
              </tr>
            </tbody>
          </table>
        )}
        {data && data.recorded.length > 0 && (
          <div className="border-t border-zinc-200">
            <div className="px-5 pb-1 pt-3 text-xs font-medium text-zinc-500">One-time payments</div>
            <ul className="divide-y divide-zinc-100 text-sm">
              {data.recorded.map((r) => (
                <li key={r.id} className="grid h-11 grid-cols-[8rem_minmax(0,1fr)_8rem_7rem_2.5rem] items-center gap-3 px-5">
                  <span className="tabular-nums">{date(r.paid_on)}</span>
                  <span className="truncate">{deptLabel(r.department)}{r.note ? <span className="text-zinc-400"> · {r.note}</span> : ''}</span>
                  <span className="text-zinc-500">{HOW[r.method] ?? r.method}</span>
                  <span className="text-right font-medium tabular-nums">{money(r.amount)}</span>
                  <button title="Delete" onClick={() => del(r)} className="flex h-7 w-7 items-center justify-center rounded text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"><Trash2 className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
      {recording && <RecordPayment entityId={entityId} returnType={returnType} year={Number(year)} onClose={() => setRecording(false)} onSaved={() => { load(); onChanged?.() }} />}
    </section>
  )
}

// a payment made by hand, outside the plan; it can lower the plan's remaining payments by the same amount
export function RecordPayment({ entityId, returnType, year, department, lockYear, onClose, onSaved }: {
  entityId: string; returnType?: string | null; year: number; department?: string; lockYear?: boolean; onClose: () => void; onSaved: () => void
}) {
  const [rt, setRt] = useState<string | null>(returnType ?? null)
  useEffect(() => {
    if (returnType !== undefined) return
    supabase.from('entities').select('return_type').eq('id', entityId).single().then(({ data }) => setRt((data as { return_type: string | null } | null)?.return_type ?? null))
  }, [entityId, returnType])
  const { session } = useAuth()
  const [y, setY] = useState(String(year))
  const [dept, setDept] = useState(department ?? deptsFor(returnType ?? null)[0].value)
  const [paidOn, setPaidOn] = useState(new Date().toLocaleDateString('en-CA'))
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('efw')
  const [note, setNote] = useState('')
  const [plan, setPlan] = useState<{ id: string; remaining: number } | null>(null)
  const [lower, setLower] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const depts = [...deptsFor(rt), ...(department && !deptsFor(rt).some((d) => d.value === department) ? DEPARTMENTS.filter((d) => d.value === department) : [])]

  useEffect(() => {
    supabase.from('payment_plans').select('id, plan_payments(amount, status, due_date)').eq('entity_id', entityId).eq('tax_year', Number(y)).eq('department', dept).maybeSingle()
      .then(({ data }) => {
        const p = data as { id: string; plan_payments: { amount: number; status: string; due_date: string }[] } | null
        const t = new Date().toLocaleDateString('en-CA')
        setPlan(p ? { id: p.id, remaining: p.plan_payments.filter((x) => x.status === 'scheduled' && x.due_date >= t).reduce((s, x) => s + Number(x.amount), 0) } : null)
      })
  }, [entityId, y, dept])

  const save = async () => {
    setErr(null)
    const n = Math.round(Number(amount.replace(/[$,\s]/g, '')) * 100) / 100
    if (!(n > 0)) return setErr('Enter the amount.')
    if (!paidOn) return setErr('Enter the date.')
    setBusy(true)
    const doLower = !!plan && lower && plan.remaining > 0
    const { error } = await supabase.from('recorded_payments').insert({ entity_id: entityId, tax_year: Number(y), department: dept, paid_on: paidOn, amount: n,
      method, note: note.trim() || null, plan_id: plan?.id ?? null, lowered_plan: doLower })
    if (error) { setBusy(false); return setErr(error.message) }
    if (doLower) {
      const { error: e2 } = await supabase.rpc('plan_lower_remaining', { p_plan: plan!.id, p_amount: n })
      if (e2) { setBusy(false); return setErr(e2.message) }
    }
    await supabase.from('activity_log').insert({ entity_id: entityId, actor: session?.user.id, action: 'payment_recorded',
      details: { year: Number(y), department: dept, date: paidOn, amount: n, method, lowered_plan: doLower } })
    setBusy(false); onSaved(); onClose()
  }

  return (
    <Modal title="Record payment" onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
          <Field label="Paid to">
            <select className={`${inputCls} pr-8`} value={dept} onChange={(e) => setDept(e.target.value)}>{depts.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}</select>
          </Field>
          {!lockYear && <Field label="Tax year"><input className={inputCls} inputMode="numeric" value={y} onChange={(e) => setY(e.target.value)} /></Field>}
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Date"><input type="date" className={inputCls} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
          <Field label="Amount"><input className={`${inputCls} text-right tabular-nums`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="$0.00" /></Field>
          <Field label="How">
            <select className={`${inputCls} pr-8`} value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(HOW).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </Field>
        </div>
        <Field label="Note"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" /></Field>
        {plan && plan.remaining > 0 && (
          <label className="flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2.5 text-sm">
            <input type="checkbox" checked={lower} onChange={(e) => setLower(e.target.checked)} />
            Lower the remaining scheduled payments by this amount <span className="text-zinc-400">({money(plan.remaining)} left)</span>
          </label>
        )}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex justify-end gap-2 border-t border-zinc-100 pt-4"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Record payment'}</Button></div>
      </div>
    </Modal>
  )
}
