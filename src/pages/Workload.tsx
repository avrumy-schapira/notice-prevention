import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, RefreshCw } from 'lucide-react'
import { useFilings } from '../lib/useFilings'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { syncKarbon } from '../lib/karbon'
import { applyFilters, emptyFilters, Filters } from '../components/Filters'
import { Button, Card, Empty, Loading, Main, PageHeader, Sub, Table, Td, Tr, days, stageLabel } from '../components/ui'
import { ProgressLabel } from '../components/Progress'
import { progress, type Progress } from '../lib/progress'
import { daysSince, person, nameMatch } from '../lib/format'
import { yearPath, type Filing } from '../lib/types'

type W = { karbon_key: string; stage: 'extension' | 'return' | null; title: string; tax_year: number | null; first_seen_at: string; entity_id: string | null
  entities: { name: string; client_id?: string | null; assigned_preparer: string | null; client_groups: { name: string } | null } | null }

const since = (f: Filing) => f.client_responded_at ?? f.last_pull_at ?? null
const COLS: [string, string?, 'right'?][] = [['Client'], ['Year', '130px'], ['Status', '330px'], ['Preparer', '130px'], ['Waiting', '100px', 'right'], ['', '90px', 'right']]
const OPEN = <span className="inline-flex items-center gap-1 text-sm font-medium text-zinc-900">Open<ArrowRight className="h-4 w-4" /></span>

export function Workload() {
  const nav = useNavigate()
  const { session, profile } = useAuth()
  const { filings: all, loading, error, reload } = useFilings((q) => q.neq('status', 'filed'))
  // TEST clients stay off Work (they're started from the client's page)
  const isTest = (cid?: string | null) => /^TEST[0-9A-Z]+$/.test(cid ?? '')
  const filings = all.filter((x) => !isTest(x.entities.client_id))
  const [f, setF] = useState(emptyFilters)
  const [work, setWork] = useState<W[] | null>(null)
  const [syncing, setSyncing] = useState(false)

  const loadWork = useCallback(async () => {
    const { data } = await supabase.from('karbon_work_items').select('*, entities(name, client_id, assigned_preparer, client_groups(name))').not('entity_id', 'is', null).order('first_seen_at')
    setWork((data as W[]) ?? [])
  }, [])
  useEffect(() => { loadWork() }, [loadWork])

  const sync = async () => { setSyncing(true); try { await syncKarbon(); await loadWork() } catch (e) { alert((e as Error).message) } setSyncing(false) }

  const open = async (w: W) => {
    if (!w.entity_id || !w.tax_year) return
    // a manager sees the work but doesn't start it
    if (profile?.role !== 'admin') return nav(`/entity/${w.entity_id}/${w.tax_year}/work?stage=${w.stage ?? 'return'}`)
    const stage = w.stage ?? 'return'
    const { error } = await supabase.from('filings').insert({ entity_id: w.entity_id, tax_year: w.tax_year, stage })
    if (error && !error.message.includes('duplicate')) return alert(error.message)
    if (!error) await supabase.from('activity_log').insert({ entity_id: w.entity_id, actor: session?.user.id, action: 'started_' + stage, details: { year: w.tax_year } })
    reload()
    nav(`/entity/${w.entity_id}/${w.tax_year}/work?stage=${stage}`)
  }

  const started = new Set(filings.map((x) => `${x.entities.id}|${x.tax_year}|${x.stage}`))
  const s = f.search.trim().toLowerCase()
  const newWork = (work ?? []).filter((w) => !isTest(w.entities?.client_id) && !started.has(`${w.entity_id}|${w.tax_year}|${w.stage}`))
    .filter((w) => (!f.stage || w.stage === f.stage) && (!f.group || w.entities?.client_groups?.name === f.group) && (!f.preparer || person(w.entities?.assigned_preparer) === f.preparer)
      && (!s || nameMatch([w.entities?.name, w.entities?.client_groups?.name], s)))
  // two lists: before the email (needs the admin), and after the client confirmed. Waiting on the client is not shown.
  const rows = applyFilters(filings, f).map((x) => ({ x, p: progress(x) })).sort((a, b) => (since(a.x) ?? '').localeCompare(since(b.x) ?? ''))
  const before = rows.filter((r) => r.p.list === 'before')
  const after = rows.filter((r) => r.p.list === 'after')

  const filingRow = ({ x, p }: { x: Filing; p: Progress }) => (
    <Tr key={x.id} onClick={() => nav(yearPath(x))}>
      <Td><Main>{x.entities.name}</Main><Sub>{x.entities.client_groups?.name ?? 'Not in a client group'}</Sub></Td>
      <Td><Main>{x.tax_year}</Main><Sub>{stageLabel(x.stage)}</Sub></Td>
      <Td><ProgressLabel p={p} /></Td>
      <Td className="text-zinc-600">{person(x.entities.assigned_preparer)}</Td>
      <Td right className="tabular-nums text-zinc-600">{days(daysSince(since(x)))}</Td>
      <Td right>{OPEN}</Td>
    </Tr>
  )

  return (
    <>
      <PageHeader title="Work" sub="Top: before the client email. Bottom: after the client confirmed. Oldest first."
        right={<Button onClick={sync} disabled={syncing}><RefreshCw className={syncing ? 'animate-spin' : ''} />Refresh from Karbon</Button>} />
      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      <Filters filings={filings} value={f} onChange={setF} hideStatus />

      {loading || !work ? <Card><Loading /></Card> : (
        <div className="space-y-6">
          <Card>
            {!before.length && !newWork.length ? <Empty title="Nothing to do before emailing" /> : (
              <Table cols={COLS}>
                {newWork.map((w) => (
                  <Tr key={w.karbon_key} onClick={() => open(w)}>
                    <Td><Main>{w.entities?.name}</Main><Sub>{w.entities?.client_groups?.name ?? 'Not in a client group'}</Sub></Td>
                    <Td><Main>{w.tax_year}</Main><Sub>{stageLabel(w.stage)}</Sub></Td>
                    <Td><ProgressLabel p={{ status: 'New in Karbon', next: 'Pull', tone: 'zinc', list: 'before' }} /></Td>
                    <Td className="text-zinc-600">{person(w.entities?.assigned_preparer)}</Td>
                    <Td right className="tabular-nums text-zinc-600">{days(daysSince(w.first_seen_at))}</Td>
                    <Td right>{OPEN}</Td>
                  </Tr>
                ))}
                {before.map(filingRow)}
              </Table>
            )}
          </Card>
          <Card>
            {!after.length ? <Empty title="Nothing confirmed by clients yet" /> : <Table cols={COLS}>{after.map(filingRow)}</Table>}
          </Card>
        </div>
      )}
    </>
  )
}
