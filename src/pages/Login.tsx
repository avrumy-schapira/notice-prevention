import { useState } from 'react'
import { signIn, signInWithGoogle } from '../lib/auth'
import { supabaseConfigured } from '../lib/supabase'

export function Login() {
  const [email, setEmail] = useState('')
  const [showEmail, setShowEmail] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const google = async () => {
    setError(null)
    const { error } = await signInWithGoogle()
    if (error) setError(error.message)
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = email.trim().toLowerCase()
    if (!clean.endsWith('@schapiracpa.com')) return setError('Use your schapiracpa.com email.')
    const { error } = await signIn(clean)
    if (error) return setError(error.message)
    setError(null)
    setSent(true)
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-50">
      <div className="w-96 rounded-2xl border border-zinc-200 bg-white p-10 text-center shadow-sm">
        <div className="mx-auto mb-5 flex h-11 w-11 items-center justify-center rounded-xl bg-zinc-900 text-sm font-bold text-white">S</div>
        <h1 className="text-xl font-semibold tracking-tight">Payment Control</h1>
        <p className="mb-8 mt-1 text-sm text-zinc-500">Schapira CPA</p>
        {!supabaseConfigured ? (
          <p className="text-sm text-red-600">Supabase is not connected yet (build variables missing).</p>
        ) : sent ? (
          <p className="text-sm text-zinc-700">Check your email for a sign-in link.</p>
        ) : (
          <div className="space-y-3">
            <button onClick={google} className="flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-900 py-2.5 text-sm font-medium text-white hover:bg-zinc-800">
              <svg viewBox="0 0 24 24" className="h-4 w-4"><path fill="#fff" d="M21.35 11.1H12v2.98h5.36c-.23 1.4-1.66 4.1-5.36 4.1-3.23 0-5.86-2.67-5.86-5.96S8.77 6.26 12 6.26c1.84 0 3.07.78 3.78 1.46l2.58-2.49C16.76 3.74 14.6 2.8 12 2.8 6.92 2.8 2.8 6.92 2.8 12s4.12 9.2 9.2 9.2c5.31 0 8.83-3.73 8.83-8.99 0-.6-.07-1.06-.15-1.51z" /></svg>
              Sign in with Google
            </button>
            {showEmail ? (
              <form onSubmit={submit} className="space-y-3 pt-2">
                <input type="email" required placeholder="you@schapiracpa.com" value={email} onChange={(e) => setEmail(e.target.value)}
                  className="w-full rounded-lg border-0 px-3 py-2.5 text-sm shadow-sm ring-1 ring-inset ring-zinc-300 focus:ring-2 focus:ring-zinc-900 focus:outline-none" />
                <button className="w-full rounded-lg border border-zinc-300 py-2.5 text-sm font-medium hover:bg-zinc-50">Email me a sign-in link</button>
              </form>
            ) : (
              <button onClick={() => setShowEmail(true)} className="text-xs text-zinc-500 hover:text-zinc-900">Use an email link instead</button>
            )}
            {error && <p className="text-xs text-red-600">{error}</p>}
          </div>
        )}
      </div>
    </div>
  )
}
