import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { date } from '../lib/format'
import { Button, Card, SectionTitle } from './ui'

type Doc = { id: string; kind: 'return' | 'authorization'; name: string; path: string; created_at: string; ds_template_id: string | null; ds_template_name: string | null }

async function callDs(body: object) {
  const { data, error } = await supabase.functions.invoke('docusign', { body })
  if (error) {
    let msg = error.message
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg } catch { /* keep */ }
    throw new Error(msg)
  }
  return data
}

// Returns only: the forms the client signs in DocuSign. DocuSign matches each upload to the firm's templates by itself
// (the signature boxes come from the template); the match is shown next to the file.
export function SigningSection({ filingId, signStatus, signedAt, signError, canEdit, onChanged }: {
  filingId: string; signStatus?: string; signedAt?: string | null; signError?: string | null; canEdit: boolean; onChanged?: () => void
}) {
  const [docs, setDocs] = useState<Doc[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const checking = useRef(false)

  const load = useCallback(async () => {
    const { data } = await supabase.from('filing_documents').select('id, kind, name, path, created_at, ds_template_id, ds_template_name')
      .eq('filing_id', filingId).eq('kind', 'authorization').order('created_at')
    setDocs((data as Doc[]) ?? [])
  }, [filingId])
  useEffect(() => { load() }, [load])

  // a form not checked yet: ask DocuSign which template it matches
  const match = useCallback(async () => {
    if (checking.current) return
    checking.current = true; setBusy('match')
    try { await callDs({ action: 'match', filing_id: filingId }); await load() } catch (e) { setErr((e as Error).message) }
    checking.current = false; setBusy(null)
  }, [filingId, load])
  useEffect(() => { if (canEdit && docs.some((d) => !d.ds_template_name)) match() }, [docs, canEdit, match])
  // back from DocuSign's template editor (another tab): check the unmatched files again
  useEffect(() => {
    const f = () => { if (canEdit && docs.some((d) => !d.ds_template_id)) match() }
    window.addEventListener('focus', f)
    return () => window.removeEventListener('focus', f)
  }, [docs, canEdit, match])
  // no template fits: make one from the file and open DocuSign's template editor to place the signature boxes
  const makeTemplate = async (d: Doc) => {
    setErr(null); setBusy('tpl')
    const w = window.open('', '_blank')
    try { const r = await callDs({ action: 'make_template', document_id: d.id }); if (w) w.location.href = r.url; else window.location.href = r.url }
    catch (e) { w?.close(); setErr((e as Error).message) }
    setBusy(null)
  }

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
    setErr(null)
    const del = await supabase.from('filing_documents').delete().eq('id', d.id)
    if (del.error) return setErr(del.error.message)
    await supabase.storage.from('filing-docs').remove([d.path])
    load()
  }
  const refresh = async () => {
    setErr(null); setBusy('status')
    try { await callDs({ action: 'status', filing_id: filingId }); onChanged?.() } catch (e) { setErr((e as Error).message) }
    setBusy(null)
  }

  const status = signStatus === 'signed' ? `Signed ${date(signedAt)}`
    : signStatus === 'sent' ? 'Sent for signature, not signed yet'
    : signStatus === 'declined' ? 'The client declined to sign'
    : signStatus === 'voided' ? 'Signing cancelled'
    : signStatus === 'error' ? 'DocuSign problem'
    : 'Not sent for signature yet'
  const noMatch = docs.some((d) => d.ds_template_name && !d.ds_template_id)

  return (
    <section>
      <SectionTitle>Signing</SectionTitle>
      <Card>
        <div className="flex items-center gap-3 px-4 py-3 text-sm">
          <span className="flex-1 text-zinc-600">{status}{signStatus !== 'signed' && !docs.length && ' · add the forms to sign'}</span>
          {signStatus && signStatus !== 'not_sent' && <Button onClick={refresh} disabled={!!busy}>{busy === 'status' ? 'Checking…' : 'Check DocuSign'}</Button>}
        </div>
        <div className="border-t border-zinc-100 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex-1 text-sm font-medium text-zinc-900">Forms to sign</div>
            {canEdit && (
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
                  <span className={`max-w-[50%] truncate text-xs ${d.ds_template_name && !d.ds_template_id ? 'font-medium text-red-600' : 'text-zinc-500'}`}
                    title={d.ds_template_name ?? ''}>
                    {!d.ds_template_name ? (busy === 'match' ? 'Matching in DocuSign…' : '') : d.ds_template_name === 'no match' ? 'No DocuSign template matches this file' : `DocuSign: ${d.ds_template_name}`}
                  </span>
                  {canEdit && d.ds_template_name && !d.ds_template_id && (
                    <button type="button" disabled={!!busy} onClick={() => makeTemplate(d)} className="h-7 rounded-md border border-zinc-300 px-2 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-40">
                      {busy === 'tpl' ? 'Opening…' : 'Make a template'}
                    </button>
                  )}
                  <span className="text-xs text-zinc-400">{date(d.created_at)}</span>
                  {canEdit && <button type="button" onClick={() => remove(d)} className="text-xs text-zinc-500 hover:text-zinc-900">Remove</button>}
                </div>
              ))}
            </div>
          )}
          {noMatch && <p className="mt-2 text-xs text-zinc-500">A file must match a DocuSign template on every page. Upload just the signing pages as UltraTax prints them, or press Make a template: DocuSign opens with this file, you drag the signature boxes for “Signer 1” and save. When you come back here, the file is checked again.</p>}
        </div>
        {signStatus === 'error' && signError && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-zinc-600">{signError}</div>}
        {err && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-red-600">{err}</div>}
      </Card>
    </section>
  )
}
