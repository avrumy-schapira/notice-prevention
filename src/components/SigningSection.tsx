import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { date } from '../lib/format'
import { Button, Card, SectionTitle } from './ui'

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
type Person = { name: string; email: string }
type PlanR = { signers: Person[]; template: { name: string } | null; problem: string | null; business: boolean; needName: boolean }
const toWho = (r: PlanR) => ({ signers: r.signers, template: r.template?.name ?? null, problem: r.problem, business: r.business, needName: r.needName })

// Returns only. 1) upload the forms to sign; who signs (names from the work item, the client's email) and the template are automatic,
// 2) Prepare: DocuSign's own screen opens with the forms, the signers and the template's boxes; check them and press Send
// (the client gets nothing from DocuSign), 3) the review email can go out, 4) the client signs on the site.
// suggestEmail (Bulk Email): the email of the group's last prepared DocuSign; when the signer's email differs, the edit opens with it filled in
export function SigningSection({ filingId, onRemove, signStatus, signedAt, signError, canEdit, onChanged, suggestEmail, onOpened }: {
  filingId: string; onRemove?: () => void; signStatus?: string; signedAt?: string | null; signError?: string | null; canEdit: boolean; onChanged?: () => void; suggestEmail?: string | null; onOpened?: () => void
}) {
  const [docs, setDocs] = useState<Doc[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  type Who = { signers: Person[]; template: string | null; problem: string | null; business?: boolean; needName?: boolean }
  const [who, setWho] = useState<Who | null>(null)
  const [edit, setEdit] = useState<{ names: string[]; email: string; typing?: boolean } | null>(null)   // editing who signs
  const [kEmails, setKEmails] = useState<{ email: string; from: string }[] | null>(null)   // the client's emails in Karbon
  const st = signStatus ?? 'not_sent'
  const locked = st !== 'not_sent' && st !== 'voided'

  const load = useCallback(async () => {
    const { data } = await supabase.from('filing_documents').select('id, name, path, created_at').eq('filing_id', filingId).eq('kind', 'authorization').order('created_at')
    setDocs((data as Doc[]) ?? [])
  }, [filingId])
  useEffect(() => { load() }, [load])

  // who signs and the template: automatic (names from the work item, the client's email). Prepared: what was used.
  useEffect(() => {
    (async () => {
      if (locked) {
        const { data } = await supabase.from('filings').select('signers, ds_template_name').eq('id', filingId).single()
        setWho(data?.signers ? { signers: data.signers as Person[], template: (data.ds_template_name as string) ?? null, problem: null } : null)
      } else if (canEdit) {
        try { setWho(toWho(await callDs({ action: 'plan', filing_id: filingId }))) }
        catch (e) { setErr((e as Error).message) }
      }
    })()
  }, [filingId, locked, canEdit, signStatus])

  const suggested = useRef(false)
  useEffect(() => {
    if (!suggestEmail || locked || !who || suggested.current) return
    suggested.current = true
    if ((who.signers[0]?.email ?? '').toLowerCase() !== suggestEmail.toLowerCase())
      setEdit({ names: who.signers.length ? who.signers.map((p) => p.name) : [''], email: suggestEmail })
  }, [suggestEmail, locked, who])
  const refresh = useCallback(async () => {
    try { await callDs({ action: 'status', filing_id: filingId }); onChanged?.() } catch (e) { setErr((e as Error).message) }
  }, [filingId, onChanged])
  // back from DocuSign's preparing screen (pop-up): update right away
  useEffect(() => {
    const onMsg = (e: MessageEvent) => { if (e.data === 'ds-prepared') refresh() }
    const onFocus = () => { if (st === 'preparing') refresh() }
    window.addEventListener('message', onMsg); window.addEventListener('focus', onFocus)
    return () => { window.removeEventListener('message', onMsg); window.removeEventListener('focus', onFocus) }
  }, [refresh, st])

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

  const open = async (body: object) => {
    setErr(null); setBusy('prepare')
    const w = window.open('', 'ds-prepare', 'width=1200,height=850')
    try {
      const r = await callDs({ action: 'prepare', filing_id: filingId, ...body })
      if (w) w.location.href = r.url; else window.open(r.url, 'ds-prepare', 'width=1200,height=850')
      onChanged?.()
      onOpened?.()
    } catch (e) { w?.close(); setErr((e as Error).message) }
    setBusy(null)
  }
  const startEdit = () => {
    setEdit({ names: who?.signers.length ? who.signers.map((p) => p.name) : [''], email: who?.signers[0]?.email ?? '' })
    setKEmails(null)
    callDs({ action: 'emails', filing_id: filingId }).then((r) => setKEmails(r.emails ?? [])).catch(() => setKEmails([]))
  }
  const saveEdit = async () => {
    if (!edit) return
    setErr(null); setBusy('edit')
    try {
      const signers = edit.names.map((n) => n.trim()).filter(Boolean).map((name) => ({ name, email: edit.email }))
      setWho(toWho(await callDs({ action: 'set_signers', filing_id: filingId, signers }))); setEdit(null)
    } catch (e) { setErr((e as Error).message) }
    setBusy(null)
  }
  const redo = async () => {
    if (!confirm('Start the DocuSign over? The prepared envelope is cancelled.')) return
    setErr(null); setBusy('redo')
    try { await callDs({ action: 'redo', filing_id: filingId }); onChanged?.() } catch (e) { setErr((e as Error).message) }
    setBusy(null)
  }

  const status = {
    not_sent: docs.length ? 'Not prepared yet' : 'Add the forms to sign',
    voided: 'Cancelled. Prepare it again',
    preparing: 'Open in DocuSign. Check the boxes and press Send there',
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
          {canEdit && st === 'preparing' && <Button disabled={!!busy} onClick={() => open({})}>Open DocuSign</Button>}
          {canEdit && onRemove && !locked && <Button disabled={!!busy} onClick={onRemove}>Remove DocuSign</Button>}
          {canEdit && ['preparing', 'ready', 'sent', 'error', 'declined'].includes(st) && <Button disabled={!!busy} onClick={redo}>Redo</Button>}
        </div>

        {who && (
          <div className="border-t border-zinc-100 px-4 py-3 text-sm">
            {edit ? (
              <div className="space-y-2">
                {edit.names.map((n, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-20 text-zinc-600">{who.business ? 'Signs' : i === 0 ? 'Taxpayer' : 'Spouse'}</span>
                    <input autoFocus={i === 0} className="h-8 w-64 rounded-lg border border-zinc-300 px-2 text-sm" placeholder="Full name" value={n}
                      onChange={(e) => setEdit({ ...edit, names: edit.names.map((x, j) => (j === i ? e.target.value : x)) })} />
                    {!who.business && i === 1 && <button type="button" className="text-xs text-zinc-500 hover:text-zinc-900" onClick={() => setEdit({ ...edit, names: edit.names.slice(0, 1) })}>Remove</button>}
                  </div>
                ))}
                {!who.business && edit.names.length === 1 && (
                  <button type="button" className="ml-[5.5rem] text-xs text-zinc-500 hover:text-zinc-900" onClick={() => setEdit({ ...edit, names: [...edit.names, ''] })}>+ Spouse</button>
                )}
                <div className="flex items-center gap-2">
                  <span className="w-20 text-zinc-600">Email</span>
                  {edit.typing ? (
                    <>
                      <input autoFocus className="h-8 w-64 rounded-lg border border-zinc-300 px-2 text-sm" placeholder="name@example.com" value={edit.email}
                        onChange={(e) => setEdit({ ...edit, email: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') saveEdit() }} />
                      <button type="button" className="text-xs text-zinc-500 hover:text-zinc-900" onClick={() => setEdit({ ...edit, typing: false, email: who?.signers[0]?.email ?? '' })}>Back to list</button>
                    </>
                  ) : (
                    // the client's emails in Karbon, or a new one
                    <select className="h-8 w-64 rounded-lg border border-zinc-300 px-2 text-sm" value={edit.email} disabled={!kEmails}
                      onChange={(e) => (e.target.value === '+new' ? setEdit({ ...edit, typing: true, email: '' }) : setEdit({ ...edit, email: e.target.value }))}>
                      {!kEmails && <option value={edit.email}>Loading…</option>}
                      {kEmails && edit.email && !kEmails.some((k) => k.email === edit.email) && <option value={edit.email}>{edit.email}</option>}
                      {kEmails && !edit.email && <option value="">Choose an email</option>}
                      {(kEmails ?? []).map((k) => <option key={k.email} value={k.email}>{k.email}{k.from !== 'Karbon' ? ` (${k.from})` : ''}</option>)}
                      {kEmails && <option value="+new">+ Add a new email</option>}
                    </select>
                  )}
                </div>
                <div className="flex gap-2 pl-[5.5rem]">
                  <Button variant="primary" disabled={!!busy || !edit.names[0]?.trim() || !edit.email.trim()} onClick={saveEdit}>{busy === 'edit' ? 'Saving…' : 'Save'}</Button>
                  <Button disabled={!!busy} onClick={() => setEdit(null)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3">
                <div className="flex-1 text-zinc-700">
                  {who.signers.length ? <>Signs: {who.signers.map((p) => p.name).join(' and ')}{who.signers[0]?.email ? <span className="text-zinc-500"> · {who.signers[0].email}</span> : null}</> : <span className="text-zinc-500">Who signs isn’t set</span>}
                  {canEdit && !locked && <button type="button" className="ml-2 text-xs text-zinc-500 underline hover:text-zinc-900" onClick={startEdit}>Edit</button>}
                </div>
              </div>
            )}
            {who.problem && !edit && <div className="mt-1 text-xs text-red-600">{who.problem}</div>}
          </div>
        )}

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

        {/* who signs first, then the forms, then Prepare */}
        {canEdit && !locked && who && !edit && (
          <div className="flex justify-end border-t border-zinc-100 px-4 py-3">
            <Button variant="primary" disabled={!docs.length || !!busy || !!who.problem} onClick={() => open({})}>{busy === 'prepare' ? 'Opening…' : 'Prepare in DocuSign'}</Button>
          </div>
        )}

        {st === 'error' && signError && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-zinc-600">{signError}</div>}
        {err && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-red-600">{err}</div>}
      </Card>
    </section>
  )
}
