import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { date } from '../lib/format'
import { Button, Card, SectionTitle } from './ui'
import { inputCls } from './Modal'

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
type Person = { name: string; email: string }
type Tpl = { id: string; name: string; client: string[]; firm: string[] }
let tplCache: Tpl[] | null = null
// the usual template for the return, when this client has none from before
const guess = (list: Tpl[], returnType: string, n: number) => {
  const fit = list.filter((t) => t.client.length === n)
  const has = (re: RegExp) => fit.find((t) => re.test(t.name) && !/test/i.test(t.name))
  if (returnType === '1040') return n === 2 ? has(/joint/i) : has(/single/i)
  if (returnType === '1065') return has(/8879-?PE/i)
  if (returnType === '1120-S') return has(/8879-?S\b/i)
  if (returnType === '1120') return has(/8879-?C\b/i)
  return undefined
}

// Returns only. 1) upload the forms to sign, 2) set who signs (taxpayer, and spouse on a joint 1040) and the template,
// 3) Prepare: DocuSign's own screen opens with the forms, the signers and the template's boxes; check them and press Send
// (the client gets nothing from DocuSign), 4) the review email can go out, 5) the client signs on the site.
export function SigningSection({ filingId, entityId, clientName, returnType, signStatus, signedAt, signError, canEdit, onChanged }: {
  filingId: string; entityId: string; clientName: string; returnType: string | null; signStatus?: string; signedAt?: string | null; signError?: string | null; canEdit: boolean; onChanged?: () => void
}) {
  const [docs, setDocs] = useState<Doc[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [people, setPeople] = useState<Person[]>([])
  const [tpls, setTpls] = useState<Tpl[] | null>(tplCache)
  const [tpl, setTpl] = useState<string>('')          // '' = none (place the boxes in DocuSign)
  const [usedTpl, setUsedTpl] = useState<string | null>(null)
  const st = signStatus ?? 'not_sent'
  const locked = st !== 'not_sent' && st !== 'voided'
  const is1040 = returnType === '1040'

  const load = useCallback(async () => {
    const { data } = await supabase.from('filing_documents').select('id, name, path, created_at').eq('filing_id', filingId).eq('kind', 'authorization').order('created_at')
    setDocs((data as Doc[]) ?? [])
  }, [filingId])
  useEffect(() => { load() }, [load])

  // who signs: saved on this work; else from this client's last prepared return; else from the client name and the signer's email
  useEffect(() => {
    (async () => {
      const { data: mine } = await supabase.from('filings').select('signers, ds_template_id, ds_template_name').eq('id', filingId).single()
      const { data: prev } = await supabase.from('filings').select('signers, ds_template_id').eq('entity_id', entityId).neq('id', filingId).not('signers', 'is', null).order('tax_year', { ascending: false }).limit(1)
      setUsedTpl((mine?.ds_template_name as string) ?? null)
      const saved = (mine?.signers ?? prev?.[0]?.signers) as Person[] | null
      if (saved?.length) { setPeople(saved); setTpl((mine?.signers ? mine?.ds_template_id : prev?.[0]?.ds_template_id) ?? ''); return }
      const { data: r } = await supabase.from('email_recipients').select('email, is_signer').eq('entity_id', entityId)
      const email = (r ?? []).find((x) => x.is_signer)?.email ?? (r ?? [])[0]?.email ?? ''
      const names = peopleOf(clientName)
      setPeople((is1040 ? names : names.slice(0, 1)).map((name) => ({ name, email })))
      setTpl('-')                                    // pick the usual one once the list is in
    })()
  }, [filingId, entityId, clientName, is1040])
  useEffect(() => {
    if (!canEdit || locked || tpls) return
    callDs({ action: 'templates' }).then((r) => { tplCache = r.templates; setTpls(r.templates) }).catch((e) => setErr((e as Error).message))
  }, [canEdit, locked, tpls])
  useEffect(() => {
    if (tpl !== '-' || !tpls || !people.length) return
    setTpl(guess(tpls, returnType ?? '', people.length)?.id ?? '')
  }, [tpl, tpls, people.length, returnType])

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

  const setSpouse = (on: boolean) => {
    const p = on ? [people[0], { name: is1040 ? peopleOf(clientName)[1] ?? '' : '', email: people[0]?.email ?? '' }] : people.slice(0, 1)
    setPeople(p)
    if (tpls) setTpl(guess(tpls, returnType ?? '', p.length)?.id ?? '')
  }
  const edit = (i: number, k: keyof Person, v: string) =>
    setPeople(people.map((p, j) => (j === i ? { ...p, [k]: v } : k === 'email' && i === 0 && p.email === people[0].email ? { ...p, email: v } : p)))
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
  const chosen = tpls?.find((t) => t.id === tpl)
  const mismatch = chosen && chosen.client.length !== people.length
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

        <div className="border-t border-zinc-100 px-4 py-3 text-sm">
          <div className="font-medium text-zinc-900">Who signs</div>
          {!canEdit || locked ? (
            <div className="mt-1 space-y-0.5 text-zinc-700">
              {people.map((p, i) => <div key={i}>{people.length > 1 ? (is1040 ? (i === 0 ? 'Taxpayer: ' : 'Spouse: ') : `Signer ${i + 1}: `) : ''}{p.name} · <span className="text-zinc-500">{p.email}</span></div>)}
              {usedTpl && <div className="text-zinc-500">Template: {usedTpl}</div>}
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              {people.map((p, i) => (
                <div key={i} className="grid grid-cols-[5.5rem_1fr_1fr] items-center gap-2">
                  <span className="text-zinc-600">{is1040 ? (i === 0 ? 'Taxpayer' : 'Spouse') : people.length > 1 ? `Signer ${i + 1}` : 'Signer'}</span>
                  <input className={inputCls} value={p.name} placeholder="Full name" onChange={(e) => edit(i, 'name', e.target.value)} />
                  <input className={inputCls} value={p.email} placeholder="Email" onChange={(e) => edit(i, 'email', e.target.value)} />
                </div>
              ))}
              <label className="flex items-center gap-2 text-zinc-700">
                <input type="checkbox" checked={people.length === 2} onChange={(e) => setSpouse(e.target.checked)} />
                {is1040 ? 'Joint return: the spouse signs too' : 'A second person signs'}
              </label>
              <div className="grid grid-cols-[5.5rem_1fr] items-center gap-2">
                <span className="text-zinc-600">Template</span>
                <select className={inputCls} value={tpl === '-' ? '' : tpl} onChange={(e) => setTpl(e.target.value)} disabled={!tpls}>
                  <option value="">{tpls ? 'None: I’ll place the boxes in DocuSign' : 'Loading…'}</option>
                  {(tpls ?? []).filter((t) => t.client.length === people.length || t.id === tpl).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              {chosen && !mismatch && (
                <div className="pl-[6rem] text-xs text-zinc-500">
                  {chosen.client.map((r, i) => `${r}: ${people[i]?.name || '—'}`).join(' · ')}{chosen.firm.length ? ` · then ${chosen.firm.join(', ')}` : ''}
                </div>
              )}
              {mismatch && <div className="pl-[6rem] text-xs text-red-600">This template is for {chosen!.client.length} signer{chosen!.client.length === 1 ? '' : 's'}.</div>}
              <div className="flex justify-end pt-1">
                <Button variant="primary" disabled={!docs.length || !!busy || !!mismatch || people.some((p) => !p.name.trim() || !p.email.trim())}
                  onClick={() => open({ signers: people, template: tpl === '-' ? '' : tpl })}>{busy === 'prepare' ? 'Opening…' : 'Prepare in DocuSign'}</Button>
              </div>
            </div>
          )}
        </div>

        {st === 'error' && signError && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-zinc-600">{signError}</div>}
        {err && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-red-600">{err}</div>}
      </Card>
    </section>
  )
}
