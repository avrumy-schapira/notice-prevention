import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { Check, Loader2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { ClientPage } from './ClientPage'

// The client's link from a bulk review email (token 'b_…'): every filing of the batch.
// 1) Payments: one box per entity with the same rows as a single review (entities confirmed by phone are not shown)
// 2) Signatures: the client picks which one to sign; DocuSign opens in the page, then back to the list
type F = { token: string; name: string; stage: string; tax_year: number }
type Bulk = { state: 'open' | 'expired' | 'cancelled' | 'not_found'; group: string; signer: string | null; tax_year: number; filings: F[] }
type One = { state: string; lines: { locked?: boolean }[]; sign_status?: string; sign_needed?: boolean; signed_at?: string | null }

const Shell = ({ children }: { children: ReactNode }) => (
  <div className="min-h-screen bg-zinc-50">
    <header className="border-b border-zinc-200 bg-white"><div className="mx-auto flex h-16 max-w-3xl items-center px-5 text-[15px] font-semibold">Schapira CPA, P.C.</div></header>
    <main className="mx-auto max-w-3xl px-5 py-8">{children}</main>
  </div>
)
const Note = ({ title, children }: { title: string; children?: ReactNode }) => (
  <Shell><div className="rounded-xl border border-zinc-200 bg-white p-8 text-center"><h1 className="text-xl font-semibold">{title}</h1>{children && <p className="mt-2 text-zinc-600">{children}</p>}</div></Shell>
)

export function BulkClientPage() {
  const { token } = useParams()
  const [b, setB] = useState<Bulk | null>(null)
  const [one, setOne] = useState<Record<string, One>>({})
  const [tab, setTab] = useState<1 | 2>(1)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [signingTok, setSigningTok] = useState<string | null>(null)
  const submits = useRef<Record<string, () => Promise<boolean>>>({})

  const load = async () => {
    const { data, error } = await supabase.rpc('bulk_portal_get', { p_token: token })
    const bb = (error ? { state: 'not_found' } : data) as Bulk
    setB(bb)
    if (bb.state !== 'open') return
    const rs = await Promise.all(bb.filings.map((f) => supabase.rpc('portal_get', { p_token: f.token }).then(({ data }) => [f.token, data as One] as const)))
    setOne(Object.fromEntries(rs))
  }
  useEffect(() => { load() }, [token]) // eslint-disable-line react-hooks/exhaustive-deps
  // back from DocuSign's own page (when it couldn't open inside this page)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    if (!q.get('signed')) return
    window.history.replaceState(null, '', window.location.pathname)
    setTab(2)
  }, [])

  if (!b) return <Shell><div className="flex justify-center py-20 text-zinc-400"><Loader2 className="h-6 w-6 animate-spin" /></div></Shell>
  if (b.state === 'not_found') return <Note title="This link isn’t valid">Please check the link in your email, or call our office.</Note>
  if (b.state === 'cancelled') return <Note title="This link is no longer active">Please call our office or reply to our email.</Note>
  if (b.state === 'expired') return <Note title="This link has expired">Please call our office or reply to our email.</Note>

  const loaded = b.filings.every((f) => one[f.token])
  // payments to confirm: the link is open and has payments that aren't answered yet
  const toConfirm = b.filings.filter((f) => one[f.token]?.state === 'open' && one[f.token].lines.some((l) => !l.locked))
  const toSign = b.filings.filter((f) => one[f.token]?.sign_needed)
  const paymentsDone = loaded && !toConfirm.length
  const signDone = loaded && toSign.every((f) => one[f.token].sign_status === 'signed')
  const kind = (f: F) => `${f.tax_year} ${f.stage === 'extension' ? 'extension' : 'return'}`
  const sub = `${b.tax_year} tax returns · ${b.filings.length} ${b.filings.length === 1 ? 'return' : 'returns'}`

  const confirmAll = async () => {
    setBusy(true); setErr(null)
    for (const f of toConfirm) {
      const fn = submits.current[f.token]
      if (!fn || !(await fn())) { setBusy(false); setErr(`Please check ${f.name} above.`); return }
    }
    await load()
    setBusy(false); setTab(2)
  }

  return (
    <Shell>
      <h1 className="text-xl font-semibold">{b.group}</h1>
      <p className="text-sm text-zinc-500">{sub}</p>

      <div className="mt-6 flex items-end justify-between border-b border-zinc-200">
        <div className="flex gap-6">
          {([[1, 'Payments', paymentsDone], [2, 'Signatures', signDone]] as const).map(([n, label, ok]) => (
            <button key={n} type="button" onClick={() => { if (!signingTok) setTab(n) }} disabled={n === 2 && !paymentsDone} title={n === 2 && !paymentsDone ? 'Confirm your payments first' : undefined}
              className={`-mb-px flex items-center gap-2 border-b-2 pb-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:text-zinc-400 ${tab === n ? 'border-zinc-900 text-zinc-900' : 'border-transparent text-zinc-500 hover:text-zinc-800'}`}>
              <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] ${ok ? 'bg-emerald-600 text-white' : tab === n ? 'bg-zinc-900 text-white' : 'bg-zinc-200 text-zinc-600'}`}>{ok ? <Check className="h-3 w-3" /> : n}</span>
              {label}
            </button>
          ))}
        </div>
        <span className="pb-2.5 text-xs text-zinc-500">{(paymentsDone ? 1 : 0) + (signDone ? 1 : 0)} of 2 done</span>
      </div>

      <div className="mt-4 flex min-h-[460px] flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white">
        {!loaded ? <div className="flex flex-1 items-center justify-center text-zinc-400"><Loader2 className="h-6 w-6 animate-spin" /></div>
        : tab === 1 || !paymentsDone ? (
          paymentsDone ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <Check className="h-6 w-6 text-emerald-600" />
              <h2 className="mt-3 font-semibold">Thank you, your payments are confirmed.</h2>
              {toSign.length > 0 && <button onClick={() => setTab(2)} className="mt-5 h-11 rounded-lg bg-zinc-900 px-6 text-sm font-semibold text-white">Continue to signatures</button>}
            </div>
          ) : (
            <>
              <div className="flex-1 overflow-y-auto px-6 py-5">
                <h2 className="text-lg font-semibold">Please check your tax payments</h2>
                <p className="mt-1 text-sm text-zinc-500">If something should be different, press Change.</p>
                {toConfirm.map((f) => (
                  <div key={f.token} className="mt-4 overflow-hidden rounded-lg border border-zinc-200">
                    <div className="border-b border-zinc-200 bg-zinc-50 px-4 py-2.5"><span className="text-[15px] font-semibold text-zinc-900">{f.name}</span> <span className="text-sm text-zinc-500">· {kind(f)}</span></div>
                    <div className="px-4">
                      <ClientPage embed={{ token: f.token, mode: 'payments', back: token!, register: (fn) => { submits.current[f.token] = fn } }} />
                    </div>
                  </div>
                ))}
              </div>
              <div className="border-t border-zinc-200 p-4">
                {err && <p className="mb-2 text-sm text-red-600">{err}</p>}
                <button onClick={confirmAll} disabled={busy} className="h-12 w-full rounded-lg bg-zinc-900 text-[15px] font-semibold text-white hover:bg-zinc-800 disabled:opacity-50">
                  {busy ? 'Saving…' : toSign.length ? 'Confirm & Continue to Signatures' : 'Confirm payments'}
                </button>
              </div>
            </>
          )
        ) : signingTok ? (
          <div className="flex flex-1 flex-col">
            <div className="flex items-center gap-3 border-b border-zinc-100 px-5 py-2.5 text-sm">
              <span className="flex-1 font-medium">Signing · {b.filings.find((f) => f.token === signingTok)?.name}</span>
            </div>
            <ClientPage key={signingTok} embed={{ token: signingTok, mode: 'sign', back: token!, onDone: () => { setSigningTok(null); load() } }} />
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto px-6 py-5">
            <h2 className="text-lg font-semibold">Sign your returns</h2>
            <p className="mt-1 text-sm text-zinc-500">Press Sign next to each one. {toSign.filter((f) => one[f.token].sign_status === 'signed').length} of {toSign.length} signed.</p>
            <div className="mt-3 divide-y divide-zinc-100">
              {toSign.map((f) => {
                const st = one[f.token].sign_status
                return (
                  <div key={f.token} className="flex items-center gap-4 py-3">
                    <div className="min-w-0 flex-1"><div className="text-[15px] text-zinc-900">{f.name}</div><div className="text-sm text-zinc-500">{kind(f)}</div></div>
                    {st === 'signed' ? <span className="text-sm text-zinc-900">Signed <Check className="inline h-4 w-4 text-emerald-600" /></span>
                      : st === 'ready' || st === 'sent' ? <button onClick={() => setSigningTok(f.token)} className="h-9 rounded-lg bg-zinc-900 px-4 text-sm font-semibold text-white">Sign</button>
                      : <span className="text-sm text-zinc-500">Not ready yet</span>}
                  </div>
                )
              })}
              {!toSign.length && <p className="py-3 text-sm text-zinc-600">There is nothing to sign.</p>}
            </div>
          </div>
        )}
      </div>
    </Shell>
  )
}
