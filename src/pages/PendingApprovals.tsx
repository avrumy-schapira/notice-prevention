import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { useFilings } from '../lib/useFilings'
import { applyFilters, emptyFilters, Filters } from '../components/Filters'
import { Card, Empty, Loading, Main, PageHeader, Sub, Table, Td, Tr, days, stageLabel } from '../components/ui'
import { date, daysSince } from '../lib/format'
import { yearPath, type FilingStatus } from '../lib/types'
import { progress } from '../lib/progress'
import { ProgressLabel } from '../components/Progress'

// only returns still waiting for the client's answer; once the client answers, the return moves on (Work list / return page)
const SHOWN: FilingStatus[] = ['emailed_waiting']
export function PendingApprovals() {
  const nav = useNavigate()
  const { filings, loading, error } = useFilings((q) => q.in('status', SHOWN))
  const [flt, setFlt] = useState(emptyFilters)
  const rows = applyFilters(filings, flt).sort((a, b) => (a.email_sent_at ?? '').localeCompare(b.email_sent_at ?? ''))

  return (
    <>
      <PageHeader title="Client approvals" sub="Returns waiting for the client to answer the email. Oldest first." />
      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      <Filters filings={filings} value={flt} onChange={setFlt} statuses={SHOWN} />
      <Card>
        {loading ? <Loading /> : !rows.length ? <Empty title="Nothing waiting on clients" /> : (
          <Table cols={[['Client'], ['Year', '150px'], ['Emailed', '130px'], ['Waiting', '110px', 'right'], ['Status', '270px'], ['', '90px', 'right']]}>
            {rows.map((f) => (
              <Tr key={f.id} onClick={() => nav(yearPath(f))}>
                <Td><Main>{f.entities.name}</Main><Sub>{f.entities.client_groups?.name ?? 'Not in a client group'}</Sub></Td>
                <Td><Main>{f.tax_year}</Main><Sub>{stageLabel(f.stage)}</Sub></Td>
                <Td className="text-zinc-600">{date(f.email_sent_at)}</Td>
                <Td right className="tabular-nums text-zinc-600">{days(daysSince(f.email_sent_at))}</Td>
                <Td><ProgressLabel p={progress(f)} /></Td>
                <Td right><span className="inline-flex items-center gap-1 text-sm font-medium text-zinc-900">Open<ArrowRight className="h-4 w-4" /></span></Td>
              </Tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  )
}
