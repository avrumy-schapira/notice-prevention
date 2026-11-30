import { useEffect, useState } from 'react'
import { Mail } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { dateTime } from '../lib/format'
import { Button, Card, PageHeader, SectionTitle } from '../components/ui'
import { Field, inputCls } from '../components/Modal'
import { PLACEHOLDERS } from '../components/EmailModal'

type S = { key: string; value: string; note: string | null }
type Sender = { email: string; connected_at: string; roles: string[] }
type Tpl = { kind: string; subject: string; body: string; updated_at: string }

const GMAIL_MSG: Record<string, [string, string]> = {
  connected: ['Gmail connected.', 'text-emerald-700'],
  denied: ['Google sign-in was cancelled.', 'text-amber-700'],
  expired: ['That took too long. Click Connect again.', 'text-amber-700'],
  wrong_domain: ['Use a @schapiracpa.com Google account.', 'text-red-600'],
  failed: ['Google didn’t connect. Click Connect again.', 'text-red-600'],
}
const ROLES: [string, string, string][] = [
  ['review', 'Review emails', 'Sent by the admin before filing. Will be Mendel’s Gmail.'],
  ['auto', 'Automatic emails', 'Reminders and “did it go through”. Will be payments@schapiracpa.com.'],
]
const TPL_NAME: Record<string, string> = { review: 'Review payments', reminder: 'Payment reminder', paid_check: 'Did it go through?', update: 'Update (reply in the same thread)' }

function Senders() {
  const [senders, setSenders] = useState<Sender[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const result = new URLSearchParams(window.location.search).get('gmail')
  useEffect(() => {
    supabase.from('mail_senders').select('email, connected_at, roles').eq('is_active', true).order('connected_at', { ascending: false })
      .then(({ data }) => setSenders((data as Sender[]) ?? []))
  }, [])
  const connect = async (role: string) => {
    setBusy(role); setErr(null)
    const { data, error } = await supabase.functions.invoke('gmail-oauth', { body: { role } })
    if (error) {
      let m = error.message
      try { m = (await (error as { context?: Response }).context?.json())?.error ?? m } catch { /* keep */ }
      setBusy(null); return setErr(m)
    }
    window.location.href = data.url
  }
  return (
    <Card>
      <ul className="divide-y divide-zinc-100">
        {ROLES.map(([role, label, hint]) => {
          const own = senders?.find((s) => s.roles?.includes(role))
          const fallback = !own ? senders?.[0] : undefined
          return (
            <li key={role} className="flex items-center gap-4 px-5 py-4">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-100"><Mail className="h-5 w-5 text-zinc-600" /></div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{label}: {senders === null ? '…' : own ? own.email : fallback ? <span className="text-amber-700">Using {fallback.email} for now</span> : 'Not connected'}</div>
                <div className="text-xs text-zinc-500">{hint}{own ? ` · connected ${dateTime(own.connected_at)}` : ''}</div>
              </div>
              <Button variant={own ? 'secondary' : 'primary'} disabled={!!busy} onClick={() => connect(role)}>{own ? 'Change' : 'Connect Gmail'}</Button>
            </li>
          )
        })}
      </ul>
      {(result && GMAIL_MSG[result]) || err ? (
        <div className="border-t border-zinc-100 px-5 py-3 text-sm">
          {result && GMAIL_MSG[result] && <p className={GMAIL_MSG[result][1]}>{GMAIL_MSG[result][0]}</p>}
          {err && <p className="text-red-600">{err}</p>}
        </div>
      ) : null}
    </Card>
  )
}

function AutoSwitch() {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => { supabase.from('app_settings').select('value').eq('key', 'auto_emails').maybeSingle().then(({ data }) => setOn(data?.value === 'on')) }, [])
  const flip = async () => {
    const v = !on
    if (v && !confirm('Turn on automatic emails? Reminders and “did it go through” emails will go to the clients’ saved email addresses every morning.')) return
    const { error } = await supabase.from('app_settings').update({ value: v ? 'on' : 'off' }).eq('key', 'auto_emails')
    if (error) return alert(error.message)
    setOn(v)
  }
  return (
    <Card className="flex items-center gap-4 p-5">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">Automatic emails are {on === null ? '…' : on ? <span className="text-emerald-700">on</span> : <span className="text-zinc-900">off</span>}</div>
        <div className="text-xs text-zinc-500">Every morning: a reminder 3 days before each payment date, and “did it go through” a week after. Payments with no date use the return / extension due date. Each return also has its own switch.</div>
      </div>
      <Button variant={on ? 'secondary' : 'primary'} disabled={on === null} onClick={flip}>{on ? 'Turn off' : 'Turn on'}</Button>
    </Card>
  )
}

function Templates() {
  const [rows, setRows] = useState<Tpl[]>([])
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [orig, setOrig] = useState<Tpl[]>([])
  useEffect(() => {
    supabase.from('email_templates').select('*').then(({ data }) => {
      const order = ['review', 'update', 'reminder', 'paid_check']
      const r = ((data as Tpl[]) ?? []).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
      setRows(r); setOrig(r)
    })
  }, [])
  const save = async (t: Tpl) => {
    const { error } = await supabase.from('email_templates').update({ subject: t.subject, body: t.body, updated_at: new Date().toISOString() }).eq('kind', t.kind)
    if (error) return alert(error.message)
    setOrig(orig.map((o) => (o.kind === t.kind ? t : o))); setSavedAt(t.kind); setTimeout(() => setSavedAt(null), 2000)
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-500">Placeholders: {PLACEHOLDERS}. Leave a blank line between paragraphs.</p>
      {rows.map((t, i) => {
        const changed = orig[i] && (orig[i].subject !== t.subject || orig[i].body !== t.body)
        return (
          <Card key={t.kind} className="space-y-4 p-5">
            <div className="flex h-9 items-center justify-between">
              <div className="text-sm font-semibold">{TPL_NAME[t.kind]}</div>
              <div className="flex items-center gap-3">
                {savedAt === t.kind && <span className="text-sm text-emerald-600">Saved</span>}
                {changed && <Button onClick={() => setRows(rows.map((r, j) => (j === i ? orig[i] : r)))}>Undo</Button>}
                <Button variant="primary" disabled={!changed} onClick={() => save(t)}>Save</Button>
              </div>
            </div>
            <Field label="Subject"><input className={inputCls} value={t.subject} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, subject: e.target.value } : r)))} /></Field>
            <Field label="Email text">
              <textarea className={`${inputCls} h-64 resize-y py-2 font-mono text-xs leading-relaxed`} value={t.body} onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, body: e.target.value } : r)))} />
            </Field>
          </Card>
        )
      })}
    </div>
  )
}

export function Settings() {
  const [rows, setRows] = useState<S[]>([])
  const [saved, setSaved] = useState(false)
  useEffect(() => { supabase.from('app_settings').select('*').neq('key', 'auto_emails').order('key').then(({ data }) => setRows((data as S[]) ?? [])) }, [])
  const save = async () => {
    for (const r of rows) await supabase.from('app_settings').update({ value: r.value }).eq('key', r.key)
    setSaved(true); setTimeout(() => setSaved(false), 2000)
  }
  return (
    <>
      <PageHeader title="Settings" />
      <div className="max-w-4xl space-y-10">
        <section><SectionTitle>Email senders</SectionTitle><Senders /></section>
        <section><SectionTitle>Automatic emails</SectionTitle><AutoSwitch /></section>
        <section><SectionTitle>Email templates</SectionTitle><Templates /></section>
        <section>
          <SectionTitle>Rates</SectionTitle>
          <Card className="max-w-xl space-y-5 p-6">
            {rows.map((r, i) => (
              <Field key={r.key} label={r.key.charAt(0).toUpperCase() + r.key.slice(1).replaceAll('_', ' ')} hint={r.note}>
                <input className={inputCls} value={r.value} onChange={(e) => setRows(rows.map((x, j) => j === i ? { ...x, value: e.target.value } : x))} />
              </Field>
            ))}
            <div className="flex items-center gap-3"><Button variant="primary" onClick={save}>Save</Button>{saved && <span className="text-sm text-emerald-600">Saved</span>}</div>
          </Card>
        </section>
      </div>
    </>
  )
}
