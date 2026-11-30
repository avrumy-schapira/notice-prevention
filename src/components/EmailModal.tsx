import { useEffect, useRef, useState } from 'react'
import { Pencil, Paperclip, RotateCcw, Send, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { Button } from './ui'
import { Field, Modal, inputCls } from './Modal'

type Kind = 'review' | 'reminder' | 'paid_check' | 'update'
const KINDS: [Kind, string, string][] = [
  ['review', 'Review payments', 'Before filing. Sent by the admin. The client confirms each payment or changes the bank / method.'],
  ['reminder', 'Payment reminder', 'Goes out automatically 3 days before the payment date. Here: test only.'],
  ['paid_check', 'Did it go through?', 'Goes out automatically a week after the payment date. Here: test only.'],
]
export const PLACEHOLDERS = '{client} {filing} {year} {date} · on their own line: {payments} {pay_yourself} {reminder_notes} {button} {attachment}'
const isEmail = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)

export async function callSendEmail(body: object) {
  const { data, error } = await supabase.functions.invoke('send-email', { body })
  if (error) {
    let msg = error.message
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg } catch { /* keep */ }
    throw new Error(msg)
  }
  return data
}

export function EmailModal({ filingId, entityId, stage, openFlags, update = false, onClose, onSent }: {
  filingId: string; entityId: string; stage: string; openFlags: number; update?: boolean; onClose: () => void; onSent: () => void
}) {
  const [kind, setKind] = useState<Kind>(update ? 'update' : 'review')
  const [to, setTo] = useState<string[]>([])
  const [typed, setTyped] = useState('')
  const [test, setTest] = useState(true)
  const [file, setFile] = useState<{ name: string; type: string; base64: string } | null>(null)
  const [tpl, setTpl] = useState<{ subject: string; body: string } | null>(null)
  const [orig, setOrig] = useState<{ subject: string; body: string } | null>(null)
  const [preview, setPreview] = useState<{ subject: string; html: string; to?: string[] | null; threaded?: boolean } | null>(null)
  const [senders, setSenders] = useState<{ email: string; roles: string[] }[] | null>(null)
  const [saved, setSaved] = useState<string[]>([])
  const [karbon, setKarbon] = useState<{ email: string; name: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const clientMail = kind === 'review' || kind === 'update'
  const isTest = clientMail ? test : true

  useEffect(() => {
    supabase.from('mail_senders').select('email, roles').eq('is_active', true).then(({ data }) => setSenders((data as { email: string; roles: string[] }[]) ?? []))
    supabase.from('email_recipients').select('email').eq('entity_id', entityId).then(({ data }) => setSaved((data ?? []).map((r) => r.email)))
    // Karbon: this client's email, and the emails of the people in its Karbon client group
    supabase.from('entities').select('email, name, client_group_id').eq('id', entityId).single().then(async ({ data: e }) => {
      const rows: { email: string | null; name: string }[] = e ? [e] : []
      if (e?.client_group_id) {
        const { data: g } = await supabase.from('entities').select('email, name').eq('client_group_id', e.client_group_id).neq('id', entityId).not('email', 'is', null)
        rows.push(...(g ?? []))
      }
      const seen = new Set<string>()
      setKarbon(rows.filter((r) => r.email).map((r) => ({ email: r.email!.trim().toLowerCase(), name: r.name })).filter((r) => isEmail(r.email) && !seen.has(r.email) && !!seen.add(r.email)))
    })
  }, [entityId])
  useEffect(() => { if (!isTest && saved.length) setTo((t) => (t.length ? t : saved)) }, [isTest, saved])
  // update: same test / real setting as the email it replies to
  useEffect(() => {
    if (!update) return
    supabase.from('email_log').select('test').eq('filing_id', filingId).in('kind', ['review', 'update']).order('sent_at', { ascending: false }).limit(1)
      .then(({ data }) => { if (data?.[0]) setTest(!!data[0].test) })
  }, [update, filingId])
  // update: send to the people on the email it replies to
  useEffect(() => { if (update && preview?.to?.length) setTo((t) => (t.length ? t : preview.to!)) }, [update, preview])

  // load the saved template when the type changes
  useEffect(() => {
    setTpl(null); setOrig(null); setPreview(null); setErr(null); setEditing(false)
    supabase.from('email_templates').select('subject, body').eq('kind', kind).single().then(({ data }) => { setTpl(data); setOrig(data) })
  }, [kind])
  // live preview of the edited text
  useEffect(() => {
    if (!tpl) return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const atts = kind === 'review' && file ? [{ name: file.name, type: file.type, base64: '' }] : []
      callSendEmail({ filing_id: filingId, kind, preview: true, test: isTest, subject: tpl.subject, body: tpl.body, attachments: atts })
        .then((p) => { setPreview(p); setErr(null) }).catch((e) => setErr(e.message))
    }, 400)
  }, [filingId, kind, isTest, file, tpl])

  const add = () => {
    const parts = typed.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
    setTo([...new Set([...to, ...parts.filter(isEmail)])]); setTyped(parts.filter((p) => !isEmail(p)).join(' '))
  }
  const pick = (f: File | undefined) => {
    if (!f) return setFile(null)
    if (f.size > 15 * 1024 * 1024) return alert('The file is over 15 MB.')
    const r = new FileReader()
    r.onload = () => setFile({ name: f.name, type: f.type || 'application/pdf', base64: String(r.result).split(',')[1] })
    r.readAsDataURL(f)
  }
  const send = async () => {
    const list = [...new Set([...to, ...typed.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(isEmail)])]
    if (!list.length) return setErr('Add at least one email address.')
    setBusy(true); setErr(null)
    try {
      const r = await callSendEmail({ filing_id: filingId, kind, to: list, test: isTest, subject: tpl?.subject, body: tpl?.body, attachments: kind === 'review' && file ? [file] : [] })
      setDone(`Sent from ${r.from} to ${r.to.join(', ')}`); onSent()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  const role = clientMail ? 'review' : 'auto'
  const from = senders?.find((s) => s.roles?.includes(role))?.email ?? senders?.[0]?.email ?? null
  const blocked = !isTest && openFlags > 0 && !update
  const edited = tpl && orig && (tpl.subject !== orig.subject || tpl.body !== orig.body)

  return (
    <Modal title={update ? 'Send update' : 'Email client'} onClose={onClose} wide={editing ? 'xl' : true}>
      {done ? (
        <div className="space-y-4">
          <p className="text-sm text-emerald-700">{done}.</p>
          <p className="text-sm text-zinc-600">The client’s answers show on this page under Payments, and in Client approvals.</p>
          <div className="flex justify-end"><Button variant="primary" onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <div className="space-y-5">
          {senders && !senders.length && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">No Gmail account is connected yet. Connect one in Settings first.</p>}
          {update && (
            <p className="text-sm text-zinc-600">
              Only the payments added or changed since the email. {preview?.threaded === false ? 'No earlier email was found for this, so it goes as a new email.' : 'Sent as a reply in the same email thread.'} The client’s link opens just these payments.
            </p>
          )}
          {!update && <div className="grid grid-cols-3 gap-2">
            {KINDS.map(([k, label, hint]) => (
              <button key={k} onClick={() => setKind(k)}
                className={`rounded-lg border px-3 py-2.5 text-left ${kind === k ? 'border-zinc-900 ring-1 ring-zinc-900' : 'border-zinc-200 hover:border-zinc-400'}`}>
                <div className="text-sm font-medium">{label}</div>
                <div className="mt-0.5 text-xs leading-snug text-zinc-500">{hint}</div>
              </button>
            ))}
          </div>}

          <div className="grid grid-cols-[1fr_auto] items-end gap-4">
            <Field label="To" hint={isTest ? 'Test: type any address. Nothing is saved to the client.' : 'Every address here is saved to this client’s email list.'}>
              <div className={`${inputCls} flex h-auto min-h-9 flex-wrap items-center gap-1.5 py-1.5`}>
                {to.map((e) => (
                  <span key={e} className="inline-flex h-6 items-center gap-1 rounded-md bg-zinc-100 pl-2 pr-1 text-xs">
                    {e}<button onClick={() => setTo(to.filter((x) => x !== e))} className="text-zinc-400 hover:text-zinc-900"><X className="h-3 w-3" /></button>
                  </span>
                ))}
                <input className="min-w-40 flex-1 bg-transparent text-sm outline-none" value={typed} placeholder={to.length ? '' : 'name@example.com'}
                  onChange={(e) => setTyped(e.target.value)} onBlur={add} onKeyDown={(e) => { if (['Enter', ',', ';', ' '].includes(e.key)) { e.preventDefault(); add() } }} />
              </div>
              {saved.filter((e) => !to.includes(e)).length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-zinc-500">Saved for this client:</span>
                  {saved.filter((e) => !to.includes(e)).map((e) => (
                    <button key={e} type="button" onClick={() => setTo([...to, e])} className="inline-flex h-6 items-center rounded-md border border-dashed border-zinc-300 px-2 hover:border-zinc-900">+ {e}</button>
                  ))}
                </div>
              )}
              {karbon.filter((k) => !to.includes(k.email) && !saved.includes(k.email)).length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-zinc-500">From Karbon:</span>
                  {karbon.filter((k) => !to.includes(k.email) && !saved.includes(k.email)).map((k) => (
                    <button key={k.email} type="button" onClick={() => setTo([...to, k.email])} title={k.name} className="inline-flex h-6 items-center rounded-md border border-dashed border-zinc-300 px-2 hover:border-zinc-900">+ {k.email} <span className="ml-1 text-zinc-400">{k.name}</span></button>
                  ))}
                </div>
              )}
            </Field>
            <div className="pb-5 text-sm text-zinc-500">From <span className="font-medium text-zinc-800">{from ?? '—'}</span></div>
          </div>

          <div className="flex items-center justify-between gap-4">
            {clientMail
              ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} className="h-4 w-4 accent-zinc-900" />Test email (subject starts with [TEST])</label>
              : <span className="text-sm text-zinc-500">Test email (subject starts with [TEST]). It doesn’t count as the automatic email.</span>}
            {kind === 'review' && stage === 'return' && (
              <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-300 px-3 text-sm font-medium hover:bg-zinc-50">
                <Paperclip className="h-4 w-4" />{file ? file.name : 'Attach return PDF'}
                <input type="file" accept="application/pdf" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
              </label>
            )}
          </div>

          <div className={editing ? 'grid grid-cols-2 gap-4' : ''}>
            {editing && (
              <div className="space-y-3">
                <Field label="Subject"><input className={inputCls} value={tpl?.subject ?? ''} onChange={(e) => setTpl({ ...tpl!, subject: e.target.value })} disabled={!tpl} /></Field>
                <Field label="Email text" hint={<>Changes here are for this email only. Placeholders: {PLACEHOLDERS}</>}>
                  <textarea className={`${inputCls} h-[380px] resize-none py-2 font-mono text-xs leading-relaxed`} value={tpl?.body ?? ''} onChange={(e) => setTpl({ ...tpl!, body: e.target.value })} disabled={!tpl} />
                </Field>
              </div>
            )}
            <div>
              <div className="mb-1.5 flex h-6 items-center justify-between">
                <span className="text-sm font-medium text-zinc-700">Preview{edited ? ' (edited)' : ''}</span>
                <div className="flex items-center gap-3">
                  {edited && <button onClick={() => setTpl(orig)} className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 hover:text-zinc-900"><RotateCcw className="h-3 w-3" />Back to the saved template</button>}
                  <button onClick={() => setEditing(!editing)} disabled={!tpl} className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 hover:text-zinc-900"><Pencil className="h-3 w-3" />{editing ? 'Done editing' : 'Edit email'}</button>
                </div>
              </div>
              <div className="overflow-hidden rounded-lg border border-zinc-200">
                <div className="truncate border-b border-zinc-200 bg-zinc-50 px-3 py-2 text-xs"><span className="text-zinc-500">Subject: </span><span className="font-medium">{preview?.subject ?? '…'}</span></div>
                {preview ? <iframe title="Email preview" srcDoc={preview.html} className="h-[436px] w-full bg-white" sandbox="" />
                  : <div className="flex h-[436px] items-center justify-center text-sm text-zinc-400">Loading preview…</div>}
              </div>
            </div>
          </div>

          {blocked && <p className="text-sm text-amber-700">Clear the {openFlags} open check{openFlags > 1 ? 's' : ''} before emailing the client for real.</p>}
          {err && <p className="text-sm text-red-600">{err}</p>}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={busy || !senders?.length || blocked || !tpl} onClick={send}><Send />{busy ? 'Sending…' : isTest ? 'Send test' : 'Send'}</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
