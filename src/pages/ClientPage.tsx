import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { Check, FileSignature, Loader2 } from 'lucide-react'
import { supabase } from '../lib/supabase'

// Public page the client opens from the email. No login: the link token is the key.
type Line = {
  id: string; department: string; tax_type: string; owner?: string | null; direction: 'due' | 'refund'; amount: number; method: string | null
  last4: string | null; payment_date: string | null; response: string; new_method: string | null; new_last4: string | null; paid: string | null; locked?: boolean
}
type SavedBank = { id: string; last4: string; type: string }
type Data = {
  state: 'open' | 'used' | 'expired' | 'cancelled' | 'filed' | 'not_found'; purpose: 'review' | 'paid_check'; client: string; return_type: string | null
  tax_year: number; stage: string; update?: boolean; lines: Line[]; banks?: SavedBank[]
  sign_status?: string; signed_at?: string | null; sign_needed?: boolean; docs?: { name: string; kind: 'return' | 'authorization' }[]
}
type Answer = {
  action?: 'confirm' | 'modify'; method: 'efw' | 'credit_card' | 'check' | ''
  bank_id?: string; bank_last4?: string // a saved account picked by its last 4
  routing: string; routing2: string; account: string; account2: string; account_type: 'checking' | 'savings'
}

const DEPT: Record<string, string> = { IRS: 'IRS (federal)', NYS: 'New York State', NYC: 'New York City', NJ: 'New Jersey' }
const PAY_LINK: Record<string, string> = {
  IRS: 'https://www.irs.gov/payments', NYS: 'https://www.tax.ny.gov/pay/',
  NYC: 'https://www.nyc.gov/site/finance/pay-now/pay.page', NJ: 'https://www.nj.gov/treasury/taxation/payments-notices.shtml',
}
const money = (n: number) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmt = (d: string | null) => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''
const short = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const METHOD: Record<string, string> = { efw: 'Direct debit', credit_card: 'Credit card', check: 'Check', voucher: 'Check' }
const blank = (): Answer => ({ method: 'efw', routing: '', routing2: '', account: '', account2: '', account_type: 'checking' })

function validRouting(r: string) {
  if (!/^\d{9}$/.test(r)) return false
  const d = r.split('').map(Number)
  return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 === 0
}
function problem(a: Answer | undefined): string | null {
  // nothing chosen = the payment stays as shown (confirmed)
  if (!a?.action || a.action === 'confirm') return null
  if (!a.method) return 'Choose credit card or check'
  if (a.method !== 'efw') return null
  if (a.bank_id) return null
  if (!validRouting(a.routing)) return 'Enter a valid 9-digit routing number'
  if (a.routing !== a.routing2) return 'The routing numbers don’t match'
  if (!/^\d{4,17}$/.test(a.account)) return 'Enter the account number (digits only)'
  if (a.account !== a.account2) return 'The account numbers don’t match'
  return null
}

const Shell = ({ children, wide }: { children: ReactNode; wide?: boolean }) => (
  <div className="min-h-screen bg-zinc-50">
    <header className="border-b border-zinc-200 bg-white"><div className={`mx-auto flex h-16 items-center px-5 text-[15px] font-semibold ${wide ? 'max-w-3xl' : 'max-w-2xl'}`}>Schapira CPA, P.C.</div></header>
    <main className={`mx-auto px-5 py-8 ${wide ? 'max-w-3xl' : 'max-w-2xl'}`}>{children}</main>
  </div>
)
const Note = ({ title, children }: { title: string; children?: ReactNode }) => (
  <Shell><div className="rounded-xl border border-zinc-200 bg-white p-8 text-center"><h1 className="text-xl font-semibold">{title}</h1>{children && <p className="mt-2 text-zinc-600">{children}</p>}</div></Shell>
)
const Choice = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick} className={`h-11 flex-1 rounded-lg border text-sm font-medium ${on ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50'}`}>{children}</button>
)
// embed: the bulk page shows one filing's payments (mode 'payments') or signs it (mode 'sign') with this same code
export type Embed = { token: string; mode: 'payments' | 'sign'; back: string; register?: (fn: () => Promise<boolean>) => void; onDone?: () => void }
export function ClientPage({ embed }: { embed?: Embed } = {}) {
  const params = useParams()
  const token = embed?.token ?? params.token
  const [d, setD] = useState<Data | null>(null)
  const [ans, setAns] = useState<Record<string, Answer>>({})
  const [paid, setPaid] = useState<Record<string, boolean>>({})
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [tab, setTab] = useState<1 | 2>(1)
  const [editing, setEditing] = useState<string | null>(null)
  const [otherAcct, setOtherAcct] = useState<string | null>(null) // row whose "different account" choice is open

  useEffect(() => { if (token) supabase.rpc('portal_opened', { p_token: token }).then(() => {}) }, [token])
  const load = () => supabase.rpc('portal_get', { p_token: token }).then(({ data, error }) => setD(error ? { state: 'not_found' } as Data : data as Data))
  // signing: DocuSign's page, then back here (?signed=1&event=...)
  const [signing, setSigning] = useState(false)
  const [signMsg, setSignMsg] = useState<string | null>(null)
  const callDs = async (body: object) => {
    const { data, error } = await supabase.functions.invoke('ds', { body })
    if (error) {
      let msg = error.message
      try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg } catch { /* keep */ }
      throw new Error(msg)
    }
    return data
  }
  // focused view: DocuSign's signing inside this page (DocuSign JS); if it can't load, DocuSign's own page
  const [focused, setFocused] = useState(false)
  // who signs: from DocuSign once the envelope exists; before that from the name ("KLEIN, SHIMON & YIDES" = two)
  const [signers, setSigners] = useState<{ id: string; name: string; signed: boolean }[]>([])
  const loadSigners = () => callDs({ action: 'signers', token }).then((r) => { setSigners(r.signers ?? []); if (r.status === 'signed') load() }).catch(() => {})
  useEffect(() => { if (tab === 2 && d && 'sign_status' in d && ['ready', 'sent'].includes(d.sign_status ?? '')) loadSigners() }, [tab, d && 'sign_status' in d ? d.sign_status : null]) // eslint-disable-line react-hooks/exhaustive-deps
  // after DocuSign: the DocuSign box goes away at once; a short "saving" until the status is back
  const [finishing, setFinishing] = useState(false)
  const afterSigning = (ev?: string) => {
    setFocused(false); setSigning(false); setFinishing(true)
    if (ev === 'decline') setSignMsg('You declined to sign. If this was a mistake, please call our office.')
    else if (ev && ev !== 'signing_complete' && ev !== 'viewing_complete') setSignMsg('Signing wasn’t finished. You can start again when you’re ready.')
    callDs({ action: 'returned', token }).catch(() => {}).then(() => Promise.all([load(), loadSigners()])).finally(() => { setFinishing(false); embed?.onDone?.() })
  }
  const loadDsJs = () => new Promise<void>((ok, bad) => {
    const w = window as unknown as { DocuSign?: unknown }
    if (w.DocuSign) return ok()
    const sc = document.createElement('script'); sc.src = 'https://js.docusign.com/bundle.js'
    sc.onload = () => ok(); sc.onerror = () => bad(new Error('DocuSign JS did not load'))
    document.head.appendChild(sc)
  })
  const startSigning = async (who?: string) => {
    setSigning(true); setSignMsg(null)
    let r: { url: string; ik: string }
    try { r = await callDs({ action: 'start', token, who, ...(embed ? { back: embed.back } : {}) }) } catch (e) { setSignMsg((e as Error).message); setSigning(false); return }
    try {
      await loadDsJs()
      type Signing = { on: (ev: string, fn: (e: { type?: string; sessionEndType?: string }) => void) => void; mount: (sel: string) => void }
      const DS = (window as unknown as { DocuSign: { loadDocuSign: (ik: string) => Promise<{ signing: (o: object) => Signing }> } }).DocuSign
      const docusign = await DS.loadDocuSign(r.ik)
      const signing = docusign.signing({
        url: r.url, displayFormat: 'focused',
        style: {
          branding: { primaryButton: { backgroundColor: '#18181b', color: '#ffffff' } },
          signingNavigationButton: { finishText: 'Finish', position: 'bottom-center' },
        },
      })
      signing.on('sessionEnd', (e) => afterSigning(e.sessionEndType ?? e.type))
      setFocused(true)
      requestAnimationFrame(() => signing.mount('#ds-agreement'))
    } catch {
      window.location.href = r.url
    }
  }
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    if (embed || !q.get('signed')) return
    const ev = q.get('event')
    window.history.replaceState(null, '', window.location.pathname)
    setTab(2)
    afterSigning(ev ?? undefined)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [token]) // eslint-disable-line react-hooks/exhaustive-deps
  // bulk page, Sign: DocuSign opens right away
  const started = useRef(false)
  useEffect(() => { if (embed?.mode === 'sign' && d && !started.current) { started.current = true; startSigning() } }, [d]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!d) return <Shell><div className="flex justify-center py-20 text-zinc-400"><Loader2 className="h-6 w-6 animate-spin" /></div></Shell>
  if (d.state === 'not_found') return <Note title="This link isn’t valid">Please check the link in your email, or call our office.</Note>
  if (d.purpose === 'paid_check' && done) return <Note title="Thank you">We received your answers. If anything changes, just reply to our email.</Note>
  if (d.purpose === 'paid_check' && d.state === 'used') return <Note title="Thank you, we already have your answers">If something changed, please reply to our email or call our office.</Note>
  if (d.state === 'filed') return <Note title="This return was already filed">If something is wrong, please call our office.</Note>
  if (d.state === 'cancelled') return <Note title="This link is no longer active">Please call our office or reply to our email.</Note>
  if (d.state === 'expired') return <Note title="This link has expired">Please call our office or reply to our email.</Note>

  // update link: only the new / changed payments are open; the ones already answered are shown, not asked again
  const lines = d.lines.filter((l) => !l.locked)
  const answered = d.lines.filter((l) => l.locked)
  const what = d.stage === 'extension' ? `${d.tax_year} tax extension` : `${d.tax_year} tax return`
  // payments to the same state use one bank in UltraTax (1065 / 1120 / 1120-S: NY State + NYC together), so a new bank on one is used for all
  const nyOne = ['1065', '1120', '1120-S'].includes(d.return_type ?? '')
  // an individual return pays NY State and NYC together (one New York State line)
  const indiv = ['1040', '1040-X', '1040-SR'].includes(d.return_type ?? '')
  const auth = (l: Line) => (indiv && l.department === 'NYC' ? 'NYS' : l.department)
  const group = (l: Line) => (nyOne && (l.department === 'NYS' || l.department === 'NYC') ? 'NY' : auth(l)) + (l.owner ? `|${l.owner}` : '')
  const banked = (l: Line) => l.method === 'efw' || l.direction === 'refund'
  const groupSize = (l: Line) => lines.filter((o) => group(o) === group(l) && banked(o)).length
  const GROUP_NAME: Record<string, string> = { NY: 'New York State and New York City', NJ: 'New Jersey', NYS: 'New York State', NYC: 'New York City', IRS: 'IRS' }
  // a payment in the same group was already answered with a bank: this one uses that bank too, it can't get a different one
  const fixedBank = (l: Line): string | null => {
    const o = answered.find((x) => group(x) === group(l) && (x.response === 'modified' ? x.new_method === 'efw' : banked(x)))
    return o ? (o.response === 'modified' ? o.new_last4 : o.last4) : null
  }
  if (d.purpose === 'paid_check') {
    // one card per bank debit: on an individual return NY State + NYC are one debit; every other payment is its own
    const cards: { key: string; ids: string[]; l: Line; amount: number }[] = []
    for (const l of d.lines) {
      const key = indiv && (l.department === 'NYS' || l.department === 'NYC') ? `NYS|${l.payment_date ?? ''}|${l.owner ?? ''}` : l.id
      const c = cards.find((x) => x.key === key)
      if (c) { c.ids.push(l.id); c.amount += Number(l.amount) } else cards.push({ key, ids: [l.id], l, amount: Number(l.amount) })
    }
    const all = d.lines.every((l) => paid[l.id] !== undefined)
    const set = (ids: string[], v: boolean) => setPaid({ ...paid, ...Object.fromEntries(ids.map((id) => [id, v])) })
    const submit = async () => {
      setTried(true); if (!all) return
      setBusy(true); setErr(null)
      const { error } = await supabase.rpc('portal_paid', { p_token: token, p_answers: d.lines.map((l) => ({ id: l.id, paid: paid[l.id] })) })
      setBusy(false); if (error) setErr(error.message); else setDone(true)
    }
    return (
      <Shell>
        <h1 className="text-2xl font-semibold">Did your tax payments go through?</h1>
        <p className="mt-2 text-zinc-600">{d.client} · {what}</p>
        <div className="mt-6 flex justify-end"><button onClick={() => setPaid(Object.fromEntries(d.lines.map((l) => [l.id, true])))} className="text-sm font-medium underline">All were paid</button></div>
        <div className="mt-3 space-y-3">
          {cards.map((c) => {
            const v = paid[c.ids[0]], dep = auth(c.l)
            return (
              <div key={c.key} className={`rounded-xl border bg-white p-5 ${tried && v === undefined ? 'border-red-300' : 'border-zinc-200'}`}>
                <div className="flex items-baseline justify-between gap-4"><div><div className="font-semibold">{DEPT[dep] ?? dep}</div><div className="text-sm text-zinc-500">{c.ids.length > 1 ? 'One payment' : c.l.tax_type}{c.l.payment_date ? ` · ${fmt(c.l.payment_date)}` : ''}</div></div><div className="text-lg font-semibold tabular-nums">{money(c.amount)}</div></div>
                <div className="mt-4 flex gap-2"><Choice on={v === true} onClick={() => set(c.ids, true)}>Paid</Choice><Choice on={v === false} onClick={() => set(c.ids, false)}>Not paid</Choice></div>
                {v === false && <p className="mt-3 text-sm text-zinc-600">Thanks for telling us. We’ll contact you about it. You can pay here: <a className="underline" href={PAY_LINK[dep]} target="_blank" rel="noreferrer">{PAY_LINK[dep]}</a></p>}
              </div>
            )
          })}
        </div>
        {err && <p className="mt-4 text-sm text-red-600">{err}</p>}
        {tried && !all && <p className="mt-4 text-sm text-red-600">Please answer every payment.</p>}
        <button onClick={submit} disabled={busy} className="mt-6 h-12 w-full rounded-lg bg-zinc-900 text-base font-semibold text-white hover:bg-zinc-800 disabled:opacity-50">{busy ? 'Sending…' : 'Send answers'}</button>
      </Shell>
    )
  }

  // ---- Review portal: Task 1 payments, Task 2 signatures, one panel ----
  const paymentsDone = d.state === 'used' || done || !lines.length
  // only the forms to sign (the return itself goes by email)
  const docs = (d.docs ?? []).filter((x) => x.kind === 'authorization')
  const cap = (w: string) => w.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase())
  const joint = d.client.match(/^\s*([^,]+),\s*([^&]+?)\s*&\s*(.+?)\s*$/)
  const people = signers.length ? signers
    : joint ? [{ id: '1', name: `${cap(joint[2])} ${cap(joint[1])}`, signed: false }, { id: '2', name: `${cap(joint[3])} ${cap(joint[1])}`, signed: false }]
    : [{ id: '1', name: d.client, signed: false }]
  const next = people.find((p) => !p.signed)
  // an extension has nothing to sign, unless a DocuSign was added to it
  const nothingToSign = !(d.sign_needed ?? d.stage === 'return')
  const signDone = d.sign_status === 'signed' || nothingToSign
  const doneCount = (paymentsDone ? 1 : 0) + (signDone ? 1 : 0)
  const bankOf = (l: Line) => fixedBank(l) ?? l.last4

  // one row per tax authority: payments to the same place, same way, same day are shown together (NJ fee + NJ tax = one line)
  type Row = { key: string; ids: string[]; l: Line; amount: number }
  const combine = (ls: Line[]) => {
    const rows: Row[] = []
    for (const l of ls) {
      const key = [auth(l), l.owner ?? '', l.direction, l.method === 'efw' || l.direction === 'refund' ? 'bank' + (bankOf(l) ?? '') : 'self', l.payment_date ?? ''].join('|')
      const r = rows.find((x) => x.key === key)
      if (r) { r.ids.push(l.id); r.amount += Number(l.amount) } else rows.push({ key, ids: [l.id], l, amount: Number(l.amount) })
    }
    return rows
  }
  const ORDER = ['IRS', 'NYS', 'NYC', 'NJ']
  const rank = (r: { l: Line }) => (ORDER.indexOf(auth(r.l)) + 1 || 9) * 10 + (r.l.direction === 'refund' ? 5 : 0)
  const rows = combine(lines).sort((a, b) => rank(a) - rank(b))
  // taxpayer / spouse only when the same department has payments for both
  const both = (l: Line) => !!l.owner && lines.some((o) => auth(o) === auth(l) && o.owner && o.owner !== l.owner)
  const name = (l: Line) => (DEPT[auth(l)] ?? auth(l)).replace(' (federal)', '') + (both(l) ? (l.owner === 'T' ? ' (taxpayer)' : ' (spouse)') : '')

  // what the client picked for a row: keep / a saved account / a new account / card / check
  type Pick = 'keep' | 'new' | 'credit_card' | 'check' | `bank:${string}`
  const pickOf = (r: Row): Pick => {
    const a = ans[r.ids[0]]
    if (!a || a.action !== 'modify') return 'keep'
    if (a.method === 'efw') return a.bank_id ? `bank:${a.bank_id}` : 'new'
    return a.method === 'credit_card' ? 'credit_card' : 'check'
  }
  const choose = (r: Row, p: Pick) => {
    const base = ans[r.ids[0]] ?? blank()
    const a: Answer = p === 'keep' ? { ...blank() }
      : p === 'new' ? { ...base, action: 'modify', method: 'efw', bank_id: undefined, bank_last4: undefined }
        : p.startsWith('bank:') ? { ...base, action: 'modify', method: 'efw', bank_id: p.slice(5), bank_last4: (d.banks ?? []).find((b) => b.id === p.slice(5))?.last4 }
          : { ...base, action: 'modify', method: p as 'credit_card' | 'check', bank_id: undefined }
    const next = { ...ans }
    for (const id of r.ids) next[id] = { ...a }
    // payments to the same state use one bank account: a new account on one applies to all of them
    if (a.method === 'efw' && a.action === 'modify')
      for (const o of lines) if (group(o) === group(r.l) && banked(o)) next[o.id] = { ...a }
    if (p === 'keep') for (const id of r.ids) delete next[id]
    setAns(next)
  }
  const typeIn = (r: Row, p: Partial<Answer>) => {
    const a = { ...(ans[r.ids[0]] ?? blank()), ...p }
    const next = { ...ans }
    for (const o of lines) if (r.ids.includes(o.id) || (group(o) === group(r.l) && banked(o) && next[o.id]?.method === 'efw' && !next[o.id]?.bank_id)) next[o.id] = { ...a }
    setAns(next)
  }

  const submit = async (all: 'confirm' | 'answers'): Promise<boolean> => {
    setTried(true)
    if (all === 'answers' && lines.some((l) => problem(ans[l.id]))) return false
    setBusy(true); setErr(null)
    const answers = lines.map((l) => {
      const a = all === 'confirm' ? undefined : ans[l.id]
      return !a || a.action !== 'modify' ? { id: l.id, action: 'confirm' }
        : a.method === 'efw' && a.bank_id ? { id: l.id, action: 'modify', method: 'efw', bank_id: a.bank_id }
          : { id: l.id, action: 'modify', method: a.method, ...(a.method === 'efw' ? { routing: a.routing, account: a.account, account_type: a.account_type } : {}) }
    })
    const { error } = await supabase.rpc('portal_submit', { p_token: token, p_answers: answers })
    setBusy(false)
    if (error) { setErr(error.message); return false }
    setDone(true); setEditing(null); if (!embed) setTab(2); load()
    return true
  }
  // the bulk page's one button confirms every filing: it calls this filing's submit
  embed?.register?.(() => submit('answers'))
  const bad = rows.filter((r) => problem(ans[r.ids[0]])).length

  // how a payment is paid, in a few words (after a change: the new way)
  const howNow = (r: Row) => {
    const l = r.l
    if (l.direction === 'refund') return l.last4 ? `Refund to ••${l.last4}` : 'Refund by check'
    return l.method === 'efw' ? `Account ••${bankOf(l) ?? '—'}` : 'You pay it'
  }
  const howNew = (r: Row) => {
    const a = ans[r.ids[0]]; const p = pickOf(r)
    if (p === 'credit_card') return 'Credit card'
    if (p === 'check') return 'Check'
    const last4 = a?.bank_last4 ?? (a?.account && a.account.length >= 4 ? a.account.slice(-4) : null)
    return `${r.l.direction === 'refund' ? 'Refund to ' : 'Account '}${last4 ? '••' + last4 : '(new)'}`
  }
  const small = 'h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-[15px] tabular-nums focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900'

  // the change panel under one payment: tap an option and it's done (a new account asks for the numbers)
  const editor = (r: Row) => {
    const l = r.l; const refund = l.direction === 'refund'; const p = pickOf(r); const a = ans[r.ids[0]] ?? blank()
    const fixed = fixedBank(l)
    const saved = fixed ? [] : (d.banks ?? []).filter((b) => b.last4 !== bankOf(l))
    // a new account typed for another payment on this page: offered here too, no need to type it again
    const typed = fixed ? [] : rows.filter((o) => o.key !== r.key && pickOf(o) === 'new' && !problem(ans[o.ids[0]]))
      .map((o) => ans[o.ids[0]]!).filter((x, i, all) => all.findIndex((y) => y.routing === x.routing && y.account === x.account) === i)
      .filter((x) => !saved.some((b) => b.last4 === x.account.slice(-4)) && x.account.slice(-4) !== bankOf(l))
    const useTyped = (x: Answer) => {
      const a2: Answer = { ...blank(), action: 'modify', method: 'efw', routing: x.routing, routing2: x.routing, account: x.account, account2: x.account, account_type: x.account_type }
      const next = { ...ans }
      for (const o of lines) if (r.ids.includes(o.id) || (group(o) === group(r.l) && banked(o))) next[o.id] = { ...a2 }
      setAns(next); setOtherAcct(null); setEditing(null)
    }
    const opt = (value: Pick, label: string, close = true) => (
      <button key={value} type="button" onClick={() => { choose(r, value); setOtherAcct(null); if (close) setEditing(null) }}
        className={`inline-flex h-10 items-center gap-2.5 rounded-lg border px-4 text-[15px] ${p === value ? 'border-zinc-900 bg-white font-medium' : 'border-zinc-200 bg-white hover:border-zinc-400'}`}>
        <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${p === value ? 'border-zinc-900' : 'border-zinc-300'}`}>{p === value && <span className="h-2 w-2 rounded-full bg-zinc-900" />}</span>
        {label}
      </button>
    )
    const newOk = p === 'new' && !problem(a)
    const on = !fixed && (p === 'new' || p.startsWith('bank:') || otherAcct === r.key)
    const pill = (sel: boolean, label: string, click: () => void) => (
      <button key={label} type="button" onClick={click}
        className={`inline-flex h-10 items-center gap-2.5 rounded-lg border px-4 text-[15px] ${sel ? 'border-zinc-900 bg-white font-medium' : 'border-zinc-200 bg-white hover:border-zinc-400'}`}>
        <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${sel ? 'border-zinc-900' : 'border-zinc-300'}`}>{sel && <span className="h-2 w-2 rounded-full bg-zinc-900" />}</span>
        {label}
      </button>
    )
    return (
      <div className="space-y-3 rounded-xl bg-zinc-50 p-3">
        <div className="flex flex-wrap gap-2">
          {!fixed && pill(on, refund ? 'Refund to a different account' : 'Use a different account', () => { setOtherAcct(r.key); if (!saved.length && !typed.length) choose(r, 'new') })}
          {!refund && opt('credit_card', 'Credit card')}
          {!refund && opt('check', 'Check')}
        </div>
        {on && (
          <div className={`grid gap-2 ${p === 'new' ? 'max-w-2xl sm:grid-cols-2' : 'max-w-sm'}`}>
            {(saved.length > 0 || typed.length > 0) && (
              <select className={small} value={p.startsWith('bank:') ? p.slice(5) : p === 'new' ? 'new' : ''}
                onChange={(e) => { const v = e.target.value
                  if (v.startsWith('typed:')) { const x = typed[Number(v.slice(6))]; if (x) useTyped(x) }
                  else if (v === 'new') choose(r, 'new'); else if (v) { choose(r, `bank:${v}`); setOtherAcct(null); setEditing(null) } }}>
                <option value="" disabled>Choose an account</option>
                {saved.map((b) => <option key={b.id} value={b.id}>Account ••{b.last4}{b.type === 'savings' ? ' (savings)' : ''}</option>)}
                {typed.map((x, i) => <option key={'t' + i} value={`typed:${i}`}>Account ••{x.account.slice(-4)}{x.account_type === 'savings' ? ' (savings)' : ''} (entered above)</option>)}
                <option value="new">+ Add a new account</option>
              </select>
            )}
            {p === 'new' && (
              <>
                {(saved.length > 0 || typed.length > 0) && <div className="hidden sm:block" />}
                <input className={small} placeholder="Routing number" inputMode="numeric" autoComplete="off" maxLength={9} value={a.routing} onChange={(e) => typeIn(r, { routing: e.target.value.replace(/\D/g, ''), routing2: e.target.value.replace(/\D/g, '') })} />
                <div className="flex gap-2">
                  {(['checking', 'savings'] as const).map((t) => (
                    <button key={t} type="button" onClick={() => typeIn(r, { account_type: t })} className={`h-11 flex-1 rounded-lg border text-sm capitalize ${a.account_type === t ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 bg-white'}`}>{t}</button>
                  ))}
                </div>
                <input className={small} placeholder="Account number" inputMode="numeric" autoComplete="off" maxLength={17} value={a.account} onChange={(e) => typeIn(r, { account: e.target.value.replace(/\D/g, '') })} />
                <input className={small} placeholder="Account number again" inputMode="numeric" autoComplete="off" maxLength={17} value={a.account2} onPaste={(e) => e.preventDefault()} onChange={(e) => typeIn(r, { account2: e.target.value.replace(/\D/g, '') })} />
                {(a.routing.length === 9 || a.account2.length > 0) && problem(a) && <p className="text-sm text-red-600 sm:col-span-2">{problem(a)}</p>}
                <button type="button" disabled={!newOk} onClick={() => { setOtherAcct(null); setEditing(null) }} className="h-11 w-full rounded-lg bg-zinc-900 text-[15px] font-medium text-white disabled:opacity-30">Save account</button>
              </>
            )}
          </div>
        )}
        {fixed && !refund && <p className="text-xs text-zinc-500">{GROUP_NAME[group(l).split('|')[0]] ?? l.department} uses the account you already gave us (••{fixed}).</p>}
        {p.startsWith('bank:') && groupSize(l) > 1 && <p className="text-xs text-zinc-500">All {GROUP_NAME[group(l).split('|')[0]] ?? l.department} payments use this account.</p>}
      </div>
    )
  }

  // one payment: name · date · how · amount · Change  (on a phone: name and how on the left, amount and date on the right)
  const row = (r: Row) => {
    const l = r.l; const p = pickOf(r); const open = editing === r.key
    const date = l.payment_date ? (l.method === 'efw' || l.direction === 'refund' ? short(l.payment_date) : `by ${short(l.payment_date)}`) : ''
    const how = p === 'keep' ? <span className="text-zinc-500">{howNow(r)}</span>
      : <span><span className="font-medium text-blue-700">{howNew(r)}</span> <button type="button" onClick={() => choose(r, 'keep')} className="ml-1 text-xs text-zinc-500 underline">undo</button></span>
    const err1 = tried && p !== 'keep' ? problem(ans[r.ids[0]]) : null
    return (
      <div key={r.key} className="py-3">
        {/* one fixed grid for every row on desktop, so the columns line up */}
        <div className="flex items-center gap-4 sm:grid sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.5fr)_8.5rem_72px] sm:gap-4">
          <div className="min-w-0 flex-1 sm:contents">
            <div className="text-[15px] text-zinc-900">{name(l)}</div>
            <div className="hidden text-sm text-zinc-500 sm:block">{date}</div>
            <div className="text-sm">{how}</div>
          </div>
          <div className="shrink-0 text-right">
            <div className={`text-[15px] font-semibold tabular-nums ${l.direction === 'refund' ? 'text-emerald-700' : 'text-zinc-900'}`}>{money(r.amount)}</div>
            <div className="text-sm text-zinc-500 sm:hidden">{date}</div>
          </div>
          {!(l.direction === 'refund' && fixedBank(l)) ? (
            <button type="button" onClick={() => { setEditing(open ? null : r.key); setOtherAcct(null) }} className="h-9 w-[72px] shrink-0 rounded-lg border border-zinc-300 text-sm font-medium text-zinc-800 hover:bg-zinc-50">{open ? 'Close' : 'Change'}</button>
          ) : <div className="hidden w-[72px] sm:block" />}
        </div>
        {err1 && !open && <p className="mt-1 text-sm text-red-600">{err1}</p>}
        {open && <div className="mt-3">{editor(r)}</div>}
      </div>
    )
  }

  if (embed?.mode === 'payments') return (
    <div>
      <div className="divide-y divide-zinc-100">{rows.map((r) => row(r))}</div>
      {tried && bad > 0 && <p className="mt-2 text-sm text-red-600">Please finish the new account details above.</p>}
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
    </div>
  )
  if (embed?.mode === 'sign') return (
    focused ? <div key="ds" id="ds-agreement" className="min-h-0 flex-1" style={{ minHeight: 520 }} />
      : <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-sm text-zinc-600">
          {signMsg ? <><p>{signMsg}</p><button onClick={() => embed.onDone?.()} className="mt-4 h-10 rounded-lg border border-zinc-300 px-4 font-medium text-zinc-800">Back to the list</button></>
            : <><Loader2 className="h-6 w-6 animate-spin text-zinc-400" /><p className="mt-3">{finishing ? 'Saving your signature…' : 'Opening DocuSign…'}</p></>}
        </div>
  )
  return (
    <Shell wide>
      <h1 className="text-xl font-semibold">{d.client}</h1>
      <p className="text-sm text-zinc-500">{what}</p>

      {/* slim tabs (none when there's nothing to sign: payments only) */}
      {!nothingToSign && <div className="mt-6 flex items-end justify-between border-b border-zinc-200">
        <div className="flex gap-6">
          {([[1, 'Payments', paymentsDone], [2, 'Signatures', signDone]] as const).map(([n, label, ok]) => (
            // signatures open only after the payments are confirmed
            <button key={n} type="button" onClick={() => setTab(n)} disabled={n === 2 && !paymentsDone} title={n === 2 && !paymentsDone ? 'Confirm your payments first' : undefined}
              className={`-mb-px flex items-center gap-2 border-b-2 pb-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:text-zinc-400 ${tab === n ? 'border-zinc-900 text-zinc-900' : 'border-transparent text-zinc-500 hover:text-zinc-800'}`}>
              <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] ${ok ? 'bg-emerald-600 text-white' : tab === n ? 'bg-zinc-900 text-white' : 'bg-zinc-200 text-zinc-600'}`}>{ok ? <Check className="h-3 w-3" /> : n}</span>
              {label}
            </button>
          ))}
        </div>
        <span className="pb-2.5 text-xs text-zinc-500">{doneCount} of 2 done</span>
      </div>}

      {/* one panel for both tabs: same size, so switching never moves the page */}
      <div className={`${nothingToSign ? 'mt-6' : 'mt-4'} flex h-[calc(100vh-15rem)] min-h-[460px] flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white sm:h-[560px]`}>
        {tab === 1 || !paymentsDone || nothingToSign ? (
          !lines.length && !answered.length ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <Check className="h-6 w-6 text-emerald-600" />
              <h2 className="mt-3 font-semibold">No payments are due</h2>
              <p className="mt-1 text-sm text-zinc-600">Nothing to check here.</p>
              {!nothingToSign && <button onClick={() => setTab(2)} className="mt-5 h-11 rounded-lg bg-zinc-900 px-6 text-sm font-semibold text-white">Continue to signatures</button>}
            </div>
          ) : paymentsDone ? (
            <>
              <div className="flex-1 overflow-y-auto px-6 py-5">
                <div className="flex items-center gap-2 font-semibold text-emerald-700"><Check className="h-5 w-5" />Thank you, your payments are confirmed.</div>
                <div className="mt-3 divide-y divide-zinc-100">
                  {combine(d.lines).map((r) => (
                    <div key={r.key} className="flex items-center gap-4 py-3">
                      <div className="min-w-0 flex-1 sm:grid sm:grid-cols-[1.3fr_1fr_1.6fr] sm:items-center sm:gap-4">
                        <div className="text-[15px]">{name(r.l)}</div>
                        <div className="hidden text-sm text-zinc-500 sm:block">{r.l.payment_date ? short(r.l.payment_date) : ''}</div>
                        <div className="text-sm text-zinc-500">{answerText(r.l)}</div>
                      </div>
                      {/* a fixed width, so the middle columns line up whatever the amount */}
                      <div className="shrink-0 text-right text-[15px] font-semibold tabular-nums sm:w-36">{money(r.amount)}</div>
                    </div>
                  ))}
                </div>
              </div>
              {!nothingToSign && <div className="border-t border-zinc-200 p-4"><button onClick={() => setTab(2)} className="h-12 w-full rounded-lg bg-zinc-900 text-[15px] font-semibold text-white hover:bg-zinc-800">Continue to signatures</button></div>}
            </>
          ) : (
            <>
              <div className="flex-1 overflow-y-auto px-6 py-5">
                <h2 className="text-lg font-semibold">Please check your tax payments</h2>
                <p className="mt-1 text-sm text-zinc-500">If something should be different, press Change.</p>
                <div className="mt-3 divide-y divide-zinc-100">{rows.map((r) => row(r))}</div>
                {answered.length > 0 && (
                  <div className="mt-5">
                    <div className="text-sm text-zinc-500">Already confirmed</div>
                    <div className="divide-y divide-zinc-100">
                      {combine(answered).map((r) => (
                        <div key={r.key} className="flex items-center justify-between gap-4 py-3">
                          <span className="text-[15px]">{name(r.l)}</span>
                          <span className="flex items-center gap-2 text-[15px] font-semibold tabular-nums">{money(r.amount)}<Check className="h-4 w-4 text-emerald-600" /></span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div className="border-t border-zinc-200 p-4">
                {err && <p className="mb-2 text-sm text-red-600">{err}</p>}
                {tried && bad > 0 && <p className="mb-2 text-sm text-red-600">Please finish the new account details above.</p>}
                <button onClick={() => submit('answers')} disabled={busy} className="h-12 w-full rounded-lg bg-zinc-900 text-[15px] font-semibold text-white hover:bg-zinc-800 disabled:opacity-50">{busy ? 'Saving…' : nothingToSign ? 'Confirm payments' : 'Confirm & Continue to Signatures'}</button>
              </div>
            </>
          )
        ) : (
          focused ? <div key="ds" id="ds-agreement" className="min-h-0 flex-1" /> :
          finishing ? (
            <div key="saving" className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <Loader2 className="h-6 w-6 animate-spin text-zinc-400" />
              <p className="mt-3 text-sm text-zinc-600">Saving your signature…</p>
            </div>
          ) :
          <div key="panel" className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <FileSignature className="h-6 w-6 text-zinc-500" />
            {d.sign_status === 'signed' ? (
              <>
                <h2 className="mt-3 font-semibold">Thank you, everything is signed</h2>
                {d.signed_at && <p className="mt-1 text-sm text-zinc-600">Signed {short(d.signed_at.slice(0, 10))}</p>}
              </>
            ) : nothingToSign ? (
              <>
                <h2 className="mt-3 font-semibold">Nothing to sign</h2>
                <p className="mt-1 max-w-sm text-sm text-zinc-600">There are no documents to sign for this {d.stage === 'extension' ? 'extension' : 'return'}.</p>
              </>
            ) : !['ready', 'sent'].includes(d.sign_status ?? '') ? (
              <>
                <h2 className="mt-3 font-semibold">Documents to sign</h2>
                <p className="mt-1 max-w-sm text-sm text-zinc-600">Your documents aren’t ready yet. We’ll email you when they are.</p>
              </>
            ) : (
              <>
                <h2 className="mt-3 font-semibold">Documents to sign</h2>
                <div className="mt-3 w-full max-w-sm divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-left text-sm">
                  {docs.map((x, i) => (
                    <div key={i} className="flex items-center gap-3 px-3 py-2">
                      <span className="min-w-0 flex-1 truncate text-zinc-800">{x.name.replace(/\.pdf$/i, '')}</span>
                    </div>
                  ))}
                </div>
                {people.length > 1 && (
                  <div className="mt-4 w-full max-w-sm space-y-1 text-left text-sm">
                    {people.map((p) => (
                      <div key={p.id} className="flex items-center gap-2">
                        <span className={`flex h-4 w-4 items-center justify-center rounded-full ${p.signed ? 'bg-emerald-600 text-white' : 'border border-zinc-300'}`}>{p.signed && <Check className="h-3 w-3" />}</span>
                        <span className={p.signed ? 'text-zinc-500' : 'text-zinc-800'}>{p.name}</span>
                        {p.signed && <span className="text-xs text-zinc-500">signed</span>}
                      </div>
                    ))}
                  </div>
                )}
                <button onClick={() => startSigning(next?.id)} disabled={signing || !next} className="mt-5 h-11 rounded-lg bg-zinc-900 px-6 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-40">
                  {signing ? 'Opening…' : people.length > 1 && next ? `Start signing for ${next.name.split(' ')[0]}` : 'Start Signing'}
                </button>
                {signMsg ? <p className="mt-2 max-w-sm text-xs text-red-600">{signMsg}</p> : null}
              </>
            )}
          </div>
        )}
      </div>
    </Shell>
  )

  function answerText(l: Line) {
    return l.response === 'modified'
      ? l.new_method === 'efw' ? `From account ending ${l.new_last4}` : `You pay by ${(METHOD[l.new_method ?? ''] ?? '').toLowerCase()}`
      : 'Confirmed'
  }
}
