import { useCallback, useEffect, useState } from 'react'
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
export function SigningSection({ filingId, signStatus, signedAt, signError, canEdit, onChanged }: {
  filingId: string; signStatus?: string; signedAt?: string | null; signError?: string | null; canEdit: boolean; onChanged?: () => void
}) {
  const [docs, setDocs] = useState<Doc[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  type Who = { signers: Person[]; template: string | null; problem: string | null; business?: boolean; needName?: boolean }
  const [who, setWho] = useState<Who | null>(null)
  const [name, setName] = useState<string | null>(null)   // typing who signs for a business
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
    } catch (e) { w?.close(); setErr((e as Error).message) }
    setBusy(null)
  }
  const saveName = async () => {
    if (!name?.trim()) return
    setErr(null); setBusy('name')
    try { setWho(toWho(await callDs({ action: 'set_signer', filing_id: filingId, name }))); setName(null) } catch (e) { setErr((e as Error).message) }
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
          {canEdit && ['preparing', 'ready', 'sent', 'error', 'declined'].includes(st) && <Button disabled={!!busy} onClick={redo}>Redo</Button>}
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

        {who && (
          <div className="border-t border-zinc-100 px-4 py-3 text-sm">
            <div className="flex items-start gap-3">
              <div className="flex-1 space-y-0.5 text-zinc-700">
                {who.needName || name !== null ? (
                  <div className="flex items-center gap-2">
                    <span>Who signs{who.business ? ' for the business' : ''}:</span>
                    <input autoFocus className="h-8 w-56 rounded-lg border border-zinc-300 px-2 text-sm" placeholder="Full name" value={name ?? ''} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') saveName() }} />
                    <Button disabled={!name?.trim() || !!busy} onClick={saveName}>Save</Button>
                    {!who.needName && <button type="button" className="text-xs text-zinc-500 hover:text-zinc-900" onClick={() => setName(null)}>Cancel</button>}
                  </div>
                ) : (
                  <div>Signs: {who.signers.map((p) => p.name).join(' and ')}{who.signers[0]?.email ? <span className="text-zinc-500"> · {who.signers[0].email}</span> : null}
                    {who.business && canEdit && !locked && <button type="button" className="ml-2 text-xs text-zinc-500 hover:text-zinc-900" onClick={() => setName(who.signers[0]?.name ?? '')}>Change</button>}
                  </div>
                )}
                <div className="text-zinc-500">Template: {who.template ?? 'none (place the boxes in DocuSign)'}</div>
              </div>
              {canEdit && !locked && (
                <Button variant="primary" disabled={!docs.length || !!busy || !!who.problem || name !== null} onClick={() => open({})}>{busy === 'prepare' ? 'Opening…' : 'Prepare in DocuSign'}</Button>
              )}
            </div>
            {who.problem && !who.needName && <div className="mt-1 text-xs text-red-600">{who.problem}</div>}
          </div>
        )}

        {st === 'error' && signError && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-zinc-600">{signError}</div>}
        {err && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-red-600">{err}</div>}
      </Card>
    </section>
  )
}
