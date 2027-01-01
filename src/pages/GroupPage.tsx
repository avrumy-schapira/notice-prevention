import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Building2, ChevronRight, Mails, Wallet } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { Card, Empty, Loading, PageHeader, SearchBox } from '../components/ui'
import { nameMatch } from '../lib/format'
import { Tabs, useTab } from '../components/Tabs'
import { PlansList } from '../components/Plans'
import { UpcomingGroup } from '../components/UpcomingGroup'
import { BulkEmail } from '../components/BulkEmail'

type E = { id: string; name: string; return_type: string | null; karbon_type: string | null }
const TABS = ['entities', 'payments', 'bulk'] as const
// Bulk Email counts returns only (not Schedule C / E or 8825)
const BULK_TYPES = ['1040', '1040-X', '1040-SR', '1120', '1120-S', '1065', '1041']

export function GroupPage() {
  const { groupId } = useParams()
  const none = groupId === 'none'
  const [name, setName] = useState('')
  const [ents, setEnts] = useState<E[] | null>(null)
  const [q, setQ] = useState('')
  const [tab, setTab] = useTab(TABS)
  const [bulk, setBulk] = useState<boolean | null>(null)
  const [bulkMin, setBulkMin] = useState(15)
  const [bulkErr, setBulkErr] = useState<string | null>(null)

  useEffect(() => {
    let query = supabase.from('entities').select('id, name, return_type, karbon_type').or('karbon_status.is.null,karbon_status.not.in.(Inactive,Internal)').order('name')
    query = none ? query.is('client_group_id', null) : query.eq('client_group_id', groupId!)
    query.then(({ data }) => setEnts((data as E[]) ?? []))
    if (none) setName('Not in a client group')
    else supabase.from('client_groups').select('name, bulk_email').eq('id', groupId!).single().then(({ data }) => { setName(data?.name ?? ''); setBulk(!!data?.bulk_email) })
    supabase.from('app_settings').select('value').eq('key', 'bulk_email_min').maybeSingle().then(({ data }) => setBulkMin(Number(data?.value) || 15))
  }, [groupId, none])

  const ids = useMemo(() => (ents ?? []).map((e) => e.id), [ents])
  const shown = (ents ?? []).filter((e) => nameMatch([e.name], q))
  // active clients with a return (the list above already leaves out inactive ones)
  const returns = (ents ?? []).filter((e) => BULK_TYPES.includes(e.karbon_type ?? e.return_type ?? '')).length
  const bulkTab = !none && returns > bulkMin
  const toggleBulk = async () => {
    setBulkErr(null)
    const { error } = await supabase.rpc('set_group_bulk_email', { p_group: groupId, p_on: !bulk })
    if (error) return setBulkErr(error.message)
    setBulk(!bulk)
  }

  return (
    <>
      <PageHeader crumbs={[{ label: 'Clients', to: '/clients' }, { label: name }]} title={name || ' '}
        right={tab === 'entities' && (ents?.length ?? 0) > 10 ? <SearchBox value={q} onChange={setQ} placeholder="Search entities" /> : undefined} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'entities', label: 'Entities', icon: <Building2 />, count: ents?.length },
        { id: 'payments', label: 'Payments', icon: <Wallet /> },
        ...(bulkTab ? [{ id: 'bulk' as const, label: 'Bulk Email', icon: <Mails /> }] : []),
      ]} />

      {tab === 'entities' ? (
        <Card>
          {!ents ? <Loading /> : !shown.length ? <Empty title="No entities" /> : (
            <ul className="divide-y divide-zinc-100">
              {shown.map((e) => (
                <li key={e.id}>
                  <Link to={`/entity/${e.id}`} className="group flex h-12 items-center px-5 hover:bg-zinc-50">
                    <span className="flex-1 truncate text-sm font-medium text-zinc-900">{e.name}</span>
                    <ChevronRight className="h-4 w-4 text-zinc-300 group-hover:text-zinc-600" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : tab === 'bulk' && bulkTab ? (
        <>
        <Card>
          <div className="flex items-center gap-4 px-5 py-4">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">Bulk Email</div>
              <div className="text-xs text-zinc-500">Prepare this group’s review emails in batches. {returns} clients with a return.</div>
              {bulkErr && <div className="mt-1 text-xs text-red-600">{bulkErr}</div>}
            </div>
            <span className="text-sm text-zinc-600">{bulk ? 'On' : 'Off'}</span>
            <button type="button" role="switch" aria-checked={!!bulk} disabled={bulk === null} onClick={toggleBulk}
              className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${bulk ? 'bg-zinc-900' : 'bg-zinc-300'}`}>
              <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${bulk ? 'left-[18px]' : 'left-0.5'}`} />
            </button>
          </div>
        </Card>
        {bulk && <div className="mt-8"><BulkEmail groupId={groupId!} groupName={name} ents={(ents ?? []).filter((e) => BULK_TYPES.includes(e.karbon_type ?? e.return_type ?? ''))} /></div>}
        </>
      ) : (
        <div className="space-y-8">
          <UpcomingGroup entityIds={ids} />
          <section><PlansList entityIds={ids} showEntity runningOnly /></section>
        </div>
      )}
    </>
  )
}
