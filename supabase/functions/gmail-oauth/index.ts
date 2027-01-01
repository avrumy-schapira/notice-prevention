// Connect a Gmail (Google Workspace) account as the email sender.
// POST { role: 'account' (or 'review' | 'auto') } (signed-in admin) -> { url } to Google's consent screen
// GET  ?code&state        <- Google sends the user back here; we keep the refresh token (encrypted) and return to the site.
// Deploy with "Verify JWT" OFF (Google's redirect has no Supabase login); POST checks the login itself.
import { createClient } from 'npm:@supabase/supabase-js@2'

const STAFF = 'https://notice-prevention.avrumy.workers.dev' // staff screens
const URL_ = Deno.env.get('SUPABASE_URL')!
const SELF = URL_ + '/functions/v1/gmail-oauth'
const CID = Deno.env.get('GOOGLE_CLIENT_ID') ?? ''
const CSECRET = Deno.env.get('GOOGLE_CLIENT_SECRET') ?? ''
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const back = (q: string) => Response.redirect(`${STAFF}/settings?gmail=${q}`, 302)

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const db = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  if (req.method === 'POST') {
    if (!CID || !CSECRET) return json({ error: 'Google client ID and secret are not set in Supabase secrets yet.' }, 400)
    const asUser = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } })
    const { data: role } = await asUser.rpc('my_role')
    const { data: u } = await asUser.auth.getUser()
    if (role !== 'admin' || !u?.user) return json({ error: 'Only the admin can connect the sender.' }, 403)
    const { role: r } = await req.json().catch(() => ({}))
    // 'review' / 'auto' (old buttons) or 'account' (Settings > Emails: connect / reconnect an account; which email it sends is set there)
    const senderRole = r === 'auto' || r === 'review' ? r : 'account'
    const state = crypto.randomUUID()
    await db.from('oauth_states').insert({ state, user_id: u.user.id, role: senderRole })
    const p = new URLSearchParams({
      client_id: CID, redirect_uri: SELF, response_type: 'code', access_type: 'offline', prompt: 'consent', state,
      scope: 'openid email https://www.googleapis.com/auth/gmail.send', hd: 'schapiracpa.com',
    })
    return json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + p })
  }

  // Google redirect
  const q = new URL(req.url).searchParams
  if (q.get('error')) return back('denied')
  const { data: st } = await db.from('oauth_states').select('*').eq('state', q.get('state') ?? '').maybeSingle()
  if (!st || Date.now() - new Date(st.created_at).getTime() > 15 * 60_000) return back('expired')
  await db.from('oauth_states').delete().eq('state', st.state)

  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: q.get('code') ?? '', client_id: CID, client_secret: CSECRET, redirect_uri: SELF, grant_type: 'authorization_code' }),
  })
  const tok = await r.json()
  if (!r.ok || !tok.refresh_token || !tok.id_token) return back('failed')
  const seg = tok.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
  const claims = JSON.parse(atob(seg + '='.repeat((4 - (seg.length % 4)) % 4)))
  const email = String(claims.email ?? '').toLowerCase()
  if (!email.endsWith('@schapiracpa.com')) return back('wrong_domain')

  const { error } = await db.rpc('mail_save_sender', { p_email: email, p_refresh: tok.refresh_token, p_user: st.user_id, p_role: st.role ?? 'review' })
  if (error) return back('failed')
  return back('connected')
})
