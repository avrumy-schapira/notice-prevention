import { ArrowRight } from 'lucide-react'
import type { Progress } from '../lib/progress'

const DOT: Record<string, string> = { zinc: 'bg-zinc-400', amber: 'bg-amber-500', blue: 'bg-blue-500', violet: 'bg-violet-500', green: 'bg-emerald-500', red: 'bg-red-500' }

// "● Client confirmed  → Update UltraTax"
export const ProgressLabel = ({ p, wide }: { p: Progress; wide?: boolean }) => (
  <span className="inline-flex min-w-0 items-center gap-2 text-sm">
    <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[p.tone]}`} />
    <span className={`truncate font-medium text-zinc-900 ${wide ? '' : 'max-w-[11rem]'}`}>{p.status}</span>
    {p.next !== '—' && <><ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" /><span className="truncate text-zinc-500">{p.next}</span></>}
  </span>
)
