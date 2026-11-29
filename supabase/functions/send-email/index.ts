// Client emails, sent from the connected Gmail account.
// POST { filing_id, kind: 'review' | 'reminder' | 'paid_check', to: string[], preview?: boolean, test?: boolean,
//        attachments?: [{ name, type, base64 }] }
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

type Line = { id: string; department: string; tax_type: string; direction: string; amount: number; method: string | null; bank_last4: string | null; payment_date: string | null; payment_status: string }

function shell(inner: string) {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f4f4f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:32px 12px;"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
<tr><td style="padding:24px 32px;border-bottom:1px solid #f4f4f5;font-size:15px;font-weight:bold;">Schapira CPA, P.C.</td></tr>
<tr><td style="padding:28px 32px 32px 32px;font-size:15px;line-height:1.6;">${inner}</td></tr>
</table>
<div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#a1a1aa;padding-top:16px;">Schapira CPA, P.C.</div>
</td></tr></table></body></html>`
}
function table(head: string[], rows: string[][], align: string[]) {
  const th = head.map((h, i) => `<th align="${align[i]}" style="padding:8px 10px;font-size:12px;color:#71717a;font-weight:normal;border-bottom:1px solid #e4e4e7;">${h}</th>`).join('')
  const tr = rows.map((r) => '<tr>' + r.map((c, i) => `<td align="${align[i]}" style="padding:10px;font-size:14px;border-bottom:1px solid #f4f4f5;">${c}</td>`).join('') + '</tr>').join('')
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:8px 0 20px 0;">${'<tr>' + th + '</tr>'}${tr}</table>`
}
const button = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px 0;"><tr><td style="background:#18181b;border-radius:8px;"><a href="${href}" style="display:inline-block;padding:12px 22px;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;">${label}</a></td></tr></table>`

function build(kind: string, client: string, year: number, stage: string, lines: Line[], link: string, hasAttachment: boolean) {
  const due = lines.filter((l) => l.direction === 'due')
  const refunds = lines.filter((l) => l.direction === 'refund')
  const what = stage === 'extension' ? `${year} tax extension` : `${year} tax return`
  const payRow = (l: Line) => [`<b>${DEPT[l.department] ?? l.department}</b><br><span style="color:#71717a;font-size:12px;">${esc(l.tax_type)}</span>`,
    money(l.amount), METHOD[l.method ?? ''] ?? 'Check', l.method === 'efw' && l.bank_last4 ? `ending ${l.bank_last4}` : '—', l.payment_date ? fmtDate(l.payment_date) : (l.method === 'efw' ? 'When filed' : '—')]
  const selfPay = due.filter((l) => l.method !== 'efw').map((l) =>
    `<p style="margin:0 0 10px 0;padding:12px 14px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;"><b>${DEPT[l.department] ?? l.department}, ${money(l.amount)}:</b> You are responsible for paying this yourself${l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''}: <a href="${PAY_LINK[l.department] ?? '#'}">${PAY_LINK[l.department] ?? ''}</a></p>`).join('')

  if (kind === 'review') {
    const subject = `Your ${what}: please review your payments`
    let html = `<p style="margin:0 0 16px 0;">Dear ${esc(client)},</p>
<p style="margin:0 0 20px 0;">Your ${what} is ready to file. Before we file, please review the payments${refunds.length ? ' and refunds' : ''} below, and confirm them or tell us what to change.</p>`
    if (due.length) html += `<div style="font-weight:bold;margin-top:8px;">Payments</div>` + table(['Department', 'Amount', 'Method', 'Account', 'Date'], due.map(payRow), ['left', 'right', 'left', 'left', 'left'])
    if (refunds.length) html += `<div style="font-weight:bold;">Refunds</div>` + table(['Department', 'Amount', 'Deposit to'], refunds.map((l) => [`<b>${DEPT[l.department] ?? l.department}</b>`, money(l.amount), l.bank_last4 ? `Account ending ${l.bank_last4}` : 'Paper check']), ['left', 'right', 'left'])
    html += selfPay
    html += `<p style="margin:16px 0 8px 0;">Please click below to confirm each payment, or to change the bank account or payment method.</p>` + button(link, 'Review payments')
    if (hasAttachment && stage === 'return') html += `<p style="margin:0 0 16px 0;">Your tax return is attached for your records.</p>`
    html += `<p style="margin:0 0 16px 0;">If you have any questions, just reply to this email.</p><p style="margin:0;">Thank you,<br>Schapira CPA, P.C.</p>`
    const text = [`Dear ${client},`, '', `Your ${what} is ready to file. Before we file, please review the payments${refunds.length ? ' and refunds' : ''} below, and confirm them or tell us what to change.`, '',
      ...due.map((l) => `${DEPT[l.department] ?? l.department} (${l.tax_type}): ${money(l.amount)}, ${METHOD[l.method ?? ''] ?? 'Check'}${l.method === 'efw' && l.bank_last4 ? `, account ending ${l.bank_last4}` : ''}${l.payment_date ? `, ${fmtDate(l.payment_date)}` : ''}`),
      ...refunds.map((l) => `Refund - ${DEPT[l.department] ?? l.department}: ${money(l.amount)}${l.bank_last4 ? `, deposited to account ending ${l.bank_last4}` : ''}`), '',
      ...due.filter((l) => l.method !== 'efw').map((l) => `${DEPT[l.department] ?? l.department}, ${money(l.amount)}: You are responsible for paying this yourself${l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''}: ${PAY_LINK[l.department] ?? ''}`),
      '', `Review payments: ${link}`, ...(hasAttachment && stage === 'return' ? ['', 'Your tax return is attached for your records.'] : []), '', 'If you have any questions, just reply to this email.', '', 'Thank you,', 'Schapira CPA, P.C.'].join('\n')
    return { subject, html: shell(html), text }
  }

  if (kind === 'reminder') {
    const dates = [...new Set(due.map((l) => l.payment_date).filter(Boolean))].sort() as string[]
    const day = dates.find((d) => d >= new Date().toISOString().slice(0, 10)) ?? dates[0] ?? null
    const list = day ? due.filter((l) => l.payment_date === day) : due
    const subject = `Reminder: tax payment${list.length > 1 ? 's' : ''} on ${day ? fmtDate(day) : 'the due date'}`
    let html = `<p style="margin:0 0 16px 0;">Dear ${esc(client)},</p><p style="margin:0 0 12px 0;">This is a reminder about your tax payment${list.length > 1 ? 's' : ''} on <b>${day ? fmtDate(day) : 'the due date'}</b>:</p>`
    html += table(['Department', 'Amount', 'Method', 'Account'], list.map((l) => payRow(l).slice(0, 4)), ['left', 'right', 'left', 'left'])
    const banks = [...new Set(list.filter((l) => l.method === 'efw' && l.bank_last4).map((l) => l.bank_last4))]
    for (const b of banks) html += `<p style="margin:0 0 10px 0;">Please make sure the funds are available in the account ending <b>${b}</b>.</p>`
    for (const l of list.filter((x) => x.method !== 'efw')) html += `<p style="margin:0 0 10px 0;">${DEPT[l.department] ?? l.department}, ${money(l.amount)}: Please make sure to pay this by ${day ? fmtDate(day) : 'the due date'}: <a href="${PAY_LINK[l.department] ?? '#'}">${PAY_LINK[l.department] ?? ''}</a></p>`
    html += `<p style="margin:16px 0 0 0;">Thank you,<br>Schapira CPA, P.C.</p>`
    const text = [`Dear ${client},`, '', `This is a reminder about your tax payment${list.length > 1 ? 's' : ''} on ${day ? fmtDate(day) : 'the due date'}:`, '',
      ...list.map((l) => `${DEPT[l.department] ?? l.department}: ${money(l.amount)}, ${METHOD[l.method ?? ''] ?? 'Check'}${l.method === 'efw' && l.bank_last4 ? `, account ending ${l.bank_last4}` : ''}`), '',
      ...banks.map((b) => `Please make sure the funds are available in the account ending ${b}.`),
      ...list.filter((x) => x.method !== 'efw').map((l) => `${DEPT[l.department] ?? l.department}: Please make sure to pay this by ${day ? fmtDate(day) : 'the due date'}: ${PAY_LINK[l.department] ?? ''}`),
      '', 'Thank you,', 'Schapira CPA, P.C.'].join('\n')
    return { subject, html: shell(html), text }
  }

  // paid_check
  const list = due.filter((l) => l.payment_status === 'pending')
  const subject = 'Please confirm your tax payments went through'
  let html = `<p style="margin:0 0 16px 0;">Dear ${esc(client)},</p><p style="margin:0 0 12px 0;">The tax payments below were due recently. Please let us know whether each one went through, so we can fix anything that didn't before more penalties are added.</p>`
  html += table(['Department', 'Amount', 'Date'], list.map((l) => [payRow(l)[0], money(l.amount), l.payment_date ? fmtDate(l.payment_date) : '—']), ['left', 'right', 'left'])
  html += button(link, 'Confirm payments') + `<p style="margin:0;">Thank you,<br>Schapira CPA, P.C.</p>`
  const text = [`Dear ${client},`, '', 'The tax payments below were due recently. Please let us know whether each one went through, so we can fix anything that didn\'t before more penalties are added.', '',
    ...list.map((l) => `${DEPT[l.department] ?? l.department}: ${money(l.amount)}${l.payment_date ? `, ${fmtDate(l.payment_date)}` : ''}`), '', `Confirm payments: ${link}`, '', 'Thank you,', 'Schapira CPA, P.C.'].join('\n')
  return { subject, html: shell(html), text }
}

const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)))
const wrap = (s: string) => s.replace(/(.{76})/g, '$1\r\n')
function mime(from: string, to: string[], subject: string, html: string, text: string, atts: { name: string; type: string; base64: string }[]) {
  const mixed = 'mix_' + crypto.randomUUID(), alt = 'alt_' + crypto.randomUUID()
  const parts = [
    `From: "Schapira CPA, P.C." <${from}>`, `To: ${to.join(', ')}`, `Subject: =?UTF-8?B?${b64(subject)}?=`, 'MIME-Version: 1.0',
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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const auth = req.headers.get('Authorization') ?? ''
  const asUser = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } })
  const { data: role } = await asUser.rpc('my_role')
  const { data: u } = await asUser.auth.getUser()
  if (role !== 'admin' || !u?.user) return json({ error: 'Only the admin can send client emails.' }, 403)
  const db = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  try {
    const body = await req.json()
    const kind = body.kind as 'review' | 'reminder' | 'paid_check'
    const to = ((body.to ?? []) as string[]).map((s) => s.trim().toLowerCase()).filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s))
    const { data: f } = await db.from('filings').select('id, tax_year, stage, status, entity_id, entities(name)').eq('id', body.filing_id).single()
    if (!f) return json({ error: 'Filing not found' }, 404)
    const { data: lines } = await db.from('payment_lines').select('id, department, tax_type, direction, amount, method, bank_last4, payment_date, payment_status').eq('filing_id', f.id).order('department')
    if (!lines?.length) return json({ error: 'There are no payments on this filing yet. Pull from UltraTax first.' }, 400)
    const client = (f.entities as unknown as { name: string }).name
    const atts = (body.attachments ?? []) as { name: string; type: string; base64: string }[]

    if (body.preview) {
      const m = build(kind, client, f.tax_year, f.stage, lines as Line[], `${SITE}/c/preview`, atts.length > 0)
      return json({ subject: (body.test ? '[TEST] ' : '') + m.subject, html: m.html })
    }
    if (!to.length) return json({ error: 'Add at least one recipient.' }, 400)

    const { data: snd } = await db.rpc('mail_sender_token')
    const sender = (snd as { email: string; refresh_token: string }[] | null)?.[0]
    if (!sender) return json({ error: 'No Gmail account is connected. Connect one in Settings.' }, 400)

    let token: string | null = null
    if (kind === 'review' || kind === 'paid_check') {
      const purpose = kind === 'review' ? 'review' : 'paid_check'
      await db.from('client_links').update({ expires_at: new Date().toISOString() }).eq('filing_id', f.id).eq('purpose', purpose).is('used_at', null)
      const { data: l, error } = await db.from('client_links').insert({ filing_id: f.id, purpose, test: !!body.test }).select('token').single()
      if (error) throw error
      token = l.token
    }
    const m = build(kind, client, f.tax_year, f.stage, lines as Line[], `${SITE}/c/${token}`, atts.length > 0)
    const subject = (body.test ? '[TEST] ' : '') + m.subject

    const tr = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: Deno.env.get('GOOGLE_CLIENT_ID') ?? '', client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '', refresh_token: sender.refresh_token, grant_type: 'refresh_token' }),
    })
    const at = await tr.json()
    if (!tr.ok) return json({ error: 'Gmail sign-in expired. Connect the account again in Settings.' }, 400)
    const sr = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST', headers: { Authorization: `Bearer ${at.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: mime(sender.email, to, subject, m.html, m.text, atts) }),
    })
    const sent = await sr.json()
    if (!sr.ok) return json({ error: 'Gmail refused the email: ' + (sent?.error?.message ?? sr.status) }, 400)

    const now = new Date().toISOString()
    await db.from('email_log').insert({ filing_id: f.id, kind, sent_to: to, subject, sender: sender.email, sent_by: u.user.id, gmail_id: sent.id, link_token: token, test: !!body.test })
    await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, actor: u.user.id, action: kind === 'review' ? 'email_sent' : kind === 'reminder' ? 'reminder_sent' : 'payment_check_sent', details: { to: to.join(', '), test: !!body.test } })
    if (kind === 'review') {
      for (const l of lines as Line[]) await db.from('payment_lines').update({ sent_amount: l.amount, sent_method: l.method, sent_bank_last4: l.bank_last4, sent_payment_date: l.payment_date, response: 'waiting', responded_at: null, new_method: null, new_routing_enc: null, new_account_enc: null, new_account_type: null, new_last4: null }).eq('id', l.id)
      await db.from('filings').update({ email_sent_at: now, email_sent_by: u.user.id, client_responded_at: null, status: ['not_started', 'pulled_flags_open', 'ready_to_email', 'emailed_waiting', 'client_confirmed', 'client_modified_ach', 'client_modified_method'].includes(f.status) ? 'emailed_waiting' : f.status }).eq('id', f.id)
      if (!body.test) for (const e of to) await db.from('email_recipients').upsert({ entity_id: f.entity_id, email: e }, { onConflict: 'entity_id,email', ignoreDuplicates: true })
    } else if (kind === 'reminder') {
      await db.from('payment_lines').update({ reminder_sent_at: now }).eq('filing_id', f.id).eq('direction', 'due')
    } else {
      await db.from('payment_lines').update({ confirmation_sent_at: now }).eq('filing_id', f.id).eq('direction', 'due')
    }
    return json({ ok: true, to, subject, link: token ? `${SITE}/c/${token}` : null })
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500)
  }
})
