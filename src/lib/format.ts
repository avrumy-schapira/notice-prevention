export const money = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })

export const date = (d: string | null | undefined) =>
  d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'

export const dateTime = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'

export const daysSince = (d: string | null | undefined) =>
  d ? Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000) : null

export const METHOD_LABEL: Record<string, string> = {
  efw: 'Direct debit', eft: 'EFT', online: 'Online', voucher: 'Voucher', check: 'Check', credit_card: 'Credit card', none: 'None',
}
export const method = (m: string | null | undefined) => (m ? METHOD_LABEL[m] ?? m : '—')

// people show by first name everywhere: their email, Karbon's "First Last" or a login name all map to the
// first name in Settings → Users (loaded once at sign-in)
const NAMES = new Map<string, string>()
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
export function setPeople(list: { email: string; full_name: string | null }[]) {
  NAMES.clear()
  for (const p of list) {
    const e = p.email.trim().toLowerCase(), local = e.split('@')[0]
    const first = p.full_name?.trim().split(/\s+/)[0] || cap(local)
    NAMES.set(e, first); NAMES.set(local, first)
    if (p.full_name?.trim()) NAMES.set(p.full_name.trim().toLowerCase(), first)
  }
}
export const person = (v: string | null | undefined) => {
  if (!v || !v.trim()) return '—'
  const k = v.trim().toLowerCase()
  const hit = NAMES.get(k) ?? NAMES.get(k.split('@')[0])
  if (hit) return hit
  return cap(k.includes('@') ? k.split('@')[0] : k.split(/\s+/)[0])
}

// Search by words in any order: "Tal Azulay" finds "AZULAY, TAL & BRITTANY" (every word has to be there)
export const searchWords = (q: string) => q.toLowerCase().split(/[\s,&]+/).filter(Boolean)
export const nameMatch = (fields: (string | null | undefined)[], q: string) => {
  const words = searchWords(q)
  if (!words.length) return true
  const text = fields.filter(Boolean).join(' ').toLowerCase()
  return words.every((w) => text.includes(w))
}
