// DocuSign (JWT grant, the firm's own account).
// Admin (signed in):  POST { action: 'templates' }                    -> the account's templates (id, name)
//                     POST { action: 'status', filing_id }             -> refresh the signing status from DocuSign
// Client portal:      POST { action: 'start', token }                  -> creates the envelope (once) and returns the signing URL
//                     POST { action: 'returned', token }               -> after DocuSign sends the client back: refresh the status
// DocuSign Connect:   POST ?hook=1 (envelope events)                   -> refresh the status (re-read from DocuSign, the body is not trusted)
// Turn OFF "Enforce JWT verification" for this function: DocuSign's webhook has no Supabase key.
import { createClient } from 'npm:@supabase/supabase-js@2'

const SITE = 'https://notice-prevention.avrumy.workers.dev'
const URL_ = Deno.env.get('SUPABASE_URL')!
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


// ---------- scan: learn where the firm's signature boxes sit relative to the printed wording ----------
type Item = { x: number; y: number; s: string }
async function pdfText(bytes: Uint8Array): Promise<Item[][]> {
  const { getDocument } = await import('npm:pdfjs-dist@4.10.38/legacy/build/pdf.mjs')
  const pdf = await getDocument({ data: bytes, useWorkerFetch: false, isEvalSupported: false, disableFontFace: true }).promise
  const pages: Item[][] = [[]]
  for (let p = 1; p <= pdf.numPages; p++) {
    const pg = await pdf.getPage(p)
    const h = pg.getViewport({ scale: 1 }).height
    const tc = await pg.getTextContent()
    pages[p] = (tc.items as { str: string; transform: number[] }[]).filter((i) => i.str.trim()).map((i) => ({ x: i.transform[4], y: h - i.transform[5], s: i.str.trim() }))
  }
  return pages
}
async function docBytes(envelopeId: string, docId: string) {
  const { token, base } = await ds()
  const r = await fetch(`${base}/envelopes/${envelopeId}/documents/${docId}`, { headers: { Authorization: `Bearer ${token}` } })
  return r.ok ? new Uint8Array(await r.arrayBuffer()) : null
}
type Tb = { documentId: string; pageNumber: string; xPosition: string; yPosition: string }
// signers of an envelope: firm (schapiracpa.com email) or client 1, 2 in signing order
async function tabsOf(envelopeId: string) {
  const rs = await api(`/envelopes/${envelopeId}/recipients?include_tabs=true`)
  const signers = ((rs.signers ?? []) as Record<string, unknown>[]).sort((a, b) => Number(a.routingOrder ?? 1) - Number(b.routingOrder ?? 1) || Number(a.recipientId) - Number(b.recipientId))
  const out: { who: string; kind: string; t: Tb }[] = []
  let c = 0
  for (const x of signers) {
    const firm = String(x.email ?? '').toLowerCase().endsWith('@schapiracpa.com')
    const who = firm ? 'firm' : `client${++c}`
    const t = (x.tabs ?? {}) as Record<string, Tb[]>
    for (const kind of ['signHereTabs', 'dateSignedTabs']) for (const tb of t[kind] ?? []) out.push({ who, kind: kind === 'signHereTabs' ? 'SIGN' : 'DATE', t: tb })
  }
  return out
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const asUser = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: role } = await asUser.rpc('my_role')
    if (role !== 'admin') return json({ error: 'Only the admin can do this.' }, 403)
    const body = await req.json()

    // past completed returns: each box with the text lines around it (offsets: text minus box, in points)
    if (body.action === 'measure') {
      const l = await api(`/envelopes?from_date=${body.from ?? '2025-01-01'}&status=completed&count=${Math.min(Number(body.count ?? 2), 5)}&order=desc&start_position=${Number(body.start ?? 0)}`)
      const out: unknown[] = []
      for (const e of (l.envelopes ?? []) as { envelopeId: string; emailSubject?: string }[]) {
        if (!/TaxReturn/i.test(e.emailSubject ?? '')) { out.push({ skip: true }); continue }
        const tabs = await tabsOf(e.envelopeId)
        const text: Record<string, Item[][]> = {}
        for (const d of [...new Set(tabs.map((x) => x.t.documentId))]) { const b = await docBytes(e.envelopeId, d); if (b) text[d] = await pdfText(b) }
        out.push({ id: e.envelopeId, tabs: tabs.map((x) => {
          const items = text[x.t.documentId]?.[Number(x.t.pageNumber)] ?? []
          const X = Number(x.t.xPosition), Y = Number(x.t.yPosition)
          const near = items.filter((i) => Math.abs(i.y - Y) < 45 && i.x > X - 330 && i.x < X + 260)
            .sort((a, b) => Math.hypot(a.x - X, (a.y - Y) * 2) - Math.hypot(b.x - X, (b.y - Y) * 2)).slice(0, 5)
            .map((i) => `${i.s.slice(0, 70)}@${Math.round(i.x - X)},${Math.round(i.y - Y)}`)
          return `${x.who} ${x.kind} p${x.t.pageNumber} (${X},${Y}) :: ${near.join(' | ')}`
        }) })
      }
      return json({ envelopes: out })
    }

    // put boxes by wording on a past return (draft, never sent, deleted after) and compare with where the staff put them
    if (body.action === 'calibrate') {
      const id = String(body.envelope_id)
      const tabs = await tabsOf(id)
      const docsList = await api(`/envelopes/${id}/documents`)
      const documents: unknown[] = []
      for (const d of (docsList.envelopeDocuments ?? []) as { documentId: string; name: string }[]) {
        if (d.documentId === 'certificate') continue
        const b = await docBytes(id, d.documentId); if (!b) continue
        let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000))
        documents.push({ documentId: d.documentId, name: d.name, fileExtension: 'pdf', documentBase64: btoa(bin) })
      }
      type A = { who: string; kind: 'SIGN' | 'DATE'; anchor: string; dx: number; dy: number }
      const anchors = body.anchors as A[]
      const whos = [...new Set(anchors.map((a) => a.who))]
      const signers = whos.map((w, i) => {
        const mine = anchors.filter((a) => a.who === w)
        const t = (k: string) => mine.filter((a) => a.kind === k).map((a) => ({ anchorString: a.anchor, anchorXOffset: String(a.dx), anchorYOffset: String(a.dy), anchorUnits: 'pixels', anchorIgnoreIfNotPresent: 'true', anchorMatchWholeWord: 'false', anchorCaseSensitive: 'false' }))
        return { recipientId: String(i + 1), routingOrder: '1', name: w, email: `${w}@example.com`, tabs: { signHereTabs: t('SIGN'), dateSignedTabs: t('DATE') } }
      })
      const e = await api('/envelopes', { method: 'POST', body: JSON.stringify({ status: 'created', emailSubject: 'Calibration (not sent)', documents, recipients: { signers } }) })
      try {
        const rs = await api(`/envelopes/${e.envelopeId}/recipients?include_tabs=true`)
        const got: string[] = []
        for (const s of (rs.signers ?? []) as Record<string, unknown>[]) {
          const t = (s.tabs ?? {}) as Record<string, Record<string, string>[]>
          for (const kind of ['signHereTabs', 'dateSignedTabs']) for (const tb of t[kind] ?? [])
            got.push(`${s.name} ${kind === 'signHereTabs' ? 'SIGN' : 'DATE'} d${tb.documentId} p${tb.pageNumber} (${tb.xPosition},${tb.yPosition}) [${tb.anchorString}]`)
        }
        return json({ staff: tabs.map((x) => `${x.who} ${x.kind} d${x.t.documentId} p${x.t.pageNumber} (${x.t.xPosition},${x.t.yPosition})`), anchors: got })
      } finally { await api('/folders/recyclebin', { method: 'PUT', body: JSON.stringify({ envelopeIds: [e.envelopeId] }) }).catch(() => {}) }
    }
    return json({ error: 'Unknown action' }, 400)
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500)
  }
})
