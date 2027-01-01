import { useEffect, useState, type ReactNode } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { Button, Card, PageHeader, SectionTitle, Sub, Table, Td, Tr, control } from '../components/ui'
import { Field, Modal, inputCls } from '../components/Modal'
import { Tabs, useTab } from '../components/Tabs'
import { useAuth } from '../lib/auth'
import { PLACEHOLDERS } from '../components/EmailModal'

type Sender = { email: string; connected_at: string; roles: string[]; display_name: string | null }
type Tpl = { kind: string; subject: string; body: string; updated_at: string }

const GMAIL_MSG: Record<string, [string, string]> = {
  connected: ['Gmail connected.', 'text-emerald-700'],
  denied: ['Google sign-in was cancelled.', 'text-amber-700'],
  expired: ['That took too long. Click Connect again.', 'text-amber-700'],
  wrong_domain: ['Use a @schapiracpa.com Google account.', 'text-red-600'],
  failed: ['Google didn’t connect. Click Connect again.', 'text-red-600'],
}
const TPL_NAME: Record<string, string> = { review: 'Review payments', reminder: 'Payment reminder', paid_check: 'Did it go through?', update: 'Update (reply in the same thread)', estimate_reminder: 'Estimated payment reminder ({savings} = penalty savings, when shown to the client)' }

// every email the site sends, and when it goes out (the account that sends each one is app_settings 'email_senders')
const MAIL_KINDS: [string, string, string][] = [
  ['review', 'Review email', 'You send it from the filing: the client checks the payments (and signs the return).'],
  ['update', 'Update', 'You send it from the filing after a payment changed.'],
  ['link_resend', 'Link sent again', 'You resend or renew a client’s link from the filing.'],
  ['reminder', 'Payment reminder', 'Automatic, before the payment date.'],
  ['paid_check', 'Did it go through?', 'Automatic, after the payment date: the client confirms the bank debit.'],
  ['plan_report', 'Payment plan', 'You send it from the plan window, with the plan PDF.'],
  ['estimate_reminder', 'Estimated payment reminder', 'Automatic, before each plan payment.'],
  ['estimates_due', 'Payments to make today', 'Automatic, to Richelle each morning (and when one is added for today).'],
]
const DEFAULT_FROM = 'Schapira CPA, P.C.'

function Senders() {
  const [senders, setSenders] = useState<Sender[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const { vals, set, saved } = useAppSettings(['email_senders', 'email_sender_names'])
  const result = new URLSearchParams(window.location.search).get('gmail')
  const loadSenders = () => supabase.from('mail_senders').select('email, connected_at, roles, display_name').eq('is_active', true).order('connected_at')
    .then(({ data }) => setSenders((data as Sender[]) ?? []))
  useEffect(() => { loadSenders() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const connect = async () => {
    setBusy(true); setErr(null)
    const { data, error } = await supabase.functions.invoke('gmail-oauth', { body: { role: 'account' } })
    if (error) {
      let m = error.message
      try { m = (await (error as { context?: Response }).context?.json())?.error ?? m } catch { /* keep */ }
      setBusy(false); return setErr(m)
    }
    window.location.href = data.url
  }
  const remove = async (email: string) => {
    setErr(null)
    const { error } = await supabase.rpc('mail_remove_sender', { p_email: email })
    setRemoving(null)
    if (error) {
      const used = error.message.match(/USED:(.*)/)?.[1]
      return setErr(used ? `${email} still sends: ${used.split(', ').map((k) => MAIL_KINDS.find((x) => x[0] === k)?.[1] ?? k).join(', ')}. Pick another account for ${used.includes(',') ? 'them' : 'it'} below first.` : error.message)
    }
    loadSenders()
  }
  const parse = (k: string) => { try { return JSON.parse(vals?.[k] || '{}') as Record<string, string> } catch { return {} } }
  const map = parse('email_senders'), nameMap = parse('email_sender_names')
  // not set (or that account isn't connected): review account for the review email, the automatic one for the rest
  const current = (kind: string) => {
    const m = map[kind]
    if (m && senders?.some((x) => x.email === m)) return m
    const role = kind === 'review' ? 'review' : 'auto'
    return senders?.find((x) => x.roles?.includes(role))?.email ?? senders?.[0]?.email ?? ''
  }
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => { if (vals) setNames(parse('email_sender_names')) }, [vals?.email_sender_names]) // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (kind: string, email: string) => set('email_senders', JSON.stringify({ ...map, [kind]: email }))
  const saveName = (kind: string) => { if ((names[kind] ?? '') !== (nameMap[kind] ?? '')) set('email_sender_names', JSON.stringify({ ...nameMap, [kind]: (names[kind] ?? '').trim() })) }
  const short = (d: string) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })

  return (
    <div className="space-y-8">
      <section>
        <div className="mb-2 flex items-end justify-between gap-4">
          <div><h2 className="text-sm font-semibold text-zinc-900">Email accounts</h2><p className="text-xs text-zinc-500">The Gmail accounts the site can send from.</p></div>
          <Button variant={senders?.length ? 'secondary' : 'primary'} disabled={busy} onClick={connect}><Plus />Connect Gmail account</Button>
        </div>
        <Card>
          <ul className="divide-y divide-zinc-100">
            {senders === null && <li className="px-5 py-2.5 text-sm text-zinc-500">Loading…</li>}
            {senders?.length === 0 && <li className="px-5 py-2.5 text-sm text-zinc-500">No account connected. Emails can’t be sent until one is.</li>}
            {senders?.map((x) => (
              <li key={x.email} className="flex items-center gap-3 px-5 py-2.5">
                <span className="text-sm font-medium">{x.email}</span>
                <span className="text-xs text-zinc-500">connected {short(x.connected_at)}</span>
                <span className="flex-1" />
                {removing === x.email ? (
                  <span className="flex items-center gap-3 text-sm">Remove this account?
                    <button className="font-medium text-red-600 hover:underline" onClick={() => remove(x.email)}>Remove</button>
                    <button className="text-zinc-600 hover:underline" onClick={() => setRemoving(null)}>Cancel</button></span>
                ) : (
                  <span className="flex items-center gap-3 text-sm">
                    <button className="text-zinc-600 hover:underline disabled:opacity-50" disabled={busy} onClick={connect} title="Use when Google signed this account out">Reconnect</button>
                    <span className="text-zinc-300">·</span>
                    <button className="text-red-600 hover:underline" onClick={() => { setErr(null); setRemoving(x.email) }}>Remove</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {(result && GMAIL_MSG[result]) || err ? (
            <div className="border-t border-zinc-100 px-5 py-2.5 text-sm">
              {result && GMAIL_MSG[result] && <p className={GMAIL_MSG[result][1]}>{GMAIL_MSG[result][0]}</p>}
              {err && <p className="text-red-600">{err}</p>}
            </div>
          ) : null}
        </Card>
      </section>

      <section>
        <div className="mb-2"><h2 className="text-sm font-semibold text-zinc-900">Who sends each email</h2>
          <p className="text-xs text-zinc-500">Changes apply to the next email sent.{saved && <span className="ml-2 text-emerald-600">Saved</span>}</p></div>
        <Card>
          <table className="w-full text-sm">
            <thead><tr className="border-b border-zinc-100 text-left text-xs text-zinc-500"><th className="px-5 py-2 font-medium">Email</th><th className="w-72 py-2 pr-3 font-medium">Sent from</th><th className="w-60 py-2 pr-5 font-medium">Name clients see</th></tr></thead>
            <tbody className="divide-y divide-zinc-100">
              {MAIL_KINDS.map(([kind, label, when]) => (
                <tr key={kind}>
                  <td className="px-5 py-3"><div className="font-medium">{label}</div><div className="text-xs text-zinc-500">{when}</div></td>
                  <td className="py-3 pr-3">
                    <select className="h-9 w-full rounded-lg border border-zinc-300 bg-white px-2 text-sm outline-none focus:border-zinc-900" disabled={!vals || !senders?.length}
                      value={current(kind)} onChange={(e) => choose(kind, e.target.value)}>
                      {senders?.map((x) => <option key={x.email} value={x.email}>{x.email}</option>)}
                    </select>
                  </td>
                  <td className="py-3 pr-5">
                    <input className="h-9 w-full rounded-lg border border-zinc-300 bg-white px-2.5 text-sm outline-none focus:border-zinc-900" disabled={!vals} value={names[kind] ?? ''} placeholder={DEFAULT_FROM}
                      onChange={(e) => setNames({ ...names, [kind]: e.target.value })} onBlur={() => saveName(kind)} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </section>
    </div>
  )
}

// ---------- compact settings: one line each, saved as soon as it changes ----------
function useAppSettings(keys: string[]) {
  const [vals, setVals] = useState<Record<string, string> | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  useEffect(() => {
    supabase.from('app_settings').select('key, value').in('key', keys)
      .then(({ data }) => setVals(Object.fromEntries(((data ?? []) as { key: string; value: string }[]).map((r) => [r.key, r.value]))))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const set = async (k: string, v: string) => {
    if (vals?.[k] === v) return
    setVals((x) => ({ ...x, [k]: v }))
    const { error } = await supabase.from('app_settings').update({ value: v }).eq('key', k)
    if (error) return alert(error.message)
    setSaved(k); setTimeout(() => setSaved((x) => (x === k ? null : x)), 1500)
  }
  return { vals, set, saved }
}
function Toggle({ on, onChange, disabled }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-zinc-900' : 'bg-zinc-300'}`}>
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  )
}
function NumBox({ value, onSave, w = 'w-14' }: { value: string | undefined; onSave: (v: string) => void; w?: string }) {
  const [v, setV] = useState(value ?? '')
  useEffect(() => setV(value ?? ''), [value])
  return <input className={`h-8 ${w} rounded-md border border-zinc-300 bg-white px-2 text-center text-sm tabular-nums outline-none focus:border-zinc-900`} inputMode="decimal" value={v}
    onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() && onSave(v.trim())} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
}
function SRow({ label, hint, saved, children }: { label: string; hint?: string; saved?: boolean; children: ReactNode }) {
  return (
    <li className="flex min-h-14 items-center gap-4 px-5 py-2.5">
      <div className="min-w-0 flex-1"><div className="text-sm font-medium">{label}</div>{hint && <div className="truncate text-xs text-zinc-500" title={hint}>{hint}</div>}</div>
      {saved && <span className="text-xs text-emerald-600">Saved</span>}
      <div className="flex shrink-0 items-center gap-2 text-sm text-zinc-600">{children}</div>
    </li>
  )
}
const on_ = (v?: string) => v === 'on'

function EmailSettings() {
  const { vals, set, saved } = useAppSettings(['auto_reminder', 'auto_paid_check', 'auto_estimate_reminder', 'auto_estimates_due', 'reminder_days_before', 'check_days_after', 'reminder_skip_days',
    'estimates_email', 'client_link_days', 'cc_preparer_default'])
  const v = vals ?? {}
  const sw = (k: string, label: string) => <Toggle on={on_(v[k])} disabled={!vals} onChange={(x) => {
    if (x && !confirm(`Turn on “${label}”? It goes out automatically every morning.`)) return
    set(k, x ? 'on' : 'off')
  }} />
  return (
    <div className="space-y-6">
      <Card>
        <div className="border-b border-zinc-100 px-5 py-3 text-sm font-semibold">Automatic emails</div>
        <ul className="divide-y divide-zinc-100">
          <SRow label="Return / extension reminder" hint="One email per return before its payments, to the people the return email went to. Each return can also turn its own off." saved={saved === 'reminder_days_before'}>
            <NumBox value={v.reminder_days_before} onSave={(x) => set('reminder_days_before', x)} /><span className="w-20">days before</span>{sw('auto_reminder', 'Return / extension reminder')}
          </SRow>
          <SRow label="Skip the reminder after an answer" hint="No reminder when the client answered the return email this close to the payment." saved={saved === 'reminder_skip_days'}>
            within<NumBox value={v.reminder_skip_days} onSave={(x) => set('reminder_skip_days', x)} /><span className="w-20">days</span><span className="w-9" />
          </SRow>
          <SRow label="Did it go through" hint="One email per return after its payments, asking the client to confirm each one." saved={saved === 'check_days_after'}>
            <NumBox value={v.check_days_after} onSave={(x) => set('check_days_after', x)} /><span className="w-20">days after</span>{sw('auto_paid_check', 'Did it go through')}
          </SRow>
          <SRow label="Estimated payment reminder" hint="To the client before each plan payment, for plans with “Remind client” checked.">
            {sw('auto_estimate_reminder', 'Estimated payment reminder')}
          </SRow>
          <SRow label="Estimated payments due today" hint="Each morning a payment is due: the list of payments to make that day." saved={saved === 'estimates_email'}>
            <span>to</span><input className="h-8 w-56 rounded-md border border-zinc-300 bg-white px-2 text-sm outline-none focus:border-zinc-900" placeholder="richelle@schapiracpa.com"
              defaultValue={v.estimates_email ?? ''} key={vals ? 'l' : 'x'} onBlur={(e) => set('estimates_email', e.target.value.trim())} />
            {sw('auto_estimates_due', 'Estimated payments due today')}
          </SRow>
        </ul>
      </Card>
      <Card>
        <div className="border-b border-zinc-100 px-5 py-3 text-sm font-semibold">Client emails</div>
        <ul className="divide-y divide-zinc-100">
          <SRow label="Client link stays open" hint="The link to confirm payments and sign, from the day it's sent." saved={saved === 'client_link_days'}>
            <NumBox value={v.client_link_days} onSave={(x) => set('client_link_days', x)} /><span className="w-20">days</span><span className="w-9" />
          </SRow>
          <SRow label="CC preparer" hint="Whether “CC preparer” starts checked when emailing a client.">
            <Toggle on={on_(v.cc_preparer_default)} disabled={!vals} onChange={(x) => set('cc_preparer_default', x ? 'on' : 'off')} />
          </SRow>
        </ul>
      </Card>
    </div>
  )
}

function Templates() {
  const [rows, setRows] = useState<Tpl[]>([])
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [orig, setOrig] = useState<Tpl[]>([])
  useEffect(() => {
    supabase.from('email_templates').select('*').then(({ data }) => {
      const order = ['review', 'update', 'reminder', 'paid_check', 'estimate_reminder']
      const r = ((data as Tpl[]) ?? []).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
      setRows(r); setOrig(r)
    })
  }, [])
  const save = async (t: Tpl) => {
    const { error } = await supabase.from('email_templates').update({ subject: t.subject, body: t.body, updated_at: new Date().toISOString() }).eq('kind', t.kind)
    if (error) return alert(error.message)
    setOrig(orig.map((o) => (o.kind === t.kind ? t : o))); setSavedAt(t.kind); setTimeout(() => setSavedAt(null), 2000)
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-500">Placeholders: {PLACEHOLDERS}. Leave a blank line between paragraphs.</p>
      {rows.map((t, i) => {
        const changed = orig[i] && (orig[i].subject !== t.subject || orig[i].body !== t.body)
        return (
          <Card key={t.kind} className="space-y-4 p-5">
            <div className="flex h-9 items-center justify-between">
              <div className="text-sm font-semibold">{TPL_NAME[t.kind]}</div>
              <div className="flex items-center gap-3">
                {savedAt === t.kind && <span className="text-sm text-emerald-600">Saved</span>}
                {changed && <Button onClick={() => setRows(rows.map((r, j) => (j === i ? orig[i] : r)))}>Undo</Button>}
                <Button variant="primary" disabled={!changed} onClick={() => save(t)}>Save</Button>
              </div>
            </div>
            <Field label="Subject"><input className={inputCls} value={t.subject} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, subject: e.target.value } : r)))} /></Field>
            <Field label="Email text">
              <textarea className={`${inputCls} h-64 resize-y py-2 font-mono text-xs leading-relaxed`} value={t.body} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, body: e.target.value } : r)))} />
            </Field>
          </Card>
        )
      })}
    </div>
  )
}

type User = { email: string; full_name: string | null; role: string; is_owner: boolean; title: string | null; id?: string; signedIn: boolean }
const userRole = (u: { role: string; is_owner: boolean }) => (u.is_owner ? 'owner' : u.role === 'admin' ? 'admin' : u.role === 'manager' ? 'manager' : 'staff')
const USER_ROLES: [string, string, string][] = [
  ['owner', 'Owner', 'Everything, including Settings and the agent'],
  ['admin', 'Admin', 'Work and all its actions (pull, email, DocuSign, the agent); no Settings'],
  ['manager', 'Manager', 'Everything staff sees, and can view Work (no actions)'],
  ['staff', 'Staff', 'Clients, year pages and payments; no Work, no Settings'],
]

// people and their access: set ahead by email, applied when they first sign in with Google
function Users() {
  const { session } = useAuth()
  const [rows, setRows] = useState<User[] | null>(null)
  const [adding, setAdding] = useState<{ email: string; full_name: string; role: string; title: string } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const load = async () => {
    const [p, i] = await Promise.all([
      supabase.from('profiles').select('id, email, full_name, role, is_owner, title').order('email'),
      supabase.from('user_invites').select('email, full_name, role, is_owner, title').order('email'),
    ])
    const prof = (p.data ?? []) as (User & { id: string })[]
    const inv = ((i.data ?? []) as User[]).filter((x) => !prof.some((y) => y.email === x.email))
    setRows([...prof.map((x) => ({ ...x, signedIn: true })), ...inv.map((x) => ({ ...x, signedIn: false }))].sort((a, b) => a.email.localeCompare(b.email)))
  }
  useEffect(() => { load() }, [])
  const save = async (u: { email: string; full_name: string | null; title: string | null }, role: string) => {
    setErr(null)
    const { error } = await supabase.rpc('save_user_invite', { p_email: u.email, p_name: u.full_name ?? '', p_role: role, p_title: u.title ?? '' })
    if (error) return setErr(error.message)
    setAdding(null); load()
  }
  const remove = async (u: User) => {
    if (!confirm(`Remove ${u.email}? They haven't signed in yet.`)) return
    const { error } = await supabase.rpc('delete_user_invite', { p_email: u.email })
    if (error) return alert(error.message)
    load()
  }
  return (
    <>
      <div className="mb-3 flex justify-end"><Button variant="primary" onClick={() => setAdding({ email: '', full_name: '', role: 'staff', title: '' })}><Plus />Add person</Button></div>
      <Card>
        <Table cols={[['Person'], ['Title', '130px'], ['Access', '170px'], ['', '360px']]}>
          {(rows ?? []).map((u) => (
            <Tr key={u.email}>
              <Td><div className="font-medium">{u.full_name ?? u.email.split('@')[0]}</div><Sub>{u.email}{!u.signedIn && ' · not signed in yet'}</Sub></Td>
              <Td className="text-zinc-600">{u.title ?? '—'}</Td>
              <Td>
                <select className={`${control} w-36`} value={userRole(u)} disabled={u.id === session?.user.id} onChange={(e) => save(u, e.target.value)}>
                  {USER_ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </Td>
              <Td className="text-xs text-zinc-500"><span className="flex items-center justify-between gap-2">{USER_ROLES.find((r) => r[0] === userRole(u))?.[2]}
                {!u.signedIn && <button onClick={() => remove(u)} className="text-zinc-400 hover:text-red-600" title="Remove"><Trash2 className="h-4 w-4" /></button>}</span></Td>
            </Tr>
          ))}
        </Table>
      </Card>
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
      <p className="mt-3 text-xs text-zinc-500">People sign in with their @schapiracpa.com Google account. Someone not listed here gets Staff access at first sign-in.</p>
      {adding && (
        <Modal title="Add person" onClose={() => setAdding(null)}>
          <div className="space-y-3">
            <Field label="Email"><input className={inputCls} value={adding.email} onChange={(e) => setAdding({ ...adding, email: e.target.value })} placeholder="name@schapiracpa.com" /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Name"><input className={inputCls} value={adding.full_name} onChange={(e) => setAdding({ ...adding, full_name: e.target.value })} /></Field>
              <Field label="Title"><input className={inputCls} value={adding.title} onChange={(e) => setAdding({ ...adding, title: e.target.value })} placeholder="e.g. Preparer" /></Field>
            </div>
            <Field label="Access"><select className={inputCls} value={adding.role} onChange={(e) => setAdding({ ...adding, role: e.target.value })}>
              {USER_ROLES.map(([v, l, h]) => <option key={v} value={v}>{l}: {h}</option>)}</select></Field>
            {err && <p className="text-sm text-red-600">{err}</p>}
            <div className="flex justify-end gap-2 border-t border-zinc-100 pt-4"><Button onClick={() => setAdding(null)}>Cancel</Button><Button variant="primary" onClick={() => save(adding, adding.role)}>Save</Button></div>
          </div>
        </Modal>
      )}
    </>
  )
}

type Rule = {
  id?: number; return_types: string[]; stage: string; department: string; tax_type: string; owner: string | null; unit: number
  calc_depts: string[]; amount_calc: string; amount_field: string | null; refund_calc: string | null; efile_suppress: string[]; required: string[]; pay_suppress: string[]
  date_field: string | null; blank_date_ok: boolean; method_field: string | null; method_efw: string[] | null; card_field: string | null
  superseded_field: string | null; bank_screens: string[]; sort: number
}
// [column, label, hint, kind]
const RULE_FIELDS: [keyof Rule, string, string, 'text' | 'list' | 'num' | 'bool'][] = [
  ['return_types', 'Return types', 'e.g. 1040, 1065', 'list'],
  ['stage', 'Stage', 'extension or return', 'text'],
  ['department', 'Department', 'IRS, NYS, NYC or NJ', 'text'],
  ['tax_type', 'Payment name', 'e.g. Form 1040, IT-201/203', 'text'],
  ['owner', 'Owner', 'T or S (taxpayer / spouse), blank if one', 'text'],
  ['unit', 'Unit', 'UltraTax unit, usually 1', 'num'],
  ['calc_depts', 'UltraTax departments to read', 'e.g. US or NY, NYC', 'list'],
  ['amount_calc', 'Amount due field', 'UltraTax calc field', 'text'],
  ['amount_field', 'Forced amount field', 'screen:field, wins over the calc if filled', 'text'],
  ['refund_calc', 'Refund field', 'blank if none', 'text'],
  ['efile_suppress', 'E-file suppressed if marked', 'screen:field, e.g. ELF:1', 'list'],
  ['required', 'Must be marked', 'screen:field', 'list'],
  ['pay_suppress', 'Payment suppressed if marked', 'screen:field', 'list'],
  ['date_field', 'Withdrawal date field', 'screen:field', 'text'],
  ['blank_date_ok', 'Blank date means due date', '', 'bool'],
  ['method_field', 'Payment method field', 'screen:field', 'text'],
  ['method_efw', 'Method codes that mean direct debit', 'e.g. blank, 1', 'list'],
  ['card_field', 'Credit card field', 'screen:field', 'text'],
  ['superseded_field', 'Superseded field', 'screen:field', 'text'],
  ['bank_screens', 'Bank screens (first with a bank wins)', 'e.g. NYBank, Bank', 'list'],
  ['sort', 'Order', '', 'num'],
]
const BLANK_RULE: Rule = { return_types: [], stage: 'return', department: 'IRS', tax_type: '', owner: null, unit: 1, calc_depts: [], amount_calc: '', amount_field: null, refund_calc: null,
  efile_suppress: [], required: [], pay_suppress: [], date_field: null, blank_date_ok: false, method_field: null, method_efw: null, card_field: null,
  superseded_field: null, bank_screens: [], sort: 0 }

function RuleForm({ rule, onClose, onSaved }: { rule: Rule; onClose: () => void; onSaved: () => void }) {
  const [r, setR] = useState<Record<string, string | boolean>>(() => Object.fromEntries(RULE_FIELDS.map(([k, , , t]) => {
    const v = rule[k]
    return [k, t === 'bool' ? !!v : t === 'list' ? ((v as string[] | null) ?? []).join(', ') : v == null ? '' : String(v)]
  })))
  const [err, setErr] = useState<string | null>(null)
  const save = async () => {
    const row: Record<string, unknown> = {}
    for (const [k, , , t] of RULE_FIELDS) {
      const v = r[k]
      row[k] = t === 'bool' ? v : t === 'num' ? Number(v) || 0 : t === 'list' ? (String(v).trim() === '' ? (k === 'method_efw' ? null : []) : String(v).split(',').map((x) => x.trim())) : String(v).trim() || null
    }
    if (!row.tax_type || !row.amount_calc) return setErr('Payment name and Amount due field are required.')
    const q = rule.id ? supabase.from('pull_rules').update(row).eq('id', rule.id) : supabase.from('pull_rules').insert(row)
    const { error } = await q
    if (error) return setErr(error.message)
    onSaved(); onClose()
  }
  const del = async () => {
    if (!rule.id || !confirm('Delete this rule? Pulls stop reading this payment.')) return
    const { error } = await supabase.from('pull_rules').delete().eq('id', rule.id)
    if (error) return setErr(error.message)
    onSaved(); onClose()
  }
  return (
    <Modal title={rule.id ? `${rule.department} ${rule.tax_type}` : 'New rule'} onClose={onClose} wide>
      <div className="grid grid-cols-2 gap-x-5 gap-y-4">
        {RULE_FIELDS.map(([k, label, hint, t]) => t === 'bool' ? (
          <label key={k} className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-zinc-900" checked={!!r[k]} onChange={(e) => setR({ ...r, [k]: e.target.checked })} />{label}</label>
        ) : (
          <Field key={k} label={label} hint={hint}><input className={inputCls} value={String(r[k])} onChange={(e) => setR({ ...r, [k]: e.target.value })} /></Field>
        ))}
      </div>
      {err && <p className="mt-4 text-sm text-red-600">{err}</p>}
      <div className="mt-6 flex items-center gap-2">
        {rule.id && <Button variant="danger" onClick={del}>Delete</Button>}
        <div className="ml-auto flex gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></div>
      </div>
    </Modal>
  )
}

function Rules() {
  const [rows, setRows] = useState<Rule[] | null>(null)
  const [type, setType] = useState('1040')
  const [open, setOpen] = useState<Rule | null>(null)
  const load = () => supabase.from('pull_rules').select('*').order('sort').order('id').then(({ data }) => setRows((data as Rule[]) ?? []))
  useEffect(() => { load() }, [])
  const types = [...new Set((rows ?? []).flatMap((r) => r.return_types))].sort()
  const shown = (rows ?? []).filter((r) => r.return_types.includes(type)).sort((a, b) => a.stage.localeCompare(b.stage) || a.sort - b.sort)
  return (
    <>
      {open && <RuleForm rule={open} onClose={() => setOpen(null)} onSaved={load} />}
      <div className="mb-3 flex items-center gap-3">
        <select className={`${control} w-40`} value={type} onChange={(e) => setType(e.target.value)}>{(types.length ? types : ['1040']).map((t) => <option key={t}>{t}</option>)}</select>
        <span className="text-sm text-zinc-500">What a pull reads from UltraTax for each payment.</span>
        <div className="ml-auto"><Button onClick={() => setOpen({ ...BLANK_RULE, return_types: [type] })}>New rule</Button></div>
      </div>
      <Card>
        <Table cols={[['Stage', '110px'], ['Payment'], ['Amount field', '200px'], ['Date field', '140px'], ['Bank screens', '160px']]}>
          {shown.map((r) => (
            <Tr key={r.id} onClick={() => setOpen(r)}>
              <Td className="capitalize">{r.stage}</Td>
              <Td><div className="font-medium">{r.department} {r.tax_type}</div>{r.owner && <Sub>{r.owner === 'T' ? 'Taxpayer' : 'Spouse'}</Sub>}</Td>
              <Td className="font-mono text-xs">{r.amount_calc}</Td>
              <Td className="font-mono text-xs">{r.date_field ?? '—'}</Td>
              <Td className="text-xs">{r.bank_screens.join(', ')}</Td>
            </Tr>
          ))}
        </Table>
      </Card>
    </>
  )
}

function General() {
  const { vals, set, saved } = useAppSettings(['underpayment_rate', 'upcoming_range', 'group_months', 'moved_date_days', 'bulk_email_min'])
  const v = vals ?? {}
  return (
    <Card>
      <ul className="divide-y divide-zinc-100">
        <SRow label="Underpayment rate" hint="IRS underpayment interest rate, for the penalty savings shown on plans." saved={saved === 'underpayment_rate'}>
          <NumBox value={v.underpayment_rate} onSave={(x) => set('underpayment_rate', x)} />% a year
        </SRow>
        <SRow label="A payment date that passed moves" hint="Fix in UT / Enter in UltraTax. Never past the deadline; after the original deadline it's the next business day (tax rule)." saved={saved === 'moved_date_days'}>
          <NumBox value={v.moved_date_days} onSave={(x) => set('moved_date_days', x)} />days ahead
        </SRow>
        <SRow label="Upcoming Payments opens with" saved={saved === 'upcoming_range'}>
          <select className="h-8 rounded-md border border-zinc-300 bg-white px-2 text-sm" value={v.upcoming_range ?? '30'} onChange={(e) => set('upcoming_range', e.target.value)}>
            <option value="7">Next 7 days</option><option value="30">Next 30 days</option><option value="90">Next 90 days</option><option value="400">Rest of the year</option>
          </select>
        </SRow>
        <SRow label="Group payments show" hint="How far ahead a group's Payments tab lists scheduled payments." saved={saved === 'group_months'}>
          next<NumBox value={v.group_months} onSave={(x) => set('group_months', x)} />months
        </SRow>
        <SRow label="Bulk Email tab" hint="Shows on groups with more than this many active clients with a return (1040, 1120, 1120-S, 1065, 1041; not Schedule C / E or 8825)." saved={saved === 'bulk_email_min'}>
          more than<NumBox value={v.bulk_email_min} onSave={(x) => set('bulk_email_min', x)} />clients
        </SRow>
      </ul>
    </Card>
  )
}

type Check = { code: string; name: string; description: string; enabled: boolean; fix_hint: string | null }
function Checks() {
  const [rows, setRows] = useState<Check[] | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const load = () => supabase.from('check_settings').select('*').order('sort').then(({ data }) => setRows((data as Check[]) ?? []))
  useEffect(() => { load() }, [])
  const save = async (c: Check, patch: Partial<Check>) => {
    if (patch.enabled === false && !confirm(`Turn off “${c.name}”? Its open checks are cleared and it won’t flag anything until you turn it back on.`)) return
    const { error } = await supabase.from('check_settings').update(patch).eq('code', c.code)
    if (error) return alert(error.message)
    setSaved(c.code); setTimeout(() => setSaved(null), 1500); load()
  }
  return (
    <Card>
      <Table cols={[['Check'], ['Fix hint', '300px'], ['', '110px']]}>
        {(rows ?? []).map((c) => (
          <Tr key={c.code}>
            <Td><div className={`font-medium ${c.enabled ? '' : 'text-zinc-400'}`}>{c.name}</div><div className="mt-0.5 whitespace-normal text-xs text-zinc-500">{c.description}</div></Td>
            <Td>
              <input className={`${inputCls} text-xs`} defaultValue={c.fix_hint ?? ''} placeholder="Built-in hint"
                onBlur={(e) => { if ((e.target.value.trim() || null) !== c.fix_hint) save(c, { fix_hint: e.target.value.trim() || null }) }} />
            </Td>
            <Td>
              <button onClick={() => save(c, { enabled: !c.enabled })} className="inline-flex items-center gap-2 text-sm">
                <span className={`relative h-5 w-9 rounded-full transition-colors ${c.enabled ? 'bg-zinc-900' : 'bg-zinc-300'}`}>
                  <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${c.enabled ? 'left-[18px]' : 'left-0.5'}`} />
                </span>
                {saved === c.code ? <span className="text-emerald-600">Saved</span> : c.enabled ? 'On' : 'Off'}
              </button>
            </Td>
          </Tr>
        ))}
      </Table>
    </Card>
  )
}

const TABS = ['users', 'emails', 'rules', 'checks', 'general'] as const
export function Settings() {
  const [tab, setTab] = useTab(TABS)
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs tabs={[{ id: 'users', label: 'Users' }, { id: 'emails', label: 'Emails' }, { id: 'rules', label: 'UltraTax rules' }, { id: 'checks', label: 'Checks' }, { id: 'general', label: 'General' }]} value={tab} onChange={setTab} />
      <div className="max-w-5xl space-y-10">
        {tab === 'users' && <Users />}
        {tab === 'emails' && <>
          <Senders />
          <section><EmailSettings /></section>
          <section><SectionTitle>Templates</SectionTitle><Templates /></section>
        </>}
        {tab === 'rules' && <Rules />}
        {tab === 'checks' && <Checks />}
        {tab === 'general' && <General />}
      </div>
    </>
  )
}
