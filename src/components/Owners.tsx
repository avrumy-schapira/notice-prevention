// PTET ownership, entered in the PTET part of a business's payment plan (1065 / 1120-S): each owner's client group and %.
// A partner who isn't a client isn't stored: "Other partner" is what's left of 100%.
// Last year's NY PTET is typed in from the NYS PTET website. An owner's NYS plan shows the PTET entities he owns.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { money, nameMatch } from '../lib/format'
import { Button } from './ui'
import { inputCls } from './Modal'

export type Ptet = { entity_id: string; tax_year: number; state?: string; elected: boolean; liability: number | null; payments: number | null }
export type PassState = 'NY' | 'NJ'
type Owner = { id: string; owner_group_id: string; pct: number; client_groups: { id: string; name: string } | null }

const num = (s: string) => Number(String(s).replace(/[$,%\s]/g, ''))
const pctText = (n: number) => `${Number(n.toFixed(4))}%`

// ---------- PTET part of a business's plan: owners + last year's PTET ----------
// Owners save right away (with the business). Last year's PTET is kept by the plan screen and saved with savePtetYear.
export type PtetForm = { elected: boolean; liability: string; payments: string }
export const emptyPtetForm: PtetForm = { elected: false, liability: '', payments: '' }

// NY PTET (NYS website) or NJ BAIT (NJ PTE-100), per state
export async function loadPtetYear(entityId: string, year: number, state: PassState = 'NY'): Promise<PtetForm> {
  const { data } = await supabase.from('entity_ptet').select('elected, liability, payments').eq('entity_id', entityId).eq('tax_year', year).eq('state', state).maybeSingle()
  const r = data as { elected: boolean; liability: number | null; payments: number | null } | null
  return r ? { elected: r.elected, liability: r.liability != null ? String(Number(r.liability)) : '', payments: r.payments != null ? String(Number(r.payments)) : '' } : emptyPtetForm
}

export async function savePtetYear(entityId: string, year: number, f: PtetForm, userId?: string, state: PassState = 'NY') {
  const v = { entity_id: entityId, tax_year: year, state, elected: f.elected,
    liability: f.elected && f.liability.trim() ? num(f.liability) : null, payments: f.elected && f.payments.trim() ? num(f.payments) : null,
    updated_at: new Date().toISOString() }
  if (Number.isNaN(v.liability) || Number.isNaN(v.payments)) return `Last year’s ${state === 'NJ' ? 'BAIT' : 'PTET'} and payments must be numbers.`
  const { error } = await supabase.from('entity_ptet').upsert(v, { onConflict: 'entity_id,tax_year,state' })
  if (error) return error.message
  await supabase.from('activity_log').insert({ entity_id: entityId, actor: userId, action: 'ptet_saved', details: { state, year, elected: v.elected, liability: v.liability, payments: v.payments } })
  return null
}

const box = 'h-9 rounded-lg border border-zinc-300 bg-white px-3 text-right text-sm tabular-nums outline-none focus:border-zinc-900'

// Last year's PTET: elected, PTET on the filed return, payments (NYS website)
export function PtetLastYear({ year, form, onChange, state = 'NY' }: { year: number; form: PtetForm; onChange: (f: PtetForm) => void; state?: PassState }) {
  return (
    <div className="space-y-3 px-4 py-3">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.elected} onChange={(e) => onChange({ ...form, elected: e.target.checked })} />Elected {year}</label>
      {form.elected && (
        <div className="grid grid-cols-2 gap-4">
          <label className="text-sm text-zinc-600" title={state === 'NJ' ? 'From the NJ PTE-100' : 'From the NYS PTET website'}><div className="mb-1">{state === 'NJ' ? 'BAIT' : 'PTET'} (filed)</div>
            <input className={`${box} w-full`} inputMode="decimal" value={form.liability} onChange={(e) => onChange({ ...form, liability: e.target.value })} placeholder="$0" /></label>
          <label className="text-sm text-zinc-600"><div className="mb-1">Payments</div>
            <input className={`${box} w-full`} inputMode="decimal" value={form.payments} onChange={(e) => onChange({ ...form, payments: e.target.value })} placeholder="$0" /></label>
        </div>
      )}
    </div>
  )
}

// Owners: client group + %; what's left of 100% is Other partner. Saved with the business right away.
export function OwnersEditor({ entityId }: { entityId: string }) {
  const { session } = useAuth()
  const [owners, setOwners] = useState<Owner[] | null>(null)
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([])
  const [q, setQ] = useState('')
  const [pick, setPick] = useState<{ id: string; name: string } | null>(null)
  const [pct, setPct] = useState('')
  const [edit, setEdit] = useState<Record<string, string>>({})
  const [err, setErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data } = await supabase.from('entity_owners').select('id, owner_group_id, pct, client_groups(id, name)').eq('entity_id', entityId).order('pct', { ascending: false })
    setOwners((data as unknown as Owner[]) ?? []); setEdit({})
  }, [entityId])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    ;(async () => {
      const all: { id: string; name: string }[] = []
      for (let f = 0; ; f += 1000) {
        const { data } = await supabase.from('client_groups').select('id, name').order('name').range(f, f + 999)
        all.push(...((data as { id: string; name: string }[]) ?? [])); if (!data || data.length < 1000) break
      }
      setGroups(all)
    })()
  }, [])

  const total = (owners ?? []).reduce((s, o) => s + Number(o.pct), 0)
  const left = Math.round((100 - total) * 10000) / 10000
  const taken = (owners ?? []).map((o) => o.owner_group_id)
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase()
    return s && !pick ? groups.filter((g) => !taken.includes(g.id) && nameMatch([g.name], s)).slice(0, 6) : []
  }, [q, groups, taken, pick])
  const log = (action: string, details: Record<string, unknown>) => supabase.from('activity_log').insert({ entity_id: entityId, actor: session?.user.id, action, details })

  const add = async () => {
    setErr(null)
    const p = num(pct)
    if (!pick) return setErr('Choose the owner’s client group.')
    if (!(p > 0)) return setErr('Enter the owner’s %.')
    if (p > left) return setErr(`The owners can’t add up to more than 100%: ${pctText(left)} is left.`)
    const { error } = await supabase.from('entity_owners').insert({ entity_id: entityId, owner_group_id: pick.id, pct: p })
    if (error) return setErr(error.message)
    await log('owner_added', { owner: pick.name, pct: p }); setPick(null); setQ(''); setPct(''); load()
  }
  const change = async (o: Owner) => {
    setErr(null)
    const p = num(edit[o.id])
    if (!(p > 0)) return setErr('Enter the owner’s %.')
    if (p > left + Number(o.pct)) return setErr(`The owners can’t add up to more than 100%: at most ${pctText(left + Number(o.pct))} for ${o.client_groups?.name}.`)
    const { error } = await supabase.from('entity_owners').update({ pct: p }).eq('id', o.id)
    if (error) return setErr(error.message)
    await log('owner_changed', { owner: o.client_groups?.name, pct: p }); load()
  }
  const remove = async (o: Owner) => {
    if (!confirm(`Remove ${o.client_groups?.name ?? 'this owner'}?`)) return
    const { error } = await supabase.from('entity_owners').delete().eq('id', o.id)
    if (error) return setErr(error.message)
    await log('owner_removed', { owner: o.client_groups?.name, pct: Number(o.pct) }); load()
  }

  return (
    <div className="px-4 py-3">
      <ul className="divide-y divide-zinc-100 text-sm">
        {(owners ?? []).map((o) => (
          <li key={o.id} className="flex items-center gap-3 py-2">
            <span className="min-w-0 flex-1 truncate font-medium">{o.client_groups?.name ?? '—'}</span>
            <input className={`${box} w-24`} inputMode="decimal" value={edit[o.id] ?? pctText(Number(o.pct))}
              onChange={(e) => setEdit({ ...edit, [o.id]: e.target.value })} />
            {edit[o.id] != null && num(edit[o.id]) !== Number(o.pct) && <Button onClick={() => change(o)}>Save</Button>}
            <Button variant="ghost" title="Remove" onClick={() => remove(o)}><Trash2 /></Button>
          </li>
        ))}
        {left > 0 && (
          <li className="flex items-center gap-3 py-2 text-zinc-500">
            <span className="flex-1">Other partner</span><span className="w-24 pr-3 text-right tabular-nums">{pctText(left)}</span><span className="w-9" />
          </li>
        )}
      </ul>
      {left > 0 && (
        <div className="mt-2 flex items-start gap-3">
          <div className="relative min-w-0 flex-1">
            {pick ? (
              <div className={`${inputCls} flex items-center justify-between`}><span className="truncate">{pick.name}</span>
                <button type="button" className="text-xs text-zinc-500 underline" onClick={() => { setPick(null); setQ('') }}>Change</button></div>
            ) : (
              <input className={inputCls} value={q} onChange={(e) => setQ(e.target.value)} placeholder={groups.length ? 'Add owner (client group)' : 'Loading…'} />
            )}
            {matches.length > 0 && (
              <ul className="absolute z-20 mt-1 w-max min-w-full max-w-md overflow-hidden rounded-lg border border-zinc-200 bg-white shadow-lg">
                {matches.map((g) => <li key={g.id}><button type="button" onClick={() => setPick(g)} className="w-full whitespace-nowrap px-3 py-2 text-left text-sm hover:bg-zinc-50">{g.name}</button></li>)}
              </ul>
            )}
            {q.trim() && !pick && !matches.length && groups.length > 0 && <p className="mt-1 text-xs text-zinc-500">No match: stays in Other partner.</p>}
          </div>
          <input className={`${box} w-24`} inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} placeholder="%" />
          <Button onClick={add}><Plus />Add</Button>
        </div>
      )}
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
    </div>
  )
}

// ---------- owner's NYS plan: the PTET entities he owns ----------
export type OwnedPtet = { entityId: string; name: string; pct: number; ptet: Ptet[]; plans: { tax_year: number; target_amount: number; prepayments: number | null }[] }

// every entity owned by this client group that has NY PTET entered (elected in any year)
export function useOwnedPtet(entityId: string | null, state: PassState = 'NY') {
  const [rows, setRows] = useState<OwnedPtet[] | null>(null)
  useEffect(() => {
    if (!entityId) { setRows([]); return }
    ;(async () => {
      const { data: e } = await supabase.from('entities').select('client_group_id').eq('id', entityId).single()
      const gid = (e as { client_group_id: string | null } | null)?.client_group_id
      if (!gid) return setRows([])
      const { data } = await supabase.from('entity_owners')
        .select('pct, entities(id, name, entity_ptet(entity_id, tax_year, state, elected, liability, payments), payment_plans(tax_year, department, target_amount, prepayments))').eq('owner_group_id', gid)
      type R = { pct: number; entities: { id: string; name: string; entity_ptet: Ptet[]; payment_plans: { tax_year: number; department: string; target_amount: number; prepayments: number | null }[] } | null }
      // a PTET entity: elected in any year, or it has a PTET plan
      const list: OwnedPtet[] = []
      for (const r of (data ?? []) as unknown as R[]) {
        const e = r.entities
        if (!e || e.id === entityId) continue
        const plans = e.payment_plans.filter((p) => p.department === (state === 'NJ' ? 'BAIT NJ' : 'PTET NY'))
        const mine = e.entity_ptet.filter((p) => (p.state ?? 'NY') === state)
        if (!mine.some((p) => p.elected) && !plans.length) continue
        list.push({ entityId: e.id, name: e.name, pct: Number(r.pct), ptet: mine,
          plans: plans.map((p) => ({ tax_year: p.tax_year, target_amount: Number(p.target_amount), prepayments: p.prepayments != null ? Number(p.prepayments) : null })) })
      }
      list        .sort((a, b) => a.name.localeCompare(b.name))
      setRows(list)
    })()
  }, [entityId, state])
  return rows
}

export const ptetFor = (o: OwnedPtet, y: number) => o.ptet.find((p) => p.tax_year === y)
// this year's PTET for an entity: its PTET plan (payments + prepayments), else the payments entered for the year
export const ptetThisYear = (o: OwnedPtet, y: number) => {
  const pl = o.plans.find((p) => p.tax_year === y)
  if (pl) return pl.target_amount + (pl.prepayments ?? 0)
  const r = ptetFor(o, y)
  return r?.elected && r.payments != null ? Number(r.payments) : null
}

// one line per entity: name, his %, last year's PTET and his share of it, this year's election
export function OwnedPtetTable({ rows, priorYear, planYear }: { rows: OwnedPtet[]; priorYear: number; planYear: number }) {
  return (
    <ul className="divide-y divide-zinc-100">
      {rows.map((o) => {
        const py = ptetFor(o, priorYear); const cy = ptetFor(o, planYear)
        const liab = py?.elected && py.liability != null ? Number(py.liability) : null
        return (
          <li key={o.entityId} className="flex items-center gap-4 px-4 py-2.5 text-sm">
            <div className="min-w-0 flex-1">
              <Link to={`/entity/${o.entityId}`} className="block truncate font-medium hover:underline">{o.name}</Link>
              <div className="text-xs text-zinc-500 tabular-nums">
                {priorYear}: {(() => { const t = ptetThisYear(o, priorYear); return t != null ? money(t) : py?.elected ? (liab != null ? money(liab) : 'elected') : '—' })()}
                {' · '}{planYear}: {(() => { const t = ptetThisYear(o, planYear); return t != null ? money(t) : cy?.elected ? 'elected' : '—' })()}
              </div>
            </div>
            <div className="shrink-0 text-right tabular-nums"><div className="font-medium">{pctText(o.pct)}</div><div className="text-xs text-zinc-500">his %</div></div>
          </li>
        )
      })}
    </ul>
  )
}
