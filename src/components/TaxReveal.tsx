import { useEffect, useState } from 'react'
import { Check, Copy, Eye, EyeOff } from 'lucide-react'
import { supabase } from '../lib/supabase'

// SSN / EIN or date of birth: shows •••• last4 (or ••/••/••••); Reveal / Copy fetch it (every reveal is logged)
export function TaxReveal({ entityId, field, last4, ein }: { entityId: string; field: 'tin' | 'dob'; last4?: string | null; ein?: boolean }) {
  const [full, setFull] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (!full) return; const t = setTimeout(() => setFull(null), 30_000); return () => clearTimeout(t) }, [full])
  const get = async () => {
    const { data, error } = await supabase.rpc('reveal_tax_info', { p_entity: entityId, p_field: field })
    if (error) { alert(error.message); return null }
    const v = data as string | null
    if (!v) return null
    if (field === 'dob') { const [y, m, d] = v.split('-'); return `${m}/${d}/${y}` }
    return v
  }
  const reveal = async () => setFull(full ? null : await get())
  const copy = async () => {
    const v = full ?? await get()
    if (!v) return
    await navigator.clipboard.writeText(v)
    setCopied(true); setTimeout(() => setCopied(false), 1500)
  }
  const masked = field === 'dob' ? '••/••/••••' : last4 ? (ein ? `••-•••${last4}` : `•••-••-${last4}`) : ''
  return (
    <span className="inline-flex h-6 items-center gap-1">
      <span className="font-mono tabular-nums">{full ?? masked}</span>
      <button onClick={reveal} title={full ? 'Hide' : 'Reveal'} className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900">
        {full ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      </button>
      <button onClick={copy} title="Copy" className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900">
        {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </span>
  )
}
