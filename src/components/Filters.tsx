import type { Filing } from '../lib/types'
import { STATUS_LABEL, type FilingStatus } from '../lib/types'
import { person } from '../lib/format'
import { SearchBox, Select, control } from './ui'

export type FilterState = { status: string; preparer: string; stage: string; group: string; search: string; payDate?: string }
export const emptyFilters: FilterState = { status: '', preparer: '', stage: '', group: '', search: '', payDate: '' }

export function applyFilters(filings: Filing[], f: FilterState) {
  const s = f.search.trim().toLowerCase()
  return filings.filter((x) =>
    (!f.status || x.status === f.status) && (!f.preparer || person(x.entities.assigned_preparer) === f.preparer) &&
    (!f.stage || x.stage === f.stage) && (!f.group || x.entities.client_groups?.name === f.group) &&
    (!s || [x.entities.name, x.entities.client_id, x.entities.client_groups?.name].some((v) => v?.toLowerCase().includes(s))))
}

const uniq = (a: (string | null | undefined)[]) => [...new Set(a.filter(Boolean) as string[])].sort()

export function Filters({ filings, value, onChange, statuses, showPayDate, hideStatus, hideGroup }: {
  filings: Filing[]; value: FilterState; onChange: (f: FilterState) => void; statuses?: FilingStatus[]; showPayDate?: boolean; hideStatus?: boolean; hideGroup?: boolean
}) {
  const set = (k: keyof FilterState) => (v: string) => onChange({ ...value, [k]: v })
  return (
    <div className="mb-5 flex flex-wrap items-center gap-2">
      <SearchBox value={value.search} onChange={set('search')} placeholder="Search client or ID" width="w-56" />
      {!hideStatus && (
        <Select value={value.status} onChange={set('status')} width="w-auto max-w-80">
          <option value="">All Statuses</option>
          {(statuses ?? (Object.keys(STATUS_LABEL) as FilingStatus[])).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </Select>
      )}
      <Select value={value.preparer} onChange={set('preparer')} width="w-auto max-w-80">
        <option value="">All Preparers</option>
        {uniq(filings.map((f) => person(f.entities.assigned_preparer)).filter((p) => p !== '—')).map((p) => <option key={p} value={p}>{p}</option>)}
      </Select>
      <Select value={value.stage} onChange={set('stage')} width="w-auto max-w-80">
        <option value="">Returns & Extensions</option><option value="extension">Extensions</option><option value="return">Returns</option>
      </Select>
      {!hideGroup && (
        <Select value={value.group} onChange={set('group')} width="w-auto max-w-80">
          <option value="">All Client Groups</option>
          {uniq(filings.map((f) => f.entities.client_groups?.name)).map((g) => <option key={g}>{g}</option>)}
        </Select>
      )}
      {showPayDate && <input type="date" value={value.payDate} onChange={(e) => set('payDate')(e.target.value)} title="Payment date" className={`${control} w-44`} />}
    </div>
  )
}
