import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { date } from '../lib/format'
import { Card, SectionTitle } from './ui'

type Doc = { id: string; kind: 'return' | 'authorization'; name: string; path: string; size: number | null; created_at: string }

// Returns only: the documents the client gets in DocuSign (return pages to read, authorization forms to sign)
// and where signing stands. DocuSign fills in the status once it is connected.
export function SigningSection({ filingId, signStatus, signedAt, canEdit }: {
  filingId: string; signStatus?: string; signedAt?: string | null; canEdit: boolean
}) {
  const [docs, setDocs] = useState<Doc[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data } = await supabase.from('filing_documents').select('id, kind, name, path, size, created_at').eq('filing_id', filingId).order('created_at')
    setDocs((data as Doc[]) ?? [])
  }, [filingId])
  useEffect(() => { load() }, [load])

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
          <span className="flex-1 text-zinc-600">{status}</span>
          <span className="text-xs text-zinc-400">DocuSign isn’t connected yet</span>
        </div>
        <div className="divide-y divide-zinc-100 border-t border-zinc-100">
          {group('return', 'Return pages (the client reads them)', 'Add pages')}
          {group('authorization', 'Authorization forms (the client signs them)', 'Add forms')}
        </div>
        {err && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-red-600">{err}</div>}
      </Card>
    </section>
  )
}
