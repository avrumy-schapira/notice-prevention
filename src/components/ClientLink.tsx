import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { date, person } from '../lib/format'
import { Button, Card, SectionTitle } from './ui'
import { callSendEmail } from './EmailModal'

type Link = {
  token: string; purpose: 'review' | 'paid_check'; created_at: string; expires_at: string; used_at: string | null
  cancelled_at: string | null; test: boolean; profiles: { email: string } | null
}

// The newest client link on this filing: its status, and Resend / Renew / Cancel (admin).
// Older links are in Activity.
export function ClientLink({ filingId, filed, isAdmin, refreshKey, onChanged }: {
  filingId: string; filed: boolean; isAdmin: boolean; refreshKey: unknown; onChanged: () => void
}) {
  const [l, setL] = useState<Link | null | undefined>(undefined)
  const [sent, setSent] = useState<{ sent_to: string[]; sent_at: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    const { data } = await supabase.from('client_links').select('token, purpose, created_at, expires_at, used_at, cancelled_at, test, profiles(email)')
      .eq('filing_id', filingId).order('created_at', { ascending: false }).limit(1)
    const x = ((data as unknown as Link[]) ?? [])[0] ?? null
    setL(x)
    if (!x) return setSent(null)
    const { data: e } = await supabase.from('email_log').select('sent_to, sent_at').eq('link_token', x.token).order('sent_at', { ascending: true }).limit(1)
    setSent(((e as { sent_to: string[]; sent_at: string }[]) ?? [])[0] ?? null)
  }, [filingId])
  useEffect(() => { load() }, [load, refreshKey])

  if (l === undefined) return null

  const expired = !!l && !l.used_at && !l.cancelled_at && new Date(l.expires_at) <= new Date()
  const state = !l ? 'none' : l.used_at ? 'done' : l.cancelled_at ? 'cancelled' : expired ? 'expired' : 'open'

  const run = async (what: 'resend' | 'renew' | 'cancel') => {
    if (!l) return
    if (what === 'cancel' && !confirm('Cancel this link? The client can’t open it anymore.')) return
    setBusy(true); setMsg(null)
    try {
      if (what === 'cancel') {
        const { error } = await supabase.rpc('cancel_client_link', { p_token: l.token })
        if (error) throw error
        setMsg({ ok: true, text: 'Link cancelled.' })
      } else {
        const r = await callSendEmail({ kind: 'resend', filing_id: filingId, token: l.token, renew: what === 'renew' })
        setMsg({ ok: true, text: `${what === 'renew' ? 'Renewed and sent' : 'Sent again'} to ${(r.to as string[]).join(', ')}.` })
      }
      await load(); onChanged()
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    }
    setBusy(false)
  }

  const label = l?.purpose === 'paid_check' ? '“Did it go through”' : 'Payment review'
  const status = {
    none: <span className="text-zinc-500">No link sent yet</span>,
    open: <span className="text-zinc-600">Open until {date(l?.expires_at)}</span>,
    expired: <span className="text-zinc-600">Expired {date(l?.expires_at)}</span>,
    done: <span className="text-zinc-600">Client answered {date(l?.used_at)}</span>,
    cancelled: <span className="text-zinc-600">Cancelled {date(l?.cancelled_at)}{l?.profiles?.email ? ` by ${person(l.profiles.email)}` : ''}</span>,
  }[state]
  const can = isAdmin && !filed && !busy

  return (
    <section>
      <SectionTitle>Client link</SectionTitle>
      <Card>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
          {l ? (
            <div className="min-w-0 flex-1">
              <span className="font-medium text-zinc-900">{label}</span>
              {l.test && <span className="ml-1.5 text-xs text-amber-700">test</span>}
              <span className="text-zinc-500"> · sent {date(sent?.sent_at ?? l.created_at)}{sent?.sent_to?.length ? ` to ${sent.sent_to.join(', ')}` : ''}</span>
            </div>
          ) : <div className="flex-1">{status}</div>}
          {l && <div>{status}</div>}
          {can && state === 'open' && <><Button onClick={() => run('resend')}>Resend</Button><Button onClick={() => run('cancel')}>Cancel</Button></>}
          {can && (state === 'expired' || state === 'cancelled') && <Button onClick={() => run('renew')}>Renew</Button>}
        </div>
        {filed && state !== 'none' && state !== 'done' && <div className="border-t border-zinc-100 px-4 py-2 text-xs text-zinc-500">The return is filed, so the link is closed.</div>}
        {msg && <div className={`border-t border-zinc-100 px-4 py-2 text-xs ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.text}</div>}
      </Card>
    </section>
  )
}
