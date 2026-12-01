import { useEffect, useState, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { Check, Loader2 } from 'lucide-react'
import { supabase } from '../lib/supabase'

// Public page the client opens from the email. No login: the link token is the key.
type Line = {
  id: string; department: string; tax_type: string; owner?: string | null; direction: 'due' | 'refund'; amount: number; method: string | null
  last4: string | null; payment_date: string | null; response: string; new_method: string | null; new_last4: string | null; paid: string | null; locked?: boolean
}
type Data = { state: 'open' | 'used' | 'expired' | 'filed' | 'not_found'; purpose: 'review' | 'paid_check'; client: string; return_type: string | null; tax_year: number; stage: string; update?: boolean; lines: Line[] }
type Answer = { action?: 'confirm' | 'modify'; method: 'efw' | 'credit_card' | 'check' | ''; routing: string; routing2: string; account: string; account2: string; account_type: 'checking' | 'savings' }

const DEPT: Record<string, string> = { IRS: 'IRS (federal)', NYS: 'New York State', NYC: 'New York City', NJ: 'New Jersey' }
const PAY_LINK: Record<string, string> = {
  IRS: 'https://www.irs.gov/payments', NYS: 'https://www.tax.ny.gov/pay/',
  NYC: 'https://www.nyc.gov/site/finance/pay-now/pay.page', NJ: 'https://www.nj.gov/treasury/taxation/payments-notices.shtml',
}
const money = (n: number) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmt = (d: string | null) => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''
const METHOD: Record<string, string> = { efw: 'Direct debit', credit_card: 'Credit card', check: 'Check', voucher: 'Check' }
const blank = (): Answer => ({ method: 'efw', routing: '', routing2: '', account: '', account2: '', account_type: 'checking' })
const input = 'h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-base tabular-nums focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900'

function validRouting(r: string) {
  if (!/^\d{9}$/.test(r)) return false
  const d = r.split('').map(Number)
  return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 === 0
}
function problem(a: Answer | undefined): string | null {
  if (!a?.action) return 'Choose Confirm or Change'
  if (a.action === 'confirm') return null
  if (!a.method) return 'Choose credit card or check'
  if (a.method !== 'efw') return null
  if (!validRouting(a.routing)) return 'Enter a valid 9-digit routing number'
  if (a.routing !== a.routing2) return 'The routing numbers don’t match'
  if (!/^\d{4,17}$/.test(a.account)) return 'Enter the account number (digits only)'
  if (a.account !== a.account2) return 'The account numbers don’t match'
  return null
}

const Shell = ({ children }: { children: ReactNode }) => (
  <div className="min-h-screen bg-zinc-50">
    <header className="border-b border-zinc-200 bg-white"><div className="mx-auto flex h-16 max-w-2xl items-center px-5 text-[15px] font-semibold">Schapira CPA, P.C.</div></header>
    <main className="mx-auto max-w-2xl px-5 py-8">{children}</main>
  </div>
)
const Note = ({ title, children }: { title: string; children?: ReactNode }) => (
  <Shell><div className="rounded-xl border border-zinc-200 bg-white p-8 text-center"><h1 className="text-xl font-semibold">{title}</h1>{children && <p className="mt-2 text-zinc-600">{children}</p>}</div></Shell>
)
const Choice = ({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick} className={`h-11 flex-1 rounded-lg border text-sm font-medium ${on ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50'}`}>{children}</button>
)

export function ClientPage() {
  const { token } = useParams()
  const [d, setD] = useState<Data | null>(null)
  const [ans, setAns] = useState<Record<string, Answer>>({})
  const [paid, setPaid] = useState<Record<string, boolean>>({})
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)

  useEffect(() => { supabase.rpc('portal_get', { p_token: token }).then(({ data, error }) => setD(error ? { state: 'not_found' } as Data : data as Data)) }, [token])

  if (!d) return <Shell><div className="flex justify-center py-20 text-zinc-400"><Loader2 className="h-6 w-6 animate-spin" /></div></Shell>
  if (d.state === 'not_found') return <Note title="This link isn’t valid">Please check the link in your email, or call our office.</Note>
  if (done) return <Note title="Thank you">{d.purpose === 'review' ? 'We received your answers. We’ll file using what you confirmed here.' : 'We received your answers.'} If anything changes, just reply to our email.</Note>
  if (d.state === 'used') return <Note title="Thank you, we already have your answers">If something changed, please reply to our email or call our office.</Note>
  if (d.state === 'filed') return <Note title="This return was already filed">If something is wrong, please call our office.</Note>
  if (d.state === 'expired') return <Note title="This link has expired">Please call our office or reply to our email.</Note>

  // update link: only the new / changed payments are open; the ones already answered are shown, not asked again
  const lines = d.lines.filter((l) => !l.locked)
  const answered = d.lines.filter((l) => l.locked)
  const what = d.stage === 'extension' ? `${d.tax_year} tax extension` : `${d.tax_year} tax return`
  // payments to the same state use one bank in UltraTax (1065 / 1120 / 1120-S: NY State + NYC together), so a new bank on one is used for all
  const nyOne = ['1065', '1120', '1120-S'].includes(d.return_type ?? '')
  const group = (l: Line) => (nyOne && (l.department === 'NYS' || l.department === 'NYC') ? 'NY' : l.department) + (l.owner ? `|${l.owner}` : '')
  const banked = (l: Line) => l.method === 'efw' || l.direction === 'refund'
  const groupSize = (l: Line) => lines.filter((o) => group(o) === group(l) && banked(o)).length
  const GROUP_NAME: Record<string, string> = { NY: 'New York State and New York City', NJ: 'New Jersey', NYS: 'New York State', NYC: 'New York City', IRS: 'IRS' }
  // a payment in the same group was already answered with a bank: this one uses that bank too, it can't get a different one
  const fixedBank = (l: Line): string | null => {
    const o = answered.find((x) => group(x) === group(l) && (x.response === 'modified' ? x.new_method === 'efw' : banked(x)))
    return o ? (o.response === 'modified' ? o.new_last4 : o.last4) : null
  }
  const set = (id: string, p: Partial<Answer>) => {
    setCopied(null)
    const next = { ...ans, [id]: { ...(ans[id] ?? blank()), ...p } }
    const a = next[id], line = d.lines.find((x) => x.id === id)
    if (line && a.action === 'modify' && a.method === 'efw')
      for (const o of lines) if (o.id !== id && group(o) === group(line) && banked(o)) next[o.id] = { ...a }
    setAns(next)
  }
  // same new bank for every other payment / refund, so the client types it once
  const applyToOthers = (id: string) => {
    const a = ans[id]
    const next = { ...ans }
    for (const l of lines) if (l.id !== id && !fixedBank(l)) next[l.id] = { ...blank(), action: 'modify', method: 'efw', routing: a.routing, routing2: a.routing, account: a.account, account2: a.account, account_type: a.account_type }
    setAns(next); setCopied(id)
  }

  if (d.purpose === 'paid_check') {
    const all = d.lines.every((l) => paid[l.id] !== undefined)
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
          {d.lines.map((l) => (
            <div key={l.id} className={`rounded-xl border bg-white p-5 ${tried && paid[l.id] === undefined ? 'border-red-300' : 'border-zinc-200'}`}>
              <div className="flex items-baseline justify-between gap-4"><div><div className="font-semibold">{DEPT[l.department] ?? l.department}</div><div className="text-sm text-zinc-500">{l.tax_type}{l.payment_date ? ` · ${fmt(l.payment_date)}` : ''}</div></div><div className="text-lg font-semibold tabular-nums">{money(l.amount)}</div></div>
              <div className="mt-4 flex gap-2"><Choice on={paid[l.id] === true} onClick={() => setPaid({ ...paid, [l.id]: true })}>Paid</Choice><Choice on={paid[l.id] === false} onClick={() => setPaid({ ...paid, [l.id]: false })}>Not paid</Choice></div>
              {paid[l.id] === false && <p className="mt-3 text-sm text-zinc-600">Thanks for telling us. We’ll contact you about it. You can pay here: <a className="underline" href={PAY_LINK[l.department]} target="_blank" rel="noreferrer">{PAY_LINK[l.department]}</a></p>}
            </div>
          ))}
        </div>
        {err && <p className="mt-4 text-sm text-red-600">{err}</p>}
        {tried && !all && <p className="mt-4 text-sm text-red-600">Please answer every payment.</p>}
        <button onClick={submit} disabled={busy} className="mt-6 h-12 w-full rounded-lg bg-zinc-900 text-base font-semibold text-white hover:bg-zinc-800 disabled:opacity-50">{busy ? 'Sending…' : 'Send answers'}</button>
      </Shell>
    )
  }

  const submit = async () => {
    setTried(true)
    if (lines.some((l) => problem(ans[l.id]))) return
    setBusy(true); setErr(null)
    const answers = lines.map((l) => {
      const a = ans[l.id]
      return a.action === 'confirm' ? { id: l.id, action: 'confirm' }
        : { id: l.id, action: 'modify', method: a.method, ...(a.method === 'efw' ? { routing: a.routing, account: a.account, account_type: a.account_type } : {}) }
    })
    const { error } = await supabase.rpc('portal_submit', { p_token: token, p_answers: answers })
    setBusy(false); if (error) setErr(error.message); else setDone(true)
  }
  const bad = lines.filter((l) => problem(ans[l.id])).length

  return (
    <Shell>
      <h1 className="text-2xl font-semibold">{d.update ? 'Please review this update' : 'Please review your tax payments'}</h1>
      <p className="mt-2 text-zinc-600">{d.client} · {what}</p>
      <p className="mt-4 text-zinc-700">{d.update ? `This ${lines.length === 1 ? 'payment was' : 'payments were'} added or changed since our email. Please confirm, or tell us what to change.` : 'For each one, confirm it, or tell us what to change. We file only after you answer.'}</p>
      <div className="mt-6 space-y-4">
        {lines.map((l) => {
          const a = ans[l.id]; const p = tried ? problem(a) : null; const refund = l.direction === 'refund'
          return (
            <div key={l.id} className={`rounded-xl border bg-white p-5 ${p ? 'border-red-300' : 'border-zinc-200'}`}>
              <div className="flex items-baseline justify-between gap-4">
                <div><div className="text-xs font-medium uppercase tracking-wide text-zinc-500">{refund ? 'Refund' : 'Payment'}</div><div className="font-semibold">{DEPT[l.department] ?? l.department}</div><div className="text-sm text-zinc-500">{l.tax_type}</div></div>
                <div className={`text-lg font-semibold tabular-nums ${refund ? 'text-emerald-700' : ''}`}>{money(l.amount)}</div>
              </div>
              <div className="mt-3 rounded-lg bg-zinc-50 px-4 py-3 text-sm text-zinc-700">
                {refund ? (l.last4 ? <>Deposited to account ending <b>{l.last4}</b></> : 'Mailed as a paper check')
                  : l.method === 'efw' ? <>Taken by direct debit from account ending <b>{fixedBank(l) ?? l.last4 ?? '—'}</b>{l.payment_date ? <> on <b>{fmt(l.payment_date)}</b></> : ' when the return is filed'}</>
                    : <>{METHOD[l.method ?? ''] ?? 'Check'}: you pay this yourself{l.payment_date ? <> by <b>{fmt(l.payment_date)}</b></> : ''} at <a className="underline" href={PAY_LINK[l.department]} target="_blank" rel="noreferrer">{PAY_LINK[l.department]?.replace('https://', '')}</a></>}
              </div>
              <div className="mt-4 flex gap-2">
                <Choice on={a?.action === 'confirm'} onClick={() => set(l.id, { action: 'confirm' })}><span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4" />Confirm</span></Choice>
                {!(refund && fixedBank(l)) && <Choice on={a?.action === 'modify'} onClick={() => set(l.id, fixedBank(l) ? { action: 'modify', method: a?.method === 'efw' || !a ? '' : a.method } : { action: 'modify' })}>Change</Choice>}
              </div>
              {a?.action === 'modify' && (
                <div className="mt-4 space-y-4 border-t border-zinc-100 pt-4">
                  {!refund && (
                    <div>
                      <div className="mb-2 text-sm font-medium">How do you want to pay?</div>
                      <div className="flex gap-2">
                        {!fixedBank(l) && <Choice on={a.method === 'efw'} onClick={() => set(l.id, { method: 'efw' })}>Different bank account</Choice>}
                        <Choice on={a.method === 'credit_card'} onClick={() => set(l.id, { method: 'credit_card' })}>Credit card</Choice>
                        <Choice on={a.method === 'check'} onClick={() => set(l.id, { method: 'check' })}>Check</Choice>
                      </div>
                      {fixedBank(l) && <p className="mt-2 text-sm text-zinc-500">{GROUP_NAME[group(l).split('|')[0]] ?? l.department} payments are paid from one bank, so this one uses the account you already gave us (ending {fixedBank(l)}).</p>}
                    </div>
                  )}
                  {(refund || a.method === 'efw') ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="sm:col-span-2 text-sm font-medium">{refund ? 'Deposit the refund to this account' : 'Take the payment from this account'}</div>
                      <label className="text-sm"><span className="mb-1 block text-zinc-600">Routing number</span><input className={input} inputMode="numeric" autoComplete="off" maxLength={9} value={a.routing} onChange={(e) => set(l.id, { routing: e.target.value.replace(/\D/g, '') })} /></label>
                      <label className="text-sm"><span className="mb-1 block text-zinc-600">Routing number again</span><input className={input} inputMode="numeric" autoComplete="off" maxLength={9} value={a.routing2} onPaste={(e) => e.preventDefault()} onChange={(e) => set(l.id, { routing2: e.target.value.replace(/\D/g, '') })} /></label>
                      <label className="text-sm"><span className="mb-1 block text-zinc-600">Account number</span><input className={input} inputMode="numeric" autoComplete="off" maxLength={17} value={a.account} onChange={(e) => set(l.id, { account: e.target.value.replace(/\D/g, '') })} /></label>
                      <label className="text-sm"><span className="mb-1 block text-zinc-600">Account number again</span><input className={input} inputMode="numeric" autoComplete="off" maxLength={17} value={a.account2} onPaste={(e) => e.preventDefault()} onChange={(e) => set(l.id, { account2: e.target.value.replace(/\D/g, '') })} /></label>
                      {groupSize(l) > 1 && <p className="sm:col-span-2 text-sm text-zinc-500">{GROUP_NAME[group(l).split('|')[0]] ?? l.department} payments are paid from one bank, so this bank is used for all of them.</p>}
                      <div className="sm:col-span-2 flex gap-2"><Choice on={a.account_type === 'checking'} onClick={() => set(l.id, { account_type: 'checking' })}>Checking</Choice><Choice on={a.account_type === 'savings'} onClick={() => set(l.id, { account_type: 'savings' })}>Savings</Choice></div>
                      {lines.length > 1 && !problem(a) && (
                        copied === l.id
                          ? <p className="sm:col-span-2 flex items-center gap-1.5 text-sm text-emerald-700"><Check className="h-4 w-4" />Used for the other {lines.length - 1 === 1 ? 'payment' : `${lines.length - 1} payments`} too</p>
                          : <button type="button" onClick={() => applyToOthers(l.id)} className="sm:col-span-2 h-11 rounded-lg border border-dashed border-zinc-400 text-sm font-medium text-zinc-800 hover:bg-zinc-50">Use this bank for the other {lines.length - 1 === 1 ? 'payment' : `${lines.length - 1} payments`} too</button>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-zinc-700">You will pay this yourself{l.payment_date ? <> by <b>{fmt(l.payment_date)}</b></> : ''} at <a className="underline" href={PAY_LINK[l.department]} target="_blank" rel="noreferrer">{PAY_LINK[l.department]}</a>. We won’t take it from your bank.</p>
                  )}
                </div>
              )}
              {p && <p className="mt-3 text-sm text-red-600">{p}</p>}
            </div>
          )
        })}
      </div>
      {answered.length > 0 && (
        <div className="mt-8">
          <div className="mb-2 text-sm font-medium text-zinc-500">Already answered</div>
          <div className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 bg-white">
            {answered.map((l) => (
              <div key={l.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                <div><span className="font-medium">{DEPT[l.department] ?? l.department}</span> <span className="text-zinc-500">{l.tax_type}</span></div>
                <div className="flex items-center gap-3"><span className="tabular-nums">{money(l.amount)}</span><span className="inline-flex items-center gap-1 text-emerald-700"><Check className="h-4 w-4" />{l.response === 'modified' ? 'Changed' : 'Confirmed'}</span></div>
              </div>
            ))}
          </div>
        </div>
      )}
      {err && <p className="mt-4 text-sm text-red-600">{err}</p>}
      {tried && bad > 0 && <p className="mt-4 text-sm text-red-600">Please finish the {bad === 1 ? 'item' : `${bad} items`} marked in red.</p>}
      <button onClick={submit} disabled={busy} className="mt-6 h-12 w-full rounded-lg bg-zinc-900 text-base font-semibold text-white hover:bg-zinc-800 disabled:opacity-50">{busy ? 'Sending…' : 'Send answers'}</button>
      <p className="mt-3 text-center text-xs text-zinc-500">Your bank numbers are sent securely and stored encrypted.</p>
    </Shell>
  )
}
