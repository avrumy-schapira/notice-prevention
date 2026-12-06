import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { date } from '../lib/format'
import { Button, Card, SectionTitle } from './ui'

type Doc = { id: string; kind: 'return' | 'authorization'; name: string; path: string; size: number | null; created_at: string; ds_template_id: string | null; ds_template_name: string | null }
type Tpl = { id: string; name: string }

// the DocuSign function (same error handling as send-email)
async function callDs(body: object) {
  const { data, error } = await supabase.functions.invoke('docusign', { body })
  if (error) {
    let msg = error.message
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg } catch { /* keep */ }
    throw new Error(msg)
  }
  return data
}
// the template whose form numbers match the file name (8879, 2848, 579, 204...); years and common words don't count.
// No form number in common: nothing is picked, you pick it.
const words = (s: string) => s.toLowerCase().replace(/\.pdf$/, '').split(/[^a-z0-9]+/).filter(Boolean)
const formNo = (w: string) => /\d/.test(w) && !/^(19|20)\d\d$/.test(w)
function closest(file: string, tpls: Tpl[]): Tpl | null {
  const fw = new Set(words(file).filter(formNo))
  let best: Tpl | null = null, score = 0
  for (const t of tpls) {
    const sc = words(t.name).filter(formNo).reduce((n, w) => n + (fw.has(w) ? 1 : 0), 0)
    if (sc > score) { score = sc; best = t }
  }
  return best
}

// Returns only: the documents the client gets in DocuSign (return pages to read, authorization forms to sign)
// and where signing stands. DocuSign fills in the status once it is connected.
export function SigningSection({ filingId, signStatus, signedAt, signError, canEdit, onChanged }: {
  filingId: string; signStatus?: string; signedAt?: string | null; signError?: string | null; canEdit: boolean; onChanged?: () => void
}) {
  const [docs, setDocs] = useState<Doc[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [tpls, setTpls] = useState<Tpl[] | null>(null)
  const [tplErr, setTplErr] = useState<string | null>(null)
  // per template: the client role and how many signature boxes it has (null = none)
  const [roles, setRoles] = useState<Record<string, { roleName: string; boxes: number } | null>>({})

  const load = useCallback(async () => {
    const { data } = await supabase.from('filing_documents').select('id, kind, name, path, size, created_at, ds_template_id, ds_template_name').eq('filing_id', filingId).order('created_at')
    setDocs((data as Doc[]) ?? [])
  }, [filingId])
  useEffect(() => { load() }, [load])
  // the DocuSign templates (for matching the authorization forms)
  useEffect(() => {
    if (!canEdit) return
    callDs({ action: 'templates' }).then((r) => setTpls(r.templates)).catch((e) => setTplErr(e.message))
  }, [canEdit])
  // a new form without a template: pick the closest one by itself
  useEffect(() => {
    if (!tpls?.length) return
    for (const d of docs) if (d.kind === 'authorization' && !d.ds_template_id) {
      const t = closest(d.name, tpls)
      if (t) setTpl(d, t.id)
    }
  }, [docs, tpls]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    for (const d of docs) if (d.ds_template_id && !(d.ds_template_id in roles))
      callDs({ action: 'check_template', template_id: d.ds_template_id }).then((r) => setRoles((x) => ({ ...x, [d.ds_template_id!]: r.role }))).catch(() => {})
  }, [docs]) // eslint-disable-line react-hooks/exhaustive-deps
  const setTpl = async (d: Doc, id: string) => {
    const t = tpls?.find((x) => x.id === id) ?? null
    const up = await supabase.from('filing_documents').update({ ds_template_id: t?.id ?? null, ds_template_name: t?.name ?? null }).eq('id', d.id)
    if (up.error) return setErr(up.error.message)
    setDocs((all) => all.map((x) => x.id === d.id ? { ...x, ds_template_id: t?.id ?? null, ds_template_name: t?.name ?? null } : x))
  }
  const refresh = async () => {
    setErr(null); setBusy('status')
    try { await callDs({ action: 'status', filing_id: filingId }); onChanged?.() } catch (e) { setErr((e as Error).message) }
    setBusy(null)
  }

  const upload = async (kind: Doc['kind'], files: FileList | null) => {
    if (!files?.length) return
    setErr(null); setBusy(kind)
    try {
      for (const f of Array.from(files)) {
        if (f.type && f.type !== 'application/pdf') throw new Error(`${f.name} is not a PDF.`)
        if (f.size > 25 * 1024 * 1024) throw new Error(`${f.name} is over 25 MB.`)
        const path = `${filingId}/${crypto.randomUUID()}.pdf`
        const up = await supabase.storage.from('filing-docs').upload(path, f, { contentType: 'application/pdf' })
        if (up.error) throw up.error
        const { data: u } = await supabase.auth.getUser()
        const ins = await supabase.from('filing_documents').insert({ filing_id: filingId, kind, name: f.name, path, size: f.size, uploaded_by: u.user?.id })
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

  const status = signStatus === 'signed' ? `Signed ${date(signedAt)}`
    : signStatus === 'sent' ? 'Sent for signature, not signed yet'
    : signStatus === 'declined' ? 'The client declined to sign'
    : signStatus === 'voided' ? 'Signing cancelled'
    : signStatus === 'error' ? 'DocuSign problem'
    : 'Not sent for signature yet'

  const group = (kind: Doc['kind'], title: string, add: string) => {
    const list = docs.filter((d) => d.kind === kind)
    return (
      <div className="px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex-1 text-sm font-medium text-zinc-900">{title}</div>
          {canEdit && (
            <label className={`inline-flex h-8 cursor-pointer items-center rounded-lg border border-zinc-300 px-3 text-sm font-medium text-zinc-800 hover:bg-zinc-50 ${busy ? 'pointer-events-none opacity-40' : ''}`}>
              {busy === kind ? 'Uploading…' : add}
              <input type="file" accept="application/pdf" multiple className="hidden" onChange={(e) => { upload(kind, e.target.files); e.target.value = '' }} />
            </label>
          )}
        </div>
        {!list.length ? <div className="mt-1 text-sm text-zinc-400">None yet</div> : (
          <div className="mt-1 divide-y divide-zinc-100">
            {list.map((d) => (
              <div key={d.id} className="flex items-center gap-3 py-1.5 text-sm">
                <button type="button" onClick={() => view(d)} className="min-w-0 flex-1 truncate text-left text-zinc-700 hover:underline">{d.name}</button>
                {kind === 'authorization' && (canEdit && tpls ? (
                  <select value={d.ds_template_id ?? ''} onChange={(e) => setTpl(d, e.target.value)}
                    className={`h-7 max-w-56 rounded-md border px-1.5 text-xs ${d.ds_template_id ? 'border-zinc-300 text-zinc-700' : 'border-zinc-900 text-zinc-900'}`}>
                    <option value="">Pick the DocuSign template…</option>
                    {tpls.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                ) : <span className="text-xs text-zinc-500">{d.ds_template_name ?? 'No template'}</span>)}
                {d.ds_template_id && d.ds_template_id in roles && (roles[d.ds_template_id]
                  ? <span className="text-xs text-zinc-500">{roles[d.ds_template_id]!.boxes} signature box{roles[d.ds_template_id]!.boxes > 1 ? 'es' : ''}</span>
                  : <span className="text-xs font-medium text-red-600">No signature box in this template</span>)}
                <span className="text-xs text-zinc-400">{date(d.created_at)}</span>
                {canEdit && <button type="button" onClick={() => remove(d)} className="text-xs text-zinc-500 hover:text-zinc-900">Remove</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <section>
      <SectionTitle>Signing</SectionTitle>
      <Card>
        <div className="flex items-center gap-3 px-4 py-3 text-sm">
          <span className="flex-1 text-zinc-600">{status}{signStatus !== 'signed' && !docs.some((d) => d.kind === 'authorization') && ' · add the forms to sign'}{docs.some((d) => d.kind === 'authorization' && !d.ds_template_id) && ' · pick a template for each form'}</span>
          {signStatus && signStatus !== 'not_sent' && <Button onClick={refresh} disabled={!!busy}>{busy === 'status' ? 'Checking…' : 'Check DocuSign'}</Button>}
        </div>
        <div className="divide-y divide-zinc-100 border-t border-zinc-100">
          {group('authorization', 'Forms to sign', 'Add forms')}
        </div>
        {signStatus === 'error' && signError && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-zinc-600">{signError}</div>}
        {tplErr && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-zinc-600">Templates: {tplErr}</div>}
        {err && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-red-600">{err}</div>}
      </Card>
    </section>
  )
}
