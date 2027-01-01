import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { FILING_SELECT, yearPath, type Filing, type PaymentLine } from '../lib/types'
import { progress, signs } from '../lib/progress'
import { bulkPdf } from '../lib/bulkPdf'
import { Button, Card } from './ui'
import { Modal } from './Modal'
import { SigningSection } from './SigningSection'

// Bulk Email tab of a client group: Ready / Not ready / Sent / Sent separately, the Send batch window,
// Confirm payments (by phone) and Prepare DocuSign. Everything reads the same filing data as the Work page.
export const BULK_TYPES = ['1040', '1040-X', '1040-SR', '1120', '1120-S', '1065', '1041']
type Ent = { id: string; name: string; return_type: string | null; karbon_type: string | null }
type KStat = { entity_id: string; tax_year: number | null; secondary_status: string | null; primary_status: string | null }
type Batch = { id: number; token: string; sent_to: string[]; cc: string[]; sent_at: string; expires_at: string; cancelled_at: string | null; subject: string | null; signer_name: string | null }
type BF = { batch_id: number; filing_id: string }
type F = Filing & { signers?: { name?: string; email?: string }[] | null; payment_lines: PaymentLine[] }

const COLS = <colgroup><col style={{ width: '29%' }} /><col style={{ width: '19%' }} /><col style={{ width: '20%' }} /><col style={{ width: '18%' }} /><col style={{ width: '14%' }} /></colgroup>
const AUTH: Record<string, string> = { IRS: 'IRS', NYS: 'New York State', NYC: 'New York City', NJ: 'New Jersey' }
const money = (n: number) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (d: string | null) => d ? new Date(d.length === 10 ? d + 'T12:00:00Z' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: d.length === 10 ? 'UTC' : 'America/New_York' }) : ''
const kind = (f: Filing) => `${f.tax_year} ${f.stage === 'extension' ? 'extension' : 'return'}`
const email0 = (f: F) => String(f.signers?.[0]?.email ?? '').trim().toLowerCase()
const lk = 'text-xs text-zinc-600 underline hover:text-zinc-900'
const muted = (t: string) => <span className="text-zinc-500">{t}</span>

export function BulkEmail({ groupId, groupName, ents }: { groupId: string; groupName: string; ents: Ent[] }) {
  const { profile } = useAuth()
  const isAdmin = profile?.role === 'admin' || !!profile?.is_owner
  const canSend = isAdmin || profile?.role === 'manager'
  const [filings, setFilings] = useState<F[] | null>(null)
  const [kstat, setKstat] = useState<Record<string, KStat>>({})
  const [batches, setBatches] = useState<Batch[]>([])
  const [bfs, setBfs] = useState<BF[]>([])
  const [confirming, setConfirming] = useState<F | null>(null)
  const [preparingId, setPreparingId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [people, setPeople] = useState<Record<string, string>>({})
  useEffect(() => { supabase.from('profiles').select('id, full_name, email').then(({ data }) => setPeople(Object.fromEntries(((data ?? []) as { id: string; full_name: string | null; email: string }[]).map((p) => [p.id, (p.full_name || p.email).split(/[\s@]/)[0]])))) }, [])

  const ids = ents.map((e) => e.id)
  const load = useCallback(async () => {
    if (!ids.length) { setFilings([]); return }
    const [a, k, b] = await Promise.all([
      supabase.from('filings').select(FILING_SELECT + ', signers, bulk_separate_by').in('entity_id', ids),
      supabase.from('karbon_entity_status').select('entity_id, tax_year, secondary_status, primary_status').in('entity_id', ids),
      supabase.from('bulk_batches').select('id, token, sent_to, cc, sent_at, expires_at, cancelled_at, subject, signer_name').eq('group_id', groupId).order('sent_at', { ascending: false }),
    ])
    setFilings((a.data as unknown as F[]) ?? [])
    setKstat(Object.fromEntries(((k.data as KStat[]) ?? []).map((x) => [x.entity_id, x])))
    const bs = (b.data as Batch[]) ?? []
    setBatches(bs)
    const x = bs.length ? await supabase.from('bulk_batch_filings').select('batch_id, filing_id').in('batch_id', bs.map((y) => y.id)) : { data: [] }
    setBfs((x.data as BF[]) ?? [])
  }, [groupId, ids.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [load])
  // back from DocuSign's preparing window (the pop-up tells us, or the tab gets focus again): re-check the ones being prepared
  useEffect(() => {
    const check = async () => {
      const prep = (filings ?? []).filter((f) => f.sign_status === 'preparing')
      if (!prep.length) return
      await Promise.all(prep.map((f) => supabase.functions.invoke('ds', { body: { action: 'status', filing_id: f.id } }).catch(() => {})))
      load()
    }
    const onMsg = (e: MessageEvent) => { if (e.data === 'ds-prepared') check() }
    window.addEventListener('message', onMsg); window.addEventListener('focus', check)
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('focus', check) }
  }, [filings, load])

  if (!filings) return <Card><div className="px-5 py-4 text-sm text-zinc-500">Loading…</div></Card>

  const preparing = preparingId ? filings.find((f) => f.id === preparingId) ?? null : null
  const inBatch = new Map<string, number>()
  for (const x of bfs) { const b = batches.find((y) => y.id === x.batch_id); if (b && !b.cancelled_at) inBatch.set(x.filing_id, x.batch_id) }
  // each entity's current filing: the newest one not filed (the return before the extension of the same year)
  const current = (e: Ent) => filings.filter((f) => f.entities.id === e.id && f.status !== 'filed')
    .sort((a, b) => b.tax_year - a.tax_year || (a.stage === 'return' ? -1 : 1))[0] ?? null
  type Row = { e: Ent; f: F | null }
  const rows: Row[] = ents.map((e) => ({ e, f: current(e) }))
  const separate = rows.filter((r) => r.f?.bulk_separate)
  const open = rows.filter((r) => !r.f?.bulk_separate && !(r.f && inBatch.has(r.f.id)))
  const nothingToSend = (f: F) => !signs(f) && !f.payment_lines.length
  const isReady = (f: F) => {
    if (f.email_sent_at || nothingToSend(f)) return false
    const p = progress(f)
    return p.list === 'before' && ['Prepare DocuSign', 'DocuSign not sent yet', 'Pulled'].includes(p.status)
  }
  const ready = open.filter((r) => r.f && isReady(r.f)) as { e: Ent; f: F }[]
  const notReady = open.filter((r) => !(r.f && isReady(r.f)))
  // the email a new DocuSign starts with: the group's last prepared one
  const lastEmail = batches[0]?.sent_to[0] ?? filings.filter((f) => ['ready', 'sent', 'signed'].includes(f.sign_status ?? '')).map(email0).find(Boolean) ?? null

  const payCell = (f: F | null) => {
    if (!f) return muted('—')
    if (!f.last_pull_at) return muted('Not pulled yet')
    if (!f.payment_lines.length) return muted('No payments')
    if (f.payment_lines.every((l) => l.phone_confirmed_at)) return <span>Confirmed by phone</span>
    if (f.client_responded_at) return <span>Confirmed</span>
    return <Button onClick={() => setConfirming(f)}>Confirm payments</Button>
  }
  const signCell = (f: F) => {
    if (!signs(f)) return muted('Nothing to sign')
    const st = f.sign_status ?? 'not_sent'
    if (st === 'signed') return <span>Signed {day(f.signed_at ?? null)}</span>
    if (st === 'ready' || st === 'sent') return <span className="cursor-default border-b border-dotted border-zinc-400" title={`DocuSign for ${email0(f) || '—'}`}>Prepared</span>
    if (!isAdmin) return muted(st === 'preparing' ? 'Being prepared' : 'Not prepared')
    return <Button onClick={() => setPreparingId(f.id)}>{st === 'preparing' ? 'Finish DocuSign' : 'Prepare DocuSign'}</Button>
  }
  const setSep = async (f: F, on: boolean) => {
    setErr(null)
    const { error } = await supabase.rpc('set_bulk_separate', { p_filing: f.id, p_on: on })
    if (error) return setErr(error.message)
    load()
  }
  const where = (r: Row) => {
    if (r.f) return r.f.last_pull_at ? `Site · ${progress(r.f).status}` : 'Site · Not pulled yet'
    const k = kstat[r.e.id]
    const st = k?.secondary_status ?? k?.primary_status
    return st ? `Karbon · ${k?.tax_year ? k.tax_year + ' ' : ''}${st}` : 'Karbon · no work item'
  }
  const head = (a: string, b: string, c: string, d: string) => (
    <thead><tr className="border-b border-zinc-100 text-left text-xs text-zinc-500"><th className="py-2 pl-5 font-medium">{a}</th><th className="py-2 font-medium">{b}</th><th className="py-2 font-medium">{c}</th><th className="py-2 font-medium">{d}</th><th className="py-2 pr-5" /></tr></thead>
  )
  const tr = (key: string, name: string, filing: string, c3: ReactNode, c4: ReactNode, act: ReactNode) => (
    <tr key={key}><td className="truncate py-3 pl-5 font-medium">{name}</td><td className="py-3 text-zinc-600">{filing}</td><td className="py-3">{c3}</td><td className="py-3">{c4}</td><td className="py-3 pr-5 text-right">{act}</td></tr>
  )
  const Section = ({ title, sub, right }: { title: string; sub?: string; right?: ReactNode }) => (
    <div className="mb-2 flex items-end justify-between gap-4"><div><h2 className="text-sm font-semibold text-zinc-900">{title}</h2>{sub && <p className="text-xs text-zinc-500">{sub}</p>}</div>{right}</div>
  )
  const entName = (f: Filing) => f.entities.name
  const sepBtn = (f: F | null) => f ? <button className={lk} onClick={() => setSep(f, true)}>Send separately</button> : null

  const sentBatches = batches.map((b) => ({ b, fs: bfs.filter((x) => x.batch_id === b.id).map((x) => filings.find((f) => f.id === x.filing_id)).filter(Boolean) as F[] })).filter((x) => x.fs.length)
  const batchNo = (b: Batch) => batches.length - batches.indexOf(b)
  const linkAct = async (b: Batch, action: 'resend' | 'renew' | 'cancel') => {
    if (action === 'cancel' && !confirm('Cancel this link? The client won’t be able to open it.')) return
    setErr(null)
    const { data, error } = await supabase.functions.invoke('send-email', { body: { kind: 'bulk_link', batch_id: b.id, action } })
    if (error || data?.error) return setErr(data?.error ?? error?.message ?? 'Failed')
    load()
  }
  const doneBatch = (fs: F[]) => fs.every((f) => ['client_confirmed', 'client_modified_ach', 'client_modified_method', 'filed'].includes(f.status) && (!signs(f) || f.sign_status === 'signed'))

  return (
    <div className="space-y-8">
      {err && <p className="text-sm text-red-600">{err}</p>}
      <section>
        <Section title={`Ready to send (${ready.length})`} sub="Reached Prepare DocuSign."
          right={<Button variant="primary" disabled={!ready.length || !canSend} title={canSend ? undefined : 'Only the admin and managers can send'} onClick={() => setSending(true)}>Send batch…</Button>} />
        <Card>
          <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>{COLS}{head('Entity', 'Filing', 'Payments', 'DocuSign')}
            <tbody className="divide-y divide-zinc-100">
              {ready.map(({ e, f }) => tr(f.id, e.name, `${kind(f)} · ${e.karbon_type ?? e.return_type ?? ''}`, payCell(f), signCell(f), sepBtn(f)))}
              {!ready.length && <tr><td colSpan={5} className="px-5 py-3 text-zinc-500">Nothing ready yet.</td></tr>}
            </tbody>
          </table>
        </Card>
      </section>

      <section>
        <Section title={`Not ready (${notReady.length})`} sub="Karbon status until it’s on the site, then the site’s status." />
        <Card>
          <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>{COLS}{head('Entity', 'Filing', 'Payments', 'Where it is')}
            <tbody className="divide-y divide-zinc-100">
              {notReady.map((r) => tr(r.e.id, r.e.name, r.f ? `${kind(r.f)} · ${r.e.karbon_type ?? r.e.return_type ?? ''}` : (r.e.karbon_type ?? r.e.return_type ?? ''),
                payCell(r.f), <span className="text-zinc-700">{r.f && nothingToSend(r.f) ? 'Site · nothing to send' : where(r)}</span>, sepBtn(r.f)))}
              {!notReady.length && <tr><td colSpan={5} className="px-5 py-3 text-zinc-500">None.</td></tr>}
            </tbody>
          </table>
        </Card>
      </section>

      {sentBatches.length > 0 && (
        <section>
          <Section title={`Sent (${sentBatches.reduce((t, x) => t + x.fs.length, 0)})`} sub="Where each sent entity is up to." />
          <Card>
            {sentBatches.map(({ b, fs }, i) => {
              const openLink = !b.cancelled_at && new Date(b.expires_at) > new Date()
              return (
                <div key={b.id} className={i ? 'border-t border-zinc-100' : ''}>
                  <div className="flex items-center gap-3 border-b border-zinc-100 bg-zinc-50 px-5 py-2.5 text-sm">
                    <span className="font-medium">Batch {batchNo(b)} · {day(b.sent_at)}</span>
                    <span className="text-xs text-zinc-500">to {b.sent_to[0]}{b.cancelled_at ? ' · link cancelled' : openLink ? ` · link works until ${day(b.expires_at)}` : ' · link expired'}</span>
                    <span className="flex-1" />
                    {doneBatch(fs) ? <span className="text-xs text-zinc-600">All done</span> : canSend && (
                      <span className="flex gap-3">
                        {openLink && <button className={lk} onClick={() => linkAct(b, 'resend')}>Resend link</button>}
                        <button className={lk} onClick={() => linkAct(b, 'renew')}>Renew link</button>
                        {!b.cancelled_at && <button className={lk} onClick={() => linkAct(b, 'cancel')}>Cancel link</button>}
                      </span>
                    )}
                  </div>
                  <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>{COLS}{i === 0 && head('Entity', 'Filing', 'Payments', 'DocuSign')}
                    <tbody className="divide-y divide-zinc-100">
                      {fs.map((f) => tr(f.id, entName(f), kind(f),
                        !f.payment_lines.length ? muted('No payments') : f.status === 'emailed_waiting' ? <Button onClick={() => setConfirming(f)}>Confirm payments</Button> : <span>Confirmed</span>,
                        !signs(f) ? muted('Nothing to sign') : f.sign_status === 'signed' ? <span>Signed {day(f.signed_at ?? null)}</span> : <span className="text-zinc-700">Waiting for signature</span>,
                        <Link className={lk} to={yearPath(f)}>Open filing</Link>))}
                    </tbody>
                  </table>
                </div>
              )
            })}
          </Card>
        </section>
      )}

      {separate.length > 0 && (
        <section>
          <Section title={`Sent separately (${separate.length})`} sub="Not in bulk: they get their own review email." />
          <Card>
            <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>{COLS}
              <tbody className="divide-y divide-zinc-100">
                {separate.map(({ e, f }) => tr(f!.id, e.name, kind(f!), muted(''), muted((f as unknown as { bulk_separate_by?: string }).bulk_separate_by ? `By ${people[(f as unknown as { bulk_separate_by: string }).bulk_separate_by] ?? '—'}` : ''), <button className={lk} onClick={() => setSep(f!, false)}>Back to bulk</button>))}
              </tbody>
            </table>
          </Card>
        </section>
      )}

      {confirming && <ConfirmModal f={confirming} onClose={() => setConfirming(null)} onDone={() => { setConfirming(null); load() }} />}
      {preparing && (
        <Modal title={`Prepare DocuSign · ${entName(preparing)}`} wide onClose={() => { setPreparingId(null); load() }}>
          <SigningSection key={preparing.sign_status} filingId={preparing.id} signStatus={preparing.sign_status} signedAt={preparing.signed_at} signError={preparing.sign_error}
            canEdit={isAdmin} suggestEmail={lastEmail} onChanged={load} onOpened={() => { setPreparingId(null); load() }} />
        </Modal>
      )}
      {sending && <SendModal groupId={groupId} groupName={groupName} ready={ready} onClose={() => setSending(false)} onSent={() => { setSending(false); load() }} />}
    </div>
  )
}

function ConfirmModal({ f, onClose, onDone }: { f: F; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const lines = f.payment_lines.filter((l) => !l.phone_confirmed_at).sort((a, b) => a.department.localeCompare(b.department))
  const go = async () => {
    setBusy(true); setErr(null)
    const { error } = await supabase.rpc('staff_confirm_payments', { p_filing: f.id })
    setBusy(false)
    if (error) return setErr(error.message)
    onDone()
  }
  return (
    <Modal title="Confirm payments" wide="md" onClose={onClose}>
      <p className="-mt-2 mb-3 text-xs text-zinc-500">{f.entities.name} · {kind(f)}</p>
      <table className="w-full text-sm" style={{ tableLayout: 'fixed' }}>
        <colgroup><col style={{ width: '32%' }} /><col style={{ width: '22%' }} /><col style={{ width: '24%' }} /><col style={{ width: '22%' }} /></colgroup>
        <thead><tr className="border-b border-zinc-100 text-left text-xs text-zinc-500"><th className="py-2 font-medium">Pay to</th><th className="py-2 font-medium">Date</th><th className="py-2 font-medium">From</th><th className="py-2 text-right font-medium">Amount</th></tr></thead>
        <tbody className="divide-y divide-zinc-100">
          {lines.map((l) => (
            <tr key={l.id}>
              <td className="py-3">{l.direction === 'refund' ? 'Refund from ' : ''}{AUTH[l.department] ?? l.department}</td>
              <td className="py-3 text-zinc-600">{l.direction === 'refund' ? '' : day(l.payment_date ?? null) || 'When filed'}</td>
              <td className="py-3 text-zinc-600">{l.direction === 'refund' ? (l.bank_last4 ? `Deposit ••${l.bank_last4}` : 'Paper check') : l.method === 'efw' ? `Account ••${l.bank_last4 ?? '—'}` : 'Client pays'}</td>
              <td className="py-3 text-right font-medium tabular-nums">{money(Number(l.amount ?? 0))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-zinc-500">Confirm after going over these with the client on the phone. The client won’t be asked about them again.</p>
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
      <div className="mt-5 flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={go}>{busy ? 'Saving…' : 'Confirm'}</Button></div>
    </Modal>
  )
}

function SendModal({ groupId, groupName, ready, onClose, onSent }: { groupId: string; groupName: string; ready: { e: Ent; f: F }[]; onClose: () => void; onSent: () => void }) {
  // Send to starts with the DocuSign email most of the ready ones were prepared for
  const counts: Record<string, number> = {}
  for (const { f } of ready) if (signs(f) && email0(f)) counts[email0(f)] = (counts[email0(f)] ?? 0) + 1
  const first = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
  const [to, setTo] = useState(first)
  const [cc, setCc] = useState<string[]>([])
  const [typed, setTyped] = useState('')
  const okFor = (f: F) => !signs(f) || (['ready'].includes(f.sign_status ?? '') && email0(f) === to.trim().toLowerCase())
  const why = (f: F) => signs(f) && f.sign_status !== 'ready' ? 'Prepare the DocuSign first' : signs(f) && email0(f) !== to.trim().toLowerCase() ? `DocuSign is for ${email0(f) || 'another email'}` : ''
  const [picked, setPicked] = useState<Record<string, boolean>>(() => Object.fromEntries(ready.map(({ f }) => [f.id, true])))
  const chosen = ready.filter(({ f }) => picked[f.id] && okFor(f))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null)
  const addCc = () => { const v = typed.trim().toLowerCase(); if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) && !cc.includes(v)) setCc([...cc, v]); setTyped('') }
  const body = () => ({ kind: 'bulk_review', group_id: groupId, filing_ids: chosen.map(({ f }) => f.id), to: [to.trim().toLowerCase()], cc })
  const showPreview = async () => {
    setErr(null)
    const { data, error } = await supabase.functions.invoke('send-email', { body: { ...body(), preview: true } })
    if (error || data?.error) return setErr(data?.error ?? error?.message ?? 'Failed')
    setPreview({ subject: data.subject, html: data.html })
  }
  const send = async () => {
    if (!chosen.length) return
    setBusy(true); setErr(null)
    try {
      const year = Math.max(...chosen.map(({ f }) => f.tax_year))
      const pdf = bulkPdf(groupName, year, chosen.map(({ e, f }) => ({ name: e.name, label: kind(f), lines: f.payment_lines })))
      const { data, error } = await supabase.functions.invoke('send-email', { body: { ...body(), pdf: { name: `${groupName} - ${year} payments.pdf`, base64: pdf } } })
      if (error || data?.error) throw new Error(data?.error ?? error?.message ?? 'Failed')
      onSent()
    } catch (e) { setErr((e as Error).message) }
    setBusy(false)
  }
  return (
    <Modal title={`Send batch · ${groupName}`} wide="md" onClose={onClose}>
      <div className="mb-1 text-xs font-medium text-zinc-500">Send to</div>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-sm">
        <input className="min-w-56 flex-1 outline-none" value={to} onChange={(e) => setTo(e.target.value)} placeholder="email" />
      </div>
      <div className="mb-1 mt-4 text-xs font-medium text-zinc-500">CC</div>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-sm">
        {cc.map((c) => <span key={c} className="flex items-center gap-1 rounded-md bg-zinc-100 px-2 py-1">{c}<button onClick={() => setCc(cc.filter((x) => x !== c))}><X className="h-3 w-3" /></button></span>)}
        <input className="min-w-40 flex-1 outline-none" value={typed} onChange={(e) => setTyped(e.target.value)} onBlur={addCc} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addCc() } }} placeholder="Add email…" />
      </div>
      <div className="mb-1 mt-4 text-xs font-medium text-zinc-500">Entities in this batch</div>
      <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
        {ready.map(({ e, f }) => {
          const ok = okFor(f)
          return (
            <li key={f.id} className={`flex items-center gap-3 px-4 py-2.5 ${ok ? '' : 'text-zinc-400'}`}>
              <input type="checkbox" className="h-4 w-4 accent-zinc-900" disabled={!ok} checked={ok && !!picked[f.id]} onChange={(ev) => setPicked({ ...picked, [f.id]: ev.target.checked })} />
              <span className="flex-1 font-medium">{e.name}</span>
              <span className="text-xs">{ok ? kind(f) : why(f)}</span>
            </li>
          )
        })}
      </ul>
      {preview && (
        <div className="mt-4 overflow-hidden rounded-lg border border-zinc-200">
          <div className="border-b border-zinc-100 px-3 py-2 text-sm font-medium">{preview.subject}</div>
          <iframe title="Preview" srcDoc={preview.html.replace('<body style="margin:0;padding:0;">', '<body style="margin:0 auto;padding:16px 20px;">')} className="h-[380px] w-full bg-white" sandbox="" />
        </div>
      )}
      {err && <p className="mt-3 text-sm text-red-600">{err}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button disabled={!chosen.length} onClick={showPreview}>Preview email</Button>
        <Button variant="primary" disabled={!chosen.length || busy} onClick={send}>{busy ? 'Sending…' : `Send to ${chosen.length} ${chosen.length === 1 ? 'entity' : 'entities'}`}</Button>
      </div>
    </Modal>
  )
}
