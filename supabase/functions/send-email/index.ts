// Client emails from the connected Gmail accounts.
// Admin (signed in): POST { filing_id, kind, to, subject?, body?, preview?, test?, attachments? }. Review goes from the review sender;
//   reminder / paid_check by hand are tests only, from the automatic sender.
// Daily job (pg_cron, header x-cron-key): sends due reminders and "did it go through" emails from the automatic sender.
import { createClient } from 'npm:@supabase/supabase-js@2'

const SITE = 'https://notice-prevention.avrumy.workers.dev'
const URL_ = Deno.env.get('SUPABASE_URL')!
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const PAY_LINK: Record<string, string> = {
  IRS: 'https://www.irs.gov/payments',
  NYS: 'https://www.tax.ny.gov/pay/',
  NYC: 'https://www.nyc.gov/site/finance/pay-now/pay.page',
  NJ: 'https://www.nj.gov/treasury/taxation/payments-notices.shtml',
}
const DEPT: Record<string, string> = { IRS: 'IRS', NYS: 'New York State', NYC: 'New York City', NJ: 'New Jersey' }
const money = (n: number) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtDate = (d: string | null) => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const METHOD: Record<string, string> = { efw: 'Direct debit', credit_card: 'Credit card', check: 'Check', voucher: 'Check' }

type Line = { id: string; department: string; tax_type: string; direction: string; amount: number; method: string | null; bank_last4: string | null; payment_date: string | null; payment_status: string; sent_amount?: number | null; sent_payment_date?: string | null; response?: string; sent_method?: string | null; efw_on_requested_at?: string | null }
// a payment the client hasn't seen as it is now (same rule as line_changed() in the database)
const changed = (l: Line) => l.sent_amount == null || Number(l.amount) !== Number(l.sent_amount) || (l.direction === 'due' && l.method === 'efw' && (l.payment_date ?? null) !== (l.sent_payment_date ?? null)) || (!!l.efw_on_requested_at && l.sent_method !== 'efw')

function shell(inner: string) {
  return `<!doctype html><html><body style="margin:0;padding:0;"><div style="font-family:Georgia,'Times New Roman',serif;font-size:14px;line-height:1.55;color:#222222;">${inner}</div></body></html>`
}
const P = (inner: string) => `<p style="margin:0 0 12px 0;">${inner}</p>`
const link_ = (href: string, label: string) => `<a href="${href}" style="color:#1155cc;">${label}</a>`
const btn = (href: string, label: string) => `<p style="margin:4px 0 16px 0;"><a href="${href}" style="display:inline-block;background:#1f3a5f;color:#ffffff;padding:10px 20px;border-radius:4px;text-decoration:none;font-family:Arial,Helvetica,sans-serif;font-size:14px;">${label}</a></p>`
const TD = 'padding:6px 14px 6px 0;border-bottom:1px solid #e5e5e5;vertical-align:top;'

type Tpl = { subject: string; body: string }
const pName = (l: Line) => DEPT[l.department] ?? l.department

// Fills a template. Block placeholders ({payments}, {pay_yourself}, {reminder_notes}, {button}, {attachment}, {docusign}) must be on their own line.
function build(kind: string, tpl: Tpl, client: string, year: number, stage: string, lines: Line[], link: string, hasAttachment: boolean, onlyDate?: string | null) {
  const due0 = lines.filter((l) => l.direction === 'due')
  const refunds = kind === 'review' || kind === 'update' ? lines.filter((l) => l.direction === 'refund') : []
  const filing = stage === 'extension' ? `${year} tax extension` : `${year} tax return`
  const Filing = stage === 'extension' ? `${year} Tax Extension` : `${year} Tax Return`
  let due = due0
  let day: string | null = onlyDate ?? null
  if (kind === 'reminder') {
    if (!day) {
      const dates = [...new Set(due0.map((l) => l.payment_date).filter(Boolean))].sort() as string[]
      day = dates.find((d) => d >= new Date().toISOString().slice(0, 10)) ?? dates[0] ?? null
    }
    if (day) due = due0.filter((l) => (l.payment_date ?? day) === day)
  }
  if (kind === 'paid_check') due = due0.filter((l) => l.payment_status === 'pending')
  const dateTxt = day ? fmtDate(day) : (due[0]?.payment_date ? fmtDate(due[0].payment_date) : 'the due date')

  // one line per payment: [before the amount, amount, after]
  const tag = (l: Line) => kind === 'update' ? ` (${l.sent_amount == null ? 'new' : 'updated'})` : ''
  const parts = (l: Line): [string, string, string] => {
    if (l.direction === 'refund') return [`Refund from ${pName(l)}${tag(l)}: `, money(l.amount), l.bank_last4 ? `, deposited to your account ending ${l.bank_last4}` : ', mailed to you as a paper check']
    if (kind === 'paid_check') return [`${pName(l)}: `, money(l.amount), l.payment_date ? ` on ${fmtDate(l.payment_date)}` : '']
    const how = l.method === 'efw'
      ? ` by direct debit from your account ending ${l.bank_last4 ?? '—'}${kind === 'reminder' ? '' : l.payment_date ? ` on ${fmtDate(l.payment_date)}` : ' when the return is filed'}`
      : `, which you pay yourself${kind !== 'reminder' && l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''}`
    return [`${pName(l)}${kind === 'reminder' ? '' : ` (${l.tax_type})`}${tag(l)}: `, money(l.amount), how]
  }
  // self-pay lines end with where to pay
  const where = (l: Line, html: boolean) => l.direction === 'due' && l.method !== 'efw' && kind !== 'paid_check' && PAY_LINK[l.department]
    ? (html ? ` at ${link_(PAY_LINK[l.department], PAY_LINK[l.department].replace('https://', ''))}` : ` at ${PAY_LINK[l.department]}`) : ''
  const rows = [...due, ...refunds]
  const blocks: Record<string, { html: string; text: string }> = {}
  blocks.payments = {
    // a simple table: what, amount, how, date
    html: rows.length ? `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 14px 0;font-size:14px;">`
      + `<tr>${['Payment', 'Amount', 'How', 'Date'].map((h) => `<td style="${TD}font-weight:bold;${h === 'Amount' ? 'text-align:right;' : ''}">${h}</td>`).join('')}</tr>`
      + rows.map((l) => {
        const what = l.direction === 'refund' ? `Refund from ${esc(pName(l))}` : `${esc(pName(l))}${kind === 'reminder' ? '' : ` <span style="color:#666666;">(${esc(l.tax_type)})</span>`}`
        const how = l.direction === 'refund' ? (l.bank_last4 ? `Deposit to account ending ${l.bank_last4}` : 'Paper check')
          : l.method === 'efw' ? `Direct debit from account ending ${l.bank_last4 ?? '—'}`
            : `You pay${PAY_LINK[l.department] ? ` at ${link_(PAY_LINK[l.department], PAY_LINK[l.department].replace('https://', '').replace(/\/$/, ''))}` : ''}`
        const when = l.direction === 'refund' ? '' : l.payment_date ? fmtDate(l.payment_date) : l.method === 'efw' ? 'When filed' : ''
        return `<tr><td style="${TD}">${what}${tag(l)}</td><td style="${TD}text-align:right;">${money(l.amount)}</td><td style="${TD}">${how}</td><td style="${TD}">${when}</td></tr>`
      }).join('') + '</table>' : '',
    text: rows.map((l) => { const [a, m, b] = parts(l); return `- ${a}${m}${b}${where(l, false)}` }).join('\n'),
  }
  const self = due.filter((l) => l.method !== 'efw')
  const payAt = (l: Line) => PAY_LINK[l.department] ?? ''
  blocks.pay_yourself = {
    html: self.map((l) => P(`For the ${esc(pName(l))} payment of <b>${money(l.amount)}</b>, please pay it yourself${l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''} at ${link_(payAt(l), payAt(l).replace('https://', ''))}.`)).join(''),
    text: self.map((l) => `For the ${pName(l)} payment of ${money(l.amount)}, please pay it yourself${l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''} at ${payAt(l)}.`).join('\n'),
  }
  const banks = [...new Set(due.filter((l) => l.method === 'efw' && l.bank_last4).map((l) => l.bank_last4))]
  blocks.reminder_notes = {
    html: banks.map((b) => P(`Please make sure the funds are available in your account ending ${b}.`)).join('') +
      self.map((l) => P(`${esc(pName(l))}, <b>${money(l.amount)}</b>: please make sure to pay this by ${dateTxt} at ${link_(payAt(l), payAt(l).replace('https://', ''))}.`)).join(''),
    text: [...banks.map((b) => `Please make sure the funds are available in your account ending ${b}.`),
      ...self.map((l) => `${pName(l)}, ${money(l.amount)}: please make sure to pay this by ${dateTxt} at ${payAt(l)}.`)].join('\n'),
  }
  const label = kind === 'paid_check' ? 'Let us know if these payments went through' : kind === 'update' ? 'Review the update' : 'Review your payment information'
  blocks.button = kind === 'reminder' ? { html: '', text: '' } : { html: btn(link, label), text: `${label}: ${link}` }
  // return only: e-file authorization by DocuSign, copy on the portal
  blocks.docusign = stage === 'return' && kind === 'review'
    ? { html: P('<b>You will receive a DocuSign shortly for your e-file authorization. Please make sure to complete it within the next 2 days so we can file your return.</b>') + P('A copy of the return will be available on our portal for your records.'),
        text: 'You will receive a DocuSign shortly for your e-file authorization. Please make sure to complete it within the next 2 days so we can file your return.\n\nA copy of the return will be available on our portal for your records.' }
    : { html: '', text: '' }
  blocks.attachment = hasAttachment ? { html: P('Please find attached a copy of your tax return for your review.'), text: 'Please find attached a copy of your tax return for your review.' } : { html: '', text: '' }

  const inline = (t: string) => t.replace(/\{Filing\}/g, Filing).replace(/\{client\}/g, client).replace(/\{year\}/g, String(year)).replace(/\{filing\}/g, filing).replace(/\{date\}/g, dateTxt)
  const htmlParts: string[] = [], textParts: string[] = []
  for (const para of tpl.body.replace(/\r/g, '').split(/\n\s*\n/)) {
    const p = para.trim()
    const m = p.match(/^\{(\w+)\}$/)
    if (m && blocks[m[1]]) {
      if (blocks[m[1]].html) htmlParts.push(blocks[m[1]].html)
      if (blocks[m[1]].text) textParts.push(blocks[m[1]].text)
      continue
    }
    if (!p) continue
    htmlParts.push(P(esc(inline(p)).replace(/\n/g, '<br>')))
    textParts.push(inline(p))
  }
  return { subject: inline(tpl.subject), html: shell(htmlParts.join('\n')), text: textParts.join('\n\n'), lines: due }
}

const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)))
const wrap = (s: string) => s.replace(/(.{76})/g, '$1\r\n')
function mime(from: string, to: string[], subject: string, html: string, text: string, atts: { name: string; type: string; base64: string }[], extra: string[] = []) {
  const mixed = 'mix_' + crypto.randomUUID(), alt = 'alt_' + crypto.randomUUID()
  const parts = [
    `From: "Schapira CPA, P.C." <${from}>`, `To: ${to.join(', ')}`, `Subject: =?UTF-8?B?${b64(subject)}?=`, ...extra, 'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`, '', `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, '',
    `--${alt}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(text)),
    `--${alt}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(html)), `--${alt}--`,
  ]
  for (const a of atts) parts.push(`--${mixed}`, `Content-Type: ${a.type || 'application/pdf'}; name="${a.name}"`, `Content-Disposition: attachment; filename="${a.name}"`, 'Content-Transfer-Encoding: base64', '', wrap(a.base64))
  parts.push(`--${mixed}--`)
  const raw = parts.join('\r\n')
  const bytes = new TextEncoder().encode(raw)
  let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}


type DB = ReturnType<typeof createClient>
const LINE_COLS = 'id, department, tax_type, direction, amount, method, bank_last4, payment_date, payment_status, sent_amount, sent_payment_date, response, sent_method, efw_on_requested_at'

type Thread = { threadId?: string | null; inReplyTo?: string | null }
async function gmailSend(db: DB, role: 'review' | 'auto', to: string[], subject: string, html: string, text: string, atts: { name: string; type: string; base64: string }[], thread: Thread = {}) {
  const { data: snd } = await db.rpc('mail_sender_token', { p_role: role })
  const sender = (snd as { email: string; refresh_token: string }[] | null)?.[0]
  if (!sender) throw new Error('No Gmail account is connected. Connect one in Settings.')
  const tr = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: Deno.env.get('GOOGLE_CLIENT_ID') ?? '', client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '', refresh_token: sender.refresh_token, grant_type: 'refresh_token' }),
  })
  const at = await tr.json()
  if (!tr.ok) throw new Error(`Gmail sign-in for ${sender.email} expired. Connect it again in Settings.`)
  // our own Message-ID, so a later update can reply in the same thread in the client's mail app too
  const messageId = `<${crypto.randomUUID()}@schapiracpa.com>`
  const extra = [`Message-ID: ${messageId}`, ...(thread.inReplyTo ? [`In-Reply-To: ${thread.inReplyTo}`, `References: ${thread.inReplyTo}`] : [])]
  const send = (threadId?: string | null) => fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: { Authorization: `Bearer ${at.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: mime(sender.email, to, subject, html, text, atts, extra), ...(threadId ? { threadId } : {}) }),
  })
  let sr = await send(thread.threadId)
  // thread not in this mailbox (e.g. the first email went from another sender): send without it
  if (!sr.ok && thread.threadId) sr = await send(null)
  const sent = await sr.json()
  if (!sr.ok) throw new Error('Gmail refused the email: ' + (sent?.error?.message ?? sr.status))
  return { sender: sender.email, gmailId: sent.id as string, threadId: sent.threadId as string, messageId }
}
async function newLink(db: DB, filingId: string, purpose: 'review' | 'paid_check', test: boolean, lineIds: string[] | null = null) {
  await db.from('client_links').update({ expires_at: new Date().toISOString() }).eq('filing_id', filingId).eq('purpose', purpose).is('used_at', null)
  const { data: l, error } = await db.from('client_links').insert({ filing_id: filingId, purpose, test, line_ids: lineIds }).select('token').single()
  if (error) throw error
  return l.token as string
}
async function getTpl(db: DB, kind: string): Promise<Tpl> {
  const { data } = await db.from('email_templates').select('subject, body').eq('kind', kind).single()
  return data as Tpl
}

// Daily run (pg_cron): reminders ~3 days before, "did it go through" ~7 days after, from the automatic sender
async function runAuto(db: DB) {
  const { data: on } = await db.from('app_settings').select('value').eq('key', 'auto_emails').maybeSingle()
  if ((on?.value ?? 'off').toLowerCase() !== 'on') return { skipped: 'Automatic emails are off in Settings.' }
  const { data: due } = await db.rpc('auto_emails_due')
  const out: unknown[] = []
  for (const d of (due ?? []) as { filing_id: string; kind: 'reminder' | 'paid_check'; pay_date: string; line_ids: string[] }[]) {
    const key = `${d.kind}:${d.pay_date}`
    try {
      const { data: f } = await db.from('filings').select('id, tax_year, stage, entity_id, entities(name)').eq('id', d.filing_id).single()
      const { data: recs } = await db.from('email_recipients').select('email').eq('entity_id', f!.entity_id)
      const to = (recs ?? []).map((r) => r.email)
      if (!to.length) {
        const { data: prev } = await db.from('activity_log').select('id').eq('filing_id', f!.id).eq('action', 'auto_email_skipped').eq('details->>key', key).limit(1)
        if (!prev?.length) await db.from('activity_log').insert({ filing_id: f!.id, entity_id: f!.entity_id, action: 'auto_email_skipped', details: { key, reason: 'no client email saved' } })
        out.push({ filing: f!.id, key, skipped: 'no email' }); continue
      }
      const { data: lines } = await db.from('payment_lines').select(LINE_COLS).in('id', d.line_ids)
      // lines without a payment date use the due date
      const ls = ((lines ?? []) as Line[]).map((l) => ({ ...l, payment_date: l.payment_date ?? d.pay_date }))
      const token = d.kind === 'paid_check' ? await newLink(db, f!.id, 'paid_check', false) : null
      const m = build(d.kind, await getTpl(db, d.kind), (f!.entities as unknown as { name: string }).name, f!.tax_year, f!.stage, ls, `${SITE}/c/${token}`, false, d.pay_date)
      const s = await gmailSend(db, 'auto', to, m.subject, m.html, m.text, [])
      const now = new Date().toISOString()
      await db.from('email_log').insert({ filing_id: f!.id, kind: d.kind, sent_to: to, subject: m.subject, sender: s.sender, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId, link_token: token, test: false })
      await db.from('activity_log').insert({ filing_id: f!.id, entity_id: f!.entity_id, action: d.kind === 'reminder' ? 'reminder_sent' : 'payment_check_sent', details: { automatic: true, to: to.join(', '), date: d.pay_date } })
      await db.from('payment_lines').update(d.kind === 'reminder' ? { reminder_sent_at: now } : { confirmation_sent_at: now }).in('id', d.line_ids)
      out.push({ filing: f!.id, key, sent: to.length })
    } catch (e) {
      await db.from('activity_log').insert({ filing_id: d.filing_id, action: 'auto_email_failed', details: { key, error: String((e as Error)?.message ?? e).slice(0, 300) } })
      out.push({ filing: d.filing_id, key, error: String(e) })
    }
  }
  return { done: out }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const db = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  const cronKey = req.headers.get('x-cron-key')
  if (cronKey) {
    const { data: ok } = await db.rpc('cron_key_ok', { p: cronKey })
    if (!ok) return json({ error: 'bad key' }, 403)
    return json(await runAuto(db))
  }

  const auth = req.headers.get('Authorization') ?? ''
  const asUser = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } })
  const { data: role } = await asUser.rpc('my_role')
  const { data: u } = await asUser.auth.getUser()
  if (role !== 'admin' || !u?.user) return json({ error: 'Only the admin can send client emails.' }, 403)

  try {
    const body = await req.json()
    const kind = body.kind as 'review' | 'reminder' | 'paid_check' | 'update'
    const client_ = kind === 'review' || kind === 'update'
    // Reminder and "did it go through" go out automatically; by hand only as a test
    const test = client_ ? !!body.test : true
    const to = ((body.to ?? []) as string[]).map((s) => s.trim().toLowerCase()).filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s))
    const { data: f } = await db.from('filings').select('id, tax_year, stage, status, entity_id, email_sent_at, entities(name)').eq('id', body.filing_id).single()
    if (!f) return json({ error: 'Filing not found' }, 404)
    const { data: lines0 } = await db.from('payment_lines').select(LINE_COLS).eq('filing_id', f.id).order('department')
    if (!lines0?.length) return json({ error: 'There are no payments on this filing yet. Pull from UltraTax first.' }, 400)
    // payments with no date use the return / extension due date
    const { data: dueDate } = await db.rpc('filing_due_date', { p_filing: f.id })
    // a suppressed payment marked "Turn on in UltraTax" goes to the client as a direct debit on the due date
    const turnOn = (l: Line) => l.efw_on_requested_at && l.direction === 'due' && l.method !== 'efw' ? { ...l, method: 'efw', payment_date: l.payment_date ?? l.sent_payment_date ?? (dueDate as string) } : l
    const all = client_ ? (lines0 as Line[]).map(turnOn) : (lines0 as Line[]).map((l) => ({ ...l, payment_date: l.payment_date ?? (dueDate as string) }))
    // update: only payments added or changed since the review email, as a reply in the same thread
    let lines = all, prev: { subject: string; sent_to: string[]; thread_id: string | null; gmail_id: string | null; message_id: string | null } | null = null
    if (kind === 'update') {
      if (!f.email_sent_at) return json({ error: 'Send the review email first.' }, 400)
      lines = all.filter(changed)
      if (!lines.length) return json({ error: 'No payment was added or changed since the email.' }, 400)
      const { data: p } = await db.from('email_log').select('subject, sent_to, thread_id, gmail_id, message_id').eq('filing_id', f.id).in('kind', ['review', 'update']).eq('test', test).order('sent_at', { ascending: false }).limit(1)
      prev = (p ?? [])[0] ?? null
    }
    const reSubject = prev ? 'Re: ' + prev.subject.replace(/^(Re: )+/, '') : null
    const client = (f.entities as unknown as { name: string }).name
    const atts = (body.attachments ?? []) as { name: string; type: string; base64: string }[]
    const saved = await getTpl(db, kind)
    const tpl: Tpl = { subject: typeof body.subject === 'string' ? body.subject : saved.subject, body: typeof body.body === 'string' ? body.body : saved.body }

    if (body.preview) {
      const m = build(kind, tpl, client, f.tax_year, f.stage, lines, `${SITE}/c/preview`, atts.length > 0)
      return json({ subject: reSubject ?? (test ? '[TEST] ' : '') + m.subject, html: m.html, template: saved, to: prev?.sent_to ?? null, threaded: !!prev })
    }
    if (!to.length) return json({ error: 'Add at least one recipient.' }, 400)

    // the update link opens the changed payments, plus any the client hasn't answered yet
    const linkIds = kind === 'update' ? all.filter((l) => changed(l) || l.response === 'waiting').map((l) => l.id) : null
    const token = kind === 'reminder' ? null : await newLink(db, f.id, client_ ? 'review' : 'paid_check', test, linkIds)
    const m = build(kind, tpl, client, f.tax_year, f.stage, lines, `${SITE}/c/${token}`, atts.length > 0)
    const subject = reSubject ?? (test ? '[TEST] ' : '') + m.subject
    const s = await gmailSend(db, client_ ? 'review' : 'auto', to, subject, m.html, m.text, atts, prev ? { threadId: prev.thread_id ?? prev.gmail_id, inReplyTo: prev.message_id } : {})

    const now = new Date().toISOString()
    await db.from('email_log').insert({ filing_id: f.id, kind, sent_to: to, subject, sender: s.sender, sent_by: u.user.id, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId, link_token: token, test })
    await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, actor: u.user.id, action: kind === 'review' ? 'email_sent' : kind === 'update' ? 'update_sent' : kind === 'reminder' ? 'reminder_sent' : 'payment_check_sent', details: { to: to.join(', '), from: s.sender, test, ...(kind === 'update' ? { payments: lines.map((l) => `${l.department} ${l.tax_type} ${money(l.amount)}`).join(', ') } : {}) } })
    if (kind === 'update') {
      for (const l of lines) await db.from('payment_lines').update({ sent_amount: l.amount, sent_method: l.method, sent_bank_last4: l.bank_last4, sent_payment_date: l.payment_date, response: 'waiting', responded_at: null, new_method: null, new_bank_id: null, new_routing_enc: null, new_account_enc: null, new_account_type: null, new_last4: null }).eq('id', l.id)
      await db.from('filings').update({ email_sent_at: now, email_sent_by: u.user.id, client_responded_at: null, ...(f.status === 'filed' ? {} : { status: 'emailed_waiting' }) }).eq('id', f.id)
    }
    if (kind === 'review') {
      for (const l of lines) await db.from('payment_lines').update({ sent_amount: l.amount, sent_method: l.method, sent_bank_last4: l.bank_last4, sent_payment_date: l.payment_date, response: 'waiting', responded_at: null, new_method: null, new_bank_id: null, new_routing_enc: null, new_account_enc: null, new_account_type: null, new_last4: null }).eq('id', l.id)
      await db.from('filings').update({ email_sent_at: now, email_sent_by: u.user.id, client_responded_at: null, status: ['not_started', 'pulled_flags_open', 'ready_to_email', 'emailed_waiting', 'client_confirmed', 'client_modified_ach', 'client_modified_method'].includes(f.status) ? 'emailed_waiting' : f.status }).eq('id', f.id)
    }
    // every address a real review / update goes to is saved to the client's recipients
    if (client_ && !test) for (const e of to) await db.from('email_recipients').upsert({ entity_id: f.entity_id, email: e }, { onConflict: 'entity_id,email', ignoreDuplicates: true })
    return json({ ok: true, to, subject, from: s.sender, link: token ? `${SITE}/c/${token}` : null })
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500)
  }
})
