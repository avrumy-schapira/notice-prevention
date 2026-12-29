import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Download, Loader2, Mail, RefreshCw, Send, Upload } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { date, dateTime, method, money, person } from '../lib/format'
import { FILING_SELECT, type Filing, type PaymentLine } from '../lib/types'
import { Badge, Button, Card, Empty, Loading, SectionTitle, Sub, Table, Td, Tr } from './ui'
import { ProgressLabel } from './Progress'
import { changedLines, progress, signs, staleEntry, turnOnPending } from '../lib/progress'
import { BankReveal } from './BankReveal'
import { EmailModal } from './EmailModal'
import { Modal } from './Modal'
import { OtherStates, type OtherState } from './OtherStates'
import { ClientLink } from './ClientLink'
import { SigningSection } from './SigningSection'

type Flag = { id: string; payment_line_id: string | null; check_code: string; message: string; status: string; preparer_name: string | null; approved_at: string | null; box: string | null; box_dept: string | null; box_kind: string | null }
type Change = { field: string; from?: string | null; to?: string | null }
type Job = { id: number; kind: string; ultratax_year?: number | null; status: 'waiting' | 'running' | 'done' | 'error'; error: string | null; created_at: string; finished_at: string | null; result: { changed?: Change[]; skipped?: string[] } | null }
type FBank = { id: string; department: string; screen: string | null; account_type: string | null; last4: string | null }
const AGENT_TYPES = ['1040', '1065', '1120', '1120-S', '1041']
const UT_DEPT: Record<string, string> = { IRS: 'US', NYS: 'NY', NYC: 'NYC', NJ: 'NJ' }
const DEPTS = ['US', 'NY', 'NYC', 'NJ']
// Wording: every suppress-box check (federal ELF 2 / 3 / 4, a state's own e-file or payment box) gets Preparer approved + Fix in UT.
// Blank required boxes (federal ELF 49, NYBank 34, NJBank 20, ELF 1 ...) too: Fix in UT checks them.
// Payment dates (date_past, final_date) get Fix in UT on every return type. By hand: turning the 1120 NY extension CT-5 payment OFF.
// checks the agent fixes with a plain Enter in UltraTax (bank, electronic withdrawal off, date filed)
const AGENT_FIX = ['bank_mismatch', 'final_bank', 'final_still_efw']
const fixHint = (code: string, l?: PaymentLine) =>
  AGENT_FIX.includes(code) ? 'Fix: press Enter in UltraTax'
    : code === 'state_bank' && ['NYS', 'NYC', 'NJ'].includes(l?.department ?? '') ? 'Fix: press Enter in UltraTax'
    : code === 'state_bank' ? 'Fix: enter this bank on the state’s bank screen in UltraTax (numbers under Payments), then press Entered'
    : code === 'final_still_efw' && l?.department === 'NYS' && l.tax_type.startsWith('CT-5') ? 'Fix: turn off the CT-5 payment in UltraTax by hand (the agent can’t turn it off), then pull again'
    : code === 'new_state' ? 'Fix: Enter payment manually or Nothing due, under Payments'
    : code === 'state_gone' ? 'Fix: check with the preparer, then Remove it under Payments'
    : code === 'final_new' ? 'Fix: send update to client'
    : code === 'date_past' ? 'Fix: Fix in UT (moves it to the next business day)'
    : code === 'diagnostic' ? 'Fix: clear this diagnostic in UltraTax, then pull again'
    : code === 'final_gone' ? 'Fix: check with the preparer, then pull again'
    : code === 'bank_changed' ? 'Fix: check the bank with the client or the preparer'
      // a date the client agreed to that has passed can't be put back
      : code === 'final_date' && l?.sent_payment_date && l.sent_payment_date < new Date().toLocaleDateString('en-CA') ? 'Fix: Fix in UT (the agreed date passed, so the next business day), or Skip'
      : code === 'final_date' ? 'Fix: Fix in UT (back to the agreed date), or Skip'
      : code === 'final_amount' ? 'Fix: send update to client, or change it back in UltraTax'
        : 'Fix: check it in UltraTax, then pull again'
const DEPT_NAME: Record<string, string> = { US: 'Federal (US)', NY: 'New York State', NYC: 'New York City', NJ: 'New Jersey' }
const WARNING = 'UltraTax will come to the front for about 10–15 seconds to enter this. Please don’t touch the mouse or keyboard until it’s done.'
const JOB_NAME: Record<string, string> = { pull: 'Pull', final_pull: 'Final pull', set_bank: 'Entering the new bank in UltraTax', set_date_filed: 'Setting the date filed in UltraTax', enter_ultratax: 'Entering in UltraTax' }

type Sched = { line_id: string; pay_date: string; reminder_on: string; check_on: string; reminder_sent_at: string | null; check_sent_at: string | null }
type Log = { id: number; action: string; details: Record<string, unknown> | null; created_at: string; profiles: { email: string } | null }

const clientResponse = (l: PaymentLine, changed = false) =>
  changed ? <Badge tone="amber">{l.sent_amount == null ? 'New since email' : 'Changed since email'}</Badge>
  : l.response === 'confirmed' ? <Badge tone="green">Confirmed</Badge>
    : l.response === 'modified' ? <Badge tone="amber">{l.new_method === 'efw' ? 'New bank' : `Pays by ${method(l.new_method).toLowerCase()}`}</Badge>
      : <Badge>Waiting</Badge>

// What the client sent back (new bank account), shown under the line
const NewBank = ({ l }: { l: PaymentLine }) => l.response === 'modified' && l.new_method === 'efw' && !l.entered_in_ultratax_at ? (
  <div className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">
    <div className="mb-0.5 font-medium">Client’s new {l.new_account_type ?? 'checking'} account</div>
    <div><BankReveal kind="payment_line" id={l.id} field="new_routing" label="Routing" /></div>
    <div><BankReveal kind="payment_line" id={l.id} field="new_account" last4={l.new_last4} label="Account" /></div>
  </div>
) : null

const paymentStatus = (l: PaymentLine) =>
  l.payment_status === 'verified' ? <Badge tone="green">Verified</Badge>
    : l.payment_status === 'manual_paid' ? <Badge tone="green">Paid manually</Badge>
      : l.manual_payment_needed || l.client_paid_response === 'not_paid' ? <Badge tone="red">Not paid</Badge>
        : l.client_paid_response === 'paid' ? <Badge tone="blue">Client says paid</Badge>
          : <Badge>Pending</Badge>

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const ACTION: Record<string, string> = {
  docusign_added: 'DocuSign added', docusign_removed: 'DocuSign removed', email_sent: 'Review email sent', link_resent: 'Client link sent again', link_renewed: 'Client link renewed and sent', link_cancelled: 'Client link cancelled', turn_on_requested: 'Fix in UT requested', test_restarted: 'Test restarted', check_skipped: 'Check skipped', turn_on_cancelled: 'Fix in UT undone', update_sent: 'Update sent to client', reminder_sent: 'Reminder sent', payment_check_sent: '“Did it go through” email sent',
  client_answered: 'Client answered', client_paid_answer: 'Client answered: paid or not', auto_email_skipped: 'Automatic email skipped',
  auto_email_failed: 'Automatic email failed', pull_done: 'Pull done', final_pull_done: 'Final pull done', pull_failed: 'Pull failed',
  pull_requested: 'Pull requested', checks_failed: 'Checks could not run', final_pull_requested: 'Final pull requested', marked_filed: 'Marked as filed',
  preparer_approved_in_karbon: 'Preparer approved in Karbon', automatic_emails_on: 'Automatic emails turned on', automatic_emails_off: 'Automatic emails turned off',
}
const actionLabel = (a: string) => ACTION[a] ?? cap(a.replaceAll('_', ' '))
// "Job 12 · Payment lines 3 · Test" instead of raw keys
const detailText = (d: Record<string, unknown> | null) => {
  if (!d) return ''
  return Object.entries(d).filter(([k, v]) => v !== false && v != null && v !== '' && !['key', 'job', 'job_id', 'payment_lines', 'lines'].includes(k))
    .map(([k, v]) => (k === 'ut_year' ? `UltraTax ${v}` : v === true ? cap(k) : `${cap(k.replaceAll('_', ' '))}: ${typeof v === 'string' && !v.includes('@') ? cap(v) : v}`)).join(' · ')
}

// one row per pull / entry: the "requested" row is hidden once its result is logged
const family = (a: string) => a.startsWith('final_pull') ? 'final' : a.startsWith('pull') ? 'pull' : /ultratax|entered/.test(a) ? 'entry' : null
const mergeLog = <T extends { action: string }>(rows: T[]) =>
  rows.filter((x, i) => !(x.action.endsWith('_requested') && family(x.action) && rows.slice(0, i).some((y) => family(y.action) === family(x.action) && !y.action.endsWith('_requested'))))
const who = (email?: string | null) => (email ? person(email) : 'System')

const STEPS = ['Pulled', 'Emailed', 'Client answered', 'Final pull', 'Filed'] as const

export function FilingPanel({ filingId }: { filingId: string }) {
  const { profile, session } = useAuth()
  const isAdmin = profile?.role === 'admin'
  // client emails (email, update, link): the admin, owner and managers
  const canEmail = isAdmin || profile?.role === 'manager'
  const [f, setF] = useState<Filing | null>(null)
  const [flags, setFlags] = useState<Flag[]>([])
  const [log, setLog] = useState<Log[]>([])
  const [job, setJob] = useState<Job | null>(null)
  const [banks, setBanks] = useState<FBank[]>([])
  const [agentSeen, setAgentSeen] = useState<string | null>(null)
  const [showErr, setShowErr] = useState(false)
  const [emailing, setEmailing] = useState<false | 'email' | 'update'>(false)
  const [entry, setEntry] = useState<null | { banks: Record<string, string>; noEfw: string[]; efwOn: string[]; dates: string[]; boxes: string[]; marks: string[]; picked: string[] }>(null)
  // the UltraTax year the agent opens (from the filing's tax year; the admin can switch it before sending)
  const [utYear, setUtYear] = useState<2025 | 2026>(2025)
  const [pulling, setPulling] = useState<null | 'pull' | 'final_pull'>(null)
  const [busy, setBusy] = useState(false)
  const [sched, setSched] = useState<Record<string, Sched>>({})
  const [others, setOthers] = useState<OtherState[]>([])
  const [hints, setHints] = useState<Record<string, string>>({})
  const [lastEnter, setLastEnter] = useState<string | null>(null)
  useEffect(() => { supabase.from('check_settings').select('code, fix_hint').then(({ data }) => setHints(Object.fromEntries((data ?? []).filter((r) => r.fix_hint).map((r) => [r.code, r.fix_hint as string])))) }, [])

  const load = useCallback(async () => {
    const [a, b, c] = await Promise.all([
      supabase.from('filings').select(FILING_SELECT).eq('id', filingId).single(),
      supabase.from('flags').select('*').eq('filing_id', filingId).order('created_at'),
      supabase.from('activity_log').select('id, action, details, created_at, profiles(email)').eq('filing_id', filingId).order('created_at', { ascending: false }),
    ])
    // a skipped check is gone from the list (Activity keeps it)
    setF(a.data as unknown as Filing); setFlags(((b.data as Flag[]) ?? []).filter((x) => !(x.status === 'approved' && x.check_code === 'final_date'))); setLog((c.data as unknown as Log[]) ?? [])
    const [j, fb, ag] = await Promise.all([
      supabase.from('agent_jobs').select('id, kind, status, error, created_at, finished_at, result, ultratax_year').eq('filing_id', filingId).order('id', { ascending: false }).limit(1),
      supabase.from('filing_banks').select('id, department, screen, account_type, last4').eq('filing_id', filingId).order('department'),
      supabase.rpc('agent_last_seen'),
    ])
    const le = await supabase.from('agent_jobs').select('created_at').eq('filing_id', filingId).eq('kind', 'enter_ultratax').order('id', { ascending: false }).limit(1)
    setLastEnter(((le.data as { created_at: string }[]) ?? [])[0]?.created_at ?? null)
    const os = await supabase.from('filing_other_states').select('state, status, gone_at').eq('filing_id', filingId).order('state')
    setOthers((os.data as OtherState[]) ?? [])
    const sc = await supabase.rpc('auto_email_schedule', { p_filing: filingId })
    setSched(Object.fromEntries(((sc.data as Sched[]) ?? []).map((x) => [x.line_id, x])))
    setJob(((j.data as Job[]) ?? [])[0] ?? null); setBanks((fb.data as FBank[]) ?? []); setAgentSeen((ag.data as { last_seen: string | null } | null)?.last_seen ?? null)
  }, [filingId])
  useEffect(() => { load() }, [load])

  // While a job is waiting or running, check every 3 seconds
  const active = job && (job.status === 'waiting' || job.status === 'running')
  useEffect(() => { if (!active) return; const t = setInterval(load, 3000); return () => clearInterval(t) }, [active, load])
  // the job just finished: load once more, so the checks the pull made show with the status (no refresh needed)
  const wasActive = useRef(false)
  useEffect(() => {
    if (wasActive.current && !active) { load(); const t = setTimeout(load, 1500); wasActive.current = false; return () => clearTimeout(t) }
    wasActive.current = !!active
  }, [active, load])
  // DocuSign being prepared or waiting on the client: check every 15 seconds, so "prepared" and "signed" show on their own
  const signWatch = !!f && signs(f) && ['preparing', 'ready', 'sent'].includes(f?.sign_status ?? '')
  useEffect(() => {
    if (!signWatch) return
    const t = setInterval(async () => {
      if (document.hidden) return
      if (isAdmin) await supabase.functions.invoke('ds', { body: { action: 'status', filing_id: filingId } }).catch(() => {})
      load()
    }, 15000)
    return () => clearInterval(t)
  }, [signWatch, isAdmin, filingId, load])

  const logAction = (action: string, details: object) =>
    supabase.from('activity_log').insert({ filing_id: filingId, entity_id: f?.entities.id, actor: session?.user.id, action, details })

  const approveFlag = async (flag: Flag) => {
    const preparer = prompt('Which preparer approved it in Karbon?', '')
    if (!preparer) return
    const { error } = await supabase.from('flags').update({ status: 'approved', preparer_name: preparer, approved_by: session?.user.id, approved_at: new Date().toISOString() }).eq('id', flag.id)
    if (error) return alert(error.message)
    await logAction('preparer_approved_in_karbon', { check: flag.check_code, preparer }); load()
  }
  // date changed after the client agreed: most clients don't care, so skip just this check (it comes back if the date changes again)
  const skipFlag = async (flag: Flag) => {
    const by = profile?.full_name || person(profile?.email ?? session?.user.email)
    const { error } = await supabase.from('flags').update({ status: 'approved', preparer_name: by, approved_by: session?.user.id, approved_at: new Date().toISOString() }).eq('id', flag.id)
    if (error) return alert(error.message)
    await logAction('check_skipped', { check: flag.check_code, message: flag.message }); load()
  }
  // not intentional: the next Enter in UltraTax turns withdrawal on (nothing runs now)
  const turnOn = async (flag: Flag, on: boolean) => {
    const { error } = await supabase.rpc('request_efw_on', { p_flag: flag.id, p_on: on })
    if (error) return alert(error.message)
    load()
  }
  // payment date differs: the next Enter in UltraTax sets it back to the date the client agreed to
  const dateFix = async (flag: Flag, on: boolean) => {
    const { error } = await supabase.rpc('request_date_fix', { p_flag: flag.id, p_on: on })
    if (error) return alert(error.message)
    load()
  }
  // a federal ELF box that controls several departments: the next Enter in UltraTax unchecks that one box
  const boxFix = async (flag: Flag, on: boolean) => {
    const { error } = await supabase.rpc('request_box_fix', { p_flag: flag.id, p_on: on })
    if (error) return alert(error.message)
    load()
  }
  // test clients only (TEST1065, TEST1041 …): back to Not started on the site; UltraTax is not touched
  const restartTest = async () => {
    if (!confirm('Restart this test? Everything on the site for this return is cleared (pulls, checks, emails, client answers, activity). UltraTax is not changed.')) return
    const { error } = await supabase.rpc('reset_test_filing', { p_filing: filingId })
    if (error) return alert(error.message)
    load()
  }
  // the state bank was typed into UltraTax by hand
  const stateBankEntered = async (flag: Flag) => {
    if (!flag.payment_line_id) return
    const { error } = await supabase.rpc('state_bank_entered', { p_line: flag.payment_line_id })
    if (error) return alert(error.message)
    load()
  }
  const defaultUtYear = (): 2025 | 2026 => (f!.tax_year === 2026 ? 2026 : 2025)
  // Pull / Final pull: first "Use UltraTax 2026?" with the year preselected
  const pull = (kind: 'pull' | 'final_pull') => {
    const e = f!.entities
    if (!e.client_id || e.client_id.includes(' - ')) return alert('This entity has no UltraTax client ID.')
    if (!e.return_type || !AGENT_TYPES.includes(e.return_type)) return alert(`The agent can’t pull a ${e.return_type ?? 'unknown'} return.`)
    setUtYear(defaultUtYear()); setPulling(kind)
  }
  const sendPull = async () => {
    const kind = pulling!, e = f!.entities
    setPulling(null)
    const { error } = await supabase.from('agent_jobs').insert({ filing_id: filingId, client_id: e.client_id, return_type: e.return_type, stage: f!.stage, kind, ultratax_year: utYear })
    if (error) return alert(error.message.includes('agent_jobs_one_active') ? 'A pull is already in progress.' : error.message)
    await logAction(kind === 'final_pull' ? 'final_pull_requested' : 'pull_requested', {})
    load()
  }

  // "Enter in UltraTax" (filing day): one job = the client's new bank (if any) + date filed; asks first, because UltraTax comes to the front
  const openEntry = async () => {
    const { data, error } = await supabase.rpc('request_enter_ultratax', { p_filing: filingId, p_departments: null, p_create: false })
    if (error) return alert(error.message)
    setUtYear(defaultUtYear())
    const d = new Set<string>(['US'])
    for (const l of f!.payment_lines) d.add(UT_DEPT[l.department] ?? l.department)
    for (const st of f!.states_filed ?? []) if (['NY', 'NYC', 'NJ'].includes(st)) d.add(st)
    setEntry({ banks: (data as { banks: Record<string, string> }).banks ?? {}, noEfw: (data as { no_efw?: string[] }).no_efw ?? [], efwOn: (data as { efw_on?: string[] }).efw_on ?? [], dates: (data as { dates?: string[] }).dates ?? [], boxes: (data as { boxes?: string[] }).boxes ?? [], marks: (data as { marks?: string[] }).marks ?? [], picked: DEPTS.filter((x) => d.has(x)) })
  }
  const proceed = async () => {
    if (!entry) return
    setBusy(true)
    const { error } = await supabase.rpc('request_enter_ultratax', { p_filing: filingId, p_departments: entry.picked, p_create: true, p_ut_year: utYear })
    setBusy(false)
    if (error) return alert(error.message.includes('agent_jobs_one_active') ? 'Another UltraTax job for this return is still running.' : error.message)
    setEntry(null); load()
  }
  const markFiled = async () => {
    if (!confirm('Mark as filed? The client link stops working and nothing can be changed after.')) return
    const now = new Date().toISOString()
    const { error } = await supabase.from('filings').update({ status: 'filed', filed_at: now, filed_by: session?.user.id, client_link_expires_at: now }).eq('id', filingId)
    if (error) return alert(error.message)
    await supabase.from('client_links').update({ expires_at: now }).eq('filing_id', filingId).is('used_at', null)
    await logAction('marked_filed', {}); setEntry(null); load()
  }

  const toggleAuto = async () => {
    const v = !f!.auto_emails
    const { error } = await supabase.from('filings').update({ auto_emails: v }).eq('id', filingId)
    if (error) return alert(error.message)
    await logAction(v ? 'automatic_emails_on' : 'automatic_emails_off', {}); load()
  }
  const autoNote = (l: PaymentLine) => {
    const x = sched[l.id]
    if (!x || l.payment_status !== 'pending') return null
    const r = x.reminder_sent_at ? `Reminder sent ${date(x.reminder_sent_at)}` : f!.auto_emails ? `Reminder ${date(x.reminder_on)}` : null
    const c = x.check_sent_at ? `Check sent ${date(x.check_sent_at)}` : f!.auto_emails ? `Check ${date(x.check_on)}` : null
    return [r, c].filter(Boolean).join(' · ')
  }

  if (!f) return <Card><Loading /></Card>
  const payments = f.payment_lines.filter((l) => l.direction !== 'refund')
  const refunds = f.payment_lines.filter((l) => l.direction === 'refund')
  const open = flags.filter((x) => x.status === 'open')
  // open checks still waiting on someone (a payment marked "Turn on in UltraTax" is handled)
  const openBlocking = open.filter((x) => !turnOnPending(f, x))
  const lineOf = (x: Flag) => f.payment_lines.find((l) => l.id === x.payment_line_id)
  // Fix in UT already sent with Enter in UltraTax: the check is gone (no Undo); if the next pull still shows it, it comes back open
  const sentToUT = (x: Flag) => {
    if (x.status !== 'open' || !lastEnter || !turnOnPending(f, x)) return false
    const l = lineOf(x)
    const t = x.check_code === 'efile_box' ? f.box_fix_requests?.find((b) => b.box === x.box)?.requested_at
      : ['final_date', 'date_past'].includes(x.check_code) ? l?.date_fix_requested_at : l?.efw_on_requested_at
    return !!t && new Date(t) < new Date(lastEnter)
  }
  const filed = f.status === 'filed'
  // an extension: add / remove a DocuSign
  const setSignNeeded = async (on: boolean) => {
    if (!on && !confirm('Remove the DocuSign from this extension?')) return
    const { error } = await supabase.from('filings').update({ sign_needed: on }).eq('id', filingId)
    if (error) return alert(error.message)
    await logAction(on ? 'docusign_added' : 'docusign_removed', {}); load()
  }
  // a return's review email waits for the DocuSign
  const dsNotReady = signs(f) && !['ready', 'signed'].includes(f.sign_status ?? '')
  // no email (first one or an update) before a pull, or while any check is open, Fix in UT ones included
  const noEmail = !f.last_pull_at || !f.payment_lines.length ? 'Pull from UltraTax first'
    : open.length ? `Clear the ${open.length} open check${open.length > 1 ? 's' : ''} first` : null
  const canAgent = !!f.entities.client_id && !f.entities.client_id.includes(' - ') && AGENT_TYPES.includes(f.entities.return_type ?? '')
  // after entering in UltraTax, the next pull is the final pull, but only once the client confirmed everything
  const answered = !!f.client_responded_at && !['not_started', 'pulled_flags_open', 'ready_to_email', 'emailed_waiting'].includes(f.status) && !changedLines(f).length
  const finalDue = answered && !!f.ultratax_entered_at && (!f.final_pull_at || f.final_pull_at < f.ultratax_entered_at)
  const entryJob = job && ['set_bank', 'set_date_filed', 'enter_ultratax'].includes(job.kind)
  const stale = staleEntry(f)
  const ch = changedLines(f)
  const isCh = (l: PaymentLine) => ch.some((x) => x.id === l.id)
  const stepAt = [f.last_pull_at, f.email_sent_at, f.client_responded_at, f.final_pull_at, f.filed_at]

  return (
    <div className="space-y-8">
      {pulling && (
        <Modal title={pulling === 'final_pull' ? 'Final pull' : 'Pull from UltraTax'} onClose={() => setPulling(null)}>
          <UtYearPick year={utYear} onChange={setUtYear} />
          <div className="mt-6 flex justify-end gap-2">
            <Button onClick={() => setPulling(null)}>Cancel</Button>
            <Button variant="primary" onClick={sendPull}>{pulling === 'final_pull' ? 'Final pull' : 'Pull'}</Button>
          </div>
        </Modal>
      )}
      {entry && (
        <Modal title="Enter in UltraTax" onClose={() => setEntry(null)}>
          <div className="mb-4 space-y-4">
            <div>
              <div className="mb-1.5 text-sm font-medium text-zinc-700">Bank for each department</div>
              {Object.keys(entry.banks).length ? (
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
                  {Object.entries(entry.banks).map(([d, v]) => <li key={d} className="flex justify-between px-3 py-2"><span>{DEPT_NAME[d] ?? d}</span><span className="text-zinc-600">{v}</span></li>)}
                </ul>
              ) : <p className="text-sm text-zinc-500">None yet. The client hasn’t confirmed or changed a bank, so the bank in UltraTax stays as it is.</p>}
            </div>
            {ch.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <div className="font-medium">Not confirmed by the client yet</div>
                <ul className="mt-1">{ch.map((l) => <li key={l.id}>{l.department} {l.tax_type} {money(l.amount)} · {l.sent_amount == null ? 'new' : 'changed'} since the email</li>)}</ul>
                <div className="mt-1 text-xs">Press Send update first, unless the preparer says it’s fine.</div>
              </div>
            )}
            {entry.efwOn.length > 0 && (
              <div>
                <div className="mb-1.5 text-sm font-medium text-zinc-700">Turn on direct debit</div>
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
                  {entry.efwOn.map((x) => <li key={x} className="px-3 py-2 text-zinc-700">{x}</li>)}
                </ul>
              </div>
            )}
            {entry.boxes.length > 0 && (
              <div>
                <div className="mb-1.5 text-sm font-medium text-zinc-700">Uncheck suppress box</div>
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
                  {entry.boxes.map((x) => <li key={x} className="px-3 py-2 text-zinc-700">{x}</li>)}
                </ul>
              </div>
            )}
            {entry.marks.length > 0 && (
              <div>
                <div className="mb-1.5 text-sm font-medium text-zinc-700">Check box</div>
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
                  {entry.marks.map((x) => <li key={x} className="px-3 py-2 text-zinc-700">{x}</li>)}
                </ul>
              </div>
            )}
            {entry.dates.length > 0 && (
              <div>
                <div className="mb-1.5 text-sm font-medium text-zinc-700">Change payment date</div>
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
                  {entry.dates.map((x) => <li key={x} className="px-3 py-2 text-zinc-700">{x}</li>)}
                </ul>
              </div>
            )}
            {entry.noEfw.length > 0 && (
              <div>
                <div className="mb-1.5 text-sm font-medium text-zinc-700">Turn off direct debit</div>
                <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
                  {entry.noEfw.map((x) => <li key={x} className="px-3 py-2 text-zinc-700">{x}</li>)}
                </ul>
              </div>
            )}
            <div>
              <div className="mb-1.5 text-sm font-medium text-zinc-700">Date filed = today, for the departments filed today</div>
              <div className="grid grid-cols-2 gap-2">
                {DEPTS.map((d) => (
                  <label key={d} className="flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm">
                    <input type="checkbox" className="h-4 w-4 accent-zinc-900" checked={entry.picked.includes(d)}
                      onChange={(e) => setEntry({ ...entry, picked: e.target.checked ? [...entry.picked, d] : entry.picked.filter((x) => x !== d) })} />
                    {DEPT_NAME[d]}
                  </label>
                ))}
              </div>
              <p className="mt-2 text-xs text-zinc-500">After this: run the final pull, file, then press Mark as filed.</p>
            </div>
          </div>
          <UtYearPick year={utYear} onChange={setUtYear} />
          {canAgent ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700">{WARNING}</p>
          ) : (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">The agent can’t work on this entity (no UltraTax client ID, or a {f.entities.return_type ?? 'unknown'} return).</p>
          )}
          <div className="mt-6 flex justify-end gap-2">
            <Button onClick={() => setEntry(null)}>Cancel</Button>
            <Button variant="primary" disabled={busy || !canAgent || !entry.picked.length} onClick={proceed}>Proceed</Button>
          </div>
        </Modal>
      )}
      {emailing && <EmailModal filingId={filingId} entityId={f.entities.id} stage={f.stage} signing={signs(f)} openFlags={open.length} signReady={['ready', 'signed'].includes(f.sign_status ?? '')} update={emailing === 'update'} onClose={() => setEmailing(false)} onSent={load} />}
      <Card>
        <div className="flex h-16 items-center justify-between border-b border-zinc-100 px-5">
          <ProgressLabel p={progress(f)} wide />
          {canEmail && (
            <div className="flex gap-2">
              {isAdmin && (finalDue
                ? <Button disabled={!!active} onClick={() => pull('final_pull')}><Download />Final pull</Button>
                : !filed && <Button disabled={!!active} onClick={() => pull('pull')}>{f.last_pull_at ? <RefreshCw /> : <Download />}{f.last_pull_at ? 'Update' : 'Pull'}</Button>)}
              {!filed && (ch.length
                ? <Button disabled={!!noEmail} title={noEmail ?? ''} onClick={() => setEmailing('update')}><Mail />Send update</Button>
                : <Button disabled={!!noEmail || dsNotReady} title={noEmail ?? (dsNotReady ? 'Prepare the DocuSign first (Signing section)' : '')} onClick={() => setEmailing('email')}><Mail />Email client</Button>)}
              {isAdmin && !filed && <Button disabled={!!active} onClick={openEntry}><Upload />Enter in UltraTax</Button>}
              {isAdmin && !filed && <Button variant="primary" onClick={markFiled}><Send />Mark as filed</Button>}
            </div>
          )}
        </div>
        {job && job.status !== 'done' && (
          <div className={`flex items-start gap-2 border-b px-5 py-3 text-sm ${job.status === 'error' ? 'border-red-100 bg-red-50 text-red-700' : 'border-zinc-100 bg-zinc-50 text-zinc-700'}`}>
            {job.status === 'error' ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> : <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />}
            <div className="min-w-0 flex-1">
              {job.status === 'waiting' && (agentSeen && Date.now() - new Date(agentSeen).getTime() < 120_000
                ? 'Waiting for the agent to pick this up…'
                : 'Waiting for the agent. It isn’t running right now. Start it on the admin computer with UltraTax open.')}
              {job.status === 'running' && (entryJob ? `${JOB_NAME[job.kind]}${job.ultratax_year ? ` (UltraTax ${job.ultratax_year})` : ''}… Please don’t touch the mouse or keyboard on the admin computer.` : `Pulling from UltraTax${job.ultratax_year ? ` ${job.ultratax_year}` : ''}… this takes a few seconds.`)}
              {job.status === 'error' && (
                <>
                  <p className={`whitespace-pre-wrap break-words ${showErr ? '' : 'line-clamp-2'}`}>{entryJob || job.error?.startsWith('The pull worked') ? job.error : `Pull failed: ${job.error}`}</p>
                  {(job.error?.length ?? 0) > 160 && (
                    <button onClick={() => setShowErr(!showErr)} className="mt-1 text-xs font-medium underline">{showErr ? 'Hide details' : 'Show details'}</button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
        <ol className="grid grid-cols-5">
          {STEPS.map((label, i) => (
            <li key={label} className="flex items-center gap-3 border-r border-zinc-100 px-5 py-4 last:border-r-0">
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${stepAt[i] ? 'bg-zinc-900 text-white' : 'border border-zinc-300 text-zinc-400'}`}>
                {stepAt[i] ? <Check className="h-3.5 w-3.5" /> : i + 1}
              </span>
              <div className="min-w-0">
                <div className={`truncate text-sm font-medium ${stepAt[i] ? 'text-zinc-900' : 'text-zinc-400'}`}>{label}</div>
                <div className="h-4 truncate text-xs text-zinc-500">{stepAt[i] ? dateTime(stepAt[i]) : ''}</div>
              </div>
            </li>
          ))}
        </ol>
      </Card>

      {(flags.some((x) => !sentToUT(x)) || stale) && (
        <section>
          <SectionTitle>Checks {openBlocking.length + (stale ? 1 : 0) > 0 && <Badge tone="amber">{openBlocking.length + (stale ? 1 : 0)} open</Badge>}</SectionTitle>
          <Card>
            <ul className="divide-y divide-zinc-100">
              {stale && (
                <li className="flex min-h-14 items-center gap-3 px-5 py-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                  <div className="flex-1 text-sm">Entered in UltraTax on {date(f.ultratax_entered_at)} and not filed yet, so the date filed in UltraTax is old.<div className="mt-0.5 text-xs text-zinc-500">{hints.stale_entry ?? 'Fix: press Enter in UltraTax'}</div></div>
                </li>
              )}
              {flags.filter((x) => !sentToUT(x)).map((x) => {
                // Fix in UT: only what the admin marks goes to the agent at the next Enter in UltraTax (suppress box + withdrawal on, or the agreed date)
                const l = lineOf(x)
                const sup = x.check_code === 'not_efw' ? (l?.efile_suppressed ? 'efile' : 'payment') : x.check_code === 'final_efw' ? 'payment' : null
                const isDate = x.check_code === 'final_date' || x.check_code === 'date_past'
                // one flag for a federal ELF box that controls several departments (suppress → unchecked, required like ELF 49 → checked)
                const isBox = x.check_code === 'efile_box'
                // extension vs last year's return / minimum payment: the preparer can approve it (e.g. not extending NJ this year)
                const pyCheck = x.check_code.startsWith('py_') || ['ext_min_payment', 'nj_80', 'nj_elf_suppressed'].includes(x.check_code)
                // a payment date: the agreed date while it's still ahead, else the next business day (no email to the client)
                const dateFixable = isDate && l?.method === 'efw' && !l.manual_entry
                const pending = (!!sup && !!l?.efw_on_requested_at) || (isDate && !!l?.date_fix_requested_at) || (isBox && !!f.box_fix_requests?.some((b) => b.box === x.box))
                const hint = pending ? 'Will be fixed in UltraTax'
                  : isBox && x.box_kind === 'manual' ? 'Ask the preparer: approved, or fix in UltraTax by hand'
                  : sup || isBox ? 'Ask the preparer: approved, or Fix in UT'
                  : hints[x.check_code] ? hints[x.check_code]
                    : fixHint(x.check_code, l)
                return (
                  <li key={x.id} className="flex min-h-14 items-center gap-3 px-5 py-2">
                    {x.status !== 'open' || pending ? <Check className={`h-4 w-4 shrink-0 ${pending ? 'text-blue-600' : 'text-emerald-600'}`} /> : <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />}
                    <div className="min-w-0 flex-1 text-sm"><div className="truncate" title={x.message}>{x.message}</div>{x.status === 'open' && <div className="mt-0.5 truncate text-xs text-zinc-500">{hint}</div>}</div>
                    {x.status === 'open'
                      ? isAdmin && (
                        <div className="flex shrink-0 gap-2">
                          {x.check_code === 'state_bank' && !['NYS', 'NYC', 'NJ'].includes(l?.department ?? '') && <Button onClick={() => stateBankEntered(x)}>Entered</Button>}
                          {pending
                            ? <Button onClick={() => (isDate ? dateFix(x, false) : isBox ? boxFix(x, false) : turnOn(x, false))}>Undo</Button>
                            : <>
                              {(sup || isBox || pyCheck) && <Button onClick={() => approveFlag(x)}>Preparer approved</Button>}
                              {isBox && x.box_kind !== 'manual' && <Button onClick={() => boxFix(x, true)}>Fix in UT</Button>}
                              {x.check_code === 'final_date' && <Button onClick={() => skipFlag(x)}>Skip</Button>}
                              {sup && <Button onClick={() => turnOn(x, true)}>Fix in UT</Button>}
                              {dateFixable && <Button onClick={() => dateFix(x, true)}>Fix in UT</Button>}
                            </>}
                        </div>
                      )
                      : <span className="text-sm text-zinc-500">{x.check_code === 'final_date' ? 'Skipped' : 'Approved'} by {x.preparer_name} · {date(x.approved_at)}</span>}
                  </li>
                )
              })}
            </ul>
          </Card>
        </section>
      )}

      {banks.length > 0 && (
        <section>
          <SectionTitle>Bank accounts in UltraTax</SectionTitle>
          <Card>
            <Table cols={[['Department', '160px'], ['Screen', '140px'], ['Routing'], ['Account'], ['Type', '110px']]}>
              {banks.map((b) => (
                <Tr key={b.id}>
                  <Td className="font-medium">{b.department === 'NY' && ['1065', '1120', '1120-S'].includes(f.entities.return_type ?? '') ? 'NY State + NYC' : b.department}</Td>
                  <Td className="text-zinc-600">{b.screen}</Td>
                  <Td><BankReveal kind="filing_bank" id={b.id} field="routing" /></Td>
                  <Td><BankReveal kind="filing_bank" id={b.id} field="account" last4={b.last4} /></Td>
                  <Td className="text-zinc-600 first-letter:uppercase">{b.account_type ?? '—'}</Td>
                </Tr>
              ))}
            </Table>
          </Card>
        </section>
      )}

      <section>
        <SectionTitle right={
          <button onClick={isAdmin ? toggleAuto : undefined} disabled={!isAdmin} title="One email for the whole return, 3 days before the payments. “Did it go through” a week after is always sent."
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-zinc-300 bg-white px-3 text-sm font-medium hover:bg-zinc-50 disabled:cursor-default">
            <span className={`relative h-5 w-9 rounded-full transition-colors ${f.auto_emails ? 'bg-zinc-900' : 'bg-zinc-300'}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${f.auto_emails ? 'left-[18px]' : 'left-0.5'}`} />
            </span>
            Reminder 3 days before {f.auto_emails ? 'on' : 'off'}
          </button>
        }>Payments</SectionTitle>
        <Card>
          {!payments.length ? <Empty title="No payments yet">They show here after the first pull from UltraTax.</Empty> : (
            <Table cols={[['Department'], ['Amount', '130px', 'right'], ['Method', '130px'], ['Bank', '270px'], ['Date', '150px'], ['Client', '120px'], ['Payment', '190px']]}>
              {payments.map((l) => (
                <Tr key={l.id} className="h-16">
                  <Td><div className="truncate font-medium">{l.department}</div><Sub>{l.manual_entry ? 'Entered by hand' : l.tax_type}{l.owner ? ` · ${l.owner === 'T' ? 'Taxpayer' : 'Spouse'}` : ''}</Sub></Td>
                  <Td right className="font-medium tabular-nums">{money(l.amount)}</Td>
                  <Td>{l.method === 'efw' || l.manual_entry ? method(l.method) : <Badge tone="red">{method(l.method)}</Badge>}</Td>
                  <Td className="text-xs">
                    {l.bank_last4 ? <><div><BankReveal kind="payment_line" id={l.id} field="routing" label="Routing" /></div><div><BankReveal kind="payment_line" id={l.id} field="account" last4={l.bank_last4} label="Account" /></div></> : '—'}
                    <NewBank l={l} />
                  </Td>
                  <Td className="tabular-nums">{date(l.payment_date)}{l.date_from_due && <div className="text-[11px] text-zinc-500">(due date - blank in UltraTax)</div>}</Td>
                  <Td>{clientResponse(l, isCh(l))}</Td>
                  <Td>{paymentStatus(l)}{autoNote(l) && <div className="mt-1 truncate text-[11px] text-zinc-500" title={autoNote(l) ?? ''}>{autoNote(l)}</div>}</Td>
                </Tr>
              ))}
            </Table>
          )}
        </Card>
        <OtherStates filingId={filingId} entityId={f.entities.id} rows={others} lines={f.payment_lines} isAdmin={isAdmin && !filed} onChanged={load} />
      </section>

      {refunds.length > 0 && (
        <section>
          <SectionTitle>Refunds</SectionTitle>
          <Card>
            <Table cols={[['Department', '30%'], ['Amount', '140px', 'right'], ['Deposit account'], ['Client', '140px']]}>
              {refunds.map((l) => (
                <Tr key={l.id}>
                  <Td><div className="truncate font-medium">{l.department}</div><Sub>{l.tax_type}</Sub></Td>
                  <Td right className="font-medium tabular-nums text-emerald-700">{money(l.amount)}</Td>
                  <Td className="text-xs">{l.bank_last4 ? <BankReveal kind="payment_line" id={l.id} field="account" last4={l.bank_last4} /> : '—'}<NewBank l={l} /></Td>
                  <Td>{clientResponse(l, isCh(l))}</Td>
                </Tr>
              ))}
            </Table>
          </Card>
        </section>
      )}

      <ClientLink filingId={filingId} filed={filed} isAdmin={canEmail} refreshKey={log} onChanged={load} />

      {signs(f) && <SigningSection filingId={filingId} signStatus={f.sign_status} signedAt={f.signed_at} signError={f.sign_error} canEdit={isAdmin && !filed}
        onRemove={f.stage === 'extension' ? () => setSignNeeded(false) : undefined} onChanged={load} />}
      {/* an extension: no DocuSign unless the admin adds one */}
      {!signs(f) && isAdmin && !filed && !f.email_sent_at && (
        <div className="flex justify-end"><Button onClick={() => setSignNeeded(true)}>+ Add DocuSign</Button></div>
      )}

      <section>
        <SectionTitle right={isAdmin && /^TEST[0-9A-Z]+$/.test(f.entities.client_id ?? '') ? <Button disabled={!!active} onClick={restartTest}>Restart test</Button> : undefined}>Activity</SectionTitle>
        <Card>
          {!log.length ? <Empty title="No activity yet" /> : (
            <Table cols={[['When', '170px'], ['What'], ['Who', '160px']]}>
              {mergeLog(log).map((x) => (
                <Tr key={x.id}>
                  <Td className="text-zinc-500">{dateTime(x.created_at)}</Td>
                  <Td><span>{actionLabel(x.action)}</span>{detailText(x.details) && <span className="ml-2 text-zinc-400">{detailText(x.details)}</span>}</Td>
                  <Td className="text-zinc-500">{who(x.profiles?.email)}</Td>
                </Tr>
              ))}
            </Table>
          )}
        </Card>
      </section>
    </div>
  )
}

// "Use UltraTax 2026?" with the year preselected and a switch to the other year
function UtYearPick({ year, onChange }: { year: 2025 | 2026; onChange: (y: 2025 | 2026) => void }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-4 rounded-lg border border-zinc-200 px-4 py-3">
      <span className="text-sm font-medium">Use UltraTax {year}?</span>
      <div className="flex rounded-lg border border-zinc-300 p-0.5">
        {([2025, 2026] as const).map((y) => (
          <button key={y} type="button" onClick={() => onChange(y)}
            className={`h-8 rounded-md px-3 text-sm ${year === y ? 'bg-zinc-900 font-medium text-white' : 'text-zinc-600 hover:bg-zinc-100'}`}>{y}</button>
        ))}
      </div>
    </div>
  )
}
