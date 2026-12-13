// PTET ownership: on a business entity (1065 / 1120-S) the admin picks each owner's client group and that owner's %.
// A partner who isn't a client isn't stored: "Other partner" is what's left of 100%.
// NY PTET per year is typed in from the NYS PTET website. An owner's NYS plan shows the PTET entities he owns.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { money } from '../lib/format'
import { Badge, Button, Card, Empty, SectionTitle, Table, Td, Tr } from './ui'
import { Field, inputCls, Modal } from './Modal'

export type Ptet = { entity_id: string; tax_year: number; elected: boolean; liability: number | null; payments: number | null }
type Owner = { id: string; owner_group_id: string; pct: number; client_groups: { id: string; name: string } | null }

const num = (s: string) => Number(String(s).replace(/[$,%\s]/g, ''))
const pctText = (n: number) => `${Number(n.toFixed(4))}%`

// ---------- business entity: owners + PTET ----------
export function OwnersPtet({ entityId, entityName }: { entityId: string; entityName: string }) {
  const { session, profile } = useAuth()
  const admin = profile?.role === 'admin'
  const [owners, setOwners] = useState<Owner[] | null>(null)
  const [ptet, setPtet] = useState<Ptet[]>([])
  const [editOwner, setEditOwner] = useState<Owner | 'new' | null>(null)
  const [editPtet, setEditPtet] = useState<Ptet | 'new' | null>(null)

  const load = useCallback(async () => {
    const [o, p] = await Promise.all([
      supabase.from('entity_owners').select('id, owner_group_id, pct, client_groups(id, name)').eq('entity_id', entityId).order('pct', { ascending: false }),
      supabase.from('entity_ptet').select('entity_id, tax_year, elected, liability, payments').eq('entity_id', entityId).order('tax_year', { ascending: false }),
    ])
    setOwners((o.data as unknown as Owner[]) ?? []); setPtet((p.data as Ptet[]) ?? [])
  }, [entityId])
  useEffect(() => { load() }, [load])

  const total = (owners ?? []).reduce((s, o) => s + Number(o.pct), 0)
  const other = Math.max(0, 100 - total)
  const log = (action: string, details: Record<string, unknown>) =>
    supabase.from('activity_log').insert({ entity_id: entityId, actor: session?.user.id, action, details })

  const removeOwner = async (o: Owner) => {
    if (!confirm(`Remove ${o.client_groups?.name ?? 'this owner'} as an owner of ${entityName}?`)) return
    const { error } = await supabase.from('entity_owners').delete().eq('id', o.id)
    if (error) return alert(error.message)
    await log('owner_removed', { owner: o.client_groups?.name, pct: Number(o.pct) }); load()
  }
  const removePtet = async (p: Ptet) => {
    if (!confirm(`Remove the ${p.tax_year} PTET?`)) return
    const { error } = await supabase.from('entity_ptet').delete().eq('entity_id', entityId).eq('tax_year', p.tax_year)
    if (error) return alert(error.message)
    await log('ptet_removed', { year: p.tax_year }); load()
  }

  return (
    <div className="space-y-8">
      <section>
        <SectionTitle right={admin && <Button variant="primary" onClick={() => setEditOwner('new')} disabled={other <= 0}><Plus />Add owner</Button>}>Owners</SectionTitle>
        <Card>
          {!owners ? null : !owners.length ? (
            <Empty title="No owners entered">{admin ? 'Add each owner who is a client (his client group) with his %. Partners who aren’t clients show as Other partner.' : 'The admin enters the owners.'}</Empty>
          ) : (
            <Table cols={[['Owner'], ['%', '120px', 'right'], ['', '120px', 'right']]}>
              {owners.map((o) => (
                <Tr key={o.id}>
                  <Td className="font-medium">{o.client_groups ? <Link to={`/clients/${o.client_groups.id}`} className="hover:underline">{o.client_groups.name}</Link> : '—'}</Td>
                  <Td right className="tabular-nums">{pctText(Number(o.pct))}</Td>
                  <Td right className="overflow-visible">{admin && <span className="inline-flex gap-1">
                    <Button variant="ghost" title="Change %" onClick={() => setEditOwner(o)}><Pencil /></Button>
                    <Button variant="ghost" title="Remove" onClick={() => removeOwner(o)}><Trash2 /></Button></span>}</Td>
                </Tr>
              ))}
              {other > 0 && (
                <Tr><Td className="text-zinc-500">Other partner</Td><Td right className="tabular-nums text-zinc-500">{pctText(other)}</Td><Td /></Tr>
              )}
            </Table>
          )}
        </Card>
      </section>

      <section>
        <SectionTitle right={admin && <Button variant="primary" onClick={() => setEditPtet('new')}><Plus />Add year</Button>}>NY PTET</SectionTitle>
        <Card>
          {!ptet.length ? (
            <Empty title="No PTET entered">{admin ? 'Enter each year’s NY PTET from the NYS PTET website: elected, the PTET on the filed return, and the payments.' : 'The admin enters PTET from the NYS website.'}</Empty>
          ) : (
            <Table cols={[['Year', '90px'], ['Elected', '110px'], ['PTET (filed return)', '', 'right'], ['Payments', '', 'right'], ['', '120px', 'right']]}>
              {ptet.map((p) => (
                <Tr key={p.tax_year}>
                  <Td className="font-medium tabular-nums">{p.tax_year}</Td>
                  <Td>{p.elected ? <Badge tone="green">Elected</Badge> : <Badge>Not elected</Badge>}</Td>
                  <Td right className="tabular-nums">{p.liability != null ? money(p.liability) : '—'}</Td>
                  <Td right className="tabular-nums">{p.payments != null ? money(p.payments) : '—'}</Td>
                  <Td right className="overflow-visible">{admin && <span className="inline-flex gap-1">
                    <Button variant="ghost" title="Edit" onClick={() => setEditPtet(p)}><Pencil /></Button>
                    <Button variant="ghost" title="Remove" onClick={() => removePtet(p)}><Trash2 /></Button></span>}</Td>
                </Tr>
              ))}
            </Table>
          )}
        </Card>
        <p className="mt-2 text-xs text-zinc-500">Source: the PTET filed on the NYS website, not UltraTax.</p>
      </section>

      {editOwner && <OwnerModal entityId={entityId} owner={editOwner === 'new' ? null : editOwner} others={total - (editOwner === 'new' ? 0 : Number(editOwner.pct))}
        taken={(owners ?? []).map((o) => o.owner_group_id)} onClose={() => setEditOwner(null)} onSaved={load} log={log} />}
      {editPtet && <PtetModal entityId={entityId} row={editPtet === 'new' ? null : editPtet} onClose={() => setEditPtet(null)} onSaved={load} log={log} />}
    </div>
  )
}

function OwnerModal({ entityId, owner, others, taken, onClose, onSaved, log }: {
  entityId: string; owner: Owner | null; others: number; taken: string[]; onClose: () => void; onSaved: () => void
  log: (a: string, d: Record<string, unknown>) => unknown
}) {
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([])
  const [q, setQ] = useState('')
  const [group, setGroup] = useState<{ id: string; name: string } | null>(owner?.client_groups ?? null)
  const [pct, setPct] = useState(owner ? String(Number(owner.pct)) : '')
  const [err, setErr] = useState<string | null>(null)
  const max = Math.round((100 - others) * 10000) / 10000

  useEffect(() => {
    if (owner) return
    ;(async () => {
      const all: { id: string; name: string }[] = []
      for (let f = 0; ; f += 1000) {
        const { data } = await supabase.from('client_groups').select('id, name').order('name').range(f, f + 999)
        all.push(...((data as { id: string; name: string }[]) ?? [])); if (!data || data.length < 1000) break
      }
      setGroups(all)
    })()
  }, [owner])
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase()
    return s ? groups.filter((g) => !taken.includes(g.id) && g.name.toLowerCase().includes(s)).slice(0, 8) : []
  }, [q, groups, taken])

  const save = async () => {
    setErr(null)
    const p = num(pct)
    if (!group) return setErr('Choose the owner’s client group.')
    if (!(p > 0)) return setErr('Enter the owner’s %.')
    if (p > max) return setErr(`The owners can’t add up to more than 100%: at most ${pctText(max)} is left.`)
    const { error } = owner
      ? await supabase.from('entity_owners').update({ pct: p }).eq('id', owner.id)
      : await supabase.from('entity_owners').insert({ entity_id: entityId, owner_group_id: group.id, pct: p })
    if (error) return setErr(error.message)
    await log(owner ? 'owner_changed' : 'owner_added', { owner: group.name, pct: p })
    onSaved(); onClose()
  }

  return (
    <Modal title={owner ? 'Change owner %' : 'Add owner'} onClose={onClose}>
      <div className="space-y-4">
        <Field label="Owner (client group)">
          {group ? (
            <div className="flex items-center gap-2">
              <div className={`${inputCls} flex items-center`}>{group.name}</div>
              {!owner && <Button variant="ghost" onClick={() => { setGroup(null); setQ('') }}>Change</Button>}
            </div>
          ) : (
            <div>
              <input className={inputCls} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={groups.length ? 'Search client groups' : 'Loading…'} />
              {matches.length > 0 && (
                <ul className="mt-1 max-h-64 overflow-y-auto rounded-lg border border-zinc-200">
                  {matches.map((g) => <li key={g.id}><button type="button" onClick={() => setGroup(g)} className="w-full px-3 py-2 text-left text-sm hover:bg-zinc-50">{g.name}</button></li>)}
                </ul>
              )}
              {q.trim() && !matches.length && groups.length > 0 && <p className="mt-1 text-xs text-zinc-500">No client group found. A partner who isn’t a client stays in Other partner.</p>}
            </div>
          )}
        </Field>
        <Field label="Ownership %" hint={`Up to ${pctText(max)}`}>
          <input className={inputCls} inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} placeholder="50%" />
        </Field>
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></div>
      </div>
    </Modal>
  )
}

function PtetModal({ entityId, row, onClose, onSaved, log }: {
  entityId: string; row: Ptet | null; onClose: () => void; onSaved: () => void; log: (a: string, d: Record<string, unknown>) => unknown
}) {
  const [year, setYear] = useState(String(row?.tax_year ?? new Date().getFullYear() - 1))
  const [elected, setElected] = useState(row?.elected ?? true)
  const [liability, setLiability] = useState(row?.liability != null ? String(Number(row.liability)) : '')
  const [payments, setPayments] = useState(row?.payments != null ? String(Number(row.payments)) : '')
  const [err, setErr] = useState<string | null>(null)

  const save = async () => {
    setErr(null)
    const y = Number(year)
    if (!(y >= 2020 && y <= 2100)) return setErr('Enter the tax year.')
    const v = { entity_id: entityId, tax_year: y, elected, liability: elected && liability.trim() ? num(liability) : null,
      payments: elected && payments.trim() ? num(payments) : null, updated_at: new Date().toISOString() }
    if (elected && (Number.isNaN(v.liability) || Number.isNaN(v.payments))) return setErr('Amounts must be numbers.')
    const { error } = row
      ? await supabase.from('entity_ptet').update(v).eq('entity_id', entityId).eq('tax_year', row.tax_year)
      : await supabase.from('entity_ptet').insert(v)
    if (error) return setErr(error.message.includes('duplicate') ? `${y} is already entered: edit it instead.` : error.message)
    await log('ptet_saved', { year: y, elected, liability: v.liability, payments: v.payments })
    onSaved(); onClose()
  }

  return (
    <Modal title={row ? `NY PTET ${row.tax_year}` : 'Add NY PTET year'} onClose={onClose}>
      <div className="space-y-4">
        <Field label="Tax year"><input className={inputCls} inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} disabled={!!row} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={elected} onChange={(e) => setElected(e.target.checked)} />Elected NY PTET for this year</label>
        {elected && <>
          <Field label="PTET on the filed return" hint="From the NYS PTET website. Leave blank until it’s filed.">
            <input className={inputCls} inputMode="decimal" value={liability} onChange={(e) => setLiability(e.target.value)} placeholder="$0" />
          </Field>
          <Field label="PTET payments made"><input className={inputCls} inputMode="decimal" value={payments} onChange={(e) => setPayments(e.target.value)} placeholder="$0" /></Field>
        </>}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></div>
      </div>
    </Modal>
  )
}

// ---------- owner's NYS plan: the PTET entities he owns ----------
export type OwnedPtet = { entityId: string; name: string; pct: number; ptet: Ptet[] }

// every entity owned by this client group that has NY PTET entered (elected in any year)
export function useOwnedPtet(entityId: string | null) {
  const [rows, setRows] = useState<OwnedPtet[] | null>(null)
  useEffect(() => {
    if (!entityId) { setRows([]); return }
    ;(async () => {
      const { data: e } = await supabase.from('entities').select('client_group_id').eq('id', entityId).single()
      const gid = (e as { client_group_id: string | null } | null)?.client_group_id
      if (!gid) return setRows([])
      const { data } = await supabase.from('entity_owners')
        .select('pct, entities(id, name, entity_ptet(entity_id, tax_year, elected, liability, payments))').eq('owner_group_id', gid)
      const list = ((data ?? []) as unknown as { pct: number; entities: { id: string; name: string; entity_ptet: Ptet[] } | null }[])
        .filter((r) => r.entities && r.entities.id !== entityId && r.entities.entity_ptet.some((p) => p.elected))
        .map((r) => ({ entityId: r.entities!.id, name: r.entities!.name, pct: Number(r.pct), ptet: r.entities!.entity_ptet }))
        .sort((a, b) => a.name.localeCompare(b.name))
      setRows(list)
    })()
  }, [entityId])
  return rows
}

export const ptetFor = (o: OwnedPtet, y: number) => o.ptet.find((p) => p.tax_year === y)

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
              <Link to={`/entity/${o.entityId}?tab=owners`} className="block truncate font-medium hover:underline">{o.name}</Link>
              <div className="text-xs text-zinc-500 tabular-nums">
                {priorYear}: {py ? (py.elected ? (liab != null ? `PTET ${money(liab)}, his share ${money(Math.round(liab * o.pct / 100))}` : 'elected, PTET not entered') : 'not elected') : 'not entered'}
                {' · '}{planYear}: {cy ? (cy.elected ? 'elected' : 'not elected') : 'not entered'}
              </div>
            </div>
            <div className="shrink-0 text-right tabular-nums"><div className="font-medium">{pctText(o.pct)}</div><div className="text-xs text-zinc-500">his %</div></div>
          </li>
        )
      })}
    </ul>
  )
}
