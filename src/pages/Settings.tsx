import { useEffect, useState } from 'react'
import { Mail } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { dateTime } from '../lib/format'
import { Button, Card, PageHeader, SectionTitle } from '../components/ui'
import { Field, inputCls } from '../components/Modal'

type S = { key: string; value: string; note: string | null }
type Sender = { email: string; connected_at: string }
const GMAIL_MSG: Record<string, [string, string]> = {
  connected: ['Gmail connected.', 'text-emerald-700'],
  denied: ['Google sign-in was cancelled.', 'text-amber-700'],
  expired: ['That took too long. Click Connect Gmail again.', 'text-amber-700'],
  wrong_domain: ['Use a @schapiracpa.com Google account.', 'text-red-600'],
  failed: ['Google didn’t connect. Click Connect Gmail again.', 'text-red-600'],
}

function EmailSender() {
  const [sender, setSender] = useState<Sender | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const result = new URLSearchParams(window.location.search).get('gmail')
  useEffect(() => {
    supabase.from('mail_senders').select('email, connected_at').eq('is_active', true).order('connected_at', { ascending: false }).limit(1)
      .then(({ data }) => setSender((data as Sender[] | null)?.[0] ?? null))
  }, [])
  const connect = async () => {
    setBusy(true); setErr(null)
    const { data, error } = await supabase.functions.invoke('gmail-oauth', { body: {} })
    if (error) {
      let m = error.message
      try { m = (await (error as { context?: Response }).context?.json())?.error ?? m } catch { /* keep */ }
      setBusy(false); return setErr(m)
    }
    window.location.href = data.url
  }
  return (
    <Card className="max-w-xl p-6">
      <div className="flex items-center gap-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-100"><Mail className="h-5 w-5 text-zinc-600" /></div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{sender === undefined ? '…' : sender ? sender.email : 'No account connected'}</div>
          <div className="text-xs text-zinc-500">{sender ? `Client emails are sent from this Gmail · connected ${dateTime(sender.connected_at)}` : 'Client emails are sent from the Gmail account connected here.'}</div>
        </div>
        <Button variant={sender ? 'secondary' : 'primary'} disabled={busy} onClick={connect}>{sender ? 'Change' : 'Connect Gmail'}</Button>
      </div>
      {result && GMAIL_MSG[result] && <p className={`mt-4 text-sm ${GMAIL_MSG[result][1]}`}>{GMAIL_MSG[result][0]}</p>}
      {err && <p className="mt-4 text-sm text-red-600">{err}</p>}
    </Card>
  )
}

export function Settings() {
  const [rows, setRows] = useState<S[]>([])
  const [saved, setSaved] = useState(false)
  useEffect(() => { supabase.from('app_settings').select('*').order('key').then(({ data }) => setRows((data as S[]) ?? [])) }, [])
  const save = async () => {
    for (const r of rows) await supabase.from('app_settings').update({ value: r.value }).eq('key', r.key)
    setSaved(true); setTimeout(() => setSaved(false), 2000)
  }
  return (
    <>
      <PageHeader title="Settings" />
      <section className="mb-8">
        <SectionTitle>Email sender</SectionTitle>
        <EmailSender />
      </section>
      <section>
        <SectionTitle>Rates</SectionTitle>
        <Card className="max-w-xl space-y-5 p-6">
          {rows.map((r, i) => (
            <Field key={r.key} label={r.key.replaceAll('_', ' ')} hint={r.note}>
              <input className={inputCls} value={r.value} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} />
            </Field>
          ))}
          <div className="flex items-center gap-3"><Button variant="primary" onClick={save}>Save</Button>{saved && <span className="text-sm text-emerald-600">Saved</span>}</div>
        </Card>
      </section>
    </>
  )
}
