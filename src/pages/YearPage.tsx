// One tax year of one client, for everyone: the tax and every payment by department, the year's
// payment plans, and where the extension and return work stands. The admin opens the work from here.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowRight, Check, Pencil, Plus, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { date, method, money } from '../lib/format'
import type { FilingStatus } from '../lib/types'
import { Badge, Button, Card, Empty, Loading, PageHeader, SectionTitle, StatusBadge } from '../components/ui'
import { PlansList } from '../components/Plans'
import { Field, inputCls, Modal } from '../components/Modal'
import { HOW, ORDER, paidTo, RecordPayment } from '../components/YearPayments'

type Info = { name: string; client_id: string | null; client_groups: { id: string; name: string } | null; filings: { id: string; tax_year: number; stage: 'extension' | 'return'; status: FilingStatus }[] }
type Line = { key: string; to: string; when: string | null; what: string; detail?: string; amount: number; how: string; status: ReactNode; confirm?: { kind: 'plan' | 'one_time' | 'line'; id: string }; counts: boolean; refund?: boolean; removed?: boolean; edit?: Edit }
type Edit = { kind: 'plan' | 'one_time' | 'line'; id: string; date: string; amount: number; method: string; note: string; scheduled?: boolean; removed?: boolean; orig?: { date: string; amount: number; method: string } }

const TAX_DEPT: Record<string, string> = { IRS: 'Federal', NYS: 'New York State', NYC: 'New York City', NJ: 'New Jersey' }
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

export function YearPage() {
  const { id, year } = useParams()
  const y = Number(year)
  const { profile } = useAuth()
  const isAdmin = profile?.role === 'admin'
  const [info, setInfo] = useState<Info | null>(null)
  const [data, setData] = useState<{ tax: Record<string, number>; lines: Line[] } | null>(null)
  const [key, setKey] = useState(0)
  const [recording, setRecording] = useState(false)
  const [editing, setEditing] = useState<Edit | null>(null)

  useEffect(() => {
    supabase.from('entities').select('name, client_id, client_groups(id, name), filings(id, tax_year, stage, status)').eq('id', id!).single()
      .then(({ data }) => setInfo(data as unknown as Info))
  }, [id])

  const load = useCallback(async () => {
    const [ta, pp, rp, pl, ex] = await Promise.all([
      supabase.from('prior_year_amounts').select('department, tax_type, amount').eq('entity_id', id!).eq('tax_year', y).in('tax_type', ['Total tax', 'UBT tax']),
      supabase.from('plan_payments').select('id, seq, due_date, amount, status, who_pays, confirmation_received, note, payment_plans!inner(entity_id, tax_year, department, bank_accounts(last4), plan_payments(id))')
        .eq('payment_plans.entity_id', id!).eq('payment_plans.tax_year', y),
      supabase.from('recorded_payments').select('id, department, paid_on, amount, method, note, confirmed_at').eq('entity_id', id!).eq('tax_year', y),
      supabase.from('payment_lines').select('id, department, tax_type, direction, amount, method, payment_date, bank_last4, response, payment_status, client_paid_response, actual_amount, actual_date, actual_method, actual_note, actual_removed, filings!inner(entity_id, tax_year, stage)')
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
    type PP = { id: string; seq: number; due_date: string; amount: number; status: string; who_pays: string; confirmation_received: boolean; note: string | null; payment_plans: { department: string; bank_accounts: { last4: string } | null; plan_payments: { id: string }[] } }
    for (const p of (pp.data ?? []) as unknown as PP[]) {
      const late = p.status === 'missed' || (p.status === 'scheduled' && p.due_date < today())
      lines.push({
        key: p.id, to: paidTo(p.payment_plans.department), when: p.due_date, what: 'Plan payment', detail: `${p.seq} of ${p.payment_plans.plan_payments.length}`,
        amount: Number(p.amount), how: p.who_pays === 'client' ? 'Client pays' : `Direct debit${p.payment_plans.bank_accounts ? ` ·${p.payment_plans.bank_accounts.last4}` : ''}`,
        status: p.status === 'made' ? <Paid ok={p.confirmation_received} /> : p.status === 'skipped' ? <Badge>Skipped</Badge> : late ? <Badge tone="red">Missed</Badge> : <Badge tone="blue">Scheduled</Badge>,
        confirm: p.status === 'made' && !p.confirmation_received ? { kind: 'plan', id: p.id } : undefined,
        counts: p.status === 'made',
        edit: p.status === 'skipped' ? undefined : { kind: 'plan', id: p.id, date: p.due_date, amount: Number(p.amount), method: p.who_pays, note: p.note ?? '', scheduled: p.status === 'scheduled' },
      })
    }
    for (const r of (rp.data ?? []) as { id: string; department: string; paid_on: string; amount: number; method: string; note: string | null; confirmed_at: string | null }[]) {
      lines.push({ key: r.id, to: paidTo(r.department), when: r.paid_on, what: 'One-time', detail: r.note ?? undefined, amount: Number(r.amount), how: HOW[r.method] ?? r.method, status: <Paid ok={!!r.confirmed_at} />, confirm: r.confirmed_at ? undefined : { kind: 'one_time', id: r.id }, counts: true,
        edit: { kind: 'one_time', id: r.id, date: r.paid_on, amount: Number(r.amount), method: r.method, note: r.note ?? '' } })
    }
    type PL = { id: string; department: string; tax_type: string; direction: string; amount: number; method: string; payment_date: string | null; bank_last4: string | null; response: string | null; payment_status: string; client_paid_response: string | null; actual_amount: number | null; actual_date: string | null; actual_method: string | null; actual_note: string | null; actual_removed: boolean; filings: { stage: string } }
    const plines = (pl.data ?? []) as unknown as PL[]
    for (const l of plines) {
      const refund = l.direction === 'refund'
      // a payment edited on the site: the actual payment shows, UltraTax's stays on the filing
      const edited = l.actual_amount != null || l.actual_date != null || l.actual_method != null || !!l.actual_note
      const amt = Number(l.actual_amount ?? l.amount), when = l.actual_date ?? l.payment_date, m = l.actual_method ?? l.method
      lines.push({
        key: l.id, to: paidTo(l.department), when, what: refund ? 'Refund' : l.filings.stage === 'extension' ? 'Extension' : 'With return',
        detail: [/extension payment|balance due/i.test(l.tax_type) ? '' : l.tax_type, edited ? `edited${l.actual_note ? `: ${l.actual_note}` : ''}` : ''].filter(Boolean).join(' · ') || undefined,
        amount: amt, how: refund ? '—' : `${method(m)}${l.bank_last4 && m === 'efw' ? ` ·${l.bank_last4}` : ''}`,
        status: refund ? <span className="text-zinc-300">—</span> : l.actual_removed ? <Badge>Removed</Badge> : lineStatus({ ...l, payment_date: when }),
        confirm: !refund && !l.actual_removed && lineNeedsConfirm({ ...l, payment_date: when }) ? { kind: 'line', id: l.id } : undefined,
        counts: !refund && !l.actual_removed, refund, removed: l.actual_removed,
        edit: refund ? undefined : { kind: 'line', id: l.id, date: when ?? '', amount: amt, method: m, note: l.actual_note ?? '', removed: l.actual_removed, orig: { date: l.payment_date ?? '', amount: Number(l.amount), method: l.method } },
      })
    }
    // the extension payment from loaded data, when no extension was pulled on the site
    if (!plines.some((l) => l.filings.stage === 'extension')) {
      for (const a of (ex.data ?? []) as { department: string; amount: number }[]) {
        if (Number(a.amount) > 0) lines.push({ key: `ex-${a.department}`, to: paidTo(a.department), when: null, what: 'Extension', detail: 'From loaded data', amount: Number(a.amount), how: '—', status: <Paid />, counts: true })
      }
    }
    lines.sort((a, b) => (a.when ?? '').localeCompare(b.when ?? ''))
    setData({ tax, lines })
  }, [id, y])
  useEffect(() => { load() }, [load, key])

  const confirmPay = async (c: { kind: string; id: string }) => {
    if (!confirm('Confirm this payment went through? (You saw it on the online transcript, or the client sees the transfer.)')) return
    const { error } = await supabase.rpc('confirm_payment', { p_kind: c.kind, p_id: c.id })
    if (error) return alert(error.message)
    setKey((k) => k + 1)
  }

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
                {(isAdmin || profile?.role === 'manager') && <Link to={`/entity/${id}/${year}/work?stage=${st}`} className="flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-zinc-50">Open<ArrowRight className="h-4 w-4" /></Link>}
              </Card>
            )
          })}
        </div>

        <Totals tax={taxIn()} paid={paidIn()} />

        <section>
          <SectionTitle right={<Button onClick={() => setRecording(true)}><Plus />Record payment</Button>}>Tax and payments</SectionTitle>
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
                        <colgroup><col style={{ width: '150px' }} /><col style={{ width: '260px' }} /><col style={{ width: '140px' }} /><col style={{ width: '220px' }} /><col /></colgroup>
                        <thead><tr className="h-9 bg-zinc-50/70 text-xs text-zinc-500">
                          <th className="px-5 text-left font-medium">Date</th><th className="px-4 text-left font-medium">Payment</th><th className="px-4 text-right font-medium">Amount</th>
                          <th className="px-4 pl-10 text-left font-medium">How</th><th className="px-4 text-left font-medium">Status</th>
                        </tr></thead>
                        <tbody className="divide-y divide-zinc-100">
                          {lines.map((l) => (
                            <tr key={l.key} className="group h-12">
                              <td className="whitespace-nowrap px-5 tabular-nums">{l.when ? date(l.when) : <span className="text-zinc-300">—</span>}</td>
                              <td className="truncate px-4">{l.what}{l.detail && <span className="text-zinc-400"> · {l.detail}</span>}</td>
                              <td className={`px-4 text-right tabular-nums ${l.removed ? 'text-zinc-400 line-through' : l.refund ? 'text-emerald-700' : 'font-medium'}`}>{l.refund ? '−' : ''}{money(l.amount)}</td>
                              <td className="truncate px-4 pl-10 text-zinc-600">{l.how}</td>
                              <td className="px-4 pr-3"><span className="flex items-center gap-2">{l.status}{l.confirm && <button onClick={() => confirmPay(l.confirm!)} className="text-xs font-medium text-zinc-500 underline-offset-2 hover:text-zinc-900 hover:underline">Confirm</button>}
                                {l.edit && <button onClick={() => setEditing(l.edit!)} title="Change this payment" className="ml-auto rounded p-1 text-zinc-400 opacity-0 hover:bg-zinc-100 hover:text-zinc-700 group-hover:opacity-100"><Pencil className="h-3.5 w-3.5" /></button>}</span></td>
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
      {editing && <EditPayment e={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setKey((k) => k + 1) }} />}
      {recording && <RecordPayment entityId={id!} year={y} lockYear onClose={() => setRecording(false)} onSaved={() => setKey((k) => k + 1)} />}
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

// Paid, with a check once confirmed (seen on the online transcript, or the client sees the transfer)
const Paid = ({ ok }: { ok?: boolean }) => <Checked ok={ok} title="Confirmed"><Badge tone="green">Paid</Badge></Checked>
function Checked({ ok, title, children }: { ok?: boolean; title: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {children}
      {ok && <span title={title}><Check className="h-4 w-4 text-emerald-600" strokeWidth={2.5} /></span>}
    </span>
  )
}

// extension / return payment: Scheduled until its date, then Paid (check only once confirmed it went through)
type LS = { method: string; payment_date: string | null; payment_status: string; client_paid_response: string | null }
const lineConfirmed = (l: LS) => l.payment_status === 'verified' || l.client_paid_response === 'paid'
const linePaid = (l: LS) => lineConfirmed(l) || l.payment_status === 'manual_paid' || (!!l.payment_date && l.payment_date <= today() && l.client_paid_response !== 'not_paid')
const lineNeedsConfirm = (l: LS) => linePaid(l) && !lineConfirmed(l)
function lineStatus(l: LS) {
  if (linePaid(l)) return <Paid ok={lineConfirmed(l)} />
  if (l.client_paid_response === 'not_paid') return <Badge tone="red">Missed</Badge>
  return <Badge tone="blue">Scheduled</Badge>
}

// change a payment after the fact: plan and one-time payments directly; extension / return payments keep UltraTax's
// numbers on the filing and get the actual payment beside them
const LINE_METHODS: Record<string, string> = { efw: 'Direct debit', check: 'Check', credit_card: 'Credit card', online: 'Online', eft: 'EFT', voucher: 'Voucher' }
const ONE_TIME_METHODS: Record<string, string> = { efw: 'Direct debit', check: 'Check', credit_card: 'Credit card', other: 'Other' }
function EditPayment({ e, onClose, onSaved }: { e: Edit; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState(e.date)
  const [amt, setAmt] = useState(e.amount.toFixed(2))
  const [m, setM] = useState(e.method)
  const [note, setNote] = useState(e.note)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const opts = e.kind === 'plan' ? { richelle: 'Direct debit (we pay)', client: 'Paid by client' } : e.kind === 'one_time' ? ONE_TIME_METHODS : LINE_METHODS
  const save = async (reset = false) => {
    setErr(null)
    const n = Math.round(Number(amt.replace(/[$,\s]/g, '')) * 100) / 100
    if (!reset && !(n > 0)) return setErr('Enter the amount.')
    if (!reset && !d) return setErr('Enter the date.')
    if (!reset && e.kind === 'plan' && e.scheduled && d < today()) return setErr('A payment still to be made can’t be scheduled before today.')
    setBusy(true)
    const { error } = e.kind === 'plan'
      ? await supabase.rpc('edit_plan_payment', { p_id: e.id, p_amount: n, p_date: d, p_who: m, p_note: note })
      : e.kind === 'one_time'
        ? await supabase.from('recorded_payments').update({ paid_on: d, amount: n, method: m, note: note.trim() || null }).eq('id', e.id).select('id').single()
        : reset ? await supabase.rpc('edit_payment_line', { p_line: e.id, p_amount: e.orig!.amount, p_date: e.orig!.date || null, p_method: e.orig!.method, p_note: '' })
          : await supabase.rpc('edit_payment_line', { p_line: e.id, p_amount: n, p_date: d, p_method: m, p_note: note })
    setBusy(false)
    if (error) return setErr(error.message)
    onSaved()
  }
  const del = async () => {
    const what = e.kind === 'line' ? 'Remove this payment from the year? The filing keeps what UltraTax has; you can restore it here.'
      : e.kind === 'plan' ? 'Delete this plan payment? The plan total goes down by its amount.' : 'Delete this payment? This can’t be undone.'
    if (!confirm(what)) return
    setBusy(true)
    const { error } = e.kind === 'plan' ? await supabase.rpc('delete_plan_payment', { p_id: e.id })
      : e.kind === 'one_time' ? await supabase.from('recorded_payments').delete().eq('id', e.id).select('id').single()
        : await supabase.rpc('remove_payment_line', { p_line: e.id, p_removed: true })
    setBusy(false)
    if (error) return setErr(error.message)
    onSaved()
  }
  const restore = async () => {
    setBusy(true)
    const { error } = await supabase.rpc('remove_payment_line', { p_line: e.id, p_removed: false })
    setBusy(false)
    if (error) return setErr(error.message)
    onSaved()
  }
  const changedFromUt = e.orig && (e.orig.amount !== e.amount || e.orig.date !== e.date || e.orig.method !== e.method || !!e.note)
  return (
    <Modal wide="md" title="Change payment" onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date"><input type="date" className={inputCls} value={d} min={e.kind === 'plan' && e.scheduled ? today() : undefined} onChange={(x) => setD(x.target.value)} /></Field>
          <Field label="Amount"><input className={`${inputCls} text-right tabular-nums`} inputMode="decimal" value={amt} onChange={(x) => setAmt(x.target.value)} /></Field>
        </div>
        <Field label="How"><select className={`${inputCls} pr-8`} value={m} onChange={(x) => setM(x.target.value)}>
          {!(m in opts) && <option value={m}>{m}</option>}
          {Object.entries(opts).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></Field>
        <Field label="Note"><input className={inputCls} value={note} onChange={(x) => setNote(x.target.value)} placeholder="Optional, e.g. paid two days late" /></Field>
        {e.orig && <p className="text-xs text-zinc-500">From UltraTax: {e.orig.date ? date(e.orig.date) : 'no date'} · {money(e.orig.amount)} · {LINE_METHODS[e.orig.method] ?? e.orig.method}. The filing keeps these; the year page shows your change.</p>}
        {e.kind === 'plan' && <p className="text-xs text-zinc-500">The plan total changes by the difference in amount.</p>}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex items-center justify-between border-t border-zinc-100 pt-4">
          <span className="flex gap-2">
            {e.removed ? <Button onClick={restore} disabled={busy}>Restore</Button> : <Button variant="danger" onClick={del} disabled={busy}><Trash2 />{e.kind === 'line' ? 'Remove' : 'Delete'}</Button>}
            {changedFromUt && !e.removed && <Button onClick={() => save(true)} disabled={busy}>Back to UltraTax</Button>}
          </span>
          <span className="flex gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => save()}>{busy ? 'Saving…' : 'Save'}</Button></span>
        </div>
      </div>
    </Modal>
  )
}
