import type { Filing } from './types'
import { date } from './format'

type Tone = 'zinc' | 'amber' | 'blue' | 'violet' | 'green' | 'red'
export type Progress = { status: string; next: string; tone: Tone; list: 'before' | 'waiting' | 'after' | 'filed' }

const todayNY = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
const dayNY = (d: string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

// checks turned off in Settings → Checks (loaded once by the layout)
export const checksOff = new Set<string>()

// Entered in UltraTax on an earlier day and still not filed: the date filed in UltraTax is old
export const staleEntry = (f: Pick<Filing, 'ultratax_entered_at' | 'status'>) =>
  !checksOff.has('stale_entry') && !!f.ultratax_entered_at && f.status !== 'filed' && dayNY(f.ultratax_entered_at) < todayNY()

// payments added or changed after the review email (same rule as line_changed() in the database)
// a date change the client doesn't mind (date check skipped) doesn't need an update
export const changedLines = (f: Pick<Filing, 'email_sent_at' | 'payment_lines' | 'flags'>) =>
  !f.email_sent_at ? [] : f.payment_lines.filter((l) => l.sent_amount == null || Number(l.amount) !== Number(l.sent_amount)
    || (l.direction === 'due' && l.method === 'efw' && (l.payment_date ?? null) !== (l.sent_payment_date ?? null)
        && !(l.date_fix_requested_at && !l.date_fix_to) && !(f.flags ?? []).some((x) => x.payment_line_id === l.id && x.check_code === 'final_date' && x.status === 'approved'))
    || (!!l.efw_on_requested_at && l.sent_method !== 'efw'))

// a suppressed payment the admin marked "Turn on in UltraTax": its check is handled (the next Enter in UltraTax turns it on)
export const turnOnPending = (f: Pick<Filing, 'payment_lines' | 'box_fix_requests'>, x: { check_code: string; payment_line_id: string | null; box?: string | null }) =>
  (['not_efw', 'final_efw'].includes(x.check_code) && !!f.payment_lines.find((l) => l.id === x.payment_line_id)?.efw_on_requested_at)
  || (['final_date', 'date_past'].includes(x.check_code) && !!f.payment_lines.find((l) => l.id === x.payment_line_id)?.date_fix_requested_at)
  || (x.check_code === 'efile_box' && !!f.box_fix_requests?.some((b) => b.box === x.box))

// Fix in UT pressed on a check: the next step is Enter in UltraTax (then email, if not sent yet);
// once Enter in UltraTax ran after the last Fix in UT, the next pull confirms it
const fixQueued = (f: Filing): null | 'enter' | 'pull' => {
  const pending = (f.flags ?? []).filter((x) => x.status === 'open' && turnOnPending(f, x))
  if (!pending.length) return null
  const times: string[] = []
  for (const x of pending) {
    const l = f.payment_lines.find((p) => p.id === x.payment_line_id)
    const t = x.check_code === 'efile_box' ? f.box_fix_requests?.find((b) => b.box === x.box)?.requested_at
      : ['final_date', 'date_past'].includes(x.check_code) ? l?.date_fix_requested_at : l?.efw_on_requested_at
    if (t) times.push(t)
  }
  const last = times.sort().pop()
  return f.ultratax_entered_at && last && f.ultratax_entered_at > last ? 'pull' : 'enter'
}

// Status of a return and the next step, in a few words
export function progress(f: Filing): Progress {
  const p = progress0(f)
  if (f.status === 'filed') return p
  // the newest client link: expired or cancelled while we wait on the client
  const link = [...(f.client_links ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
  if (f.status === 'emailed_waiting' && link && !link.used_at && (link.cancelled_at || link.expires_at < new Date().toISOString()))
    return { status: link.cancelled_at ? 'Link cancelled' : 'Link expired', next: 'Renew link', tone: 'red', list: 'waiting' }
  // returns: signing
  if (f.stage !== 'return' || !f.email_sent_at || !f.sign_status) return p
  if (f.sign_status === 'error') return { status: 'DocuSign problem', next: 'Check signing', tone: 'red', list: p.list }
  if (f.sign_status === 'declined') return { status: 'Client declined to sign', next: 'Call client', tone: 'red', list: p.list }
  if (f.status === 'emailed_waiting') return f.sign_status === 'signed' ? { ...p, status: 'Signed · payments not confirmed' } : p
  if (f.sign_status !== 'signed' && p.list === 'after')
    return { ...p, status: p.status.replace('Client confirmed', 'Payments confirmed') + ' · not signed', next: p.next.startsWith('File') ? 'Wait for signature' : p.next }
  return p
}

function progress0(f: Filing): Progress {
  const open = (f.flags ?? []).filter((x) => x.status === 'open' && !turnOnPending(f, x)).length
  const fix = open ? null : fixQueued(f)
  if (f.status === 'filed') return { status: 'Filed', next: '—', tone: 'zinc', list: 'filed' }
  if (!f.last_pull_at) return { status: 'Not started', next: 'Pull', tone: 'zinc', list: 'before' }
  if (['not_started', 'pulled_flags_open', 'ready_to_email'].includes(f.status))
    return open ? { status: 'Flags open', next: 'Fix flags', tone: 'amber', list: 'before' }
      : fix === 'enter' ? { status: 'Will be fixed in UltraTax', next: 'Enter in UltraTax, then email client', tone: 'blue', list: 'before' }
      : fix === 'pull' ? { status: 'Fixed in UltraTax', next: 'Update (pull) to confirm, then email client', tone: 'blue', list: 'before' }
      // a return: the email goes out only once the DocuSign is prepared
      : f.stage === 'return' && f.sign_status === 'error' ? { status: 'DocuSign problem', next: 'Redo the DocuSign', tone: 'red', list: 'before' }
      : f.stage === 'return' && f.sign_status === 'preparing' ? { status: 'DocuSign not sent yet', next: 'Open DocuSign, press Send', tone: 'blue', list: 'before' }
      : f.stage === 'return' && !['ready', 'sent', 'signed'].includes(f.sign_status ?? '') ? { status: 'Prepare DocuSign', next: 'Prepare DocuSign', tone: 'blue', list: 'before' }
      : { status: 'Pulled', next: 'Email client', tone: 'blue', list: 'before' }
  const ch = changedLines(f)
  if (ch.length) return { status: ch.some((l) => l.sent_amount == null) ? 'New payment since email' : 'Payment changed since email', next: 'Send update', tone: 'amber', list: f.client_responded_at ? 'after' : 'before' }
  if (fix) return { status: fix === 'enter' ? 'Will be fixed in UltraTax' : 'Fixed in UltraTax', next: fix === 'enter' ? 'Enter in UltraTax' : 'Update (pull) to confirm', tone: 'blue', list: f.status === 'emailed_waiting' ? 'waiting' : 'after' }
  if (f.status === 'emailed_waiting') return { status: 'Waiting on client', next: '—', tone: 'violet', list: 'waiting' }
  // the client answered
  // the bank the client confirmed / gave is not the bank in UltraTax (e.g. changed in UltraTax after entering)
  const bankOff = (f.flags ?? []).some((x) => x.status === 'open' && x.check_code === 'bank_mismatch')
  if (bankOff && f.ultratax_entered_at) return { status: 'Bank differs from client', next: 'Enter in UltraTax again', tone: 'red', list: 'after' }
  if (bankOff && f.status !== 'client_modified_method') return { status: f.status === 'client_modified_ach' ? 'Client changed bank' : 'Bank differs from client', next: 'Enter in UltraTax', tone: 'amber', list: 'after' }
  if (staleEntry(f)) return { status: `Entered ${date(f.ultratax_entered_at)}`, next: 'Enter again (date filed)', tone: 'red', list: 'after' }
  if (!f.ultratax_entered_at) {
    const label = f.status === 'client_modified_ach' ? 'Client changed bank' : f.status === 'client_modified_method' ? 'Client changed method' : 'Client confirmed'
    return { status: label, next: 'Enter in UltraTax', tone: f.status === 'client_confirmed' ? 'green' : 'amber', list: 'after' }
  }
  if (!f.final_pull_at || f.final_pull_at < f.ultratax_entered_at) return { status: 'Entered in UltraTax', next: 'Final pull', tone: 'blue', list: 'after' }
  if (open) return { status: 'Final pull flags', next: 'Fix flags', tone: 'amber', list: 'after' }
  return { status: 'Final pull done', next: 'File, mark filed', tone: 'green', list: 'after' }
}
