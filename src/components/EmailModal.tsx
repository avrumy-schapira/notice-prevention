import { useEffect, useRef, useState } from 'react'
import { Paperclip, RotateCcw, Send, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { Button } from './ui'
import { Modal, inputCls } from './Modal'

export const PLACEHOLDERS = '{client} {filing} {Filing} {year} {date} · on their own line: {payments} {pay_yourself} {reminder_notes} {button} {attachment} {docusign}'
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

type Tpl = { subject: string; body: string }

// Review email to the client (or, with `update`, a reply in the same thread with only the changed payments)
export function EmailModal({ filingId, entityId, stage, signing = stage === 'return', openFlags, signReady = true, update = false, onClose, onSent }: {
  filingId: string; entityId: string; stage: string; signing?: boolean; openFlags: number; signReady?: boolean; update?: boolean; onClose: () => void; onSent: () => void
}) {
  const kind = update ? 'update' : 'review'
  const [to, setTo] = useState<string[]>([])
  // a return: the DocuSign signer gets the email with the button, everyone else a copy (no picking)
  const [signer, setSigner] = useState<string | null>(null)
  const [prep, setPrep] = useState<string | null>(null)
  const [ccPrep, setCcPrep] = useState(true)
  useEffect(() => { supabase.from('app_settings').select('value').eq('key', 'cc_preparer_default').maybeSingle().then(({ data }) => { if (data) setCcPrep(data.value !== 'off') }) }, [])
  const [typed, setTyped] = useState('')
  const [file, setFile] = useState<{ name: string; type: string; base64: string } | null>(null)
  const [tpl, setTpl] = useState<Tpl | null>(null)
  const [orig, setOrig] = useState<Tpl | null>(null)
  const [preview, setPreview] = useState<{ subject: string; html: string; to?: string[] | null; threaded?: boolean } | null>(null)
  const [from, setFrom] = useState<string | null | undefined>(undefined)
  const [suggest, setSuggest] = useState<{ email: string; name?: string }[]>([])
  const [tab, setTab] = useState<'preview' | 'edit'>('preview')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)

  // sender, template, and the client's addresses (saved first, then Karbon)
  useEffect(() => {
    supabase.from('mail_senders').select('email, roles').eq('is_active', true).then(({ data }) => {
      const s = (data as { email: string; roles: string[] }[]) ?? []
      setFrom(s.find((x) => x.roles?.includes('review'))?.email ?? s[0]?.email ?? null)
    })
    supabase.from('email_templates').select('subject, body').eq('kind', kind).single().then(({ data }) => { setTpl(data); setOrig(data) })
    ;(async () => {
      const { data: saved } = await supabase.from('email_recipients').select('email').eq('entity_id', entityId)
      const { data: fs } = await supabase.from('filings').select('signers').eq('id', filingId).single()
      const ds = String(((fs?.signers ?? []) as { email?: string }[])[0]?.email ?? '').trim().toLowerCase()
      const sg = !update && signing && isEmail(ds) ? ds : null
      setSigner(sg)
      const { data: e } = await supabase.from('entities').select('email, name, client_group_id, assigned_preparer').eq('id', entityId).single()
      // the preparer is CC'd on the copy (assigned in Karbon)
      const pe = e?.assigned_preparer?.trim().toLowerCase()
      setPrep(pe && isEmail(pe) ? pe : null)
      const rows: { email: string | null; name?: string }[] = [...(saved ?? []).map((x) => ({ email: x.email }))]
      if (e) rows.push(e)
      if (e?.client_group_id) {
        const { data: g } = await supabase.from('entities').select('email, name').eq('client_group_id', e.client_group_id).neq('id', entityId).not('email', 'is', null)
        rows.push(...(g ?? []))
      }
      const seen = new Set<string>()
      const list = rows.filter((r) => r.email).map((r) => ({ email: r.email!.trim().toLowerCase(), name: r.name }))
        .filter((r) => isEmail(r.email) && !seen.has(r.email) && !!seen.add(r.email))
      setSuggest(list)
      // start with the addresses already saved for this client
      // start with the DocuSign signer (a return), then the addresses already saved for this client
      const start = [...new Set([...(sg ? [sg] : []), ...(saved ?? []).map((x) => x.email.trim().toLowerCase())])]
      if (start.length) setTo((t) => (t.length ? t : start))
    })()
  }, [entityId, kind, filingId, signing, update])

  // live preview
  useEffect(() => {
    if (!tpl) return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const atts = file ? [{ name: file.name, type: file.type, base64: '' }] : []
      callSendEmail({ filing_id: filingId, kind, preview: true, test: false, subject: tpl.subject, body: tpl.body, attachments: atts })
        .then((p) => { setPreview(p); setErr(null) }).catch((e) => setErr(e.message))
    }, 400)
  }, [filingId, kind, file, tpl])
  // update: same people as the email it replies to
  useEffect(() => { if (update && preview?.to?.length) setTo((t) => (t.length ? t : preview.to!)) }, [update, preview])

  const add = (list = typed) => {
    const parts = list.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
    setTo((t) => [...new Set([...t, ...parts.filter(isEmail)])]); setTyped(parts.filter((p) => !isEmail(p)).join(' '))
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
      const r = await callSendEmail({ filing_id: filingId, kind, to: list, cc: ccPrep && prep ? [prep] : [], test: false, subject: tpl?.subject, body: tpl?.body, attachments: file ? [file] : [] })
      setDone(update ? `Sent to ${r.to.join(', ')}` : `Sent to ${r.to.join(', ')}${r.copy?.length ? `; copy to ${r.copy.join(', ')}` : ''}`); onSent()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  // a return's review email waits for its DocuSign to be prepared
  const notPrepared = !update && signing && !signReady
  const blocked = openFlags > 0 || notPrepared
  const edited = tpl && orig && (tpl.subject !== orig.subject || tpl.body !== orig.body)
  const more = suggest.filter((s) => !to.includes(s.email))

  if (done) return (
    <Modal title={update ? 'Send update' : 'Email client'} onClose={onClose}>
      <p className="text-sm text-emerald-700">{done}.</p>
      <div className="mt-6 flex justify-end"><Button variant="primary" onClick={onClose}>Done</Button></div>
    </Modal>
  )

  return (
    <Modal title={update ? 'Send update' : 'Email client'} onClose={onClose} wide>
      <div className="space-y-4">
        {from === null && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">No Gmail account is connected. Connect one in Settings.</p>}

        {/* To */}
        <div>
          <div className={`${inputCls} flex h-auto min-h-10 flex-wrap items-center gap-1.5 py-1.5`}>
            <span className="text-sm text-zinc-500">To</span>
            {to.map((e) => (
              <span key={e} className="inline-flex h-6 items-center gap-1 rounded-md bg-zinc-100 pl-2 pr-1 text-xs">
                {e}{e === signer && <span className="font-medium">· signs</span>}
                {e !== signer && <button onClick={() => setTo(to.filter((x) => x !== e))} className="text-zinc-400 hover:text-zinc-900"><X className="h-3 w-3" /></button>}
              </span>
            ))}
            <input className="min-w-40 flex-1 bg-transparent text-sm outline-none" value={typed} placeholder={to.length ? '' : 'name@example.com'}
              onChange={(e) => setTyped(e.target.value)} onBlur={() => add()} onKeyDown={(e) => { if (['Enter', ',', ';', ' '].includes(e.key)) { e.preventDefault(); add() } }} />
          </div>
          {signer && to.length > 1 && <p className="mt-1.5 text-xs text-zinc-500">{signer} signs the DocuSign and gets the email with the button. Everyone else gets a copy without it.</p>}
          {prep && (
            <label className="mt-1.5 flex items-center gap-2 text-xs text-zinc-600">
              <input type="checkbox" checked={ccPrep} onChange={(e) => setCcPrep(e.target.checked)} />CC preparer {prep}
            </label>
          )}
          {more.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {more.map((s) => (
                <button key={s.email} type="button" title={s.name} onClick={() => setTo([...to, s.email])}
                  className="h-6 rounded-md border border-dashed border-zinc-300 px-2 text-xs text-zinc-600 hover:border-zinc-900 hover:text-zinc-900">+ {s.email}</button>
              ))}
            </div>
          )}
        </div>

        {/* Preview / Edit */}
        <div className="overflow-hidden rounded-lg border border-zinc-200">
          <div className="flex h-10 items-center gap-4 border-b border-zinc-200 bg-zinc-50 px-3 text-sm">
            {(update ? ['preview'] as const : ['preview', 'edit'] as const).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={`h-10 border-b-2 font-medium ${tab === t ? 'border-zinc-900 text-zinc-900' : 'border-transparent text-zinc-500 hover:text-zinc-900'}`}>
                {t === 'preview' ? 'Preview' : 'Edit'}
              </button>
            ))}
            {edited && <button onClick={() => setTpl(orig)} className="ml-auto inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-900"><RotateCcw className="h-3 w-3" />Undo changes</button>}
          </div>
          {tab === 'preview' ? (
            <>
              <div className="truncate border-b border-zinc-100 px-3 py-2 text-sm font-medium">{preview?.subject ?? '…'}</div>
              {preview ? <iframe title="Email preview" srcDoc={preview.html.replace('<body style="margin:0;padding:0;">', '<body style="margin:0 auto;padding:20px 24px;max-width:640px;">')} className="h-[420px] w-full bg-white" sandbox="" />
                : <div className="flex h-[420px] items-center justify-center text-sm text-zinc-400">Loading…</div>}
            </>
          ) : (
            <div className="space-y-2 p-3">
              {!update && <input className={inputCls} value={tpl?.subject ?? ''} onChange={(e) => setTpl({ ...tpl!, subject: e.target.value })} disabled={!tpl} />}
              <textarea className={`${inputCls} h-[400px] resize-none py-2 font-mono text-xs leading-relaxed`} value={tpl?.body ?? ''} onChange={(e) => setTpl({ ...tpl!, body: e.target.value })} disabled={!tpl} />
            </div>
          )}
        </div>

        {openFlags > 0 && <p className="text-sm text-amber-700">Clear the {openFlags} open check{openFlags > 1 ? 's' : ''} first.</p>}
        {notPrepared && <p className="text-sm text-amber-700">Prepare the DocuSign first (Signing section on the filing). The email can go out once it’s prepared.</p>}
        {err && <p className="text-sm text-red-600">{err}</p>}

        <div className="flex items-center gap-3">
          {!update && stage === 'return' && (
            <label className="inline-flex h-9 max-w-64 cursor-pointer items-center gap-1.5 truncate rounded-lg border border-zinc-300 px-3 text-sm font-medium hover:bg-zinc-50">
              <Paperclip className="h-4 w-4 shrink-0" /><span className="truncate">{file ? file.name : 'Attach return'}</span>
              <input type="file" accept="application/pdf" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
            </label>
          )}
          <span className="truncate text-xs text-zinc-400">{from ? `From ${from}` : ''}</span>
          <div className="ml-auto flex gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={busy || !from || blocked || !tpl} onClick={send}><Send />{busy ? 'Sending…' : 'Send'}</Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}
