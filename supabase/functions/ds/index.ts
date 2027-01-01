// DocuSign for client signing (JWT grant, the firm's own account). Verify JWT must be OFF (DocuSign's webhook has no Supabase key).
// The preparer prepares the envelope on DocuSign's own screen (opened from the filing); the client signs on the site.
// Admin:   { action: 'plan', filing_id }                    -> who signs (names from the work item, the client's email) and the template, automatic
//          { action: 'set_signers', filing_id, signers }    -> who signs, edited on the work
//          { action: 'emails', filing_id }                  -> the client's emails in Karbon (to pick the signer's email)
//          { action: 'prepare', filing_id }                 -> draft envelope from that template, roles filled in; returns DocuSign's preparing screen
//          { action: 'templates' }                          -> the firm's DocuSign templates with their client roles
//          { action: 'status', filing_id }                  -> re-check with DocuSign (prepared? signed?)
//          { action: 'redo', filing_id }                    -> cancel the envelope, start over
// Portal:  { action: 'signers' | 'start' | 'returned', token, who? }
// Connect: POST ?hook=1
import { createClient } from 'npm:@supabase/supabase-js@2'

const SITE = 'https://access.schapiracpa.com/review' // client links
const STAFF = 'https://notice-prevention.avrumy.workers.dev' // staff screens
const URL_ = Deno.env.get('SUPABASE_URL')!
const FN = `${URL_}/functions/v1/ds`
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


// ---------- signers and status ----------
// the client's signers (embedded: they sign on the site, DocuSign never emails them), in order, with their signature boxes
type Who = { recipientId: string; clientUserId: string; name: string; email: string; status: string; signedAt: string | null; order: number; boxes: number; optional: number }
async function signersOf(envelopeId: string): Promise<Who[]> {
  const rs = await api(`/envelopes/${envelopeId}/recipients?include_tabs=true`)
  return ((rs.signers ?? []) as Record<string, unknown>[]).filter((x) => x.clientUserId)
    .map((x) => ({ recipientId: String(x.recipientId), clientUserId: String(x.clientUserId), name: String(x.name ?? ''), email: String(x.email ?? ''), status: String(x.status ?? ''), signedAt: x.signedDateTime ? String(x.signedDateTime) : null,
      order: Number(x.routingOrder ?? 1), boxes: (((x.tabs ?? {}) as Record<string, unknown[]>).signHereTabs ?? []).length,
      optional: ((((x.tabs ?? {}) as Record<string, Record<string, string>[]>).signHereTabs ?? []).filter((t) => String(t.optional) === 'true')).length }))
    .sort((a, b) => a.order - b.order || Number(a.recipientId) - Number(b.recipientId))
}
// not_sent -> preparing (draft on DocuSign) -> ready (prepared, waiting for the client) -> signed; or declined / voided / error
async function refresh(db: DB, filingId: string) {
  const { data: f } = await db.from('filings').select('id, entity_id, ds_envelope_id, sign_status').eq('id', filingId).single()
  if (!f?.ds_envelope_id) return f?.sign_status ?? 'not_sent'
  const e = await api(`/envelopes/${f.ds_envelope_id}`)
  const mine = await signersOf(f.ds_envelope_id)
  let st = 'preparing', err: string | null = null
  if (e.status === 'declined') st = 'declined'
  else if (e.status === 'voided') st = 'voided'
  else if (e.status === 'completed' || (mine.length > 0 && mine.every((x) => x.status === 'completed'))) st = 'signed'
  else if (e.status === 'sent' || e.status === 'delivered') {
    const none = mine.filter((x) => x.boxes === 0)
    const optional = mine.filter((x) => x.optional > 0)
    if (!mine.length || none.length) { st = 'error'; err = `No signature box was placed for ${none.map((x) => x.name).join(' and ') || 'the client'}. Press Redo and prepare it again.` }
    // an optional signature box could be skipped: not allowed
    else if (optional.length) { st = 'error'; err = `A signature box for ${optional.map((x) => x.name).join(' and ')} is set as optional, so it could be skipped. Press Redo and make every signature box required.` }
    else st = 'ready'
  }
  // each signer: signed or not yet (Client approvals shows "1 of 2 signed")
  const who = mine.map((x) => ({ name: x.name, signed_at: x.status === 'completed' ? (x.signedAt ?? new Date().toISOString()) : null }))
  await db.from('filings').update({ sign_signers: who }).eq('id', f.id)
  if (st !== f.sign_status) {
    await db.from('filings').update({ sign_status: st, signed_at: st === 'signed' ? (e.completedDateTime ?? new Date().toISOString()) : null, sign_error: err,
      ...(st === 'ready' ? { sign_sent_at: new Date().toISOString() } : {}) }).eq('id', f.id)
    const act: Record<string, string> = { ready: 'signing_prepared', signed: 'client_signed', declined: 'client_declined_signing', voided: 'signing_voided', error: 'signing_problem' }
    if (act[st]) await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, action: act[st], details: err ? { error: err } : {} })
  }
  return st
}

// ---------- templates ----------
// a template's roles: the firm's role has a firm email set in the template (e.g. Primary CPA, Mendel) and stays as is;
// the other roles are the client's, in order of their number (Tax Payer 1 = taxpayer / officer, Tax Payer 2 = spouse)
const FIRM = /@schapiracpa\.com$/i
type Role = { recipientId: string; roleName: string; order: string; name: string; email: string }
const num = (r: Role) => Number(r.roleName.match(/(\d+)\s*$/)?.[1] ?? NaN)
function rolesOf(t: Record<string, unknown>) {
  const all: Role[] = ((((t.recipients ?? {}) as Record<string, unknown[]>).signers ?? []) as Record<string, unknown>[])
    .map((x) => ({ recipientId: String(x.recipientId), roleName: String(x.roleName ?? ''), order: String(x.routingOrder ?? '1'), name: String(x.name ?? ''), email: String(x.email ?? '') }))
  const client = all.filter((x) => !FIRM.test(x.email))
    .sort((a, b) => (num(a) - num(b)) || Number(a.order) - Number(b.order) || Number(a.recipientId) - Number(b.recipientId))
  return { client, firm: all.filter((x) => FIRM.test(x.email)) }
}
async function templates() {
  const r = await api('/templates?count=200&order_by=name&include=recipients')
  return ((r.envelopeTemplates ?? []) as Record<string, unknown>[]).map((t) => {
    const { client, firm } = rolesOf(t)
    return { id: String(t.templateId), name: String(t.name ?? '').trim(), client: client.map((x) => x.roleName), firm: firm.map((x) => x.name || x.roleName) }
  }).filter((t) => t.name)
}

// ---------- who signs + which template: automatic, from the work item ----------
const cap = (w: string) => w.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase())
// "KLEIN, SHIMON & YIDES" -> ["Shimon Klein", "Yides Klein"]; "TEST, INDIVIDUAL" -> ["Individual Test"]; a business -> its name
function namesOf(name: string): string[] {
  const m = name.match(/^\s*([^,]+),\s*([^&]+?)\s*&\s*(.+?)\s*$/)
  if (m) return [`${cap(m[2])} ${cap(m[1])}`, `${cap(m[3])} ${cap(m[1])}`]
  const one = name.match(/^\s*([^,&]+),\s*([^,&]+?)\s*$/)
  return [one ? `${cap(one[2])} ${cap(one[1])}` : name.trim()]
}
// NJ / NY in a department, a state list or a template name (IT-204, TR-579, NYC-… are New York forms)
const statesIn = (s: string) => {
  const out = new Set<string>()
  if (/\bNJ\b|NEW JERSEY/i.test(s)) out.add('NJ')
  if (/\bNY[SC]?\b|NEW YORK|\bIT-\d|TR-579|NYC-\d/i.test(s)) out.add('NY')
  return out
}
type Plan = { signers: Person[]; template: { id: string; name: string } | null; problem: string | null; business: boolean; needName: boolean }
async function plan(db: DB, filingId: string): Promise<Plan> {
  const { data: f } = await db.from('filings').select('id, entity_id, states_filed, signers, entities(name, return_type, signer_name, client_group_id), payment_lines(department)').eq('id', filingId).single()
  if (!f) throw new Error('Filing not found.')
  const ent = f.entities as unknown as { name: string; return_type: string | null; signer_name: string | null; client_group_id: string | null }
  const rt = ent.return_type ?? ''
  const business = rt !== '1040'
  // a client's saved email (from emails sent before); both spouses use the same email
  const emailOf = async (entityId: string) => {
    const { data: rec } = await db.from('email_recipients').select('email').eq('entity_id', entityId).order('created_at')
    return String((rec ?? [])[0]?.email ?? '').trim().toLowerCase()
  }
  // the email: the one Karbon has for the entity, else the client's saved email
  const { data: ke } = await db.from('entities').select('email').eq('id', f.entity_id).single()
  let email = String(ke?.email ?? '').trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) email = await emailOf(f.entity_id)
  let names: string[]
  let needName = false
  if (!business) names = namesOf(ent.name)
  else if (ent.signer_name?.trim()) names = [ent.signer_name.trim()]
  else {
    // a business: the owner in the same client group (one person there: "SCHWARTZ, MOSES & CHAYA" -> Moses Schwartz)
    const { data: ppl } = ent.client_group_id
      ? await db.from('entities').select('id, name').eq('client_group_id', ent.client_group_id).neq('id', f.entity_id).like('name', '%,%')
      : { data: [] as { id: string; name: string }[] }
    if (ppl?.length === 1) {
      names = namesOf(ppl[0].name).slice(0, 1)
      if (!email) { const { data: oe } = await db.from('entities').select('email').eq('id', ppl[0].id).single(); email = String(oe?.email ?? '').trim().toLowerCase() || await emailOf(ppl[0].id) }
    }
    else { names = []; needName = true }
  }
  let signers = names.map((name) => ({ name, email }))
  // edited on the work: those win
  const saved = (f.signers ?? []) as Person[]
  if (saved.length) { signers = saved; needName = false }
  const problem = needName ? `Who signs for ${ent.name}?` : signers.some((x) => !x.email) ? 'Enter the email (Edit).' : null

  // the template: the one this client used last time; else the firm's template for the return type and number of signers
  const all = signers.length ? (await templates()).filter((t) => !/test/i.test(t.name) && t.client.length === signers.length) : []
  const { data: prev } = await db.from('filings').select('ds_template_id').eq('entity_id', f.entity_id).neq('id', f.id).not('ds_template_id', 'is', null).order('tax_year', { ascending: false }).limit(1)
  let t = all.find((x) => x.id === prev?.[0]?.ds_template_id)
  if (!t) {
    const want: Record<string, RegExp> = { '1040': signers.length === 2 ? /joint/i : /single/i, '1065': /8879-?PE/i, '1120-S': /8879-?S\b/i, '1120': /8879-?C\b/i }
    const fits = all.filter((x) => want[rt]?.test(x.name) && (rt !== '1040' || /1040|8879/.test(x.name)))
    // the template for the client's states (NJ / NY)
    const mine = new Set([...statesIn((f.states_filed ?? []).join(' ')), ...((f.payment_lines ?? []) as { department: string }[]).flatMap((l) => [...statesIn(l.department ?? '')])])
    const score = (x: { name: string; firm: string[] }) => {
      const st = statesIn(x.name)
      let n = 0; for (const s of st) n += mine.has(s) ? 2 : -3; for (const s of mine) if (!st.has(s)) n -= 1
      return n + (x.firm.length ? 0.5 : 0)
    }
    t = fits.sort((a, b) => score(b) - score(a))[0]
  }
  return { signers, template: t ? { id: t.id, name: t.name } : null, problem, business, needName }
}

// ---------- the client's emails in Karbon (for the signer's email) ----------
const KB = 'https://api.karbonhq.com/v3'
async function karbon(path: string) {
  const r = await fetch(KB + path, { headers: { Authorization: 'Bearer ' + Deno.env.get('KARBON_BEARER_TOKEN'), AccessKey: Deno.env.get('KARBON_ACCESS_KEY') ?? '', Accept: 'application/json' } })
  return r.ok ? r.json() : null
}
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/
// every email Karbon has on the entity (its own and its business cards), then the other entities in its client group, then emails used before
async function emails(db: DB, filingId: string) {
  const { data: f } = await db.from('filings').select('entity_id, entities(karbon_key, email, client_group_id)').eq('id', filingId).single()
  if (!f) throw new Error('Filing not found.')
  const ent = f.entities as unknown as { karbon_key: string | null; email: string | null; client_group_id: string | null }
  const out: { email: string; from: string }[] = []
  const add = (e: unknown, from: string) => { const x = String(e ?? '').trim().toLowerCase(); if (EMAIL.test(x) && !out.some((o) => o.email === x)) out.push({ email: x, from }) }
  add(ent.email, 'Karbon')
  if (ent.karbon_key) {
    const k = encodeURIComponent(ent.karbon_key)
    const j = (await karbon(`/Contacts/${k}?$expand=BusinessCards`)) ?? (await karbon(`/Organizations/${k}?$expand=BusinessCards`))
    // any field named like Email(Address/es), anywhere in the record
    const walk = (v: unknown, key = ''): void => {
      if (Array.isArray(v)) v.forEach((x) => walk(x, key))
      else if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v as Record<string, unknown>)) walk(vv, kk)
      else if (/email/i.test(key)) add(v, 'Karbon')
    }
    if (j) walk(j)
  }
  if (ent.client_group_id) {
    const { data: g } = await db.from('entities').select('email, name').eq('client_group_id', ent.client_group_id).neq('id', f.entity_id).not('email', 'is', null)
    for (const x of g ?? []) add(x.email, `Karbon (${x.name})`)
  }
  const { data: rec } = await db.from('email_recipients').select('email').eq('entity_id', f.entity_id)
  for (const x of rec ?? []) add(x.email, 'Used before')
  return out
}

// ---------- prepare (firm) ----------
type Person = { name: string; email: string }
async function prepare(db: DB, filingId: string) {
  const { data: f } = await db.from('filings').select('id, entity_id, stage, tax_year, status, ds_envelope_id, sign_status, entities(name)').eq('id', filingId).single()
  if (!f) throw new Error('Filing not found.')
  if (f.status === 'filed') throw new Error('This return was already filed.')
  // already a draft: open it again
  if (f.sign_status === 'preparing' && f.ds_envelope_id) return senderView(f.ds_envelope_id)
  if (f.ds_envelope_id && ['ready', 'error', 'declined'].includes(f.sign_status)) throw new Error('This return was already prepared. Press Redo first.')
  const p = await plan(db, f.id)
  if (p.problem) throw new Error(p.problem)
  const signers = p.signers
  const template = p.template?.id ?? ''

  const { data: rows } = await db.from('filing_documents').select('name, path').eq('filing_id', f.id).eq('kind', 'authorization').order('created_at')
  if (!rows?.length) throw new Error('Upload the forms to sign first.')
  const documents: Record<string, string>[] = []
  for (const [i, d] of rows.entries()) {
    const { data: file, error } = await db.storage.from('filing-docs').download(d.path)
    if (error || !file) throw new Error(`${d.name} could not be loaded.`)
    const b = new Uint8Array(await file.arrayBuffer())
    let bin = ''; for (let j = 0; j < b.length; j += 0x8000) bin += String.fromCharCode(...b.subarray(j, j + 0x8000))
    documents.push({ documentId: String(i + 1), name: d.name.replace(/\.pdf$/i, ''), fileExtension: 'pdf', documentBase64: btoa(bin) })
  }

  // the client signs on the site (clientUserId): DocuSign sends the client nothing
  const client = (f.entities as unknown as { name: string }).name
  const create = async (tpl: string) => {
    let content: Record<string, unknown>
    if (tpl) {
      const roles = rolesOf(await api(`/templates/${encodeURIComponent(tpl)}?include=recipients`)).client
      if (roles.length !== signers.length) throw new Error('template roles')
      const clientSigners = roles.map((r, i) => ({ recipientId: r.recipientId, roleName: r.roleName, routingOrder: r.order, name: signers[i].name, email: signers[i].email, clientUserId: `c${i + 1}` }))
      // the template's boxes go on the uploaded form (first file); more files are added after it
      content = { compositeTemplates: documents.map((d, i) => ({
        compositeTemplateId: String(i + 1),
        ...(i === 0 ? { serverTemplates: [{ sequence: '1', templateId: tpl }] } : {}),
        inlineTemplates: [{ sequence: '2', recipients: { signers: clientSigners } }],
        document: d,
      })) }
    } else {
      content = { documents, recipients: { signers: signers.map((p, i) => ({ recipientId: String(i + 1), routingOrder: String(i + 1), name: p.name, email: p.email, clientUserId: `c${i + 1}` })) } }
    }
    return await api('/envelopes', { method: 'POST', body: JSON.stringify({
      status: 'created', ...content,
      emailSubject: `${client}: ${f.tax_year} ${f.stage === 'extension' ? 'tax extension' : 'tax return'}, e-file authorization`.slice(0, 100),
      customFields: { textCustomFields: [{ name: 'filing_id', value: f.id, show: 'false' }] },
      eventNotification: {
        url: `${FN}?hook=1`, loggingEnabled: 'true', requireAcknowledgment: 'true', includeDocuments: 'false',
        eventData: { version: 'restv2.1', format: 'json' },
        envelopeEvents: [{ envelopeEventStatusCode: 'sent' }, { envelopeEventStatusCode: 'completed' }, { envelopeEventStatusCode: 'declined' }, { envelopeEventStatusCode: 'voided' }],
        recipientEvents: [{ recipientEventStatusCode: 'Completed' }, { recipientEventStatusCode: 'Declined' }],
      },
    }) }) as Record<string, unknown>
  }
  // the template doesn't fit the uploaded form (e.g. boxes on a page it doesn't have): open it without the template, the boxes are placed in DocuSign
  let tplName = template ? p.template!.name : null
  let e: Record<string, unknown>
  try { e = await create(template) }
  catch (x) { if (!template) throw x; console.error('template', (x as Error).message); tplName = null; e = await create('') }
  const id = String(e.envelopeId)
  await db.from('filings').update({ ds_envelope_id: id, sign_status: 'preparing', sign_error: null, signed_at: null,
    signers, ds_template_id: tplName ? template : null, ds_template_name: tplName }).eq('id', f.id)
  await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, action: 'signing_preparing',
    details: { signers: signers.map((p) => p.name).join(', '), email: signers[0].email, ...(tplName ? { template: tplName } : {}) } })
  return senderView(id)
}
// DocuSign's preparing screen: check the boxes, then Send
async function senderView(id: string) {
  const v = await api(`/envelopes/${id}/views/sender`, { method: 'POST', body: JSON.stringify({ returnUrl: `${STAFF}/ds-prepared` }) })
  return v.url as string
}
async function redo(db: DB, filingId: string) {
  const { data: f } = await db.from('filings').select('id, entity_id, ds_envelope_id, sign_status').eq('id', filingId).single()
  if (!f) throw new Error('Filing not found.')
  if (f.sign_status === 'signed') throw new Error('The client already signed.')
  if (f.ds_envelope_id) {
    const e = await api(`/envelopes/${f.ds_envelope_id}`).catch(() => null)
    if (e?.status === 'created') await api('/folders/recyclebin', { method: 'PUT', body: JSON.stringify({ envelopeIds: [f.ds_envelope_id] }) }).catch(() => {})
    else if (e && !['voided', 'completed', 'declined'].includes(e.status)) await api(`/envelopes/${f.ds_envelope_id}`, { method: 'PUT', body: JSON.stringify({ status: 'voided', voidedReason: 'Prepared again' }) })
  }
  await db.from('filings').update({ ds_envelope_id: null, sign_status: 'not_sent', sign_error: null, sign_sent_at: null, signed_at: null }).eq('id', f.id)
  await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, action: 'signing_redo', details: {} })
}

// ---------- client signing ----------
async function start(db: DB, token: string, who?: string, back?: string) {
  const { data: l } = await db.from('client_links').select('filing_id, purpose, expires_at, cancelled_at, used_at, line_ids').eq('token', token).single()
  if (!l || l.purpose !== 'review') throw new Error('This link isn’t valid.')
  if (l.cancelled_at) throw new Error('This link is no longer active. Please call our office.')
  if (new Date(l.expires_at) < new Date()) throw new Error('This link has expired. Please call our office.')
  // the payments are confirmed first, then the signing
  if (!l.used_at) {
    const ids = (l.line_ids ?? []) as string[]
    const { count } = ids.length
      ? { count: ids.length }
      : await db.from('payment_lines').select('id', { count: 'exact', head: true }).eq('filing_id', l.filing_id)
    if (count) throw new Error('Please confirm your payments first.')
  }
  const st = await refresh(db, l.filing_id)
  const { data: f } = await db.from('filings').select('ds_envelope_id, status').eq('id', l.filing_id).single()
  if (f?.status === 'filed') throw new Error('This return was already filed.')
  if (st === 'signed') throw new Error('Everything is already signed. Thank you.')
  if (st !== 'ready' || !f?.ds_envelope_id) throw new Error('Your documents aren’t ready yet. We’ll email you when they are.')
  const open = (await signersOf(f.ds_envelope_id)).filter((x) => x.status !== 'completed')
  const s = open.find((x) => x.clientUserId === who) ?? open[0]
  if (!s) throw new Error('Everything is already signed. Thank you.')
  const v = await api(`/envelopes/${f.ds_envelope_id}/views/recipient`, { method: 'POST', body: JSON.stringify({
    authenticationMethod: 'none', email: s.email, userName: s.name, clientUserId: s.clientUserId, recipientId: s.recipientId, returnUrl: `${SITE}/c/${back && /^b_[0-9a-f]+$/.test(back) ? back : token}?signed=1`,
    frameAncestors: ['https://access.schapiracpa.com', 'https://notice-prevention.avrumy.workers.dev', 'https://apps.docusign.com'], messageOrigins: ['https://apps.docusign.com'] }) })
  return v.url as string
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const db = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  if (new URL(req.url).searchParams.get('hook')) {
    // re-read the envelope from DocuSign (the body is not trusted); always 200
    try {
      const b = await req.json()
      const id = b?.data?.envelopeId ?? b?.envelopeId
      if (id) { const { data: f } = await db.from('filings').select('id').eq('ds_envelope_id', id).maybeSingle(); if (f) await refresh(db, f.id) }
    } catch (e) { console.error('hook', e) }
    return new Response('ok')
  }
  try {
    const body = await req.json()
    if (body.action === 'signers' || body.action === 'start' || body.action === 'returned') {
      const { data: l } = await db.from('client_links').select('filing_id').eq('token', String(body.token)).maybeSingle()
      if (!l) return json({ error: 'Link not found' }, 404)
      if (body.action === 'start') {
        try { return json({ url: await start(db, String(body.token), body.who, body.back ? String(body.back) : undefined), ik: IK }) }
        catch (e) { const m = String((e as Error).message); return json({ error: m.startsWith('DocuSign') ? 'Signing isn’t available right now. Please try again later or call our office.' : m }, 400) }
      }
      const status = await refresh(db, l.filing_id)
      if (body.action === 'returned') return json({ status })
      const { data: f } = await db.from('filings').select('ds_envelope_id').eq('id', l.filing_id).single()
      const list = f?.ds_envelope_id && ['ready', 'signed'].includes(status) ? await signersOf(f.ds_envelope_id) : []
      return json({ status, signers: list.map((x) => ({ id: x.clientUserId, name: x.name, signed: x.status === 'completed' })) })
    }
    // firm
    const asUser = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: role } = await asUser.rpc('my_role')
    if (role !== 'admin') return json({ error: 'Only the admin can do this.' }, 403)
    if (body.action === 'prepare') return json({ url: await prepare(db, String(body.filing_id)) })
    if (body.action === 'plan') return json(await plan(db, String(body.filing_id)))
    if (body.action === 'emails') return json({ emails: await emails(db, String(body.filing_id)) })
    // who signs, edited on the work (names, email); a business's signer is also kept on the client for next year
    if (body.action === 'set_signers') {
      const list = ((body.signers ?? []) as Person[]).map((x) => ({ name: String(x?.name ?? '').replace(/\s+/g, ' ').trim(), email: String(x?.email ?? '').trim().toLowerCase() }))
      if (!list.length || list.length > 2 || list.some((x) => !x.name)) return json({ error: 'Enter the name.' }, 400)
      if (list.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x.email))) return json({ error: 'Enter a valid email.' }, 400)
      const { data: f } = await db.from('filings').select('entity_id, sign_status, entities(return_type)').eq('id', String(body.filing_id)).single()
      if (!f) return json({ error: 'Filing not found.' }, 404)
      if (!['not_sent', 'voided'].includes(f.sign_status)) return json({ error: 'Already prepared. Press Redo first.' }, 400)
      await db.from('filings').update({ signers: list }).eq('id', String(body.filing_id))
      if ((f.entities as unknown as { return_type: string | null }).return_type !== '1040') await db.from('entities').update({ signer_name: list[0].name }).eq('id', f.entity_id)
      return json(await plan(db, String(body.filing_id)))
    }
    if (body.action === 'templates') return json({ templates: await templates() })
    if (body.action === 'status') return json({ status: await refresh(db, String(body.filing_id)) })
    if (body.action === 'redo') { await redo(db, String(body.filing_id)); return json({ ok: true }) }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500)
  }
})
