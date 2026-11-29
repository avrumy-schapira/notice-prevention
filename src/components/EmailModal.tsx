import { useEffect, useState } from 'react'
import { Paperclip, Send, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { Button } from './ui'
import { Field, Modal, inputCls } from './Modal'

type Kind = 'review' | 'reminder' | 'paid_check'
const KINDS: [Kind, string, string][] = [
  ['review', 'Review payments', 'Before filing. The client confirms each payment or changes the bank / method.'],
  ['reminder', 'Payment reminder', '3 days before a payment date.'],
  ['paid_check', 'Did it go through?', 'About a week after the payment date. The client answers Paid / Not paid.'],
]
const isEmail = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)

async function call(body: object) {
  const { data, error } = await supabase.functions.invoke('send-email', { body })
  if (error) {
    let msg = error.message
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg } catch { /* keep */ }
    throw new Error(msg)
  }
  return data
}

export function EmailModal({ filingId, entityId, stage, openFlags, onClose, onSent }: {
  filingId: string; entityId: string; stage: string; openFlags: number; onClose: () => void; onSent: () => void
}) {
  const [kind, setKind] = useState<Kind>('review')
  const [to, setTo] = useState<string[]>([])
  const [typed, setTyped] = useState('')
  const [test, setTest] = useState(true)
  const [file, setFile] = useState<{ name: string; type: string; base64: string } | null>(null)
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null)
  const [sender, setSender] = useState<string | null | undefined>(undefined)
  const [saved, setSaved] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  useEffect(() => {
    supabase.from('mail_senders').select('email').eq('is_active', true).limit(1).then(({ data }) => setSender(data?.[0]?.email ?? null))
    supabase.from('email_recipients').select('email').eq('entity_id', entityId).then(({ data }) => setSaved((data ?? []).map((r) => r.email)))
  }, [entityId])
  useEffect(() => { if (!test && saved.length) setTo((t) => (t.length ? t : saved)) }, [test, saved])

  useEffect(() => {
    setPreview(null); setErr(null)
    const atts = kind === 'review' && file ? [{ name: file.name, type: file.type, base64: '' }] : []
    call({ filing_id: filingId, kind, preview: true, test, attachments: atts }).then(setPreview).catch((e) => setErr(e.message))
  }, [filingId, kind, test, file])

  const add = () => {
    const parts = typed.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
    const bad = parts.filter((p) => !isEmail(p))
    setTo([...new Set([...to, ...parts.filter(isEmail)])]); setTyped(bad.join(' '))
  }
  const pick = (f: File | undefined) => {
    if (!f) return setFile(null)
    if (f.size > 15 * 1024 * 1024) return alert('The file is over 15 MB.')
    const r = new FileReader()
    r.onload = () => setFile({ name: f.name, type: f.type || 'application/pdf', base64: String(r.result).split(',')[1] })
    r.readAsDataURL(f)
  }
  const send = async () => {
    const list = [...to, ...typed.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(isEmail)]
    if (!list.length) return setErr('Add at least one email address.')
    setBusy(true); setErr(null)
    try {
      const r = await call({ filing_id: filingId, kind, to: list, test, attachments: kind === 'review' && file ? [file] : [] })
      setDone(`Sent to ${r.to.join(', ')}`); onSent()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const blocked = !test && kind === 'review' && openFlags > 0

  return (
    <Modal title="Email client" onClose={onClose} wide>
      {done ? (
        <div className="space-y-4">
          <p className="text-sm text-emerald-700">{done}.</p>
          <p className="text-sm text-zinc-600">The client’s answers will show on this page under Payments, and in Client approvals.</p>
          <div className="flex justify-end"><Button variant="primary" onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <div className="space-y-5">
          {sender === null && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">No Gmail account is connected yet. Connect one in Settings first.</p>}
          <div className="grid grid-cols-3 gap-2">
            {KINDS.map(([k, label, hint]) => (
              <button key={k} onClick={() => setKind(k)}
                className={`rounded-lg border px-3 py-2.5 text-left ${kind === k ? 'border-zinc-900 ring-1 ring-zinc-900' : 'border-zinc-200 hover:border-zinc-400'}`}>
                <div className="text-sm font-medium">{label}</div>
                <div className="mt-0.5 text-xs leading-snug text-zinc-500">{hint}</div>
              </button>
            ))}
          </div>

          <Field label="To" hint={test ? 'Test: type any address. Nothing is saved to the client.' : 'Saved as this client’s email for next time.'}>
            <div className={`${inputCls} flex h-auto min-h-9 flex-wrap items-center gap-1.5 py-1.5`}>
              {to.map((e) => (
                <span key={e} className="inline-flex h-6 items-center gap-1 rounded-md bg-zinc-100 pl-2 pr-1 text-xs">
                  {e}<button onClick={() => setTo(to.filter((x) => x !== e))} className="text-zinc-400 hover:text-zinc-900"><X className="h-3 w-3" /></button>
                </span>
              ))}
              <input className="min-w-40 flex-1 bg-transparent text-sm outline-none" value={typed} placeholder={to.length ? '' : 'name@example.com'}
                onChange={(e) => setTyped(e.target.value)} onBlur={add} onKeyDown={(e) => { if (['Enter', ',', ';', ' '].includes(e.key)) { e.preventDefault(); add() } }} />
            </div>
          </Field>

          <div className="flex items-center justify-between gap-4">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} className="h-4 w-4 accent-zinc-900" />Test email (subject starts with [TEST])</label>
            {kind === 'review' && stage === 'return' && (
              <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-300 px-3 text-sm font-medium hover:bg-zinc-50">
                <Paperclip className="h-4 w-4" />{file ? file.name : 'Attach return PDF'}
                <input type="file" accept="application/pdf" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
              </label>
            )}
          </div>

          <div className="overflow-hidden rounded-lg border border-zinc-200">
            <div className="border-b border-zinc-200 bg-zinc-50 px-4 py-2.5 text-sm"><span className="text-zinc-500">Subject: </span><span className="font-medium">{preview?.subject ?? '…'}</span></div>
            {preview ? <iframe title="Email preview" srcDoc={preview.html} className="h-[460px] w-full bg-white" sandbox="" />
              : <div className="flex h-[460px] items-center justify-center text-sm text-zinc-400">{err ? '' : 'Loading preview…'}</div>}
          </div>

          {blocked && <p className="text-sm text-amber-700">Clear the {openFlags} open check{openFlags > 1 ? 's' : ''} before emailing the client for real.</p>}
          {err && <p className="text-sm text-red-600">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={busy || !sender || blocked} onClick={send}><Send />{busy ? 'Sending…' : test ? 'Send test' : 'Send'}</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
