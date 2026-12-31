// DocuSign (JWT grant, the firm's own account).
// Admin (signed in):  POST { action: 'templates' }                    -> the account's templates (id, name)
//                     POST { action: 'status', filing_id }             -> refresh the signing status from DocuSign
// Client portal:      POST { action: 'start', token }                  -> creates the envelope (once) and returns the signing URL
//                     POST { action: 'returned', token }               -> after DocuSign sends the client back: refresh the status
// DocuSign Connect:   POST ?hook=1 (envelope events)                   -> refresh the status (re-read from DocuSign, the body is not trusted)
// Turn OFF "Enforce JWT verification" for this function: DocuSign's webhook has no Supabase key.
import { createClient } from 'npm:@supabase/supabase-js@2'

const SITE = 'https://access.schapiracpa.com/review' // client links
const STAFF = 'https://notice-prevention.avrumy.workers.dev' // staff screens
const URL_ = Deno.env.get('SUPABASE_URL')!
const FN = `${URL_}/functions/v1/docusign`
const IK = 'b75d707e-af36-41b3-b77f-8fa9fefcc109'          // integration key (not secret)
const USER = '06a99a9b-181f-4690-856a-d2e37ed9c0bd'        // the DocuSign user envelopes are sent as
const ACCOUNT = 'ae4c527b-1607-4e84-a203-26143d735889'     // API account id
const AUTH = 'account.docusign.com'                         // production
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
type DB = ReturnType<typeof createClient>

// ---------- JWT grant ----------
const b64url = (b: Uint8Array | string) => {
  const bytes = typeof b === 'string' ? new TextEncoder().encode(b) : b
  let s = ''; for (const x of bytes) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const derLen = (n: number) => n < 128 ? [n] : n < 256 ? [0x81, n] : n < 65536 ? [0x82, n >> 8, n & 255] : [0x83, n >> 16, (n >> 8) & 255, n & 255]
// DocuSign gives a PKCS#1 key ("BEGIN RSA PRIVATE KEY"); WebCrypto wants PKCS#8: wrap it
function pkcs8(pem: string): Uint8Array {
  const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0))
  if (!pem.includes('BEGIN RSA PRIVATE KEY')) return der
  const algo = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]
  const oct = [0x04, ...derLen(der.length)]
  const inner = [0x02, 0x01, 0x00, ...algo, ...oct]
  const total = inner.length + der.length
  const out = new Uint8Array([0x30, ...derLen(total), ...inner, ...der])
  return out
}
let cached: { token: string; base: string; until: number } | null = null
async function ds(): Promise<{ token: string; base: string }> {
  if (cached && cached.until > Date.now()) return cached
  const pem = Deno.env.get('DOCUSIGN_PRIVATE_KEY')
  if (!pem) throw new Error('DocuSign key is missing in Supabase secrets (DOCUSIGN_PRIVATE_KEY).')
  const key = await crypto.subtle.importKey('pkcs8', pkcs8(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const now = Math.floor(Date.now() / 1000)
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(JSON.stringify({ iss: IK, sub: USER, aud: AUTH, iat: now, exp: now + 3600, scope: 'signature impersonation' }))
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${claims}`)))
  const tr = await fetch(`https://${AUTH}/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${b64url(sig)}` }),
  })
  const t = await tr.json()
  if (!tr.ok) throw new Error(t.error === 'consent_required' ? 'DocuSign needs the one-time Allow (consent) first.' : `DocuSign sign-in failed: ${t.error ?? tr.status}`)
  const ur = await fetch(`https://${AUTH}/oauth/userinfo`, { headers: { Authorization: `Bearer ${t.access_token}` } })
  const ui = await ur.json()
  const acct = (ui.accounts ?? []).find((a: { account_id: string }) => a.account_id === ACCOUNT)
  if (!acct) throw new Error('This DocuSign user has no access to the firm account.')
  cached = { token: t.access_token, base: `${acct.base_uri}/restapi/v2.1/accounts/${ACCOUNT}`, until: Date.now() + (Number(t.expires_in ?? 3600) - 300) * 1000 }
  return cached
}
async function api(path: string, init: RequestInit = {}) {
  const { token, base } = await ds()
  const r = await fetch(base + path, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } })
  const b = r.status === 204 ? {} : await r.json()
  if (!r.ok) throw new Error(`DocuSign: ${b.message ?? b.errorCode ?? r.status}`)
  return b
}

// ---------- template matching (DocuSign compares the uploaded pages with the account's templates) ----------
const MIN_MATCH = 95
type Doc64 = { documentId: string; name: string; fileExtension: string; documentBase64: string }
type Match = { documentId: string; templateId: string; name: string; pct: number; start: number; end: number }
async function loadDocs(db: DB, filingId: string): Promise<{ docs: Doc64[]; ids: string[] }> {
  const { data } = await db.from('filing_documents').select('id, name, path').eq('filing_id', filingId).eq('kind', 'authorization').order('created_at')
  const docs: Doc64[] = [], ids: string[] = []
  let n = 0
  for (const d of data ?? []) {
    const { data: file, error } = await db.storage.from('filing-docs').download(d.path)
    if (error || !file) throw new Error('A document could not be loaded. Please call our office.')
    const bytes = new Uint8Array(await file.arrayBuffer())
    let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    n++
    docs.push({ documentId: String(n), name: d.name.replace(/\.pdf$/i, ''), fileExtension: 'pdf', documentBase64: btoa(bin) })
    ids.push(d.id)
  }
  return { docs, ids }
}
// best template per page range, no overlapping ranges in one document
async function matches(envelopeId: string): Promise<Match[]> {
  const r = await api(`/envelopes/${envelopeId}/templates?include=matching`)
  const all = ((r.templates ?? []) as { templateId: string; name: string; documentId?: string; templateMatch?: { matchPercentage?: string; documentStartPage?: string; documentEndPage?: string } }[])
    .map((t) => ({ documentId: t.documentId ?? '1', templateId: t.templateId, name: t.name, pct: Number(t.templateMatch?.matchPercentage ?? 0), start: Number(t.templateMatch?.documentStartPage ?? 1), end: Number(t.templateMatch?.documentEndPage ?? 1) }))
    .filter((t) => t.pct >= MIN_MATCH).sort((a, b) => b.pct - a.pct)
  const picked: Match[] = []
  for (const t of all) if (!picked.some((p) => p.documentId === t.documentId && !(t.end < p.start || t.start > p.end))) picked.push(t)
  return picked
}
// every page of every document covered by a match?
async function coverage(envelopeId: string, m: Match[]) {
  const d = await api(`/envelopes/${envelopeId}/documents`)
  const pages: Record<string, number> = {}
  for (const x of (d.envelopeDocuments ?? []) as { documentId: string; pages?: unknown[] }[]) if (x.documentId !== 'certificate') pages[x.documentId] = (x.pages ?? []).length
  const out: Record<string, { pages: number; covered: number }> = {}
  for (const [id, n] of Object.entries(pages)) {
    const set = new Set<number>()
    for (const x of m.filter((y) => y.documentId === id)) for (let p = x.start; p <= x.end; p++) set.add(p)
    out[id] = { pages: n, covered: [...set].filter((p) => p >= 1 && p <= n).length }
  }
  return out
}
const recycle = (id: string) => api('/folders/recyclebin', { method: 'PUT', body: JSON.stringify({ envelopeIds: [id] }) }).catch(() => {})

// firm side, after an upload: which templates DocuSign matches (a draft envelope, deleted right after); saved on the documents
async function preview(db: DB, filingId: string) {
  const { docs, ids } = await loadDocs(db, filingId)
  if (!docs.length) return []
  const e = await api('/envelopes', { method: 'POST', body: JSON.stringify({ status: 'created', emailSubject: 'Template check', documents: docs }) })
  try {
    const m = await matches(e.envelopeId)
    const cov = await coverage(e.envelopeId, m)
    for (let i = 0; i < ids.length; i++) {
      const id = String(i + 1)
      const mine = m.filter((x) => x.documentId === id).sort((a, b) => a.start - b.start)
      const c = cov[id] ?? { pages: 0, covered: 0 }
      const full = mine.length > 0 && c.covered === c.pages
      // a full match keeps the template id; a partial match or none has no id (signing is blocked)
      const label = !mine.length ? 'no match' : `${mine.map((x) => `${x.name} (${x.pct}%, p${x.start}${x.end > x.start ? '–' + x.end : ''})`).join(', ')}${full ? '' : ` · only ${c.covered} of ${c.pages} pages`}`
      await db.from('filing_documents').update({ ds_template_id: full ? mine[0].templateId : null, ds_template_name: label }).eq('id', ids[i])
    }
    return m
  } finally { await recycle(e.envelopeId) }
}

// ---------- status ----------
async function refresh(db: DB, filingId: string) {
  const { data: f } = await db.from('filings').select('id, entity_id, ds_envelope_id, sign_status').eq('id', filingId).single()
  if (!f?.ds_envelope_id) return f?.sign_status ?? 'not_sent'
  const e = await api(`/envelopes/${f.ds_envelope_id}`)
  // the client's part is done when every client signer (taxpayer, spouse) signed; the firm's own signer (e.g. the CPA) may still be pending
  const mine = await signersOf(f.ds_envelope_id)
  const clientDone = mine.length > 0 && mine.every((x) => x.status === 'completed')
  const st = e.status === 'declined' ? 'declined' : e.status === 'voided' ? 'voided' : e.status === 'completed' || clientDone ? 'signed' : 'sent'
  if (st !== f.sign_status) {
    await db.from('filings').update({ sign_status: st, signed_at: st === 'signed' ? (e.completedDateTime ?? new Date().toISOString()) : null, sign_error: null }).eq('id', f.id)
    await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, action: st === 'signed' ? 'client_signed' : st === 'declined' ? 'client_declined_signing' : st === 'voided' ? 'signing_voided' : 'signing_sent', details: {} })
  }
  return st
}

// "KLEIN, SHIMON & YIDES" -> ["Shimon Klein", "Yides Klein"]; anything else -> [name]
const cap = (w: string) => w.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase())
function people(name: string): string[] {
  const m = name.match(/^\s*([^,]+),\s*([^&]+?)\s*&\s*(.+?)\s*$/)
  if (m) return [`${cap(m[2])} ${cap(m[1])}`, `${cap(m[3])} ${cap(m[1])}`]
  const one = name.match(/^\s*([^,&]+),\s*([^,&]+?)\s*$/)
  return one ? [`${cap(one[2])} ${cap(one[1])}`] : [name]
}
// the client's signers on an envelope (embedded = clientUserId), in signing order
type Who = { recipientId: string; clientUserId: string; name: string; status: string; order: number }
async function signersOf(envelopeId: string): Promise<Who[]> {
  const rs = await api(`/envelopes/${envelopeId}/recipients`)
  return ((rs.signers ?? []) as { recipientId: string; clientUserId?: string; name?: string; status?: string; routingOrder?: string }[])
    .filter((x) => x.clientUserId).map((x) => ({ recipientId: x.recipientId, clientUserId: x.clientUserId!, name: x.name ?? '', status: x.status ?? '', order: Number(x.routingOrder ?? 1) }))
    .sort((a, b) => a.order - b.order || Number(a.recipientId) - Number(b.recipientId))
}

// ---------- the envelope ----------
async function start(db: DB, token: string, who?: string) {
  const { data: l } = await db.from('client_links').select('token, filing_id, purpose, expires_at, cancelled_at, test').eq('token', token).single()
  if (!l || l.purpose !== 'review') throw new Error('This link isn’t valid.')
  if (l.cancelled_at) throw new Error('This link is no longer active. Please call our office.')
  if (new Date(l.expires_at) < new Date()) throw new Error('This link has expired. Please call our office.')
  const { data: f } = await db.from('filings').select('id, entity_id, stage, tax_year, status, ds_envelope_id, sign_status, entities(name)').eq('id', l.filing_id).single()
  if (!f) throw new Error('Filing not found.')
  if (f.status === 'filed') throw new Error('This return was already filed.')
  if (f.sign_status === 'signed') throw new Error('Everything is already signed. Thank you.')
  const client = (f.entities as unknown as { name: string }).name

  // the signer: the address the review link went to (name from the saved recipients, else the client name)
  const { data: em } = await db.from('email_log').select('sent_to').eq('link_token', token).order('sent_at', { ascending: true }).limit(1)
  const email = ((em ?? [])[0]?.sent_to ?? [])[0]
  if (!email) throw new Error('We couldn’t find who signs. Please call our office.')
  const { data: rc } = await db.from('email_recipients').select('name').eq('entity_id', f.entity_id).eq('email', email).maybeSingle()
  // a joint return ("KLEIN, SHIMON & YIDES"): taxpayer and spouse; otherwise one signer
  const ppl = people(client)
  const names = ppl.length > 1 ? ppl : [rc?.name || ppl[0]]

  let envelopeId = f.sign_status === 'sent' ? f.ds_envelope_id : null
  if (!envelopeId) {
    const { docs } = await loadDocs(db, f.id)
    if (!docs.length) throw new Error('Your documents aren’t ready yet. We’ll email you when they are.')
    // 1. a draft with the forms, 2. DocuSign matches them to the firm's templates, 3. the templates put the signature boxes,
    // 4. the client takes the template's signer role, 5. send
    const e = await api('/envelopes', {
      method: 'POST', body: JSON.stringify({
        status: 'created', documents: docs,
        emailSubject: `${l.test ? '[TEST] ' : ''}${client}: ${f.tax_year} ${f.stage === 'extension' ? 'tax extension' : 'tax return'}, e-file authorization`,
        customFields: { textCustomFields: [{ name: 'filing_id', value: f.id, show: 'false' }] },
        eventNotification: {
          url: `${FN}?hook=1`, loggingEnabled: 'true', requireAcknowledgment: 'true', includeDocuments: 'false',
          eventData: { version: 'restv2.1', format: 'json' },
          envelopeEvents: [{ envelopeEventStatusCode: 'completed' }, { envelopeEventStatusCode: 'declined' }, { envelopeEventStatusCode: 'voided' }],
          recipientEvents: [{ recipientEventStatusCode: 'Completed' }, { recipientEventStatusCode: 'Declined' }],
        },
      }),
    })
    const id = e.envelopeId as string
    try {
      const m = await matches(id)
      const cov = await coverage(id, m)
      for (const d of docs) if (!m.some((x) => x.documentId === d.documentId) || cov[d.documentId]?.covered !== cov[d.documentId]?.pages)
        throw new Error(`DocuSign: no template matches all pages of ${d.name}.`)
      for (const d of docs) {
        const mine = m.filter((x) => x.documentId === d.documentId)
        await api(`/envelopes/${id}/documents/${d.documentId}/templates`, { method: 'POST', body: JSON.stringify({ documentTemplates: mine.map((x) => ({ templateId: x.templateId, documentId: d.documentId, documentStartPage: String(x.start), documentEndPage: String(x.end) })) }) })
      }
      const rs = await api(`/envelopes/${id}/recipients?include_tabs=true`)
      type R = { recipientId: string; routingOrder?: string; email?: string; tabs?: { signHereTabs?: unknown[] } }
      const signers = ((rs.signers ?? []) as R[]).filter((x) => (x.tabs?.signHereTabs?.length ?? 0) > 0).sort((a, b) => Number(a.routingOrder ?? 1) - Number(b.routingOrder ?? 1))
      if (!signers.length) throw new Error('DocuSign: the matched template has no signature box for the client.')
      // every signer role with signature boxes is a client signer (taxpayer, spouse), same email, each signs in turn
      const mine = signers.slice(0, Math.max(1, Math.min(signers.length, names.length > 1 ? names.length : 1)))
      await api(`/envelopes/${id}/recipients`, { method: 'PUT', body: JSON.stringify({ signers: mine.map((x, i) => ({ recipientId: x.recipientId, email, name: names[i] ?? names[0], clientUserId: String(i + 1) })) }) })
      const keep = new Set(mine.map((x) => x.recipientId))
      // other empty roles from the templates (no email) are removed
      const rest: Record<string, { recipientId: string }[]> = {}
      for (const [k, v] of Object.entries(rs)) if (Array.isArray(v)) {
        const empty = (v as R[]).filter((x) => x.recipientId && !keep.has(x.recipientId) && !x.email).map((x) => ({ recipientId: x.recipientId }))
        if (empty.length) rest[k] = empty
      }
      if (Object.keys(rest).length) await api(`/envelopes/${id}/recipients`, { method: 'DELETE', body: JSON.stringify(rest) })
      await api(`/envelopes/${id}`, { method: 'PUT', body: JSON.stringify({ status: 'sent' }) })
    } catch (err) { await recycle(id); throw err }
    envelopeId = id
    await db.from('filings').update({ ds_envelope_id: envelopeId, sign_status: 'sent', sign_sent_at: new Date().toISOString(), sign_error: null }).eq('id', f.id)
    await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, action: 'signing_sent', details: { to: email, test: l.test } })
  }
  // the next one to sign (or the one asked for, if not signed yet)
  const list = await signersOf(envelopeId!)
  const open = list.filter((x) => x.status !== 'completed')
  const s = open.find((x) => x.clientUserId === who) ?? open[0]
  if (!s) throw new Error('Everything is already signed. Thank you.')
  const v = await api(`/envelopes/${envelopeId}/views/recipient`, {
    method: 'POST', body: JSON.stringify({ authenticationMethod: 'none', email, userName: s.name, clientUserId: s.clientUserId, recipientId: s.recipientId, returnUrl: `${SITE}/c/${token}?signed=1`,
      // focused view: signing inside the portal page
      frameAncestors: ['https://access.schapiracpa.com', 'https://notice-prevention.avrumy.workers.dev', 'https://apps.docusign.com'], messageOrigins: ['https://apps.docusign.com'] }),
  })
  return v.url as string
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const db = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const url = new URL(req.url)

  // DocuSign Connect: re-read the envelope from DocuSign (don't trust the body), always answer 200
  if (url.searchParams.get('hook')) {
    try {
      const b = await req.json()
      const id = b?.data?.envelopeId ?? b?.envelopeId
      if (id) {
        const { data: f } = await db.from('filings').select('id').eq('ds_envelope_id', id).maybeSingle()
        if (f) await refresh(db, f.id)
      }
    } catch (e) { console.error('hook', e) }
    return new Response('ok')
  }

  try {
    const body = await req.json()
    // client portal
    if (body.action === 'signers') {
      const { data: l } = await db.from('client_links').select('filing_id').eq('token', String(body.token)).maybeSingle()
      if (!l) return json({ error: 'Link not found' }, 404)
      const { data: f } = await db.from('filings').select('ds_envelope_id, sign_status').eq('id', l.filing_id).single()
      if (!f?.ds_envelope_id || f.sign_status === 'not_sent') return json({ signers: [] })
      return json({ signers: (await signersOf(f.ds_envelope_id)).map((x) => ({ id: x.clientUserId, name: x.name, signed: x.status === 'completed' })), status: await refresh(db, l.filing_id) })
    }
    if (body.action === 'start' || body.action === 'returned') {
      if (typeof body.token !== 'string') return json({ error: 'Missing link' }, 400)
      if (body.action === 'start') {
        try { return json({ url: await start(db, body.token, body.who), ik: IK }) } catch (e) {
          const msg = String((e as Error).message)
          // a DocuSign failure shows on the filing as a DocuSign problem
          if (msg.startsWith('DocuSign')) {
            const { data: l } = await db.from('client_links').select('filing_id').eq('token', body.token).maybeSingle()
            if (l) await db.from('filings').update({ sign_status: 'error', sign_error: msg.slice(0, 300) }).eq('id', l.filing_id).neq('sign_status', 'signed')
            return json({ error: 'Signing isn’t available right now. Please try again later or call our office.' }, 500)
          }
          return json({ error: msg }, 400)
        }
      }
      const { data: l } = await db.from('client_links').select('filing_id').eq('token', body.token).maybeSingle()
      if (!l) return json({ error: 'Link not found' }, 404)
      return json({ status: await refresh(db, l.filing_id) })
    }

    // firm (admin)
    const asUser = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: role } = await asUser.rpc('my_role')
    if (role !== 'admin') return json({ error: 'Only the admin can do this.' }, 403)
    if (body.action === 'templates') {
      const r = await api('/templates?count=200&order_by=name')
      return json({ templates: (r.envelopeTemplates ?? []).map((t: { templateId: string; name: string }) => ({ id: t.templateId, name: t.name })) })
    }
    if (body.action === 'inspect') {
      const { data: f } = await db.from('filings').select('ds_envelope_id').eq('id', body.filing_id).single()
      if (!f?.ds_envelope_id) return json({ envelope: null })
      const e = await api(`/envelopes/${f.ds_envelope_id}`)
      const rs = await api(`/envelopes/${f.ds_envelope_id}/recipients?include_tabs=true`)
      const out: unknown[] = []
      for (const [k, v] of Object.entries(rs)) if (Array.isArray(v)) for (const x of v as Record<string, unknown>[])
        out.push({ type: k, role: x.roleName, name: x.name, hasEmail: !!x.email, embedded: !!x.clientUserId, status: x.status, order: x.routingOrder,
          boxes: (((x.tabs as Record<string, Record<string, string>[]>)?.signHereTabs ?? []) as Record<string, string>[]).map((t) => `doc ${t.documentId} p${t.pageNumber} x${t.xPosition} y${t.yPosition}`) })
      const docs = await api(`/envelopes/${f.ds_envelope_id}/documents`)
      const tpl = await api(`/envelopes/${f.ds_envelope_id}/templates`).catch(() => ({}))
      return json({ status: e.status, recipients: out,
        documents: ((docs.envelopeDocuments ?? []) as Record<string, unknown>[]).map((d) => ({ id: d.documentId, name: d.name, pages: ((d.pages as unknown[]) ?? []).length })),
        templates: ((tpl as { templates?: Record<string, unknown>[] }).templates ?? []).map((t) => ({ name: t.name, doc: t.documentId })) })
    }
    // no template fits a file: make one from it and open DocuSign's template editor to place the boxes
    if (body.action === 'make_template') {
      const { data: d } = await db.from('filing_documents').select('id, name, path').eq('id', body.document_id).single()
      if (!d) return json({ error: 'File not found' }, 404)
      const { data: file, error } = await db.storage.from('filing-docs').download(d.path)
      if (error || !file) return json({ error: 'The file could not be loaded.' }, 500)
      const bytes = new Uint8Array(await file.arrayBuffer())
      let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      const t = await api('/templates', { method: 'POST', body: JSON.stringify({
        name: d.name.replace(/\.pdf$/i, ''), emailSubject: 'Please sign', autoMatch: 'true',
        documents: [{ documentId: '1', name: d.name.replace(/\.pdf$/i, ''), fileExtension: 'pdf', documentBase64: btoa(bin) }],
        recipients: { signers: [{ roleName: 'Signer 1', recipientId: '1', routingOrder: '1' }] },
      }) })
      const v = await api(`/templates/${t.templateId}/views/edit`, { method: 'POST', body: JSON.stringify({ returnUrl: `${STAFF}/ds-template-done` }) })
      return json({ url: v.url })
    }
    if (body.action === 'match') return json({ matches: await preview(db, body.filing_id) })
    if (body.action === 'status') return json({ status: await refresh(db, body.filing_id) })
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500)
  }
})
