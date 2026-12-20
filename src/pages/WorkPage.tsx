import { useEffect, useState } from 'react'
import { Navigate, useParams } from 'react-router-dom'
import { FileText, Clock } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { Button, Card, Empty, Loading, PageHeader } from '../components/ui'
import { useAuth } from '../lib/auth'
import { Tabs, useTab } from '../components/Tabs'
import { FilingPanel } from '../components/FilingPanel'

type Info = { name: string; client_id: string | null; client_groups: { id: string; name: string } | null; filings: { id: string; tax_year: number; stage: 'extension' | 'return' }[] }
const STAGES = ['extension', 'return'] as const

export function WorkPage() {
  const { id, year } = useParams()
  const [info, setInfo] = useState<Info | null>(null)
  const load = () => supabase.from('entities').select('name, client_id, client_groups(id, name), filings(id, tax_year, stage)').eq('id', id!).single().then(({ data }) => setInfo(data as unknown as Info))
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  const { profile } = useAuth()
  const [err, setErr] = useState<string | null>(null)
  // TEST clients only: start an extension or a return by hand
  const create = async () => {
    setErr(null)
    const { error } = await supabase.rpc('create_test_filing', { p_entity: id, p_year: Number(year), p_stage: stage })
    if (error) return setErr(error.message)
    load()
  }
  const [stage, setStage] = useTab(STAGES, 'stage')

  if (profile && profile.role !== 'admin' && profile.role !== 'manager') return <Navigate to={`/entity/${id}/${year}`} replace />
  if (!info) return <Card><Loading /></Card>
  const current = info.filings.find((f) => f.tax_year === Number(year) && f.stage === stage)

  return (
    <>
      <PageHeader crumbs={[
        { label: 'Clients', to: '/clients' },
        { label: info.client_groups?.name ?? 'Not in a client group', to: `/clients/${info.client_groups?.id ?? 'none'}` },
        { label: info.name, to: `/entity/${id}` },
        { label: String(year), to: `/entity/${id}/${year}` },
        { label: 'Work' },
      ]} title={`${info.name} · ${year}`} />
      <Tabs value={stage} onChange={setStage} tabs={[{ id: 'extension', label: 'Extension', icon: <Clock /> }, { id: 'return', label: 'Return', icon: <FileText /> }]} />
      {current ? <FilingPanel key={current.id} filingId={current.id} /> : (
        <Card><Empty title={`No ${stage} for ${year}`}>
          {profile?.role === 'admin' && /^TEST[0-9A-Z]+$/.test(info.client_id ?? '') ? (
            <span className="flex flex-col items-center gap-3">
              <span>This is a test client.</span>
              <Button variant="primary" onClick={create}>Create test {stage}</Button>
              {err && <span className="text-red-600">{err}</span>}
            </span>
          ) : <>It shows here once Karbon reaches “{stage === 'extension' ? 'Ext - Send to Client' : 'Send Return to Client'}” and the admin opens it from Work.</>}
        </Empty></Card>
      )}
    </>
  )
}
