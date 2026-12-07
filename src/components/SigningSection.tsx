import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { date } from '../lib/format'
import { Button, Card, SectionTitle } from './ui'
import { Modal, inputCls } from './Modal'

type Doc = { id: string; name: string; path: string; created_at: string }

export async function callDs(body: object) {
  const { data, error } = await supabase.functions.invoke('ds', { body })
  if (error) {
    let msg = error.message
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg } catch { /* keep */ }
    throw new Error(msg)
  }
  return data
}
const cap = (w: string) => w.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase())
// "KLEIN, SHIMON & YIDES" -> ["Shimon Klein", "Yides Klein"]
const peopleOf = (name: string) => {
  const m = name.match(/^\s*([^,]+),\s*([^&]+?)\s*&\s*(.+?)\s*$/)
  if (m) return [`${cap(m[2])} ${cap(m[1])}`, `${cap(m[3])} ${cap(m[1])}`]
  const one = name.match(/^\s*([^,&]+),\s*([^,&]+?)\s*$/)
  return one ? [`${cap(one[2])} ${cap(one[1])}`] : [name]
}

// Returns only. 1) upload the forms to sign, 2) Prepare: DocuSign's own screen opens with the forms and the client,
// you place the boxes (or apply a matching template) and press Send — the client gets nothing from DocuSign,
// 3) the review email can go out, 4) the client signs on the site.
export function SigningSection({ filingId, entityId, clientName, signStatus, signedAt, signError, canEdit, onChanged }: {
  filingId: string; entityId: string; clientName: string; signStatus?: string; signedAt?: string | null; signError?: string | null; canEdit: boolean; onChanged?: () => void
}) {
  const [docs, setDocs] = useState<Doc[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [ask, setAsk] = useState<null | { email: string; names: string[] }>(null)
  const st = signStatus ?? 'not_sent'
  const locked = st !== 'not_sent' && st !== 'voided'

  const load = useCallback(async () => {
    const { data } = await supabase.from('filing_documents').select('id, name, path, created_at').eq('filing_id', filingId).eq('kind', 'authorization').order('created_at')
    setDocs((data as Doc[]) ?? [])
  }, [filingId])
  useEffect(() => { load() }, [load])

  const check = useCallback(async () => {
    try { await callDs({ action: 'status', filing_id: filingId }); onChanged?.() } catch (e) { setErr((e as Error).message) }
  }, [filingId, onChanged])
  // back from DocuSign's preparing screen (pop-up): check right away
  useEffect(() => {
    const onMsg = (e: MessageEvent) => { if (e.data === 'ds-prepared') check() }
    const onFocus = () => { if (st === 'preparing') check() }
    window.addEventListener('message', onMsg); window.addEventListener('focus', onFocus)
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('focus', onFocus) }
  }, [check, st])

  const upload = async (files: FileList | null) => {
    if (!files?.length) return
    setErr(null); setBusy('upload')
    try {
      for (const f of Array.from(files)) {
        if (f.type && f.type !== 'application/pdf') throw new Error(`${f.name} is not a PDF.`)
        if (f.size > 25 * 1024 * 1024) throw new Error(`${f.name} is over 25 MB.`)
        const path = `${filingId}/${crypto.randomUUID()}.pdf`
        const up = await supabase.storage.from('filing-docs').upload(path, f, { contentType: 'application/pdf' })
        if (up.error) throw up.error
        const { data: u } = await supabase.auth.getUser()
        const ins = await supabase.from('filing_documents').insert({ filing_id: filingId, kind: 'authorization', name: f.name, path, size: f.size, uploaded_by: u.user?.id })
        if (ins.error) throw ins.error
      }
      await load()
    } catch (e) { setErr((e as Error).message) }
    setBusy(null)
  }
  const view = async (d: Doc) => {
    const { data, error } = await supabase.storage.from('filing-docs').createSignedUrl(d.path, 120)
    if (error) return setErr(error.message)
    window.open(data.signedUrl, '_blank', 'noopener')
  }
  const remove = async (d: Doc) => {
    if (!confirm(`Remove ${d.name}?`)) return
    const del = await supabase.from('filing_documents').delete().eq('id', d.id)
    if (del.error) return setErr(del.error.message)
    await supabase.storage.from('filing-docs').remove([d.path])
    load()
  }

  // who signs: the saved signer (or the client's email) and the names from the client name
  const openAsk = async () => {
    setErr(null)
    const { data: r } = await supabase.from('email_recipients').select('email, is_signer').eq('entity_id', entityId)
    const { data: e } = await supabase.from('entities').select('email').eq('id', entityId).single()
    const email = (r ?? []).find((x) => x.is_signer)?.email ?? (r ?? [])[0]?.email ?? e?.email ?? ''
    setAsk({ email, names: peopleOf(clientName) })
  }
  const prepare = async () => {
    if (!ask) return
    setErr(null); setBusy('prepare')
    const w = window.open('', 'ds-prepare', 'width=1200,height=850')
    try {
      const r = await callDs({ action: 'prepare', filing_id: filingId, email: ask.email, names: ask.names })
      if (w) w.location.href = r.url; else window.open(r.url, 'ds-prepare', 'width=1200,height=850')
      setAsk(null); onChanged?.()
    } catch (e) { w?.close(); setErr((e as Error).message) }
    setBusy(null)
  }
  const reopen = async () => {
    setErr(null); setBusy('prepare')
    const w = window.open('', 'ds-prepare', 'width=1200,height=850')
    try { const r = await callDs({ action: 'prepare', filing_id: filingId, email: 'x@x.x', names: ['x'] }); if (w) w.location.href = r.url }
    catch (e) { w?.close(); setErr((e as Error).message) }
    setBusy(null)
  }
  const redo = async () => {
    if (!confirm('Start the DocuSign over? The prepared envelope is cancelled.')) return
    setErr(null); setBusy('redo')
    try { await callDs({ action: 'redo', filing_id: filingId }); onChanged?.() } catch (e) { setErr((e as Error).message) }
    setBusy(null)
  }

  const status = {
    not_sent: docs.length ? 'Not prepared yet' : 'Add the forms to sign, then prepare the DocuSign',
    voided: 'Cancelled. Prepare it again',
    preparing: 'Being prepared in DocuSign. Place the boxes and press Send there',
    ready: 'Prepared. The client can sign',
    sent: 'Prepared. The client can sign',
    signed: `Signed ${date(signedAt)}`,
    declined: 'The client declined to sign',
    error: 'DocuSign problem',
  }[st] ?? st

  return (
    <section>
      <SectionTitle>Signing</SectionTitle>
      <Card>
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
          <span className="flex-1 text-zinc-600">{status}</span>
          {canEdit && (st === 'not_sent' || st === 'voided') && <Button variant="primary" disabled={!docs.length || !!busy} onClick={openAsk}>Prepare for signing</Button>}
          {canEdit && st === 'preparing' && <Button disabled={!!busy} onClick={reopen}>Open DocuSign</Button>}
          {canEdit && ['preparing', 'ready', 'sent', 'error', 'declined'].includes(st) && <Button disabled={!!busy} onClick={redo}>Redo</Button>}
          {st !== 'not_sent' && <Button disabled={!!busy} onClick={check}>Check DocuSign</Button>}
        </div>
        <div className="border-t border-zinc-100 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex-1 text-sm font-medium text-zinc-900">Forms to sign</div>
            {canEdit && !locked && (
              <label className={`inline-flex h-8 cursor-pointer items-center rounded-lg border border-zinc-300 px-3 text-sm font-medium text-zinc-800 hover:bg-zinc-50 ${busy ? 'pointer-events-none opacity-40' : ''}`}>
                {busy === 'upload' ? 'Uploading…' : 'Add forms'}
                <input type="file" accept="application/pdf" multiple className="hidden" onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
              </label>
            )}
          </div>
          {!docs.length ? <div className="mt-1 text-sm text-zinc-400">None yet</div> : (
            <div className="mt-1 divide-y divide-zinc-100">
              {docs.map((d) => (
                <div key={d.id} className="flex items-center gap-3 py-1.5 text-sm">
                  <button type="button" onClick={() => view(d)} className="min-w-0 flex-1 truncate text-left text-zinc-700 hover:underline">{d.name}</button>
                  <span className="text-xs text-zinc-400">{date(d.created_at)}</span>
                  {canEdit && !locked && <button type="button" onClick={() => remove(d)} className="text-xs text-zinc-500 hover:text-zinc-900">Remove</button>}
                </div>
              ))}
            </div>
          )}
        </div>
        {st === 'error' && signError && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-zinc-600">{signError}</div>}
        {err && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-red-600">{err}</div>}
      </Card>

      {ask && (
        <Modal title="Prepare for signing" onClose={() => setAsk(null)}>
          <div className="space-y-3 text-sm">
            <label className="block"><span className="text-zinc-600">Signer’s email</span>
              <input className={`${inputCls} mt-1`} value={ask.email} onChange={(e) => setAsk({ ...ask, email: e.target.value })} placeholder="name@example.com" /></label>
            {ask.names.map((n, i) => (
              <label key={i} className="block"><span className="text-zinc-600">{ask.names.length > 1 ? (i === 0 ? 'Taxpayer' : 'Spouse') : 'Signs'}</span>
                <input className={`${inputCls} mt-1`} value={n} onChange={(e) => setAsk({ ...ask, names: ask.names.map((x, j) => (j === i ? e.target.value : x)) })} /></label>
            ))}
            <div className="flex gap-3 text-xs">
              {ask.names.length < 2 && <button type="button" className="text-zinc-600 underline" onClick={() => setAsk({ ...ask, names: [...ask.names, ''] })}>+ Spouse signs too</button>}
              {ask.names.length > 1 && <button type="button" className="text-zinc-600 underline" onClick={() => setAsk({ ...ask, names: ask.names.slice(0, 1) })}>Only one signer</button>}
            </div>
            <p className="text-xs text-zinc-500">DocuSign opens in a window with the forms. Place the signature boxes for each signer (or apply a matching template) and press Send. DocuSign sends the client nothing; the client signs on the site after you email the review.</p>
            {err && <p className="text-xs text-red-600">{err}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button onClick={() => setAsk(null)}>Cancel</Button>
              <Button variant="primary" disabled={busy === 'prepare'} onClick={prepare}>{busy === 'prepare' ? 'Opening…' : 'Open DocuSign'}</Button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
