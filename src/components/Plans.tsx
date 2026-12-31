import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, FileDown, Info, Mail, Pencil, Plus, Trash2, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { date, money } from '../lib/format'
import { deadlines, planSchedule, type PlanRowOut, DEPARTMENTS, isPassThrough, passName, passState, deptLabel, deptsFor, installmentShares, penaltySavings, suggestTarget, type Frequency, type Schedule } from '../lib/plans'
import { Badge, Button, Card, Empty, SectionTitle, Table, Td, Tr, control } from './ui'
import { Field, inputCls, Modal } from './Modal'
import { AddBankModal } from './BankInfo'
import { planPdf } from '../lib/planPdf'
import { RecordPayment } from './YearPayments'
import { emptyPtetForm, loadPtetYear, OwnedPtetTable, OwnersEditor, PtetLastYear, ptetThisYear, savePtetYear, useOwnedPtet, type OwnedPtet, type PtetForm } from './Owners'

export type PlanPayment = { id: string; seq: number; due_date: string; installment_deadline: string; amount: number; who_pays: 'richelle' | 'client'; status: 'scheduled' | 'made' | 'missed' | 'skipped'; skipped_moved?: number | null; nyc_amount?: number | null; confirmation_received: boolean; completed_at: string | null; note: string | null }
export type Plan = {
  id: string; entity_id: string; tax_year: number; department: string; schedule: Schedule; frequency: Frequency; pay_day: number
  basis: string; target_amount: number; prior_year_tax?: number | null; prepayments?: number; safe_harbor_min?: number | null; adjust_pct?: number | null; prior_year_from?: number | null
  sh_new_min?: number | null; sh_new_from?: number | null; ptet_expected?: boolean | null; nyc_amount?: number | null; who_pays: 'richelle' | 'client'; bank_account_id: string | null; show_savings: boolean; remind_client?: boolean; emailed_at?: string | null; notes: string | null
  entities?: { name: string }; bank_accounts?: { last4: string; label: string | null } | null; plan_payments: PlanPayment[]
}
type Bank = { id: string; last4: string; label: string | null; account_type: string }

export const PLAN_SELECT = '*, entities(name), bank_accounts(last4, label), plan_payments(*)'
export const WHO: Record<string, string> = { richelle: 'Richelle', client: 'Client' }

const today = () => new Date().toLocaleDateString('en-CA')
// the plan (installments + prepayments) vs the safe harbor recomputed from the newer return: how much is missing
export const shGap = (p: Plan) => p.sh_new_min == null ? 0 : Math.max(0, Math.round(Number(p.sh_new_min) - (Number(p.target_amount) + Number(p.prepayments ?? 0))))

export function paymentState(p: PlanPayment) {
  if (p.status === 'made') return <span className="inline-flex items-center gap-1.5"><Badge tone="green">Paid</Badge>{p.confirmation_received && <span title="Confirmed"><Check className="h-4 w-4 text-emerald-600" strokeWidth={2.5} /></span>}</span>
  if (p.status === 'missed') return <Badge tone="red">Missed</Badge>
  if (p.status === 'skipped') return <Badge>Skipped</Badge>
  if (p.due_date < today()) return <Badge tone="red">Overdue</Badge>
  if (p.due_date === today()) return <Badge tone="amber">Due today</Badge>
  return <Badge>Scheduled</Badge>
}

export async function markPayment(p: PlanPayment, status: 'made' | 'missed' | 'scheduled', userId?: string) {
  if (status === 'made' && p.who_pays === 'client' && !p.confirmation_received) {
    if (!confirm('The client pays this one himself. It only counts once he sends the confirmation. Did we receive it?')) return false
  }
  const { error } = await supabase.from('plan_payments').update({
    status, completed_at: status === 'scheduled' ? null : new Date().toISOString(), completed_by: status === 'scheduled' ? null : userId,
    confirmation_received: status === 'made' && p.who_pays === 'client' ? true : status === 'scheduled' ? false : p.confirmation_received,
  }).eq('id', p.id)
  if (error) { alert(error.message); return false }
  return true
}

// ---------- list ----------
export function PlansList({ entityIds, entityId, showEntity, refreshKey, onChanged, year, runningOnly }: { entityIds?: string[]; entityId?: string; showEntity?: boolean; refreshKey?: number; onChanged?: () => void; year?: number; runningOnly?: boolean }) {
  const [plans, setPlans] = useState<Plan[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  // a link with ?plan=<id> (e.g. from Upcoming Payments) opens that plan
  useEffect(() => { const q = new URLSearchParams(window.location.search).get('plan'); if (q && plans?.some((p) => p.id === q)) setOpen(q) }, [plans])
  const [creating, setCreating] = useState(false)
  const ids = useMemo(() => entityIds ?? (entityId ? [entityId] : []), [entityIds, entityId])
  const [rate, setRate] = useState(7)

  const load = useCallback(async () => {
    if (!ids.length) return setPlans([])
    const [{ data }, s] = await Promise.all([
      supabase.from('payment_plans').select(PLAN_SELECT).in('entity_id', ids).order('tax_year', { ascending: false }),
      supabase.from('app_settings').select('value').eq('key', 'underpayment_rate').maybeSingle(),
    ])
    setPlans(((data as Plan[]) ?? []).filter((p) => (year == null || p.tax_year === year) && (!runningOnly || p.plan_payments.some((x) => x.status === 'scheduled')))); setRate(Number(s.data?.value ?? 7))
  }, [ids, year, runningOnly])
  useEffect(() => { load() }, [load, refreshKey])
  const changed = () => { load(); onChanged?.() }

  const current = plans?.find((p) => p.id === open)
  return (
    <>
      <SectionTitle right={entityId && year != null && <Button variant="primary" onClick={() => setCreating(true)}><Plus />New payment plan</Button>}>{runningOnly ? 'Payment plans running' : 'Estimated payment plans'}</SectionTitle>
      {!plans ? null : !plans.length ? (
        <Card><Empty title={runningOnly ? 'No plans running' : 'No payment plans yet'}>{entityId ? 'Set one up for each department the client pays estimates to.' : 'Open an entity’s year to set up its plan.'}</Empty></Card>
      ) : (
        <Card>
          <Table cols={showEntity
            ? [['Entity'], ['Department', '140px'], ['Year', '70px'], ['Total', '120px', 'right'], ['Schedule', '160px'], ['Paid', '170px'], ['Next payment', '210px']]
            : [['Department'], ['Year', '80px'], ['Total', '130px', 'right'], ['Schedule', '170px'], ['Paid', '190px'], ['Next payment', '210px']]}>
            {plans.map((p) => {
              const pays = [...p.plan_payments].sort((a, b) => a.seq - b.seq)
              const made = pays.filter((x) => x.status === 'made').length
              const counted = pays.filter((x) => x.status !== 'skipped').length
              const next = pays.find((x) => x.status === 'scheduled')
              const late = pays.filter((x) => x.status === 'missed' || (x.status === 'scheduled' && x.due_date < today())).length
              return (
                <Tr key={p.id} onClick={() => setOpen(p.id)}>
                  {showEntity && <Td className="font-medium">{p.entities?.name}</Td>}
                  <Td className="font-medium">{deptLabel(p.department)}{shGap(p) > 0 && <span className="ml-2"><Badge tone="red">Below new safe harbor</Badge></span>}</Td>
                  <Td className="tabular-nums">{p.tax_year}</Td>
                  <Td right className="font-medium tabular-nums">{money(p.target_amount)}</Td>
                  <Td className="text-zinc-600 first-letter:uppercase">{p.frequency} · {WHO[p.who_pays]}</Td>
                  <Td>
                    <div className="flex items-center gap-2">
                      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-zinc-100"><div className="h-full bg-zinc-900" style={{ width: `${counted ? (made / counted) * 100 : 0}%` }} /></div>
                      <span className="text-xs tabular-nums text-zinc-500">{made}/{counted}</span>
                      {late > 0 && <Badge tone="red">{late} late</Badge>}
                    </div>
                  </Td>
                  <Td className="text-zinc-600">{next ? `${date(next.due_date)} · ${money(next.amount)}` : 'Complete'}</Td>
                </Tr>
              )
            })}
          </Table>
        </Card>
      )}
      {current && <PlanModal plan={current} rate={rate} onClose={() => setOpen(null)} onChanged={changed}
        siblings={(plans ?? []).filter((p) => p.entity_id === current.entity_id && p.tax_year === current.tax_year)} />}
      {creating && entityId && year != null && <PlanEditor entityId={entityId} year={year} rate={rate} onClose={() => setCreating(false)} onSaved={async (id) => { await load(); onChanged?.(); setOpen(id) }} />}
    </>
  )
}

// ---------- one plan ----------
function PlanModal({ plan, rate, onClose, onChanged, siblings }: { plan: Plan; rate: number; onClose: () => void; onChanged: () => void; siblings: Plan[] }) {
  const { session } = useAuth()
  const pays = [...plan.plan_payments].sort((a, b) => a.seq - b.seq)
  const savings = penaltySavings(pays.filter((x) => x.status !== 'skipped'), plan.schedule, plan.tax_year, rate)
  // an owner's personal NY / NJ plan: the PTET / BAIT entities he owns
  const ownState = plan.department === 'NY' ? 'NY' : plan.department === 'NJ' ? 'NJ' : null
  const owned = useOwnedPtet(ownState ? plan.entity_id : null, ownState ?? 'NY')
  // PTET plan: owners + last year's PTET are edited here too
  const [ptForm, setPtForm] = useState<PtetForm | null>(null)
  useEffect(() => { if (isPassThrough(plan.schedule)) loadPtetYear(plan.entity_id, plan.tax_year - 1, passState(plan.schedule)).then(setPtForm) }, [plan.entity_id, plan.schedule, plan.tax_year])

  const act = async (p: PlanPayment, s: 'made' | 'missed' | 'scheduled') => { if (await markPayment(p, s, session?.user.id)) onChanged() }
  const setWho = async (p: PlanPayment, who: string) => { await supabase.from('plan_payments').update({ who_pays: who }).eq('id', p.id); onChanged() }
  // NY PTET: NYS and NYC are changed one at a time; the total follows
  const isSplit = plan.department === 'PTET NY' || pays.some((x) => Number(x.nyc_amount) > 0)
  const nycOfP = (p: PlanPayment) => Number(p.nyc_amount ?? 0)
  const editPart = async (p: PlanPayment, part: 'nys' | 'nyc', n: number) => {
    const nyc = part === 'nyc' ? n : nycOfP(p), nys = part === 'nys' ? n : Number(p.amount) - nycOfP(p)
    const amount = Math.round((nys + nyc) * 100) / 100, diff = amount - Number(p.amount), nycDiff = nyc - nycOfP(p)
    const { error } = await supabase.from('plan_payments').update({ amount, nyc_amount: nyc }).eq('id', p.id)
    if (error) return alert(error.message)
    await supabase.from('payment_plans').update({ target_amount: Math.round((Number(plan.target_amount) + diff) * 100) / 100, nyc_amount: Math.round((Number(plan.nyc_amount ?? 0) + nycDiff) * 100) / 100, basis: 'adjusted' }).eq('id', plan.id)
    onChanged()
  }
  // the ⋯ menu that is open (one payment at a time)
  const [menu, setMenu] = useState<string | null>(null)
  // the return before the plan year came in higher: raise the remaining payments
  const gap = shGap(plan)
  const raise = async () => {
    if (!confirm(`Raise the remaining payments by ${money(gap)} in total, split evenly?`)) return
    const { error } = await supabase.rpc('plan_raise_to_safe_harbor', { p_plan: plan.id })
    if (error) return alert(error.message)
    onChanged()
  }
  // a payment can only go up: the plan total goes up by the same amount
  const raisePayment = async (p: PlanPayment, v: string) => {
    const n = Math.round(Number(v.replace(/[$,\s]/g, '')) * 100) / 100
    if (!(n > 0) || n === Number(p.amount)) return
    const diff = n - Number(p.amount)
    const { error: e0 } = await supabase.from('payment_plans').update({ target_amount: Math.round((Number(plan.target_amount) + diff) * 100) / 100, basis: 'adjusted' }).eq('id', plan.id)
    if (e0) return alert(e0.message.includes('min_chk') ? 'The plan can’t go below its minimum.' : e0.message)
    const { error } = await supabase.from('plan_payments').update({ amount: n }).eq('id', p.id)
    if (error) return alert(error.message)
    await supabase.from('activity_log').insert({ entity_id: plan.entity_id, actor: session?.user.id, action: 'plan_payment_raised', details: { department: plan.department, year: plan.tax_year, date: p.due_date, from: Number(p.amount), to: n } })
    onChanged()
  }
  // the client's PDF: every plan of this entity for the year
  const pdf = () => planPdf(plan.entities?.name ?? 'Client', plan.tax_year, siblings,
    siblings.filter((x) => x.show_savings).reduce((s, x) => s + penaltySavings(x.plan_payments.filter((p) => p.status !== 'skipped' && p.status !== 'missed'), x.schedule, x.tax_year, rate), 0))
  const [recording, setRecording] = useState(false)
  // one more payment on a running plan (on top of the total)
  const [adding, setAdding] = useState<{ date: string; amount: string } | null>(null)
  const [addErr, setAddErr] = useState<string | null>(null)
  const addPayment = async () => {
    if (!adding) return
    const amt = Math.round(Number(adding.amount.replace(/[$,\s]/g, '')) * 100) / 100
    if (!adding.date || adding.date < today()) return setAddErr('Pick a date from today on.')
    if (!(amt > 0)) return setAddErr('Enter the amount.')
    const dls = deadlines(plan.schedule, plan.tax_year)
    const { error } = await supabase.rpc('add_plan_payment', { p_plan: plan.id, p_date: adding.date, p_amount: amt, p_deadline: dls.find((x) => adding.date <= x) ?? dls[3] })
    if (error) return setAddErr(error.message)
    setAdding(null); setAddErr(null); onChanged()
  }
  // skip a payment: its amount moves to the later payments (total stays) or is dropped
  const [skipping, setSkipping] = useState<PlanPayment | null>(null)
  const [moveIt, setMoveIt] = useState(true)
  const later = (p: PlanPayment) => pays.filter((x) => x.id !== p.id && x.status === 'scheduled' && x.due_date >= p.due_date && x.due_date >= today()).length
  const skip = async () => {
    if (!skipping) return
    const { error } = await supabase.rpc('plan_skip_payment', { p_payment: skipping.id, p_move: moveIt && later(skipping) > 0 })
    if (error) return alert(error.message)
    setSkipping(null); onChanged()
  }
  const unskip = async (p: PlanPayment) => {
    const { error } = await supabase.rpc('plan_unskip_payment', { p_payment: p.id })
    if (error) return alert(error.message)
    onChanged()
  }
  const toggleSavings = async () => { await supabase.from('payment_plans').update({ show_savings: !plan.show_savings }).eq('id', plan.id); onChanged() }
  const toggleRemind = async () => {
    const { error } = await supabase.from('payment_plans').update({ remind_client: !plan.remind_client }).eq('id', plan.id)
    if (error) return alert(error.message)
    onChanged()
  }
  const [emailing, setEmailing] = useState(false)
  const del = async () => {
    if (!confirm('Delete this payment plan and all its scheduled payments? This can’t be undone.')) return
    // check it was really deleted: with an expired sign-in the delete matches nothing and gives no error
    const { data, error } = await supabase.from('payment_plans').delete().eq('id', plan.id).select('id')
    if (error) return alert(`The plan was not deleted: ${error.message}`)
    if (!data?.length) return alert('The plan was not deleted. Reload the page (or sign in again) and try again.')
    onClose(); onChanged()
  }

  return (
    <Modal wide="lg" title={`${deptLabel(plan.department)} · ${plan.tax_year} estimated payments`} onClose={onClose}>
      <div className="-mx-6 -mt-6 mb-0" />
      {gap > 0 && (
        <div className="mb-4 flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm">
          <div className="flex-1">
            <div className="font-medium text-red-800">Plan below new safe harbor: raise remaining payments by {money(gap)}</div>
            <div className="text-xs text-red-700">The {plan.sh_new_from} return makes the minimum {money(plan.sh_new_min ?? 0)}; this plan is {money(Number(plan.target_amount) + Number(plan.prepayments ?? 0))}{Number(plan.prepayments ?? 0) > 0 ? ' with prepayments' : ''}. Fix: update plan.</div>
          </div>
          <Button variant="primary" onClick={raise}>Update plan</Button>
        </div>
      )}
      <div className="mt-3 mb-5 grid grid-cols-4 divide-x divide-zinc-200 rounded-lg border border-zinc-200 bg-zinc-50">
        {([
          ['Total', <span className="tabular-nums">{money(plan.target_amount)}</span>,
            plan.safe_harbor_min != null ? `Minimum ${money(plan.safe_harbor_min)}` : null],
          ['Schedule', plan.frequency === 'custom' ? 'Custom dates' : plan.frequency === 'monthly' ? 'Monthly' : 'Quarterly',
            plan.frequency === 'custom' ? `${pays.length} payments` : `On day ${plan.pay_day}`],
          ['Paid from', plan.bank_accounts ? `•••• ${plan.bank_accounts.last4}` : 'Client pays', plan.bank_accounts ? 'Direct debit' : null],
          ['Penalty savings', <span className="tabular-nums text-emerald-700">{money(savings)}</span>,
            <label className="flex cursor-pointer items-center gap-1.5"><input type="checkbox" checked={plan.show_savings} onChange={toggleSavings} />Show to client</label>],
        ] as [string, ReactNode, ReactNode][]).map(([label, value, sub]) => (
          <div key={label} className="px-4 py-3">
            <div className="text-xs text-zinc-500">{label}</div>
            <div className="mt-0.5 text-lg font-semibold leading-7">{value}</div>
            <div className="h-5 text-xs leading-5 text-zinc-500">{sub}</div>
          </div>
        ))}
      </div>
      {isPassThrough(plan.schedule) && (
        <div className="mb-5">
          <PtetSetup entityId={plan.entity_id} year={plan.tax_year - 1} form={ptForm} onChange={setPtForm} state={passState(plan.schedule)} />
        </div>
      )}
      {owned && owned.length > 0 && (
        <div className="mb-5">
          <PtetBox rows={owned} priorYear={plan.prior_year_from ?? plan.tax_year - 1} planYear={plan.tax_year}
            expected={plan.ptet_expected !== false} state={ownState ?? 'NY'} />
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border border-zinc-200">
        <table className="w-full text-sm">
          <thead><tr className="h-10 border-b border-zinc-200 bg-zinc-50 text-left text-xs text-zinc-500">
            <th className="w-10 pl-4 font-normal">#</th><th className="font-normal">Pay on</th>
            {isSplit
              ? <><th className="pr-4 text-right font-normal">NYS</th><th className="pr-4 text-right font-normal">NYC</th><th className="pr-4 text-right font-normal">Total</th></>
              : <><th className="font-normal">Counts for</th><th className="pr-4 text-right font-normal">Amount</th></>}
            <th className="pr-4" />
          </tr></thead>
          <tbody className="divide-y divide-zinc-100">
            {pays.map((p) => {
              const open = p.status === 'scheduled', mine = p.who_pays !== plan.who_pays
              return (
                <tr key={p.id} className={`h-12 ${p.status === 'skipped' ? 'text-zinc-400' : ''}`}>
                  <td className="pl-4 text-xs text-zinc-400">{p.seq}</td>
                  <td className="whitespace-nowrap tabular-nums">{date(p.due_date)}{mine && <span className="ml-2 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600">{p.who_pays === 'client' ? 'Client pays' : 'We pay'}</span>}</td>
                  {isSplit ? <>
                    <td className="whitespace-nowrap pr-3 text-right tabular-nums">{open ? <RaiseAmount amount={Number(p.amount) - nycOfP(p)} onRaise={(n) => editPart(p, 'nys', n)} /> : money(Number(p.amount) - nycOfP(p))}</td>
                    <td className="whitespace-nowrap pr-3 text-right tabular-nums">{open ? <RaiseAmount amount={nycOfP(p)} onRaise={(n) => editPart(p, 'nyc', n)} /> : money(nycOfP(p))}</td>
                    <td className={`whitespace-nowrap pr-4 text-right font-semibold tabular-nums ${p.status === 'skipped' ? 'line-through' : ''}`}>{money(p.amount)}</td>
                  </> : <>
                    <td className="whitespace-nowrap tabular-nums text-zinc-500">{date(p.installment_deadline)}</td>
                    <td className={`whitespace-nowrap pr-3 text-right tabular-nums ${p.status === 'skipped' ? 'line-through' : 'font-medium'}`}>
                      {open ? <RaiseAmount amount={Number(p.amount)} onRaise={(n) => raisePayment(p, String(n))} /> : money(p.amount)}
                    </td>
                  </>}
                  <td className="relative whitespace-nowrap pr-3 text-right">
                    {open ? (
                      <span className="inline-flex items-center gap-1">
                        <Button onClick={() => act(p, 'made')}><Check />Paid</Button>
                        <button type="button" title="More" onClick={() => setMenu(menu === p.id ? null : p.id)} className="flex h-8 w-8 items-center justify-center rounded-md text-lg leading-none text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700">⋯</button>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-2">{paymentState(p)}<Button variant="ghost" onClick={() => (p.status === 'skipped' ? unskip(p) : act(p, 'scheduled'))}>Undo</Button></span>
                    )}
                    {menu === p.id && <>
                      <div className="fixed inset-0 z-10" onClick={() => setMenu(null)} />
                      <div className="absolute right-3 top-11 z-20 w-48 overflow-hidden rounded-lg border border-zinc-200 bg-white py-1 text-left text-sm shadow-lg">
                        <button type="button" className="block w-full px-3 py-2 text-left hover:bg-zinc-50" onClick={() => { setMenu(null); setMoveIt(true); setSkipping(p) }}>Skip</button>
                        {p.due_date <= today() && <button type="button" className="block w-full px-3 py-2 text-left hover:bg-zinc-50" onClick={() => { setMenu(null); act(p, 'missed') }}>Missed</button>}
                        <button type="button" className="block w-full px-3 py-2 text-left hover:bg-zinc-50" onClick={() => { setMenu(null); setWho(p, p.who_pays === 'client' ? 'richelle' : 'client') }}>{p.who_pays === 'client' ? 'We pay this one' : 'Client pays this one'}</button>
                      </div>
                    </>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-100 px-4 py-2.5">
          {adding ? <>
            <input type="date" min={today()} value={adding.date} onChange={(e) => setAdding({ ...adding, date: e.target.value })} className={`${control} h-8 w-40`} />
            <input inputMode="decimal" placeholder="$0" value={adding.amount} onChange={(e) => setAdding({ ...adding, amount: e.target.value })} className={`${control} h-8 w-32 text-right tabular-nums`} />
            <Button variant="primary" onClick={addPayment}>Add</Button><Button variant="ghost" onClick={() => { setAdding(null); setAddErr(null) }}>Cancel</Button>
            {addErr && <span className="text-sm text-red-600">{addErr}</span>}
          </> : <Button onClick={() => setAdding({ date: '', amount: '' })}><Plus />Add payment</Button>}
        </div>
      </div>
      {skipping && (
        <Modal title="Skip payment" onClose={() => setSkipping(null)}>
          <div className="space-y-4">
            <p className="text-sm text-zinc-700">Skip the {date(skipping.due_date)} payment of <b>{money(skipping.amount)}</b>?</p>
            {later(skipping) > 0 ? (
              <div className="space-y-2">
                <label className="flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2.5 text-sm">
                  <input type="radio" checked={moveIt} onChange={() => setMoveIt(true)} />Add it to the {later(skipping)} later payment{later(skipping) > 1 ? 's' : ''} (total stays {money(plan.target_amount)})
                </label>
                <label className="flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2.5 text-sm">
                  <input type="radio" checked={!moveIt} onChange={() => setMoveIt(false)} />Drop it (total goes down to {money(Number(plan.target_amount) - Number(skipping.amount))})
                </label>
              </div>
            ) : <p className="text-sm text-zinc-500">There’s no later payment, so the total goes down to {money(Number(plan.target_amount) - Number(skipping.amount))}.</p>}
            <div className="flex justify-end gap-2 border-t border-zinc-100 pt-4"><Button onClick={() => setSkipping(null)}>Cancel</Button><Button variant="primary" onClick={skip}>Skip payment</Button></div>
          </div>
        </Modal>
      )}
      <label className="mt-4 flex w-fit cursor-pointer items-center gap-2 text-sm text-zinc-600">
        <input type="checkbox" checked={!!plan.remind_client} onChange={toggleRemind} />Remind client 3 days before each payment
        <Tip text="Sent while automatic emails are on in Settings." />
      </label>
      <div className="mt-6 flex justify-between"><Button variant="danger" onClick={del}><Trash2 />Delete plan</Button>
        <div className="flex gap-2"><Button onClick={() => setRecording(true)}><Plus />Record payment</Button><Button onClick={pdf} title={`All ${plan.tax_year} plans for this client`}><FileDown />Client PDF</Button>
          <Button variant="primary" onClick={() => setEmailing(true)}><Mail />{plan.emailed_at ? 'Email client again' : 'Email client'}</Button><Button onClick={onClose}>Close</Button></div></div>
      {emailing && <EmailPlan entityId={plan.entity_id} year={plan.tax_year} client={plan.entities?.name ?? 'Client'} makePdf={() => planPdf(plan.entities?.name ?? 'Client', plan.tax_year, siblings,
        siblings.filter((x) => x.show_savings).reduce((s, x) => s + penaltySavings(x.plan_payments.filter((p) => p.status !== 'skipped' && p.status !== 'missed'), x.schedule, x.tax_year, rate), 0), true)}
        onClose={() => setEmailing(false)} onSent={() => { setEmailing(false); onChanged() }} />}
      {recording && <RecordPayment entityId={plan.entity_id} year={plan.tax_year} department={plan.department} lockYear onClose={() => setRecording(false)} onSaved={onChanged} />}
    </Modal>
  )
}

// ---------- email the year's plan to the client (from the review sender), with the PDF attached ----------
function EmailPlan({ entityId, year, client, makePdf, onClose, onSent }: {
  entityId: string; year: number; client: string; makePdf: () => { name: string; base64: string } | null; onClose: () => void; onSent: () => void
}) {
  // To starts empty; the client's addresses are suggested under it (same as the return emails)
  const [to, setTo] = useState<string[]>([])
  const [typed, setTyped] = useState('')
  const [suggest, setSuggest] = useState<{ email: string; name?: string }[]>([])
  const [prev, setPrev] = useState<{ subject: string; html: string } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const isEmail = (x: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)
  useEffect(() => {
    (async () => {
      const { data: saved } = await supabase.from('email_recipients').select('email').eq('entity_id', entityId)
      const { data: e } = await supabase.from('entities').select('email, name, client_group_id').eq('id', entityId).single()
      const rows: { email: string | null; name?: string }[] = [...((saved ?? []) as { email: string }[]).map((x) => ({ email: x.email }))]
      if (e) rows.push(e as { email: string | null; name: string })
      if (e?.client_group_id) {
        const { data: g } = await supabase.from('entities').select('email, name').eq('client_group_id', e.client_group_id).neq('id', entityId).not('email', 'is', null)
        rows.push(...((g ?? []) as { email: string | null; name: string }[]))
      }
      const seen = new Set<string>()
      setSuggest(rows.filter((r) => r.email).map((r) => ({ email: r.email!.trim().toLowerCase(), name: r.name }))
        .filter((r) => isEmail(r.email) && !seen.has(r.email) && !!seen.add(r.email)))
    })()
    supabase.functions.invoke('send-email', { body: { kind: 'plan_report', entity_id: entityId, year, preview: true } })
      .then(({ data, error }) => data?.error || error ? setErr(data?.error ?? error?.message) : setPrev(data))
  }, [entityId, year]) // eslint-disable-line react-hooks/exhaustive-deps
  const add = (list = typed) => {
    const parts = list.split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean)
    setTo((t) => [...new Set([...t, ...parts.filter(isEmail)])]); setTyped(parts.filter((x) => !isEmail(x)).join(' '))
  }
  const more = suggest.filter((x) => !to.includes(x.email))
  const send = async () => {
    setErr(null)
    const all = [...new Set([...to, ...typed.split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(isEmail)])]
    if (!all.length) return setErr('Add at least one email.')
    setBusy(true)
    const { data, error } = await supabase.functions.invoke('send-email', { body: { kind: 'plan_report', entity_id: entityId, year, to: all, pdf: makePdf() } })
    setBusy(false)
    if (error || data?.error) return setErr(data?.error ?? error?.message ?? 'Not sent.')
    alert(`Sent to ${(data.to as string[]).join(', ')} from ${data.from}.`)
    onSent()
  }
  return (
    <Modal wide="md" title={`Email the ${year} plan to ${client}`} onClose={onClose}>
      <div className="space-y-4">
        <div>
          <div className={`${inputCls} flex h-auto min-h-10 flex-wrap items-center gap-1.5 py-1.5`}>
            <span className="text-sm text-zinc-500">To</span>
            {to.map((x) => (
              <span key={x} className="inline-flex h-6 items-center gap-1 rounded-md bg-zinc-100 pl-2 pr-1 text-xs">{x}
                <button onClick={() => setTo(to.filter((y) => y !== x))} className="text-zinc-400 hover:text-zinc-900"><X className="h-3 w-3" /></button></span>
            ))}
            <input className="min-w-40 flex-1 bg-transparent text-sm outline-none" value={typed} placeholder={to.length ? '' : 'name@example.com'}
              onChange={(x) => setTyped(x.target.value)} onBlur={() => add()} onKeyDown={(x) => { if (['Enter', ',', ';', ' '].includes(x.key)) { x.preventDefault(); add() } }} />
          </div>
          {more.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {more.map((x) => (
                <button key={x.email} type="button" title={x.name} onClick={() => setTo([...to, x.email])}
                  className="h-6 rounded-md border border-dashed border-zinc-300 px-2 text-xs text-zinc-600 hover:border-zinc-900 hover:text-zinc-900">+ {x.email}</button>
              ))}
            </div>
          )}
        </div>
        <div className="text-sm"><span className="text-zinc-500">Subject </span>{prev?.subject ?? '…'}</div>
        <div className="h-[420px] overflow-hidden rounded-lg border border-zinc-200">{prev ? <iframe title="Email preview" srcDoc={prev.html} className="h-full w-full" /> : <div className="p-4 text-sm text-zinc-400">Loading preview…</div>}</div>
        <p className="text-xs text-zinc-500">The plan PDF is attached.</p>
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex justify-end gap-2 border-t border-zinc-100 pt-4"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || !prev || (!to.length && !typed.trim())} onClick={send}><Mail />{busy ? 'Sending…' : 'Send'}</Button></div>
      </div>
    </Modal>
  )
}

// ---------- PTET part of a business's plan: owners + last year's PTET ----------
function PtetSetup({ entityId, year, form, onChange, state = 'NY' }: { entityId: string; year: number; form: PtetForm | null; onChange: (f: PtetForm) => void; state?: 'NY' | 'NJ' }) {
  const { session } = useAuth()
  const [msg, setMsg] = useState<string | null>(null)
  const [dirty, setDirty] = useState<PtetForm | null>(null)
  // last year's PTET saves with the business as it's typed (no separate Save)
  useEffect(() => {
    if (!dirty) return
    setMsg('Saving…')
    const t = setTimeout(async () => setMsg(await savePtetYear(entityId, year, dirty, session?.user.id, state) ?? 'Saved'), 700)
    return () => clearTimeout(t)
  }, [dirty, entityId, year, session?.user.id, state])
  return (
    <div className="rounded-lg border border-zinc-200">
      <div className="flex h-10 items-center rounded-t-lg border-b border-zinc-100 bg-zinc-50 px-4 text-sm font-semibold">Owners</div>
      <OwnersEditor entityId={entityId} />
      {/* NY PTET: no last-year section; a year with PTET payments means PTET (owners see it from the plans) */}
      {state === 'NJ' && <>
        <div className="flex h-10 items-center justify-between border-y border-zinc-100 bg-zinc-50 px-4 text-sm font-semibold">
          <span>Last year’s BAIT ({year})</span>
          <span className={`text-xs font-normal ${msg && msg !== 'Saved' && msg !== 'Saving…' ? 'text-red-600' : 'text-zinc-500'}`}>{msg}</span>
        </div>
        {form ? <PtetLastYear year={year} form={form} state={state} onChange={(f) => { onChange(f); setDirty(f) }} /> : <div className="px-4 py-3 text-sm text-zinc-400">Loading…</div>}
      </>}
    </div>
  )
}

// ---------- PTET on an owner's NYS plan ----------
// The 3 cases (planner summary): continuing, stopping, starting. The prior-year minimum never changes with the checkbox.
function PtetBox({ rows, priorYear, planYear, expected, onExpected, state = 'NY' }: {
  rows: OwnedPtet[]; priorYear: number; planYear: number; expected: boolean; onExpected?: (v: boolean) => void; state?: 'NY' | 'NJ'
}) {
  const w = state === 'NJ' ? 'BAIT' : 'PTET'
  // his share of this year's PTET: each entity's PTET plan (or payments entered) x his %
  const share = Math.round(rows.reduce((s, o) => s + (ptetThisYear(o, planYear) ?? 0) * o.pct / 100, 0))
  return (
    <div className="overflow-hidden rounded-lg border border-blue-200">
      <div className="flex h-11 items-center justify-between gap-3 bg-blue-50/60 px-4">
        <div className="truncate text-sm font-semibold">{w}</div>
        {onExpected
          ? <label className="flex shrink-0 items-center gap-2 text-xs text-zinc-600"><input type="checkbox" checked={!expected} onChange={(e) => onExpected(!e.target.checked)} />No {w} this year</label>
          : <span className="shrink-0 text-xs text-zinc-500">{expected ? `${w} this year` : `No ${w} this year`}</span>}
      </div>
      <div className="border-y border-blue-100 bg-white"><OwnedPtetTable rows={rows} priorYear={priorYear} planYear={planYear} /></div>
      {expected && share > 0 && (
        <div className="flex h-11 items-center justify-between gap-3 px-4 text-sm">
          <span className="text-zinc-600">His {w} credit {planYear}<Tip text={state === 'NJ' ? "A credit on his NJ-1040 (Pass-Through Business Alternative Income Tax credit), not an estimated payment." : "A credit on his NY return (other refundable credits), not an estimated payment. Last year's credit is already in last year's NY tax."} /></span>
          <b className="tabular-nums">{money(share)}</b>
        </div>
      )}
    </div>
  )
}

// ---------- create ----------
// a payment amount with a pencil to raise it (never lower)
function RaiseAmount({ amount, onRaise, raised }: { amount: number; onRaise: (n: number) => void; raised?: boolean }) {
  const [edit, setEdit] = useState(false)
  const [v, setV] = useState('')
  const [bad, setBad] = useState(false)
  if (!edit) return (
    <span className="inline-flex items-center justify-end gap-1">
      <span className={`font-medium tabular-nums ${raised ? 'text-emerald-700' : ''}`}>{money(amount)}</span>
      <button type="button" title="Change this payment" onClick={() => { setV(Number(amount).toFixed(2)); setBad(false); setEdit(true) }}
        className="flex h-6 w-6 items-center justify-center rounded text-zinc-300 hover:bg-zinc-100 hover:text-zinc-700"><Pencil className="h-3.5 w-3.5" /></button>
    </span>
  )
  const save = () => {
    const n = Math.round(Number(v.replace(/[$,\s]/g, '')) * 100) / 100
    if (!(n > 0)) return setBad(true)
    setEdit(false); if (n !== amount) onRaise(n)
  }
  return (
    <span className="inline-flex items-center justify-end gap-1">
      <input autoFocus value={v} onChange={(e) => { setV(e.target.value); setBad(false) }} inputMode="decimal"
        onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEdit(false) }}
        title={bad ? 'Enter an amount' : undefined}
        className={`h-7 w-28 rounded-md border px-2 text-right text-sm tabular-nums focus:outline-none ${bad ? 'border-red-400' : 'border-zinc-300 focus:border-zinc-900'}`} />
      <button type="button" title="Save" onClick={save} className="flex h-6 w-6 items-center justify-center rounded text-emerald-700 hover:bg-emerald-50"><Check className="h-4 w-4" /></button>
      <button type="button" title="Cancel" onClick={() => setEdit(false)} className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-zinc-100"><X className="h-4 w-4" /></button>
    </span>
  )
}

// one line of the plan: label, value right next to it; any explanation is a tooltip on the (i)
const monthName = (m: string) => new Date(m + '-01T12:00:00Z').toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const Tip = ({ text }: { text?: string }) => text ? <span title={text} className="ml-1 inline-flex cursor-help align-middle text-zinc-400 hover:text-zinc-700"><Info className="h-3.5 w-3.5" /></span> : null
const Row = ({ label, children, sub, tip, strong }: { label: ReactNode; children: ReactNode; sub?: ReactNode; tip?: string; strong?: boolean }) => (
  <div className={`grid h-12 grid-cols-[minmax(0,1fr)_9.5rem] items-center gap-3 px-4 ${strong ? 'bg-zinc-50' : ''}`}>
    <div className={`min-w-0 truncate text-sm ${strong ? 'font-semibold text-zinc-900' : 'text-zinc-600'}`}>{label}<Tip text={tip} />{sub && <span className="ml-2 text-xs text-zinc-400">{sub}</span>}</div>
    <div className="flex justify-end text-right text-sm tabular-nums">{children}</div>
  </div>
)
// Per department: last year's tax (and which return), the safe-harbor % (110% only when last year's AGI is over the limit),
// the minimum, Adjust % (raise only), Prepayments, the total to pay, the 4 installments and the bank.
function PlanEditor({ entityId, year: planYear, onClose, onSaved }: { entityId: string; year: number; rate: number; onClose: () => void; onSaved: (id: string) => void }) {
  const { session } = useAuth()
  const [banks, setBanks] = useState<Bank[]>([])
  const [addingBank, setAddingBank] = useState(false)
  const year = String(planYear)
  const [dept, setDept] = useState('IRS')
  const mfs = false // married filing separately: not asked
  // schedule: quarterly or monthly, on a chosen day; monthly payments add up to each quarterly due date
  const [freq, setFreq] = useState<Frequency>('quarterly')
  const [payDay, setPayDay] = useState('15')
  const [startMonth, setStartMonth] = useState('')
  const [endMonth, setEndMonth] = useState('')
  // what was due on dates that already passed: spread over the payments (default), or everything paid in full on the next due date (checked)
  const [catchUp, setCatchUp] = useState(false)
  // payments added on top of the plan (any date, any amount)
  const [addedRows, setAddedRows] = useState<{ date: string; amount: number }[]>([])
  const [adding, setAdding] = useState<{ date: string; amount: string } | null>(null)
  // NYS C corporation: the second-preceding year's tax sets the March first installment; NJ CBT: $50M+ gross receipts
  const [tax2, setTax2] = useState<number | null | undefined>(undefined)
  const [typedTax2, setTypedTax2] = useState('')
  const [njLarge, setNjLarge] = useState(false)
  const [adjust, setAdjust] = useState('')
  const [prepay, setPrepay] = useState('')
  // the client's own total: replaces the calculated one, split the same way
  const [custom, setCustom] = useState('')
  const [bank, setBank] = useState('')
  // last year's numbers: from the loaded return; typed in only when nothing is loaded for this department
  const [prior, setPrior] = useState<{ year: number; tax: number; agi: number | null } | null | undefined>(undefined)
  const [typedTax, setTypedTax] = useState('')
  const [typedAgi, setTypedAgi] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const d = DEPARTMENTS.find((x) => x.value === dept)!
  const isPtet = isPassThrough(d.schedule)
  const pState = passState(d.schedule), pw = passName(d.schedule)
  // owner's NY / NJ plan: the PTET / BAIT entities he owns; "No PTET / BAIT expected this year" is the only choice
  const ownState = dept === 'NY' ? 'NY' : dept === 'NJ' ? 'NJ' : null
  const owned = useOwnedPtet(ownState ? entityId : null, ownState ?? 'NY')
  const ownedHere = ownState ? (owned ?? []) : []
  const [ptetExpected, setPtetExpected] = useState(true)
  // business PTET plan: owners + last year's PTET (NYS website), asked right here; this year's expected PTET when not elected last year
  const [ptForm, setPtForm] = useState<PtetForm | null>(null)
  const [estimate, setEstimate] = useState('')
  // NY PTET: the amounts for NY State and NYC are typed in (no last-year tax needed); the total is the two together
  const [nysAmt, setNysAmt] = useState('')
  const [nycAmt, setNycAmt] = useState('')
  // PTET is a business department (1065 / 1120-S); not offered on a 1040
  const [rt, setRt] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    supabase.from('entities').select('return_type').eq('id', entityId).single().then(({ data }) => setRt((data as { return_type: string | null } | null)?.return_type ?? null))
  }, [entityId])
  const depts = deptsFor(rt ?? null)
  // the first department that fits the entity, once its return type is known
  useEffect(() => { if (rt !== undefined && !deptsFor(rt).some((x) => x.value === dept)) setDept(deptsFor(rt)[0].value) }, [rt, dept])

  const loadBanks = useCallback(async () => {
    const { data } = await supabase.from('bank_accounts').select('id, last4, label, account_type').eq('entity_id', entityId).is('retired_at', null).order('created_at')
    const list = (data as Bank[]) ?? []
    setBanks(list); setBank((b) => b || (list.length === 1 ? list[0].id : ''))
  }, [entityId])
  useEffect(() => { loadBanks() }, [loadBanks])

  useEffect(() => {
    setPtForm(null)
    if (!isPtet) return
    loadPtetYear(entityId, Number(year) - 1, pState).then(setPtForm)
  }, [entityId, isPtet, year, pState])

  // the latest return before the plan year (2025 for a 2027 plan until the 2026 return is in)
  useEffect(() => {
    setPrior(undefined); setTypedTax(''); setTypedAgi('')
    if (!d.data) { setPrior(null); return }
    supabase.from('prior_year_amounts').select('tax_year, tax_type, amount').eq('entity_id', entityId).eq('department', d.data)
      .lte('tax_year', Number(year) - 1).in('tax_type', [d.tax, 'AGI']).order('tax_year', { ascending: false })
      .then(({ data }) => {
        const rows = (data ?? []) as { tax_year: number; tax_type: string; amount: number }[]
        const t = rows.find((r) => r.tax_type === d.tax)
        if (!t) return setPrior(null)
        const a = rows.find((r) => r.tax_type === 'AGI' && r.tax_year === t.tax_year)
        setPrior({ year: t.tax_year, tax: Number(t.amount), agi: a ? Number(a.amount) : null })
      })
  }, [entityId, year, d.data, d.tax])

  const nysC = dept === 'NYS' && rt === '1120'
  const njCbt = dept === 'NJ CBT'
  useEffect(() => {
    setTax2(undefined); setTypedTax2('')
    if (!nysC) return
    supabase.from('prior_year_amounts').select('amount').eq('entity_id', entityId).eq('department', 'NYS').eq('tax_type', 'Total tax').eq('tax_year', Number(year) - 2)
      .maybeSingle().then(({ data }) => setTax2(data ? Number((data as { amount: number }).amount) : null))
  }, [entityId, year, nysC])
  useEffect(() => {
    setNjLarge(false)
    if (!njCbt) return
    supabase.from('prior_year_amounts').select('amount').eq('entity_id', entityId).eq('department', 'NJ').eq('tax_type', 'Gross receipts')
      .lte('tax_year', Number(year) - 1).order('tax_year', { ascending: false }).limit(1)
      .then(({ data }) => setNjLarge(Number((data as { amount: number }[] | null)?.[0]?.amount ?? 0) >= 50_000_000))
  }, [entityId, year, njCbt])

  const num = (s: string) => Number(String(s).replace(/[$,%\s]/g, '')) || 0
  // PTET (library rule): 100% of last year's PTET if elected last year, else 90% of this year's expected PTET
  const pf = ptForm ?? emptyPtetForm
  const ptLiab = num(pf.liability)
  const ptPriorOk = pf.elected && ptLiab > 0
  const ptSug = suggestTarget({ department: dept, schedule: d.schedule, priorTax: ptPriorOk ? ptLiab : 0, priorAgi: 0, marriedSeparate: false,
    withholding: 0, overpayment: 0, currentEstimate: num(estimate), ptetElectedLastYear: ptPriorOk, ptetStarting: false })
  const tax = isPtet ? (ptPriorOk ? ptLiab : num(estimate)) : prior ? prior.tax : num(typedTax)
  const agi = prior ? prior.agi : (typedAgi ? num(typedAgi) : null)
  const limit = mfs ? 75_000 : 150_000
  // 110% only for federal and New York, when last year's AGI is over the limit; New Jersey and PTET are 100%
  const minPct = d.agi ? ((agi ?? 0) > limit ? 110 : 100) : 100
  const nyPtet = d.schedule === 'ptet'
  const minimum = nyPtet ? 0 : isPtet ? ptSug.amount : Math.max(0, Math.round(tax * minPct / 100))
  // Adjust %: of the minimum, 100% by default; below 100% is allowed but flagged
  const adj = num(adjust)
  const pct = adj > 0 ? adj : 100
  const gross = Math.round(minimum * pct / 100)
  const calc = Math.max(0, gross - num(prepay))
  const nycPart = nyPtet ? Math.round(num(nycAmt) * 100) / 100 : 0
  const total = nyPtet ? Math.round((num(nysAmt) + num(nycAmt)) * 100) / 100 : custom.trim() ? Math.max(0, Math.round(num(custom) * 100) / 100) : calc
  const belowCalc = custom.trim() !== '' && total < calc
  // below the safe-harbor minimum (prepayments count): allowed, but flagged
  const short = minimum > 0 ? Math.round((minimum - (total + num(prepay))) * 100) / 100 : 0
  const day = Math.min(28, Math.max(1, Math.round(num(payDay)) || 15))
  // months to choose from: this month (or January of the plan year) on; any month, also after the last due date
  const monthList = (from: string, to: string) => {
    const out: string[] = []
    for (let [y, m] = from.split('-').map(Number); `${y}-${String(m).padStart(2, '0')}` <= to; m === 12 ? (y++, m = 1) : m++) out.push(`${y}-${String(m).padStart(2, '0')}`)
    return out
  }
  const dls = deadlines(d.schedule, Number(year))
  const firstMonth = [today().slice(0, 7), `${year}-01`].sort()[1]
  const months = monthList(firstMonth, `${Number(year) + 1}-12`)
  const start = startMonth && months.includes(startMonth) ? startMonth : months[0]
  const endMonths = monthList(start, `${Number(year) + 2}-12`)
  const lastDueMonth = dls[3].slice(0, 7)
  const end = endMonth && endMonths.includes(endMonth) ? endMonth : endMonths.includes(lastDueMonth) ? lastDueMonth : start
  const t2 = nysC ? (tax2 ?? (typedTax2.trim() ? num(typedTax2) : null)) : null
  const shares = installmentShares({ total, nysCorpTax2: t2, njLarge: njCbt && njLarge })
  const mfi = nysC && t2 != null ? Math.round(total * shares[0]) : null
  const isCustom = freq === 'custom'
  const auto = planSchedule({ schedule: d.schedule, year: Number(year), frequency: freq === 'monthly' ? 'monthly' : 'quarterly', payDay: day, target: total, shares,
    startMonth: start, endMonth: end, today: today(), catchUp, added: [] })
  // Total to pay never changes: a payment changed by hand (any amount) or added comes out of the other payments
  const [edits, setEdits] = useState<Record<string, number>>({})
  useEffect(() => { setEdits({}) }, [dept, year, freq, start, end, day, catchUp, total])
  const keyOf = (p: PlanRowOut) => `${p.due_date}|${p.kind}`
  const fixedSum = auto.payments.reduce((s, p) => s + (edits[keyOf(p)] ?? 0), 0) + addedRows.reduce((s, a) => s + a.amount, 0)
  const free = auto.payments.filter((p) => edits[keyOf(p)] === undefined)
  const freeOrig = free.reduce((s, p) => s + p.amount, 0)
  const left = Math.round((total - fixedSum) * 100) / 100
  let given = 0
  const rowsOut: PlanRowOut[] = [
    ...auto.payments.map((p) => {
      if (edits[keyOf(p)] !== undefined) return { ...p, amount: edits[keyOf(p)] }
      const last = p === free[free.length - 1]
      const amt = left <= 0 ? 0 : last ? Math.round((left - given) * 100) / 100 : Math.round(left * (freeOrig ? p.amount / freeOrig : 1 / free.length))
      given += amt
      return { ...p, amount: amt }
    }),
    ...addedRows.map((a) => ({ seq: 0, due_date: a.date, installment_deadline: dls.find((x) => a.date <= x) ?? dls[3], amount: a.amount, kind: 'added' as const })),
  ].filter((p) => p.amount > 0).sort((a, b) => a.due_date.localeCompare(b.due_date)).map((p, i) => ({ ...p, seq: i + 1 }))
  const plan = { ...auto, payments: rowsOut }
  const sched = Math.round(rowsOut.reduce((s, p) => s + p.amount, 0) * 100) / 100
  const off = isCustom ? 0 : Math.round((sched - total) * 100) / 100
  // custom schedule: dates and amounts typed in; each counts for the next due date
  const [rows, setRows] = useState<{ date: string; amount: string }[]>([])
  const customSched = rows.filter((r) => r.date && num(r.amount) > 0).sort((a, b) => a.date.localeCompare(b.date))
    .map((r, i) => ({ seq: i + 1, due_date: r.date, installment_deadline: dls.find((x) => r.date <= x) ?? dls[3], amount: Math.round(num(r.amount) * 100) / 100 }))
  const schedule = isCustom ? customSched : rowsOut.map((p) => ({ seq: p.seq, due_date: p.due_date, installment_deadline: p.installment_deadline, amount: p.amount }))
  const added = isCustom ? 0 : Object.keys(edits).length + addedRows.length
  const nycOf: number[] = (() => {
    if (!nyPtet || nycPart <= 0 || !schedule.length) return []
    const sum = schedule.reduce((t, p) => t + p.amount, 0)
    let given = 0
    return schedule.map((p, i) => {
      const v = i === schedule.length - 1 ? Math.round((nycPart - given) * 100) / 100 : Math.round(nycPart * p.amount / sum)
      given += v; return v
    })
  })()
  const addOne = () => {
    if (!adding) return
    const amt = Math.round(num(adding.amount) * 100) / 100
    if (!adding.date || adding.date < today()) return setErr('Pick a date from today on for the added payment.')
    if (!(amt > 0)) return setErr('Enter the amount of the added payment.')
    setErr(null); setAddedRows([...addedRows, { date: adding.date, amount: amt }]); setAdding(null)
  }
  const customSum = customSched.reduce((s, p) => s + p.amount, 0)
  // a due date that doesn't get its share by then
  const shorts = isCustom ? dls.map((dd, k) => {
    const need = total * shares.slice(0, k + 1).reduce((a, b) => a + b, 0)
    const paid = customSched.filter((p) => p.due_date <= dd).reduce((s, p) => s + p.amount, 0)
    return { dd, short: Math.round(need - paid) }
  }).filter((x) => x.short > 0 && x.dd >= today()) : []  // due dates already passed aren't listed

  const save = async () => {
    setErr(null)
    if (nyPtet && total <= 0) return setErr('Enter the NYS and / or NYC PTET amount.')
    if (isPtet && !nyPtet && pf.elected && !ptPriorOk) return setErr(`Enter the ${Number(year) - 1} ${pw} from the ${pState === 'NJ' ? 'NJ PTE-100' : 'NYS website'} (or uncheck Elected).`)
    if (isPtet && !nyPtet && !minimum) return setErr(`Enter this year’s expected ${pw}.`)
    // last year's tax is needed only when it isn't loaded and there's no custom amount ($0 last year is fine)
    if (!isPtet && !prior && !typedTax.trim() && !custom.trim()) return setErr('Enter last year’s tax.')
    if (total <= 0) return setErr(custom.trim() ? 'Enter the custom amount.' : 'Nothing left to pay after prepayments.')
    if (!(num(payDay) >= 1 && num(payDay) <= 28)) return setErr('Pay day must be 1 to 28.')
    if (isCustom && customSched.some((p) => p.due_date < today())) return setErr('A payment can’t be scheduled before today. Record a payment already made instead.')
    if (!schedule.length) return setErr(isCustom ? 'Add the payments (date and amount).' : 'No payment dates: choose an earlier first month.')
    if (nysC && t2 == null) return setErr(`Enter the ${Number(year) - 2} NYS tax: it sets the March first installment.`)
    setBusy(true)
    if (isPtet && (!nyPtet || ptPriorOk)) {
      const e = await savePtetYear(entityId, Number(year) - 1, pf, session?.user.id, pState)
      if (e) { setBusy(false); return setErr(e) }
    }
    const { data, error } = await supabase.from('payment_plans').insert({
      entity_id: entityId, tax_year: Number(year), department: dept, schedule: d.schedule, frequency: freq, pay_day: day,
      basis: custom.trim() ? 'custom' : pct > 100 || added > 0 ? 'adjusted' : isPtet ? ptSug.basis : minPct === 110 ? 'prior_110' : 'prior_100',
      prior_year_tax: tax, prior_year_agi: isPtet ? null : agi, married_separate: mfs,
      prior_year_from: isPtet ? (ptPriorOk ? Number(year) - 1 : Number(year)) : prior?.year ?? Number(year) - 1,
      ptet_expected: ownedHere.length ? ptetExpected : null,
      safe_harbor_min: nyPtet ? null : minimum, adjust_pct: pct, nyc_amount: nyPtet && nycPart > 0 ? nycPart : null, prepayments: num(prepay), target_amount: Math.round(schedule.reduce((t, p) => t + p.amount, 0) * 100) / 100,
      who_pays: bank ? 'richelle' : 'client', bank_account_id: bank || null, show_savings: true, created_by: session?.user.id,
    }).select('id').single()
    if (error?.message.includes('min_chk')) { setBusy(false); return setErr(`The plan can’t be below the minimum of ${money(minimum)}.`) }
    if (error) { setBusy(false); return setErr(error.message.includes('duplicate') ? `There is already a ${d.label} plan for ${year}.` : error.message) }
    const { error: e2 } = await supabase.from('plan_payments').insert(schedule.map((p, i) => ({ ...p, plan_id: data.id, who_pays: bank ? 'richelle' : 'client', ...(nycOf.length ? { nyc_amount: nycOf[i] } : {}) })))
    await supabase.from('activity_log').insert({ entity_id: entityId, actor: session?.user.id, action: 'payment_plan_created', details: { department: d.label, year: Number(year), total } })
    setBusy(false)
    if (e2) return setErr(e2.message)
    onSaved(data.id); onClose()
  }

  const box = 'h-9 w-full rounded-lg border border-zinc-300 bg-white px-3 text-right text-sm tabular-nums outline-none focus:border-zinc-900'
  const sel = `${inputCls} pr-8`
  const check = (on: boolean, set: (v: boolean) => void, label: string, tip?: string) => (
    <label className="flex h-11 items-center gap-2 px-4 text-sm text-zinc-600"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />{label}<Tip text={tip} /></label>
  )

  return (
    <Modal wide="lg" title={`New ${year} payment plan`} onClose={onClose}>
      <div className="space-y-4">
        <div className={`grid gap-3 ${freq === 'monthly' ? 'grid-cols-[minmax(0,1fr)_8rem_4.5rem_8rem_8rem]' : isCustom ? 'grid-cols-[minmax(0,1fr)_8rem]' : 'grid-cols-[minmax(0,1fr)_8rem_4.5rem]'}`}>
          <Field label="Department">
            <select className={sel} value={dept} onChange={(e) => { setDept(e.target.value); setAdjust(''); setPrepay(''); setEstimate(''); setCustom('') }}>
              {depts.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
            </select>
          </Field>
          <Field label="Payments">
            <select className={sel} value={freq} onChange={(e) => setFreq(e.target.value as Frequency)}>
              <option value="quarterly">Quarterly</option><option value="monthly">Monthly</option><option value="custom">Custom</option>
            </select>
          </Field>
          {!isCustom && <Field label="Day"><input className={inputCls} inputMode="numeric" value={payDay} onChange={(e) => setPayDay(e.target.value)} placeholder="15" /></Field>}
          {freq === 'monthly' && (
            <Field label="Starting">
              <select className={sel} value={start} onChange={(e) => setStartMonth(e.target.value)}>
                {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
              </select>
            </Field>
          )}
          {freq === 'monthly' && (
            <Field label="Ending">
              <select className={sel} value={end} onChange={(e) => setEndMonth(e.target.value)}>
                {endMonths.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
              </select>
            </Field>
          )}
        </div>

        <div className="grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)] items-start gap-5">
        <div className="space-y-4">
        {nyPtet && <PtetSetup entityId={entityId} year={Number(year) - 1} form={ptForm} onChange={setPtForm} state={pState} />}

        <div className="divide-y divide-zinc-100 overflow-hidden rounded-lg border border-zinc-200">
          {nyPtet ? <>
            <Row label="NYS PTET" sub={year}><input className={box} inputMode="decimal" value={nysAmt} onChange={(e) => setNysAmt(e.target.value)} placeholder="$0" /></Row>
            <Row label="NYC PTET" sub={year}><input className={box} inputMode="decimal" value={nycAmt} onChange={(e) => setNycAmt(e.target.value)} placeholder="$0" /></Row>
            <Row strong label="Total to pay"><span className="text-base font-semibold">{money(isCustom ? customSum : total)}</span></Row>
          </> : <>
          {isPtet && <>
            <Row label={`Last year’s ${pw}`} sub={String(Number(year) - 1)}>
              {ptForm === null ? <span className="text-zinc-400">…</span> : ptPriorOk ? <span className="font-medium">{money(ptLiab)}</span> : <span className="text-zinc-400">{pf.elected ? 'Enter above' : 'Not elected'}</span>}
            </Row>
            {!pf.elected && (
              <Row label={`Expected ${pw}`} sub={year}>
                <input className={box} inputMode="decimal" value={estimate} onChange={(e) => setEstimate(e.target.value)} placeholder="$0" />
              </Row>
            )}
            <Row label="Safe harbor" tip={pf.elected ? `100% of last year’s ${pw}` : `Not elected last year: 90% of this year’s expected ${pw}`}><span className="font-medium">{pf.elected ? '100%' : '90%'}</span></Row>
          </>}
          {!isPtet && (
            <Row label="Last year’s tax" sub={prior ? String(prior.year) : undefined} tip={prior === null ? 'Not loaded: type it in' : undefined}>
              {prior === undefined ? <span className="text-zinc-400">…</span>
                : prior ? <span className="font-medium">{money(prior.tax)}</span>
                : <input className={box} inputMode="decimal" value={typedTax} onChange={(e) => setTypedTax(e.target.value)} placeholder="$0" />}
            </Row>
          )}
          {d.agi && (
            <Row label={`${d.data === 'NYS' ? 'NY ' : ''}AGI`} sub={prior ? String(prior.year) : undefined}>
              {prior ? <span>{agi != null ? money(agi) : '—'}</span> : <input className={box} inputMode="decimal" value={typedAgi} onChange={(e) => setTypedAgi(e.target.value)} placeholder="$0" />}
            </Row>
          )}
          {!isPtet && <Row label="Safe harbor" tip={d.agi ? `110% when AGI is over ${money(limit)}` : 'Last year’s tax'}><span className="font-medium">{minPct}%</span></Row>}
          <Row label="Minimum"><span className="font-semibold">{money(minimum)}</span></Row>
          <Row label="Adjust %" tip="Of the minimum: above 100% raises the plan, below 100% lowers it (flagged)">
            <input className={`${box} ${pct < 100 ? 'border-amber-400' : ''}`} inputMode="decimal" value={adjust} onChange={(e) => setAdjust(e.target.value)} placeholder="100%" />
          </Row>
          <Row label="Prepayments" tip="Withholding and overpayment applied (PTET is a credit, not a payment)">
            <input className={box} inputMode="decimal" value={prepay} onChange={(e) => setPrepay(e.target.value)} placeholder="$0" />
          </Row>
          {nysC && tax2 === null && (
            <Row label="NYS tax" sub={String(Number(year) - 2)} tip="Not loaded: type it in. It sets the March installment.">
              <input className={box} inputMode="decimal" value={typedTax2} onChange={(e) => setTypedTax2(e.target.value)} placeholder="$0" />
            </Row>
          )}
          {nysC && (
            <Row label="March installment" tip={t2 == null ? 'From the NYS tax two years back' : t2 > 100_000 ? `40% of ${money(t2)} (${Number(year) - 2} NYS tax over $100,000)` : t2 > 1_000 ? `25% of ${money(t2)} (${Number(year) - 2} NYS tax)` : `None: ${Number(year) - 2} NYS tax is $1,000 or less`}>
              {tax2 === undefined ? <span className="text-zinc-400">…</span> : t2 == null ? <span className="text-zinc-400">—</span> : <span className="font-medium">{money(mfi ?? 0)}</span>}
            </Row>
          )}
          {njCbt && check(njLarge, setNjLarge, 'Gross receipts $50M or more', 'Pays 25% / 50% / 0 / 25%')}
          <Row label="Custom amount" tip="The client’s own total for the year. Replaces the calculated total and is split into the payments.">
            <input className={`${box} ${belowCalc ? 'border-amber-400' : ''}`} inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Optional" />
          </Row>
          <Row strong label="Total to pay" sub={custom.trim() ? 'custom' : undefined}
            tip={custom.trim() ? `Calculated: ${money(calc)}` : (pct > 100 || num(prepay) > 0) ? `${money(minimum)} × ${pct}%${num(prepay) > 0 ? ` − ${money(num(prepay))} prepayments` : ''}` : undefined}>
            <span className={`text-base font-semibold ${short > 0 ? 'text-amber-600' : ''}`}>{money(isCustom ? customSum : total)}</span>
          </Row>
          {short > 0 && <div className="bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
            {money(short)} below the safe-harbor minimum of {money(minimum)}. An underpayment penalty may apply.</div>}
          </>}
        </div>

        <Field label="Paid from">
          <div className="flex gap-2">
            <select className={sel} value={bank} onChange={(e) => setBank(e.target.value)}>
              <option value="">No bank: client pays</option>
              {banks.map((b) => <option key={b.id} value={b.id}>{b.account_type === 'savings' ? 'Savings' : 'Checking'} •••• {b.last4}</option>)}
            </select>
            <button onClick={() => setAddingBank(true)} title="Add bank account" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-300 hover:bg-zinc-50"><Plus className="h-4 w-4" /></button>
          </div>
        </Field>
        </div>
        <div className="space-y-4">
        {isPtet && !nyPtet && <PtetSetup entityId={entityId} year={Number(year) - 1} form={ptForm} onChange={setPtForm} state={pState} />}
        {ownedHere.length > 0 && (
          <PtetBox rows={ownedHere} priorYear={prior?.year ?? Number(year) - 1} planYear={Number(year)} expected={ptetExpected}
            onExpected={setPtetExpected} state={ownState ?? 'NY'} />
        )}

        {isCustom && (
          <div className="overflow-hidden rounded-lg border border-zinc-200">
            <table className="w-full text-sm">
              <thead><tr className="h-9 border-b border-zinc-200 text-left text-xs text-zinc-500">
                <th className="w-8 pl-4 font-normal">#</th><th className="px-2 font-normal">Pay on</th><th className="px-2 font-normal">Counts for</th><th className="pr-3 text-right font-normal">Amount</th><th className="w-9" />
              </tr></thead>
              <tbody className="divide-y divide-zinc-100">
                {rows.map((r, i) => (
                  <tr key={i} className="h-11">
                    <td className="pl-4 text-xs text-zinc-400">{i + 1}</td>
                    <td className="px-2"><input type="date" min={today()} value={r.date} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, date: e.target.value } : x))} className="h-8 rounded-md border border-zinc-300 px-2 tabular-nums" /></td>
                    <td className="whitespace-nowrap px-2 tabular-nums text-zinc-500">{r.date ? date(dls.find((x) => r.date <= x) ?? dls[3]) : ''}</td>
                    <td className="pr-2 text-right"><input inputMode="decimal" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, amount: e.target.value } : x))} placeholder="$0" className="h-8 w-28 rounded-md border border-zinc-300 px-2 text-right tabular-nums" /></td>
                    <td><button type="button" title="Remove" onClick={() => setRows(rows.filter((_, j) => j !== i))} className="flex h-7 w-7 items-center justify-center rounded text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"><X className="h-4 w-4" /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center justify-between border-t border-zinc-100 px-3 py-2">
              <Button onClick={() => setRows([...rows, { date: '', amount: total - customSum > 0 ? (Math.round((total - customSum) * 100) / 100).toFixed(2) : '' }])}><Plus />Add payment</Button>
              {total - customSum > 0.004
                ? <span className="text-sm tabular-nums text-amber-700">Left to schedule: <b>{money(total - customSum)}</b></span>
                : <span className="text-sm tabular-nums text-zinc-600">{money(customSum)}</span>}
            </div>
            {shorts.length > 0 && <div className="border-t border-amber-100 bg-amber-50 px-3 py-2 text-xs text-amber-800">Short by {shorts.map((x) => `${date(x.dd)}: ${money(x.short)}`).join(' · ')}</div>}
          </div>
        )}

        {!isCustom && <div className="overflow-hidden rounded-lg border border-zinc-200">
          <table className="w-full text-sm">
            <thead><tr className="h-9 border-b border-zinc-200 bg-zinc-50 text-left text-xs text-zinc-500">
              <th className="w-8 pl-4 font-normal">#</th><th className="px-2 font-normal">Pay on</th>{nycOf.length ? <><th className="px-2 text-right font-normal">NYS</th><th className="px-2 text-right font-normal">NYC</th></> : <th className="px-2 font-normal">Counts for</th>}<th className="pr-3 text-right font-normal">Amount</th>
            </tr></thead>
            <tbody className="divide-y divide-zinc-100">
              {plan.payments.map((p, i) => (
                <tr key={keyOf(p) + i} className="h-10">
                  <td className="pl-4 text-xs text-zinc-400">{p.seq}</td>
                  <td className="whitespace-nowrap px-2 tabular-nums">{date(p.due_date)}
                    {p.kind === 'catchup' && <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800">In full</span>}
                    {p.kind === 'added' && <span className="ml-1.5 rounded-full bg-sky-100 px-1.5 py-0.5 text-[11px] text-sky-800">Added</span>}</td>
                  {nycOf.length ? <><td className="whitespace-nowrap px-2 text-right tabular-nums text-zinc-600">{money(p.amount - (nycOf[i] ?? 0))}</td><td className="whitespace-nowrap px-2 text-right tabular-nums text-zinc-600">{money(nycOf[i] ?? 0)}</td></> : <td className="max-w-[6.5rem] truncate whitespace-nowrap px-2 tabular-nums text-zinc-500" title={p.kind === 'catchup' ? 'What was due on dates that already passed' : undefined}>{p.kind === 'late' ? 'Late' : date(p.installment_deadline)}</td>}
                  <td className="pr-2 text-right">{p.kind === 'added'
                    ? <span className="inline-flex items-center justify-end gap-1"><span className="font-medium tabular-nums">{money(p.amount)}</span>
                        <button type="button" title="Remove" onClick={() => { const k = addedRows.findIndex((a) => a.date === p.due_date && a.amount === p.amount); setAddedRows(addedRows.filter((_, j) => j !== k)) }} className="flex h-6 w-6 items-center justify-center rounded text-zinc-300 hover:bg-zinc-100 hover:text-zinc-700"><X className="h-3.5 w-3.5" /></button></span>
                    : <RaiseAmount amount={p.amount} raised={edits[keyOf(p)] !== undefined} onRaise={(n) => setEdits((e) => ({ ...e, [keyOf(p)]: n }))} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!plan.payments.length && <div className="px-4 py-3 text-sm text-zinc-500">No payment dates left: choose Monthly with later months, or Custom.</div>}
          {off !== 0 && <div className="border-t border-amber-100 bg-amber-50 px-4 py-2 text-xs text-amber-800">
            The payments add up to {money(sched)}, {money(Math.abs(off))} {off > 0 ? 'more' : 'less'} than the total to pay.</div>}
          {plan.showMissed && <div className="flex items-center justify-between gap-3 whitespace-nowrap border-t border-zinc-200 bg-zinc-50 px-4 py-2.5 text-[13px]">
            <span>Missed so far: <b className="tabular-nums">{money(plan.missed)}</b></span>
            <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={catchUp} onChange={(e) => setCatchUp(e.target.checked)} />Pay in full on {plan.nextDue ? new Date(plan.nextDue + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : 'the next due date'}</label>
          </div>}
          <div className="flex flex-wrap items-center gap-2 border-t border-zinc-100 px-3 py-2">
            {adding ? <>
              <input type="date" min={today()} value={adding.date} onChange={(e) => setAdding({ ...adding, date: e.target.value })} className="h-8 rounded-md border border-zinc-300 px-2 tabular-nums" />
              <input inputMode="decimal" placeholder="$0" value={adding.amount} onChange={(e) => setAdding({ ...adding, amount: e.target.value })} className="h-8 w-28 rounded-md border border-zinc-300 px-2 text-right tabular-nums" />
              <Button variant="primary" onClick={addOne}>Add</Button><Button variant="ghost" onClick={() => setAdding(null)}>Cancel</Button>
            </> : <Button onClick={() => setAdding({ date: '', amount: '' })}><Plus />Add payment</Button>}
          </div>
        </div>}
        </div>
        </div>

        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex justify-end gap-2 border-t border-zinc-100 pt-4"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Create plan'}</Button></div>
      </div>
      {addingBank && <AddBankModal entityId={entityId} onClose={() => setAddingBank(false)} onSaved={loadBanks} />}
    </Modal>
  )
}
