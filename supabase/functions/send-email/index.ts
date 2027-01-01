// Client emails from the connected Gmail accounts.
// Admin (signed in): POST { filing_id, kind, to, subject?, body?, preview?, test?, attachments? }. Review goes from the review sender;
//   reminder / paid_check by hand are tests only, from the automatic sender.
// Daily job (pg_cron, header x-cron-key): sends due reminders and "did it go through" emails from the automatic sender,
//   and for estimated payment plans: the client reminder N days before each payment, and Richelle's list on each due day.
import { createClient } from 'npm:@supabase/supabase-js@2'

const SITE = 'https://access.schapiracpa.com/review' // client links
const STAFF = 'https://notice-prevention.avrumy.workers.dev' // staff screens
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

type Line = { id: string; label?: string; department: string; tax_type: string; direction: string; amount: number; method: string | null; bank_last4: string | null; payment_date: string | null; payment_status: string; sent_amount?: number | null; sent_payment_date?: string | null; response?: string; sent_method?: string | null; efw_on_requested_at?: string | null }
// a payment the client hasn't seen as it is now (same rule as line_changed() in the database)
// what the client is told about in an update: new payments, amounts, withdrawal turned on (a date change is not emailed)
const changed = (l: Line) => l.sent_amount == null || Number(l.amount) !== Number(l.sent_amount) || (!!l.efw_on_requested_at && l.sent_method !== 'efw')

function shell(inner: string) {
  return `<!doctype html><html><body style="margin:0;padding:0;"><div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#222222;">${inner}</div></body></html>`
}
// the review email (and the bulk review email): Georgia, like Mendel's own emails
const GEORGIA = "Georgia,'Times New Roman',serif"
function shellGeorgia(inner: string) {
  return `<!doctype html><html><body style="margin:0;padding:0;"><div style="font-family:${GEORGIA};font-size:15px;line-height:1.6;color:#222222;">${inner}</div></body></html>`
}
const P = (inner: string) => `<p style="margin:0 0 18px 0;line-height:1.6;">${inner}</p>`
// every other email (update, reminder, did it go through): the card layout
function shellCard(inner: string) {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f4f4f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:32px 12px;"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
<tr><td style="padding:24px 32px;border-bottom:1px solid #f4f4f5;font-size:15px;font-weight:bold;">Schapira CPA, P.C.</td></tr>
<tr><td style="padding:28px 32px 32px 32px;font-size:15px;line-height:1.6;">${inner}</td></tr>
</table>
<div style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#a1a1aa;padding-top:16px;">Schapira CPA, P.C.</div>
</td></tr></table></body></html>`
}
// internal emails to staff (Richelle's payments list): wide, a title, no firm letterhead
function staffCard(title: string, inner: string) {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f4f4f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:32px 12px;"><tr><td align="center">
<table role="presentation" width="900" cellpadding="0" cellspacing="0" style="max-width:900px;width:100%;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
<tr><td style="padding:28px 32px 32px 32px;font-size:15px;line-height:1.6;"><div style="font-size:20px;font-weight:bold;margin:0 0 16px 0;">${title}</div>${inner}</td></tr>
</table></td></tr></table></body></html>`
}
function tableCard(head: string[], rows: string[][], align: string[], nowrap = false) {
  const nw = nowrap ? 'white-space:nowrap;' : ''
  const th = head.map((h, i) => `<th align="${align[i]}" style="padding:8px 10px;font-size:12px;color:#71717a;font-weight:normal;border-bottom:1px solid #e4e4e7;${nw}">${h}</th>`).join('')
  const tr = rows.map((r) => '<tr>' + r.map((c, i) => `<td align="${align[i]}" style="padding:10px;font-size:14px;border-bottom:1px solid #f4f4f5;${nw}">${c}</td>`).join('') + '</tr>').join('')
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:8px 0 20px 0;">${'<tr>' + th + '</tr>'}${tr}</table>`
}
const buttonCard = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px 0;"><tr><td style="background:#18181b;border-radius:8px;"><a href="${href}" style="display:inline-block;padding:12px 22px;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;">${label}</a></td></tr></table>`
const link_ = (href: string, label: string) => `<a href="${href}" style="color:#1155cc;">${label}</a>`
function cleanTable(head: string[], rows: string[][], amountCol = 1) {
  const al = (i: number) => (i === 0 ? 'left' : 'center')
  const th = head.map((h, i) => `<th align="${al(i)}" style="text-align:${al(i)};padding:10px 12px;font-weight:bold;white-space:nowrap;">${h}</th>`).join('')
  const tr = rows.map((r) => '<tr>' + r.map((c, i) => `<td align="${al(i)}" style="text-align:${al(i)};padding:12px;border-bottom:1px solid #e5e5e5;white-space:nowrap;">${i === amountCol ? `<b>${c}</b>` : c}</td>`).join('') + '</tr>').join('')
  return `<table width="600" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:600px;max-width:100%;margin:0 0 22px 0;font-family:inherit;font-size:15px;"><tr style="background:#f2f2f2;">${th}</tr>${tr}</table>`
}
const btnG = (href: string, label: string) => `<p style="margin:4px 0 22px 0;"><a href="${href}" style="display:inline-block;background:#18181b;color:#ffffff;padding:11px 22px;border-radius:6px;text-decoration:none;font-family:${GEORGIA};font-size:15px;font-weight:bold;">${label}</a></p>`
const btn = (href: string, label: string) => `<p style="margin:4px 0 22px 0;"><a href="${href}" style="display:inline-block;background:#18181b;color:#ffffff;padding:11px 22px;border-radius:6px;text-decoration:none;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;">${label}</a></p>`
const TD = 'padding:6px 14px 6px 0;border-bottom:1px solid #e5e5e5;vertical-align:top;'

type Tpl = { subject: string; body: string }
const pName = (l: Line) => l.label ?? DEPT[l.department] ?? l.department

// Fills a template. Block placeholders ({payments}, {pay_yourself}, {reminder_notes}, {button}, {attachment}, {docusign}) must be on their own line.
// signing: a return, or an extension with a DocuSign added
// What the client sees: one line per tax authority and date (two NJ taxes = one New Jersey line;
// on an individual return NYS and NYC are one New York State line). Inside the site every payment stays separate.
const isIndividual = (f: unknown) => ['1040', '1040-X', '1040-SR'].includes(String((f as { entities?: { return_type?: string | null } } | null)?.entities?.return_type ?? ''))
// nyOnly ("did it go through"): only NYS + NYC on an individual return come out of the bank as one debit; NJ taxes are separate debits
function mergeForClient(ls: Line[], individual: boolean, nyOnly = false): Line[] {
  const auth = (l: Line) => (individual && (l.department === 'NYS' || l.department === 'NYC') ? 'NYS' : l.department)
  const groups = new Map<string, Line[]>()
  for (const l of ls) {
    const k = [l.direction, nyOnly && auth(l) !== 'NYS' ? l.id : auth(l), l.payment_date ?? '', l.method ?? '', l.bank_last4 ?? '', l.payment_status].join('|')
    groups.set(k, [...(groups.get(k) ?? []), l])
  }
  return [...groups.values()].map((g) => {
    if (g.length === 1 && auth(g[0]) === g[0].department) return g[0]
    const a = auth(g[0]), labels = [...new Set(g.map((l) => l.label).filter(Boolean))]
    const sent = g.every((l) => l.sent_amount != null) ? g.reduce((t, l) => t + Number(l.sent_amount), 0) : null
    return { ...g[0], id: g.map((l) => l.id).join(','), department: a, label: labels.length === 1 && a === g[0].department ? labels[0] : DEPT[a] ?? a,
      tax_type: [...new Set(g.map((l) => l.tax_type))].join(', '), amount: g.reduce((t, l) => t + Number(l.amount), 0), sent_amount: sent }
  })
}
// "January 1, 2027" / "September 18 and 19, 2027" / "December 30, 2026 and January 2, 2027"
function fmtDates(ds: string[]) {
  const u = [...new Set(ds)].sort()
  if (u.length <= 1) return fmtDate(u[0] ?? null)
  const md = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
  const y = (d: string) => d.slice(0, 4), m = (d: string) => d.slice(0, 7)
  const list = (xs: string[]) => xs.length === 2 ? xs.join(' and ') : xs.slice(0, -1).join(', ') + ', and ' + xs[xs.length - 1]
  if (u.every((d) => m(d) === m(u[0]))) return `${md(u[0]).split(' ')[0]} ${list(u.map((d) => String(Number(d.slice(8)))))}, ${y(u[0])}`
  if (u.every((d) => y(d) === y(u[0]))) return `${list(u.map(md))}, ${y(u[0])}`
  return list(u.map((d) => fmtDate(d)))
}
function build(kind: string, tpl: Tpl, client: string, year: number, stage: string, lines: Line[], link: string, hasAttachment: boolean, onlyDate?: string | null, copyFor?: string, signing = stage === 'return', extra: Record<string, { html: string; text: string }> = {}, opts: { individual?: boolean } = {}) {
  // the reminder and the review email show one line per tax authority and date
  if (kind === 'reminder' || kind === 'review') lines = mergeForClient(lines, !!opts.individual)
  if (kind === 'paid_check') lines = mergeForClient(lines, !!opts.individual, true)
  const due0 = lines.filter((l) => l.direction === 'due')
  const refunds = kind === 'review' || kind === 'update' ? lines.filter((l) => l.direction === 'refund') : []
  const filing = stage === 'extension' ? `${year} tax extension` : `${year} tax return`
  const Filing = stage === 'extension' ? `${year} Tax Extension` : `${year} Tax Return`
  let due = due0
  let day: string | null = onlyDate ?? null
  // the reminder: one email for the whole return, every payment from the first coming date on
  let laterToo = false
  if (kind === 'reminder') {
    const dates = [...new Set(due0.map((l) => l.payment_date).filter(Boolean))].sort() as string[]
    if (!day) day = dates.find((d) => d >= new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })) ?? dates[0] ?? null
    if (day) due = due0.filter((l) => (l.payment_date ?? day)! >= day!)
    laterToo = new Set(due.map((l) => l.payment_date ?? day)).size > 1
  }
  if (kind === 'paid_check') due = due0.filter((l) => l.payment_status === 'pending')
  const dateTxt = kind === 'reminder' && laterToo ? fmtDates(due.map((l) => (l.payment_date ?? day)!)) : day ? fmtDate(day) : (due[0]?.payment_date ? fmtDate(due[0].payment_date) : 'the due date')

  // one line per payment: [before the amount, amount, after]
  const tag = (l: Line) => kind === 'update' ? ` (${l.sent_amount == null ? 'new' : 'updated'})` : ''
  const parts = (l: Line): [string, string, string] => {
    if (l.direction === 'refund') return [`Refund from ${pName(l)}${tag(l)}: `, money(l.amount), l.bank_last4 ? `, deposited to your account ending ${l.bank_last4}` : ', mailed to you as a paper check']
    if (kind === 'paid_check') return [`${pName(l)}: `, money(l.amount), l.payment_date ? ` on ${fmtDate(l.payment_date)}` : '']
    const how = l.method === 'efw'
      ? ` by direct debit from your account ending ${l.bank_last4 ?? '—'}${kind === 'reminder' && !laterToo ? '' : l.payment_date ? ` on ${fmtDate(l.payment_date)}` : ' when the return is filed'}`
      : `, which you pay yourself${(kind !== 'reminder' || laterToo) && l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''}`
    return [`${pName(l)}${kind === 'reminder' ? '' : ` (${l.tax_type})`}${tag(l)}: `, money(l.amount), how]
  }
  // self-pay lines end with where to pay
  const where = (l: Line, html: boolean) => l.direction === 'due' && l.method !== 'efw' && kind !== 'paid_check' && PAY_LINK[l.department]
    ? (html ? ` at ${link_(PAY_LINK[l.department], PAY_LINK[l.department].replace('https://', ''))}` : ` at ${PAY_LINK[l.department]}`) : ''
  const rows = [...due, ...refunds]
  const blocks: Record<string, { html: string; text: string }> = {}
  // the review email (from Mendel): a short table — payment, amount, date, account
  // every client email is a plain email now (same look as the review email); the card layout is only the plan report
  const plain = true
  const sd = (d: string | null) => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC' }) : ''
  const short = (l: Line) => [
    l.direction === 'refund' ? `${pName(l)} refund` : pName(l), money(l.amount),
    l.direction === 'refund' || l.method !== 'efw' ? '' : sd(l.payment_date) || 'When filed',
    l.direction === 'refund' ? (l.bank_last4 ? `Deposit to ending ${l.bank_last4}` : 'Paper check') : l.method === 'efw' ? `Ending ${l.bank_last4 ?? '—'}` : l.method === 'credit_card' ? 'Credit card' : l.method === 'check' ? 'Check' : 'Not scheduled',
  ]
  const TH = 'padding:4px 18px 4px 0;border-bottom:1px solid #999999;font-weight:bold;'
  const TC = 'padding:4px 18px 4px 0;'
  // the card emails: the earlier tables
  const tag2 = (l: Line) => kind === 'update' ? ` <span style="color:#b45309;font-size:12px;">(${l.sent_amount == null ? 'new' : 'updated'})</span>` : ''
  const payRow = (l: Line) => [`<b>${pName(l)}</b>${tag2(l)}<br><span style="color:#71717a;font-size:12px;">${esc(l.tax_type)}</span>`,
    money(l.amount), METHOD[l.method ?? ''] ?? 'Check', l.method === 'efw' && l.bank_last4 ? `ending ${l.bank_last4}` : '—', l.payment_date ? fmtDate(l.payment_date) : (l.method === 'efw' ? 'When filed' : '—')]
  let cardHtml = ''
  if (kind === 'paid_check') cardHtml = tableCard(['Department', 'Amount', 'Date'], due.map((l) => [payRow(l)[0], money(l.amount), l.payment_date ? fmtDate(l.payment_date) : '—']), ['left', 'right', 'left'])
  else if (kind === 'reminder') cardHtml = laterToo
    ? tableCard(['Department', 'Amount', 'Method', 'Account', 'Date'], due.map((l) => payRow(l)), ['left', 'right', 'left', 'left', 'left'])
    : tableCard(['Department', 'Amount', 'Method', 'Account'], due.map((l) => payRow(l).slice(0, 4)), ['left', 'right', 'left', 'left'])
  else {
    if (due.length) cardHtml += `<div style="font-weight:bold;margin-top:8px;">Payments</div>` + tableCard(['Department', 'Amount', 'Method', 'Account', 'Date'], due.map(payRow), ['left', 'right', 'left', 'left', 'left'])
    if (refunds.length) cardHtml += `<div style="font-weight:bold;">Refunds</div>` + tableCard(['Department', 'Amount', 'Deposit to'], refunds.map((l) => [`<b>${pName(l)}</b>${tag2(l)}`, money(l.amount), l.bank_last4 ? `Account ending ${l.bank_last4}` : 'Paper check']), ['left', 'right', 'left'])
  }
  blocks.payments = {
    // review email: one table for payments, one for refunds
    html: !plain ? cardHtml : [
      // a reminder for one date: no Date column
      [due, 'Payments', kind === 'paid_check' ? ['Paid to', 'Amount', 'Date'] : kind === 'reminder' && !laterToo ? ['Paid to', 'Amount', 'Account'] : ['Paid to', 'Amount', 'Date', 'Account'],
        (l: Line) => { const c = short(l); return kind === 'paid_check' ? [esc(c[0]), c[1], sd(l.payment_date)] : kind === 'reminder' && !laterToo ? [esc(c[0]), c[1], c[3]] : [esc(c[0]), c[1], c[2], c[3]] }],
      [refunds, 'Refunds', ['From', 'Amount', 'Deposit to'], (l: Line) => [esc(pName(l)), money(l.amount), l.bank_last4 ? `Account ending ${l.bank_last4}` : 'Paper check']],
    ].filter(([ls]) => (ls as Line[]).length).map(([ls, title, head, row], _i, all) =>
      // a title only when there are both payments and refunds
      (all.length > 1 ? P(`<b>${title}</b>`) : '') + cleanTable(head as string[], (ls as Line[]).map((l) => (row as (l: Line) => string[])(l)))).join(''),
    text: rows.map((l) => { const [a, m, b] = parts(l); return `- ${a}${m}${b}${where(l, false)}` }).join('\n'),
  }
  const self = due.filter((l) => l.method !== 'efw')
  const payAt = (l: Line) => PAY_LINK[l.department] ?? ''
  blocks.pay_yourself = {
    html: !plain ? self.map((l) => `<p style="margin:0 0 10px 0;padding:12px 14px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;"><b>${pName(l)}, ${money(l.amount)}:</b> You are responsible for paying this yourself${l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''}: <a href="${payAt(l) || '#'}">${payAt(l)}</a></p>`).join('') : self.map((l) => P(`For the ${esc(pName(l))} payment of <b>${money(l.amount)}</b>, please pay it yourself${l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''} at ${link_(payAt(l), payAt(l).replace('https://', ''))}.`)).join(''),
    text: self.map((l) => `For the ${pName(l)} payment of ${money(l.amount)}, please pay it yourself${l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''} at ${payAt(l)}.`).join('\n'),
  }
  const banks = [...new Set(due.filter((l) => l.method === 'efw' && l.bank_last4).map((l) => l.bank_last4))]
  blocks.reminder_notes = {
    html: banks.map((b) => P(`Please make sure the funds are available in your account ending ${b}.`)).join('') +
      self.map((l) => P(`${esc(pName(l))}, <b>${money(l.amount)}</b>: please make sure to pay this by ${l.payment_date ? fmtDate(l.payment_date) : dateTxt} at ${link_(payAt(l), payAt(l).replace('https://', ''))}.`)).join(''),
    text: [...banks.map((b) => `Please make sure the funds are available in your account ending ${b}.`),
      ...self.map((l) => `${pName(l)}, ${money(l.amount)}: please make sure to pay this by ${l.payment_date ? fmtDate(l.payment_date) : dateTxt} at ${payAt(l)}.`)].join('\n'),
  }
  // a return: the client confirms the payments and signs on the same page
  const signToo = signing && kind === 'review'
  const label = kind === 'paid_check' ? 'Confirm payments' : kind === 'update' ? 'Review the update' : signToo ? 'Confirm Payments & Sign' : 'Review your payments'
  blocks.button = kind === 'reminder' ? { html: '', text: '' } : { html: plain ? (kind === 'review' ? btnG : btn)(link, label) : buttonCard(link, kind === 'paid_check' ? 'Confirm payments' : signToo ? 'Confirm Payments & Sign' : 'Review update'), text: `${label}: ${link}` }
  // the copy to everyone but the signer: no button, just who has it
  if (copyFor) blocks.button = { html: P(`<i>This is a copy. The link to review and confirm was sent to ${esc(copyFor)}.</i>`), text: `This is a copy. The link to review and confirm was sent to ${copyFor}.` }
  // return only: the signer is asked to complete it within 2 days; the copy (people who don't sign) only gets the portal line
  const portalLine = stage === 'extension' ? '' : 'A copy of the return will be available on our portal for your records.'
  blocks.docusign = signing && kind === 'review'
    ? copyFor
      ? { html: portalLine ? P(portalLine) : '', text: portalLine }
      : { html: P(`<b>Please make sure to complete it within the next 2 days so we can file your ${stage === 'extension' ? 'extension' : 'return'}.</b>`) + (portalLine ? P(portalLine) : ''),
          text: `Please make sure to complete it within the next 2 days so we can file your ${stage === 'extension' ? 'extension' : 'return'}.` + (portalLine ? '\n\n' + portalLine : '') }
    : { html: '', text: '' }
  blocks.attachment = hasAttachment ? { html: P('Please find attached a copy of your tax return for your review.'), text: 'Please find attached a copy of your tax return for your review.' } : { html: '', text: '' }

  Object.assign(blocks, extra)
  const inline = (t: string) => t.replace(/\{Filing\}/g, Filing).replace(/\{client\}/g, client).replace(/\{year\}/g, String(year)).replace(/\{filing\}/g, filing).replace(/\{date\}/g, dateTxt)
    // more than one payment: "tax payments on" (the reminder templates say "tax payment on")
    .replace(/\btax payment on\b/g, kind === 'reminder' && due.length > 1 ? 'tax payments on' : 'tax payment on')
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
    const signOff = /^(thank|sincerely|best|regards|warm)/i.test(p)
    htmlParts.push(plain ? (signOff ? `<p style="margin:36px 0 0 0;line-height:1.6;">${esc(inline(p)).replace(/\n/g, '<br>')}</p>` : P(esc(inline(p)).replace(/\n/g, '<br>'))) : `<p style="margin:0 0 16px 0;">${esc(inline(p)).replace(/\n/g, '<br>')}</p>`)
    textParts.push(inline(p))
  }
  return { subject: inline(tpl.subject), html: (plain ? (kind === 'review' ? shellGeorgia : shell) : shellCard)(htmlParts.join('\n')), text: textParts.join('\n\n'), lines: due }
}

// the update email: one informational line, no button (sending it counts as the client being told)
function buildUpdate(year: number, stage: string, lines: Line[]) {
  const filing = stage === 'extension' ? `${year} tax extension` : `${year} tax return`
  const one = (l: Line) => {
    const what = l.direction === 'refund' ? `${pName(l)} refund` : `${pName(l)} payment`
    const how = l.direction === 'refund' ? (l.bank_last4 ? `, deposited to your account ending ${l.bank_last4}` : ', mailed to you as a check')
      : l.method === 'efw' ? ` by direct debit from your account ending ${l.bank_last4 ?? '—'}${l.payment_date ? ` on ${fmtDate(l.payment_date)}` : ' when the return is filed'}`
      : `, which you pay yourself${l.payment_date ? ` by ${fmtDate(l.payment_date)}` : ''}`
    return l.sent_amount == null ? `there is a new ${what} of ${money(l.amount)}${how}` : `the ${what} is now ${money(l.amount)}${how}`
  }
  const text = `Quick update on your ${filing}: ${lines.map(one).join('; ')}.`
  return { html: shell(P(esc(text))), text }
}

const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)))
const wrap = (s: string) => s.replace(/(.{76})/g, '$1\r\n')
function mime(from: string, to: string[], subject: string, html: string, text: string, atts: { name: string; type: string; base64: string }[], extra: string[] = [], fromName = 'Schapira CPA, P.C.') {
  const mixed = 'mix_' + crypto.randomUUID(), alt = 'alt_' + crypto.randomUUID()
  const parts = [
    `From: "${fromName}" <${from}>`, `To: ${to.join(', ')}`, `Subject: =?UTF-8?B?${b64(subject)}?=`, ...extra, 'MIME-Version: 1.0',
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

type Thread = { threadId?: string | null; inReplyTo?: string | null; cc?: string[] }
// the account that sends each email: Settings > Emails (app_settings 'email_senders'); From name = the account's name in Settings
type MailKind = 'review' | 'update' | 'link_resend' | 'reminder' | 'paid_check' | 'plan_report' | 'estimate_reminder' | 'estimates_due'
async function gmailSend(db: DB, kind: MailKind, to: string[], subject: string, html: string, text: string, atts: { name: string; type: string; base64: string }[], thread: Thread = {}) {
  const { data: snd } = await db.rpc('mail_sender_for', { p_kind: kind })
  const sender = (snd as { email: string; refresh_token: string; display_name: string | null }[] | null)?.[0]
  if (!sender) throw new Error('No Gmail account is connected. Connect one in Settings.')
  const tr = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: Deno.env.get('GOOGLE_CLIENT_ID') ?? '', client_secret: Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '', refresh_token: sender.refresh_token, grant_type: 'refresh_token' }),
  })
  const at = await tr.json()
  if (!tr.ok) throw new Error(`Gmail sign-in for ${sender.email} expired. Connect it again in Settings.`)
  // our own Message-ID, so a later update can reply in the same thread in the client's mail app too
  const messageId = `<${crypto.randomUUID()}@schapiracpa.com>`
  const extra = [`Message-ID: ${messageId}`, ...(thread.cc?.length ? [`Cc: ${thread.cc.join(', ')}`] : []), ...(thread.inReplyTo ? [`In-Reply-To: ${thread.inReplyTo}`, `References: ${thread.inReplyTo}`] : [])]
  const send = (threadId?: string | null) => fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: { Authorization: `Bearer ${at.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: mime(sender.email, to, subject, html, text, atts, extra, sender.display_name?.trim() || 'Schapira CPA, P.C.'), ...(threadId ? { threadId } : {}) }),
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
  // one switch per automatic email (Settings → Emails)
  const { data: sw } = await db.from('app_settings').select('key, value').in('key', ['auto_reminder', 'auto_paid_check', 'auto_estimate_reminder', 'auto_estimates_due'])
  const isOn = (k: string) => (((sw ?? []) as { key: string; value: string }[]).find((r) => r.key === k)?.value ?? 'off').toLowerCase() === 'on'
  const { data: due } = await db.rpc('auto_emails_due')
  const out: unknown[] = []
  for (const d of (due ?? []) as { filing_id: string; kind: 'reminder' | 'paid_check'; pay_date: string; line_ids: string[] }[]) {
    if (!isOn(d.kind === 'reminder' ? 'auto_reminder' : 'auto_paid_check')) continue
    const key = `${d.kind}:${d.pay_date}`
    try {
      const { data: f } = await db.from('filings').select('id, tax_year, stage, entity_id, entities(name, assigned_preparer, return_type)').eq('id', d.filing_id).single()
      // only the people the return email went to (not everyone saved on the client, not the CC'd preparer)
      const { data: sent } = await db.from('email_log').select('sent_to').eq('filing_id', f!.id).in('kind', ['review', 'review_copy', 'update']).eq('test', false)
      const prep = String((f!.entities as unknown as { assigned_preparer: string | null }).assigned_preparer ?? '').trim().toLowerCase()
      const to = [...new Set(((sent ?? []) as { sent_to: string[] }[]).flatMap((r) => r.sent_to ?? []).map((x) => x.trim().toLowerCase()))].filter((x) => x && x !== prep)
      if (!to.length) {
        const { data: prev } = await db.from('activity_log').select('id').eq('filing_id', f!.id).eq('action', 'auto_email_skipped').eq('details->>key', key).limit(1)
        if (!prev?.length) await db.from('activity_log').insert({ filing_id: f!.id, entity_id: f!.entity_id, action: 'auto_email_skipped', details: { key, reason: 'the return email was not sent to anyone' } })
        out.push({ filing: f!.id, key, skipped: 'no email' }); continue
      }
      const { data: lines } = await db.from('payment_lines').select(LINE_COLS).in('id', d.line_ids)
      // lines without a payment date use the due date
      const ls = ((lines ?? []) as Line[]).map((l) => ({ ...l, payment_date: l.payment_date ?? d.pay_date }))
      const token = d.kind === 'paid_check' ? await newLink(db, f!.id, 'paid_check', false) : null
      const individual = ['1040', '1040-X', '1040-SR'].includes((f!.entities as unknown as { return_type: string | null }).return_type ?? '')
      const m = build(d.kind, await getTpl(db, d.kind), (f!.entities as unknown as { name: string }).name, f!.tax_year, f!.stage, ls, `${SITE}/c/${token}`, false, d.pay_date, undefined, undefined, {}, { individual })
      const s = await gmailSend(db, d.kind, to, m.subject, m.html, m.text, [])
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
  return { done: out, estimates: await runEstimates(db, isOn) }
}


// ---------- bulk review email: a client group's filings in one email, one link ----------
const RETURN_TYPES = ['1040', '1040-X', '1040-SR', '1120', '1120-S', '1065', '1041']
type BulkBody = { group_id: string; filing_ids: string[]; to?: string[]; cc?: string[]; pdf?: { name: string; base64: string }; preview?: boolean; test?: boolean }
async function bulkReview(db: DB, uid: string, body: BulkBody) {
  const to = (body.to ?? []).map((x) => x.trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))
  const cc = (body.cc ?? []).map((x) => x.trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x) && !to.includes(x))
  if (!to.length) return { error: 'Enter the email to send to.' }
  if (!body.filing_ids?.length) return { error: 'Pick at least one.' }
  const { data: g } = await db.from('client_groups').select('id, name').eq('id', body.group_id).single()
  if (!g) return { error: 'Group not found.' }
  const { data: fs } = await db.from('filings').select('id, tax_year, stage, status, entity_id, sign_status, signers, sign_needed, last_pull_at, bulk_separate, entities(name, client_group_id)').in('id', body.filing_ids)
  const rows = (fs ?? []) as unknown as { id: string; tax_year: number; stage: string; status: string; entity_id: string; sign_status: string | null; signers: { name?: string; email?: string }[] | null; sign_needed: boolean | null; last_pull_at: string | null; bulk_separate: boolean; entities: { name: string; client_group_id: string } }[]
  if (rows.length !== body.filing_ids.length) return { error: 'A filing was not found.' }
  const { data: sentAlready } = await db.from('bulk_batch_filings').select('filing_id, bulk_batches!inner(cancelled_at)').in('filing_id', body.filing_ids).is('bulk_batches.cancelled_at', null)
  let signerName: string | null = null
  for (const f of rows) {
    const n = f.entities.name
    if (f.entities.client_group_id !== g.id) return { error: `${n} is not in this group.` }
    if (f.bulk_separate) return { error: `${n} is set to be sent separately.` }
    if (f.status === 'filed') return { error: `${n} was already filed.` }
    if ((sentAlready ?? []).some((x) => x.filing_id === f.id)) return { error: `${n} was already sent in a batch.` }
    if (!f.last_pull_at) return { error: `${n}: pull from UltraTax first.` }
    const { count } = await db.from('flags').select('id', { count: 'exact', head: true }).eq('filing_id', f.id).eq('status', 'open')
    if ((count ?? 0) > 0) return { error: `${n}: clear the open checks first.` }
    const signs = f.stage === 'return' || !!f.sign_needed
    if (signs) {
      if (f.sign_status !== 'ready') return { error: `${n}: prepare the DocuSign first.` }
      const em = String(f.signers?.[0]?.email ?? '').trim().toLowerCase()
      if (em !== to[0]) return { error: `${n}: the DocuSign is for ${em || 'another email'}, not ${to[0]}.` }
      signerName ??= f.signers?.[0]?.name ?? null
    }
  }
  // the subject: how many of the group's active clients with a return are in this batch
  const { data: ents } = await db.from('entities').select('return_type, karbon_type, karbon_status').eq('client_group_id', g.id)
  const total = ((ents ?? []) as { return_type: string | null; karbon_type: string | null; karbon_status: string | null }[])
    .filter((e) => !['Inactive', 'Internal'].includes(e.karbon_status ?? '') && RETURN_TYPES.includes(e.karbon_type ?? e.return_type ?? '')).length
  const year = Math.max(...rows.map((f) => f.tax_year))
  const allExt = rows.every((f) => f.stage === 'extension'), anyExt = rows.some((f) => f.stage === 'extension')
  const anySign = rows.some((f) => f.stage === 'return' || !!f.sign_needed)
  const what = allExt ? 'tax extensions' : anyExt ? 'tax returns and extensions' : 'tax returns'
  const subject = (body.test ? '[TEST] ' : '') + `${year} ${allExt ? 'Tax Extensions' : 'Tax Returns'} for ${g.name} (${rows.length}/${Math.max(total, rows.length)})`
  const names = rows.map((f) => f.entities.name).sort()
  const who = signerName || g.name
  const link = (t: string) => `${SITE}/c/${t}`
  const label = anySign ? 'Confirm Payments & Sign' : 'Review your payments'
  const make = (href: string) => {
    const paras = [
      P(`Dear ${esc(who)},`),
      P(`The following ${year} ${what} are ready to be filed:`),
      P(names.map(esc).join('<br>')),
      P('The payments are in the attached summary. Before we file, please review them and make sure we have the correct information on file:'),
      btnG(href, label),
      P('If anything has changed, you can update the bank account or payment method on that page.'),
      ...(anySign ? [P(`<b>Please make sure to complete it within the next 2 days so we can file your ${allExt ? 'extensions' : 'returns'}.</b>`)] : []),
      ...(anyExt && allExt ? [] : [P('A copy of each return will be available on our portal for your records.')]),
      P('It is our pleasure to serve you, and please do not hesitate to contact us if you have any questions.'),
      '<p style="margin:36px 0 0 0;line-height:1.6;">Sincerely,<br>Mendel Schapira, CPA</p>',
    ]
    const text = [`Dear ${who},`, `The following ${year} ${what} are ready to be filed:`, names.join('\n'),
      'The payments are in the attached summary. Before we file, please review them and make sure we have the correct information on file:',
      `${label}: ${href}`, 'If anything has changed, you can update the bank account or payment method on that page.',
      ...(anySign ? [`Please make sure to complete it within the next 2 days so we can file your ${allExt ? 'extensions' : 'returns'}.`] : []),
      ...(allExt ? [] : ['A copy of each return will be available on our portal for your records.']),
      'It is our pleasure to serve you, and please do not hesitate to contact us if you have any questions.', 'Sincerely,\nMendel Schapira, CPA'].join('\n\n')
    return { html: shellGeorgia(paras.join('\n')), text }
  }
  if (body.preview) return { ok: true, subject, html: make(link('preview')).html }
  if (!body.pdf?.base64) return { error: 'The payments summary is missing.' }

  const { data: ld } = await db.rpc('app_int', { p_key: 'client_link_days', p_default: 30 })
  const expires = new Date(Date.now() + (Number(ld) || 30) * 864e5).toISOString()
  const { data: b, error: be } = await db.from('bulk_batches').insert({ group_id: g.id, signer_name: who, sent_to: to, cc, subject, sent_by: uid, expires_at: expires, test: !!body.test }).select('id, token').single()
  if (be) throw be
  const now = new Date().toISOString()
  const plans: { f: typeof rows[number]; lines: Line[]; open: string[] }[] = []
  for (const f of rows) {
    const { data: ls } = await db.from('payment_lines').select(LINE_COLS + ', phone_confirmed_at').eq('filing_id', f.id)
    const { data: dueDate } = await db.rpc('filing_due_date', { p_filing: f.id })
    const lines = ((ls ?? []) as unknown as (Line & { phone_confirmed_at: string | null })[]).map((l) =>
      l.efw_on_requested_at && l.direction === 'due' && l.method !== 'efw' ? { ...l, method: 'efw', payment_date: l.payment_date ?? l.sent_payment_date ?? (dueDate as string) } : l)
    const open = lines.filter((l) => !(l as { phone_confirmed_at: string | null }).phone_confirmed_at).map((l) => l.id)
    plans.push({ f, lines, open })
  }
  for (const x of plans) {
    const t = await newLink(db, x.f.id, 'review', !!body.test, x.lines.length ? x.open : null)
    // nothing left for the client to confirm (no payments, or all confirmed by phone): the link goes straight to signing
    if (!x.open.length) await db.from('client_links').update({ used_at: now }).eq('token', t)
    await db.from('bulk_batch_filings').insert({ batch_id: b.id, filing_id: x.f.id, link_token: t })
  }
  const s = await gmailSend(db, 'review', [to[0]], subject, make(link(b.token)).html, make(link(b.token)).text,
    [{ name: body.pdf.name, type: 'application/pdf', base64: body.pdf.base64 }], { cc: [...to.slice(1), ...cc] })
  await db.from('bulk_batches').update({ sender: s.sender, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId }).eq('id', b.id)
  for (const x of plans) {
    const { f, lines, open } = x
    for (const l of lines) await db.from('payment_lines').update({ sent_amount: l.amount, sent_method: l.method, sent_bank_last4: l.bank_last4, sent_payment_date: l.payment_date,
      ...(open.includes(l.id) ? { response: 'waiting', responded_at: null, new_method: null, new_bank_id: null, new_routing_enc: null, new_account_enc: null, new_account_type: null, new_last4: null } : {}) }).eq('id', l.id)
    const answered = !open.length
    await db.from('filings').update({ email_sent_at: now, email_sent_by: uid, client_responded_at: answered ? now : null, status: answered ? 'client_confirmed' : 'emailed_waiting' }).eq('id', f.id)
    if (answered) await db.rpc('sync_bank_state', { p_filing: f.id })
    await db.from('email_log').insert({ filing_id: f.id, kind: 'bulk_review', sent_to: [...to, ...cc], subject, sender: s.sender, sent_by: uid, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId, test: !!body.test })
    await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, actor: uid, action: 'email_sent', details: { bulk: b.id, to: to[0], ...(to.length > 1 || cc.length ? { cc: [...to.slice(1), ...cc].join(', ') } : {}), from: s.sender, test: !!body.test } })
    if (!body.test) for (const e of to) await db.from('email_recipients').upsert({ entity_id: f.entity_id, email: e }, { onConflict: 'entity_id,email', ignoreDuplicates: true })
  }
  return { ok: true, batch: b.id, subject, to: to[0], link: link(b.token) }
}
// a batch's link: resend (same link, same thread), renew (30 more days, opens it again), cancel
async function bulkLink(db: DB, uid: string, body: { batch_id: number; action: 'resend' | 'renew' | 'cancel' }) {
  const { data: b } = await db.from('bulk_batches').select('*').eq('id', body.batch_id).single()
  if (!b) return { error: 'Batch not found.' }
  const { data: xs } = await db.from('bulk_batch_filings').select('filing_id, link_token').eq('batch_id', b.id)
  const tokens = (xs ?? []).map((x) => x.link_token).filter(Boolean) as string[]
  if (body.action === 'cancel') {
    const now = new Date().toISOString()
    await db.from('bulk_batches').update({ cancelled_at: now }).eq('id', b.id)
    await db.from('client_links').update({ cancelled_at: now, cancelled_by: uid }).in('token', tokens).is('used_at', null)
    for (const x of xs ?? []) await db.from('activity_log').insert({ filing_id: x.filing_id, actor: uid, action: 'link_cancelled', details: { bulk: b.id } })
    return { ok: true }
  }
  let until = b.expires_at as string
  if (body.action === 'renew') {
    const { data: ld } = await db.rpc('app_int', { p_key: 'client_link_days', p_default: 30 })
    until = new Date(Date.now() + (Number(ld) || 30) * 864e5).toISOString()
    await db.from('bulk_batches').update({ expires_at: until, cancelled_at: null }).eq('id', b.id)
    await db.from('client_links').update({ expires_at: until, cancelled_at: null, cancelled_by: null }).in('token', tokens)
  } else if (b.cancelled_at || new Date(b.expires_at) <= new Date()) return { error: 'This link is not open. Use Renew.' }
  const untilTxt = new Date(until).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })
  const href = `${SITE}/c/${b.token}`
  const html = shellGeorgia(P('Here is your link again.') + btnG(href, 'Confirm Payments & Sign') + `<p style="margin:0;color:#555555;">This link works until ${untilTxt}.</p>`)
  const text = `Here is your link again.\n\nConfirm Payments & Sign: ${href}\n\nThis link works until ${untilTxt}.`
  const subject = 'Re: ' + String(b.subject ?? '').replace(/^(Re: )+/, '')
  const s = await gmailSend(db, 'link_resend', [b.sent_to[0]], subject, html, text, [], { cc: [...b.sent_to.slice(1), ...(b.cc ?? [])], threadId: b.thread_id ?? b.gmail_id, inReplyTo: b.message_id })
  for (const x of xs ?? []) await db.from('activity_log').insert({ filing_id: x.filing_id, actor: uid, action: body.action === 'renew' ? 'link_renewed' : 'link_resent', details: { bulk: b.id, from: s.sender } })
  return { ok: true }
}

// ---------- estimated payment plans ----------
// plan department -> where it's paid (pay link key) and the name the client sees
const PLAN_DEPT: Record<string, { key: string; name: string }> = {
  IRS: { key: 'IRS', name: 'IRS' }, NY: { key: 'NYS', name: 'New York State' }, NJ: { key: 'NJ', name: 'New Jersey' },
  NYS: { key: 'NYS', name: 'New York State' }, NYC: { key: 'NYC', name: 'New York City' }, 'NJ CBT': { key: 'NJ', name: 'New Jersey' }, 'NJ NR': { key: 'NJ', name: 'New Jersey (nonresident tax)' },
  'NYC UBT': { key: 'NYC', name: 'New York City (UBT)' }, 'PTET NY': { key: 'NYS', name: 'New York State (PTET)' }, 'BAIT NJ': { key: 'NJ', name: 'New Jersey (BAIT)' },
}
export type EstPay = { id: string; due_date: string; amount: number; nyc_amount?: number | null; who_pays: string
  payment_plans: { department: string; tax_year: number; entity_id: string; schedule: string; show_savings: boolean; bank_accounts: { last4: string } | null; entities: { name: string } | null } }
const EST_COLS = 'id, due_date, amount, nyc_amount, who_pays, payment_plans!inner(department, tax_year, entity_id, schedule, show_savings, bank_accounts(last4), entities(name))'
// Richelle pays from the client's bank (direct debit wording); the client pays himself otherwise
export const estLine = (p: EstPay): Line => {
  const d = PLAN_DEPT[p.payment_plans.department] ?? { key: p.payment_plans.department, name: p.payment_plans.department }
  return { id: p.id, label: d.name, department: d.key, tax_type: `${p.payment_plans.tax_year} estimated tax`, direction: 'due', amount: Number(p.amount),
    method: p.who_pays === 'richelle' ? 'efw' : 'check', bank_last4: p.payment_plans.bank_accounts?.last4 ?? null, payment_date: p.due_date, payment_status: 'pending' }
}
// penalty avoided by paying on schedule instead of at the return due date (same as the site's plan screen)
const yearEnd = (schedule: string, year: number) => schedule === 'ptet' || schedule === 'bait' ? `${year + 1}-03-15` : `${year + 1}-04-15`
export function savingsFor(pays: { due_date: string; amount: number }[], schedule: string, year: number, ratePct: number) {
  const end = new Date(yearEnd(schedule, year) + 'T00:00:00Z').getTime()
  return Math.round(pays.reduce((s, p) => s + Number(p.amount) * (ratePct / 100) * Math.max(0, (end - new Date(p.due_date + 'T00:00:00Z').getTime()) / 864e5) / 365, 0))
}
// the client's reminder: one email per client per payment date (departments on the same date together)
export function buildEstimateReminder(tpl: Tpl, client: string, day: string, pays: EstPay[], allPlanPays: Record<string, EstPay[]>, ratePct: number) {
  const plans = [...new Set(pays.filter((p) => p.payment_plans.show_savings).map((p) => p.payment_plans.department))]
  const save = plans.reduce((s, dep) => { const all = allPlanPays[dep] ?? []; return s + (all.length ? savingsFor(all, all[0].payment_plans.schedule, all[0].payment_plans.tax_year, ratePct) : 0) }, 0)
  const sv = save > 0 ? `Paying on schedule saves you about ${money(save)} in underpayment penalties this year.` : ''
  return build('reminder', tpl, client, pays[0].payment_plans.tax_year, 'estimate', pays.map(estLine), '', false, day, undefined, false,
    { savings: { html: sv ? P(esc(sv)) : '', text: sv } })
}
// Richelle's email on the due day: every estimated payment due that day
// added = a payment for today saved after the morning email went out
// Richelle's list: a plain email, as if typed (no card, no letterhead)
export function buildEstimatesDue(day: string, pays: EstPay[], added = false, firstName = '') {
  const sorted = [...pays].sort((a, b) => (a.payment_plans.entities?.name ?? '').localeCompare(b.payment_plans.entities?.name ?? ''))
  // a NY PTET payment with an NYC part: two lines, NYS PTET and NYC PTET
  const rows = sorted.flatMap((p) => {
    const name = p.payment_plans.entities?.name ?? '—', nyc = Number(p.nyc_amount ?? 0)
    if (p.payment_plans.department === 'PTET NY' && nyc > 0)
      return [[name, 'NYS PTET', money(Number(p.amount) - nyc)], [name, 'NYC PTET', money(nyc)]].filter((r) => r[2] !== money(0))
    return [[name, PLAN_DEPT[p.payment_plans.department]?.name ?? p.payment_plans.department, money(p.amount)]]
  })
  const n = rows.length, one = n === 1
  const when = new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
  const hi = firstName ? `Hi ${firstName},` : 'Hi,'
  const title = added ? `Tax ${one ? 'payment' : 'payments'} added for today` : `Tax ${one ? 'payment' : 'payments'} to make today`
  const sub = one ? when : `${when} · ${n} payments`
  const done = `When ${one ? 'it is' : 'each one is'} done, mark it Made on the`
  const upcoming = `${STAFF}/upcoming`
  const AL = ['left', 'center', 'right'], W = ['55%', '25%', '20%']
  const th = (t: string, i: number) => `<th align="${AL[i]}" width="${W[i]}" style="text-align:${AL[i]};padding:10px 12px;font-weight:bold;white-space:nowrap;">${t}</th>`
  const td = (t: string, i: number) => `<td align="${AL[i]}" style="text-align:${AL[i]};padding:12px;border-bottom:1px solid #e5e5e5;white-space:nowrap;">${i === 2 ? `<b>${esc(t)}</b>` : esc(t)}</td>`
  const table = `<table width="600" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:600px;max-width:100%;margin:0 0 22px 0;font-family:Arial,Helvetica,sans-serif;font-size:15px;">`
    + `<tr style="background:#f2f2f2;">${['Client', 'Pay to', 'Amount'].map(th).join('')}</tr>`
    + rows.map((r) => `<tr>${r.map(td).join('')}</tr>`).join('') + `</table>`
  return {
    subject: `Pay today: ${n} tax ${one ? 'payment' : 'payments'}${added ? ' added' : ''}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#222222;">`
      + `<p style="margin:0 0 18px 0;line-height:1.6;">${esc(hi)}</p>`
      + `<p style="margin:0 0 4px 0;line-height:1.4;font-size:18px;"><b>${esc(title)}</b></p>`
      + `<p style="margin:0 0 16px 0;line-height:1.6;color:#555555;">${esc(sub)}</p>${table}`
      + `<p style="margin:0 0 36px 0;line-height:1.6;">${done} <a href="${upcoming}" style="color:#1155cc;">Upcoming Payments page</a>.</p>`
      + `<p style="margin:0;line-height:1.6;">Thank you</p></div>`,
    text: [hi, '', title, sub, '', ...rows.map((r) => `- ${r[0]}, ${r[1]}: ${r[2]}`), '', `${done} Upcoming Payments page: ${upcoming}`, '', '', 'Thank you'].join('\n'),
  }
}

// ---------- the plan report: every payment plan of a client for one year, sent by the admin from the plan window ----------
type PlanRow = { department: string; schedule: string; tax_year: number; show_savings: boolean; who_pays: string; bank_accounts: { last4: string } | null
  plan_payments: { due_date: string; amount: number; status: string; who_pays: string }[] }
// the same payments and wording as the client PDF (src/lib/planPdf.ts): missed and skipped payments are left out
const AUTHORITY: Record<string, string> = { IRS: 'IRS', NY: 'New York State', NJ: 'New Jersey', NYS: 'New York State', NYC: 'New York City',
  'NJ CBT': 'New Jersey', 'NJ NR': 'New Jersey (nonresident tax)', 'NYC UBT': 'New York City (UBT)', 'PTET NY': 'New York State (PTET)', 'BAIT NJ': 'New Jersey (BAIT)' }
const BY_CLIENT = 'Paid by client'
export function buildPlanReport(client: string, year: number, plans: PlanRow[], ratePct: number, today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })) {
  const pays = plans.flatMap((pl) => pl.plan_payments.filter((p) => p.status !== 'missed' && p.status !== 'skipped').map((p) => ({ ...p, pl })))
    .sort((a, b) => a.due_date.localeCompare(b.due_date))
  const total = pays.reduce((s, p) => s + Number(p.amount), 0)
  const save = plans.filter((pl) => pl.show_savings).reduce((s, pl) => s + savingsFor(pl.plan_payments.filter((p) => p.status !== 'skipped' && p.status !== 'missed'), pl.schedule, pl.tax_year, ratePct), 0)
  // who makes each payment is set per payment: ours is a direct debit (account shown when one is on file)
  const method = (p: (typeof pays)[number]) => p.who_pays === 'richelle' ? `Direct debit${p.pl.bank_accounts ? `, acct. ${p.pl.bank_accounts.last4}` : ''}` : BY_CLIENT
  const short = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  const auth = (d: string) => AUTHORITY[d] ?? d
  // next payment date: everything due that day together
  const nextDay = pays.find((p) => p.due_date >= today)?.due_date
  const nextAmt = pays.filter((p) => p.due_date === nextDay).reduce((t, p) => t + Number(p.amount), 0)
  const hasDirect = pays.some((p) => method(p) !== BY_CLIENT), hasClient = pays.some((p) => method(p) === BY_CLIENT)
  const notes = [
    hasDirect ? ['Direct debit', 'Our office submits the payment electronically from your account on the date shown. Please make sure the funds are available.'] : null,
    hasClient ? ['Paid by client', 'Please submit the payment on or before the date shown and send us a copy of the confirmation.'] : null,
  ].filter(Boolean) as string[][]
  const sv = save > 0 ? `By paying on schedule, you avoid about ${money(save)} in underpayment penalties.` : ''
  const intro = `Please find below your ${year} estimated tax payment plan. Making these payments on the dates shown keeps you current with the tax authorities throughout the year.`
  const end = 'The plan is also attached as a PDF. Please let us know if anything should change.'

  // summary tiles
  const tile = (label: string, value: string, sub = '') => `<td width="33%" valign="top" style="padding:14px 16px;background:#f6f7f9;border:1px solid #e4e4e7;border-radius:8px;">
<div style="font-size:12px;color:#71717a;">${label}</div><div style="font-size:18px;font-weight:bold;color:#18181b;padding-top:4px;">${value}</div>${sub ? `<div style="font-size:12px;color:#71717a;padding-top:2px;">${sub}</div>` : ''}</td>`
  const gap = '<td width="10" style="font-size:0;">&nbsp;</td>'
  const tiles = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 24px 0;"><tr>
${tile(`Total for ${year}`, money(total))}${gap}${tile('Number of payments', String(pays.length))}${gap}${tile('Next payment', nextDay ? short(nextDay) : '—', nextDay ? money(nextAmt) : '')}</tr></table>`
  // schedule
  const th = (t: string, al = 'left') => `<th align="${al}" style="padding:8px 10px;font-size:12px;font-weight:normal;color:#71717a;border-bottom:1px solid #d4d4d8;">${t}</th>`
  const td = (t: string, al = 'left', extra = '') => `<td align="${al}" style="padding:10px;font-size:14px;border-bottom:1px solid #f0f0f2;${extra}">${t}</td>`
  const sched = `<div style="font-size:15px;font-weight:bold;padding:0 0 6px 0;">Payment schedule</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 22px 0;">
<tr>${th('Date')}${th('Tax authority')}${th('Amount', 'right')}${th('Payment method')}</tr>
${pays.map((p) => `<tr>${td(esc(short(p.due_date)), 'left', 'white-space:nowrap;')}${td(esc(auth(p.pl.department)), 'left', 'white-space:nowrap;')}${td(money(p.amount), 'right', 'white-space:nowrap;')}${td(esc(method(p)), 'left', 'color:#52525b;white-space:nowrap;')}</tr>`).join('')}
<tr>${td('<b>Total</b>', 'left', 'background:#f6f7f9;border-bottom:0;')}${td('', 'left', 'background:#f6f7f9;border-bottom:0;')}${td(`<b>${money(total)}</b>`, 'right', 'background:#f6f7f9;border-bottom:0;white-space:nowrap;')}${td('', 'left', 'background:#f6f7f9;border-bottom:0;')}</tr></table>`
  const how = notes.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px 0;"><tr><td style="padding:16px 18px;background:#f6f7f9;border:1px solid #e4e4e7;border-radius:8px;">
<div style="font-size:14px;font-weight:bold;padding-bottom:6px;">How the payments are made</div>
${notes.map(([h, t]) => `<div style="font-size:14px;line-height:1.55;padding-top:4px;"><b>${h}:</b> ${esc(t)}</div>`).join('')}</td></tr></table>` : ''
  const savings = sv ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px 0;"><tr><td style="padding:12px 18px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:8px;font-size:14px;color:#065f46;">${esc(sv)}</td></tr></table>` : ''
  const title = `<div style="font-size:20px;font-weight:bold;color:#18181b;">${year} Estimated Tax Payment Plan</div><div style="font-size:14px;color:#71717a;padding:2px 0 18px 0;">${esc(client)}</div>`

  return {
    subject: `Your ${year} estimated tax payment plan`,
    html: shellCard(title + P(`Dear ${esc(client)},`) + P(esc(intro)) + tiles + sched + how + savings + P(esc(end)) + P('Sincerely,<br>Schapira CPA, P.C.')),
    text: [`Dear ${client},`, '', intro, '', `Total for ${year}: ${money(total)} in ${pays.length} payments.`, '', 'Payment schedule:',
      ...pays.map((p) => `- ${short(p.due_date)}  ${auth(p.pl.department)}  ${money(p.amount)}  (${method(p)})`), `Total: ${money(total)}`, '',
      ...notes.map(([h, t]) => `${h}: ${t}`), ...(sv ? ['', sv] : []), '', end, '', 'Sincerely,', 'Schapira CPA, P.C.'].join('\n'),
  }
}
async function planReport(db: DB, uid: string, body: { entity_id: string; year: number; to?: string[]; preview?: boolean; pdf?: { name: string; base64: string } }) {
  const { data: e } = await db.from('entities').select('name, client_id').eq('id', body.entity_id).single()
  if (!e) return { error: 'Client not found.' }
  const { data: plans } = await db.from('payment_plans').select('id, department, schedule, tax_year, show_savings, who_pays, bank_accounts(last4), plan_payments(due_date, amount, status, who_pays)')
    .eq('entity_id', body.entity_id).eq('tax_year', body.year)
  if (!plans?.length) return { error: `No ${body.year} payment plans for this client.` }
  const { data: r } = await db.from('app_settings').select('value').eq('key', 'underpayment_rate').maybeSingle()
  const m = buildPlanReport((e as { name: string }).name, body.year, plans as unknown as PlanRow[], Number((r as { value: string } | null)?.value ?? 7))
  if (body.preview) return { ok: true, subject: m.subject, html: m.html }
  const to = (body.to ?? []).map((x) => x.trim()).filter(Boolean)
  if (!to.length) return { error: 'Enter the client’s email.' }
  if (to.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) return { error: 'One of the emails is not valid.' }
  const atts = body.pdf?.base64 ? [{ name: body.pdf.name, type: 'application/pdf', base64: body.pdf.base64 }] : []
  const s = await gmailSend(db, 'plan_report', to, m.subject, m.html, m.text, atts)
  await db.from('email_log').insert({ filing_id: null, kind: 'plan_report', sent_to: to, subject: m.subject, sender: s.sender, sent_by: uid, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId, test: false })
  await db.from('payment_plans').update({ emailed_at: new Date().toISOString() }).in('id', (plans as { id: string }[]).map((p) => p.id))
  await db.from('activity_log').insert({ entity_id: body.entity_id, actor: uid, action: 'plan_emailed', details: { year: body.year, to: to.join(', '), from: s.sender } })
  return { ok: true, to, from: s.sender }
}

async function runEstimates(db: DB, isOn: (k: string) => boolean, added = false) {
  const out: unknown[] = []
  const { data: due } = await db.rpc('estimate_emails_due')
  const { data: rs } = await db.from('app_settings').select('key, value').in('key', ['underpayment_rate', 'estimates_email'])
  const setting = (k: string) => ((rs ?? []) as { key: string; value: string }[]).find((r) => r.key === k)?.value ?? ''
  const rate = Number(setting('underpayment_rate')) || 7
  for (const d of (due ?? []) as { kind: 'estimate_reminder' | 'estimates_due'; entity_id: string | null; pay_date: string; payment_ids: string[] }[]) {
    const key = `${d.kind}:${d.pay_date}`
    if (added && d.kind !== 'estimates_due') continue
    if (!isOn(d.kind === 'estimates_due' ? 'auto_estimates_due' : 'auto_estimate_reminder')) continue
    try {
      const { data: ps } = await db.from('plan_payments').select(EST_COLS).in('id', d.payment_ids)
      const pays = (ps ?? []) as unknown as EstPay[]
      if (!pays.length) continue
      const now = new Date().toISOString()
      if (d.kind === 'estimates_due') {
        const to = setting('estimates_email').split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))
        if (!to.length) { out.push({ key, skipped: 'no estimates email in Settings' }); continue }
        const { data: inv } = await db.from('user_invites').select('full_name').eq('email', to[0]).maybeSingle()
        const first = ((inv as { full_name: string | null } | null)?.full_name ?? '').trim().split(/\s+/)[0] ?? ''
        const m = buildEstimatesDue(d.pay_date, pays, added, first)
        const s = await gmailSend(db, 'estimates_due', to, m.subject, m.html, m.text, [])
        await db.from('email_log').insert({ filing_id: null, kind: 'estimates_due', sent_to: to, subject: m.subject, sender: s.sender, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId, test: false })
        await db.from('plan_payments').update({ staff_notice_at: now }).in('id', d.payment_ids)
        out.push({ key, sent: to.length, payments: pays.length }); continue
      }
      const entityId = d.entity_id!
      const { data: recs } = await db.from('email_recipients').select('email').eq('entity_id', entityId)
      let to = (recs ?? []).map((r) => r.email as string)
      if (!to.length) { const { data: e } = await db.from('entities').select('email').eq('id', entityId).single(); if (e?.email) to = [e.email] }
      if (!to.length) {
        const { data: prev } = await db.from('activity_log').select('id').eq('entity_id', entityId).eq('action', 'auto_email_skipped').eq('details->>key', key).limit(1)
        if (!prev?.length) await db.from('activity_log').insert({ entity_id: entityId, action: 'auto_email_skipped', details: { key, reason: 'no client email saved' } })
        out.push({ entity: entityId, key, skipped: 'no email' }); continue
      }
      // every payment of the same plans, for the penalty savings number
      const { data: all } = await db.from('plan_payments').select(EST_COLS).eq('payment_plans.entity_id', entityId).eq('payment_plans.tax_year', pays[0].payment_plans.tax_year)
      const byDept: Record<string, EstPay[]> = {}
      for (const p of (all ?? []) as unknown as EstPay[]) (byDept[p.payment_plans.department] ??= []).push(p)
      const m = buildEstimateReminder(await getTpl(db, 'estimate_reminder'), pays[0].payment_plans.entities?.name ?? '', d.pay_date, pays, byDept, rate)
      const s = await gmailSend(db, 'estimate_reminder', to, m.subject, m.html, m.text, [])
      await db.from('email_log').insert({ filing_id: null, kind: 'estimate_reminder', sent_to: to, subject: m.subject, sender: s.sender, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId, test: false })
      await db.from('activity_log').insert({ entity_id: entityId, action: 'estimate_reminder_sent', details: { automatic: true, to: to.join(', '), date: d.pay_date } })
      await db.from('plan_payments').update({ reminder_sent_at: now }).in('id', d.payment_ids)
      out.push({ entity: entityId, key, sent: to.length })
    } catch (e) {
      await db.from('activity_log').insert({ entity_id: d.entity_id, action: 'auto_email_failed', details: { key, error: String((e as Error)?.message ?? e).slice(0, 300) } })
      out.push({ entity: d.entity_id, key, error: String(e) })
    }
  }
  return out
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const db = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  const cronKey = req.headers.get('x-cron-key')
  if (cronKey) {
    const { data: ok } = await db.rpc('cron_key_ok', { p: cronKey })
    if (!ok) return json({ error: 'bad key' }, 403)
    const cb = await req.json().catch(() => ({})) as { only?: string }
    // a payment for today saved after the morning run: just the "payments due today" email, right away
    if (cb.only === 'estimates_due') {
      const { data: sw } = await db.from('app_settings').select('value').eq('key', 'auto_estimates_due').maybeSingle()
      const on = ((sw as { value: string } | null)?.value ?? 'off').toLowerCase() === 'on'
      return json({ estimates: await runEstimates(db, () => on, true) })
    }
    return json(await runAuto(db))
  }

  const auth = req.headers.get('Authorization') ?? ''
  const asUser = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } })
  const { data: role } = await asUser.rpc('my_role')
  const { data: u } = await asUser.auth.getUser()
  if (!u?.user || !['admin', 'manager', 'staff'].includes(String(role))) return json({ error: 'Sign in again.' }, 403)

  try {
    const body = await req.json()
    // the plan email: anyone at the firm; every other client email: the admin, owner and managers
    if (body.kind === 'plan_report') { const r = await planReport(db, u.user.id, body); return json(r) }
    if (role !== 'admin' && role !== 'manager') return json({ error: 'Only the admin and managers can send client emails.' }, 403)
    if (body.kind === 'bulk_review') return json(await bulkReview(db, u.user.id, body))
    if (body.kind === 'bulk_link') return json(await bulkLink(db, u.user.id, body))
    // Resend / Renew a client link: the same link again, as a reply in the same thread, to the same people.
    // Renew also opens it again (expired or cancelled) for 30 more days.
    if (body.kind === 'resend') {
      const { data: l } = await db.from('client_links').select('token, filing_id, purpose, expires_at, used_at, cancelled_at, test').eq('token', body.token).eq('filing_id', body.filing_id).single()
      if (!l) return json({ error: 'Link not found.' }, 404)
      const { data: lf } = await db.from('filings').select('id, status, entity_id, stage, sign_needed').eq('id', l.filing_id).single()
      if (!lf) return json({ error: 'Filing not found' }, 404)
      if (lf.status === 'filed') return json({ error: 'This return was already filed.' }, 400)
      if (l.used_at) return json({ error: 'The client already answered this link.' }, 400)
      const renew = !!body.renew
      if (!renew && (l.cancelled_at || new Date(l.expires_at) <= new Date())) return json({ error: 'This link is not open. Use Renew.' }, 400)
      const { data: pe } = await db.from('email_log').select('subject, sent_to, thread_id, gmail_id, message_id').eq('link_token', l.token).order('sent_at', { ascending: true }).limit(1)
      const first = (pe ?? [])[0] as { subject: string; sent_to: string[]; thread_id: string | null; gmail_id: string | null; message_id: string | null } | undefined
      if (!first) return json({ error: 'No email was sent with this link.' }, 400)
      const { data: ld } = await db.rpc('app_int', { p_key: 'client_link_days', p_default: 30 })
      const until = renew ? new Date(Date.now() + (Number(ld) || 30) * 864e5).toISOString() : l.expires_at as string
      const untilTxt = new Date(until).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })
      const href = `${SITE}/c/${l.token}`
      const label = l.purpose === 'paid_check' ? 'Confirm payments' : lf.stage === 'return' || lf.sign_needed ? 'Confirm Payments & Sign' : 'Review your payments'
      const html = shell(P('Here is your link again.') + btn(href, label) + `<p style="margin:0;color:#555555;">This link works until ${untilTxt}.</p>`)
      const text = `Here is your link again.\n\n${label}: ${href}\n\nThis link works until ${untilTxt}.`
      const subject = 'Re: ' + first.subject.replace(/^(Re: )+/, '')
      const s = await gmailSend(db, 'link_resend', first.sent_to, subject, html, text, [], { threadId: first.thread_id ?? first.gmail_id, inReplyTo: first.message_id })
      if (renew) await db.from('client_links').update({ expires_at: until, cancelled_at: null, cancelled_by: null }).eq('token', l.token)
      await db.from('email_log').insert({ filing_id: lf.id, kind: renew ? 'link_renewed' : 'link_resent', sent_to: first.sent_to, subject, sender: s.sender, sent_by: u.user.id, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId, link_token: l.token, test: l.test })
      await db.from('activity_log').insert({ filing_id: lf.id, entity_id: lf.entity_id, actor: u.user.id, action: renew ? 'link_renewed' : 'link_resent', details: { to: first.sent_to.join(', '), until: untilTxt, test: l.test } })
      return json({ ok: true, to: first.sent_to, until })
    }
    const kind = body.kind as 'review' | 'reminder' | 'paid_check' | 'update'
    const client_ = kind === 'review' || kind === 'update'
    // Reminder and "did it go through" go out automatically; by hand only as a test
    const test = client_ ? !!body.test : true
    const to = ((body.to ?? []) as string[]).map((s) => s.trim().toLowerCase()).filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s))
    const { data: f } = await db.from('filings').select('id, tax_year, stage, status, entity_id, email_sent_at, sign_status, signers, sign_needed, last_pull_at, entities(name, return_type)').eq('id', body.filing_id).single()
    if (!f) return json({ error: 'Filing not found' }, 404)
    // never email the client before a pull, or while any check is open (Fix in UT ones too, until the pull confirms them)
    if (client_ && !body.preview) {
      if (!f.last_pull_at) return json({ error: 'Pull from UltraTax first.' }, 400)
      const { count } = await db.from('flags').select('id', { count: 'exact', head: true }).eq('filing_id', f.id).eq('status', 'open')
      if ((count ?? 0) > 0) return json({ error: `Clear the ${count} open check${count === 1 ? '' : 's'} first.` }, 400)
    }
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
    // the signer gets the email with the button; everyone else (and the preparer, CC) a copy without it
    const cc = ((body.cc ?? []) as string[]).map((x) => x.trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x) && !to.includes(x))
    // a return's review: the DocuSign signer gets the email with the button (added if missing), everyone else a copy.
    // an extension (nothing to sign) and updates: everyone gets the same email
    const dsSigner = String(((f.signers ?? []) as { email?: string }[])[0]?.email ?? '').trim().toLowerCase() || null
    const signing = f.stage === 'return' || !!f.sign_needed
    const signer = kind === 'review' && signing ? dsSigner : null
    if (signer && !to.includes(signer)) to.unshift(signer)
    const others = signer ? to.filter((x) => x !== signer) : []

    // update: one informational line, no button, to everyone (preparer CC), in the signer's thread
    if (kind === 'update') {
      const m = buildUpdate(f.tax_year, f.stage, lines)
      if (body.preview) return json({ subject: reSubject ?? (test ? '[TEST] ' : '') + `Update: your ${f.tax_year} ${f.stage === 'extension' ? 'tax extension' : 'tax return'}`, html: m.html, template: null, to: prev?.sent_to ?? null, threaded: !!prev })
      if (!to.length) return json({ error: 'Add at least one recipient.' }, 400)
      const subject = reSubject ?? (test ? '[TEST] ' : '') + `Update: your ${f.tax_year} ${f.stage === 'extension' ? 'tax extension' : 'tax return'}`
      const s = await gmailSend(db, 'update', to, subject, m.html, m.text, [], { cc, ...(prev ? { threadId: prev.thread_id ?? prev.gmail_id, inReplyTo: prev.message_id } : {}) })
      await db.from('email_log').insert({ filing_id: f.id, kind, sent_to: [...to, ...cc], subject, sender: s.sender, sent_by: u.user.id, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId, link_token: null, test })
      await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, actor: u.user.id, action: 'update_sent', details: { to: to.join(', '), ...(cc.length ? { cc: cc.join(', ') } : {}), from: s.sender, test, payments: lines.map((l) => `${l.department} ${l.tax_type} ${money(l.amount)}`).join(', ') } })
      // the client is told: the changes count as seen. A payment still waiting on the client stays waiting;
      // a new payment counts as confirmed once the client has answered the review.
      const { data: fr } = await db.from('filings').select('client_responded_at').eq('id', f.id).single()
      for (const l of lines) {
        const patch: Record<string, unknown> = { sent_amount: l.amount, sent_method: l.method, sent_bank_last4: l.bank_last4, sent_payment_date: l.payment_date }
        if (l.sent_amount == null && fr?.client_responded_at) { patch.response = 'confirmed'; patch.responded_at = new Date().toISOString() }
        await db.from('payment_lines').update(patch).eq('id', l.id)
      }
      if (!test) for (const e of to) await db.from('email_recipients').upsert({ entity_id: f.entity_id, email: e }, { onConflict: 'entity_id,email', ignoreDuplicates: true })
      return json({ ok: true, to: [...to, ...cc], subject, from: s.sender, link: null })
    }

    const saved = await getTpl(db, kind)
    const tpl: Tpl = { subject: typeof body.subject === 'string' ? body.subject : saved.subject, body: typeof body.body === 'string' ? body.body : saved.body }

    if (body.preview) {
      const m = build(kind, tpl, client, f.tax_year, f.stage, lines, `${SITE}/c/preview`, atts.length > 0, null, undefined, signing, {}, { individual: isIndividual(f) })
      return json({ subject: reSubject ?? (test ? '[TEST] ' : '') + m.subject, html: m.html, template: saved, to: prev?.sent_to ?? null, threaded: !!prev })
    }
    if (!to.length) return json({ error: 'Add at least one recipient.' }, 400)
    // a return's review email goes out only after its DocuSign is prepared
    if (kind === 'review' && signing && !['ready', 'signed'].includes(f.sign_status ?? ''))
      return json({ error: 'Prepare the DocuSign first (Signing section on the filing).' }, 400)

    const token = kind === 'reminder' ? null : await newLink(db, f.id, client_ ? 'review' : 'paid_check', test, null)
    const m = build(kind, tpl, client, f.tax_year, f.stage, lines, `${SITE}/c/${token}`, atts.length > 0, null, undefined, signing, {}, { individual: isIndividual(f) })
    const subject = reSubject ?? (test ? '[TEST] ' : '') + m.subject
    const s = await gmailSend(db, kind as MailKind, signer ? [signer] : to, subject, m.html, m.text, atts, signer || !cc.length ? undefined : { cc })

    const now = new Date().toISOString()
    await db.from('email_log').insert({ filing_id: f.id, kind, sent_to: signer ? [signer] : [...to, ...cc], subject, sender: s.sender, sent_by: u.user.id, gmail_id: s.gmailId, thread_id: s.threadId, message_id: s.messageId, link_token: token, test })
    // the copy: everyone else, preparer on CC (if there is no one else, the preparer gets it directly)
    let copyTo: string[] = []
    if (signer && (others.length || cc.length)) {
      const c = build(kind, tpl, client, f.tax_year, f.stage, lines, `${SITE}/c/${token}`, atts.length > 0, null, signer, signing, {}, { individual: isIndividual(f) })
      copyTo = others.length ? others : cc
      const cs = await gmailSend(db, 'review', copyTo, subject, c.html, c.text, atts, { cc: others.length ? cc : [] })
      await db.from('email_log').insert({ filing_id: f.id, kind: kind + '_copy', sent_to: [...others, ...cc], subject, sender: cs.sender, sent_by: u.user.id, gmail_id: cs.gmailId, thread_id: cs.threadId, message_id: cs.messageId, link_token: null, test })
    }
    await db.from('activity_log').insert({ filing_id: f.id, entity_id: f.entity_id, actor: u.user.id, action: kind === 'review' ? 'email_sent' : kind === 'reminder' ? 'reminder_sent' : 'payment_check_sent',
      details: { to: signer ?? to.join(', '), ...(signer && others.length ? { copy: others.join(', ') } : {}), ...(cc.length ? { cc: cc.join(', ') } : {}), from: s.sender, test } })
    if (kind === 'review') {
      for (const l of lines) await db.from('payment_lines').update({ sent_amount: l.amount, sent_method: l.method, sent_bank_last4: l.bank_last4, sent_payment_date: l.payment_date, response: 'waiting', responded_at: null, new_method: null, new_bank_id: null, new_routing_enc: null, new_account_enc: null, new_account_type: null, new_last4: null }).eq('id', l.id)
      await db.from('filings').update({ email_sent_at: now, email_sent_by: u.user.id, client_responded_at: null, status: ['not_started', 'pulled_flags_open', 'ready_to_email', 'emailed_waiting', 'client_confirmed', 'client_modified_ach', 'client_modified_method'].includes(f.status) ? 'emailed_waiting' : f.status }).eq('id', f.id)
    }
    // every address a real review goes to is saved to the client's recipients
    if (client_ && !test) {
      for (const e of to) await db.from('email_recipients').upsert({ entity_id: f.entity_id, email: e }, { onConflict: 'entity_id,email', ignoreDuplicates: true })
    }
    return json({ ok: true, to: signer ? [signer] : to, copy: signer ? [...copyTo, ...(others.length ? cc : [])] : cc, subject, from: s.sender, link: token ? `${SITE}/c/${token}` : null })
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500)
  }
})
