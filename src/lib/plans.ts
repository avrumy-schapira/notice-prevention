// Estimated payment plans: safe-harbor suggestions, due dates, schedules and penalty savings.
// Rules follow "Tax Payment Planner | Simple Rules" (Payment System folder).

export type Schedule = 'individual' | 'corporation' | 'ny_corp' | 'ptet' | 'bait'
// PTET (NY) and BAIT (NJ): the business pays tax for its owners, who get a credit
export const isPassThrough = (s: Schedule | string) => s === 'ptet' || s === 'bait'
export const passState = (s: Schedule | string): 'NY' | 'NJ' => (s === 'bait' ? 'NJ' : 'NY')
export const passName = (s: Schedule | string) => (s === 'bait' ? 'BAIT' : 'PTET')
export type Frequency = 'quarterly' | 'monthly' | 'custom'

// One plan per department. Individuals: New York = NYS + NYC together (one tax, one payment).
// Businesses: 1120 / 1120-S pay NYS, NYC and NJ each on its own; a 1065 pays NYC UBT and NJ nonresident tax. PTET is one New York number.
// data / tax: where last year's tax is in prior_year_amounts. agi: the 110% test (individuals, federal and New York only).
export type Dept = { value: string; label: string; schedule: Schedule; data: 'IRS' | 'NYS' | 'NYC' | 'NJ' | null; tax: string; agi?: boolean }
export const DEPARTMENTS: Dept[] = [
  { value: 'IRS', label: 'Federal', schedule: 'individual', data: 'IRS', tax: 'Total tax', agi: true },
  { value: 'NY', label: 'New York', schedule: 'individual', data: 'NYS', tax: 'Total tax', agi: true },
  { value: 'NJ', label: 'New Jersey', schedule: 'individual', data: 'NJ', tax: 'Total tax' },
  { value: 'NYS', label: 'New York State (CT-400)', schedule: 'ny_corp', data: 'NYS', tax: 'Total tax' },
  { value: 'NYC', label: 'New York City (NYC-400)', schedule: 'ny_corp', data: 'NYC', tax: 'Total tax' },
  { value: 'NJ CBT', label: 'New Jersey (CBT-150)', schedule: 'corporation', data: 'NJ', tax: 'Total tax' },
  { value: 'NYC UBT', label: 'NYC UBT (NYC-5UB)', schedule: 'individual', data: 'NYC', tax: 'UBT tax' },
  // nonresident partner tax (NJ-CBT-1065): 25% each Apr 15, Jun 15, Sep 15, Jan 15 (NJ TB-55)
  { value: 'NJ NR', label: 'NJ nonresident tax', schedule: 'individual', data: 'NJ', tax: 'CBT-1065 tax' },
  { value: 'PTET NY', label: 'PTET (New York)', schedule: 'ptet', data: null, tax: '' },
  { value: 'BAIT NJ', label: 'BAIT (New Jersey)', schedule: 'bait', data: null, tax: '' },
]
export const deptLabel = (v: string) => DEPARTMENTS.find((d) => d.value === v)?.label ?? v
// the departments a plan can be made for, by the entity's return type (unknown: the individual ones + PTET)
export function deptsFor(returnType: string | null): Dept[] {
  const pick = (...v: string[]) => v.map((x) => DEPARTMENTS.find((d) => d.value === x)!)
  if (returnType === '1040') return pick('IRS', 'NY', 'NJ')
  if (returnType === '1120') return pick('NYS', 'NYC', 'NJ CBT')
  if (returnType === '1120-S') return pick('NYS', 'NYC', 'NJ CBT', 'PTET NY', 'BAIT NJ')
  if (returnType === '1065') return pick('NYC UBT', 'NJ NR', 'PTET NY', 'BAIT NJ')
  return pick('IRS', 'NY', 'NJ', 'PTET NY', 'BAIT NJ')
}

// ---------- dates ----------
const iso = (d: Date) => d.toISOString().slice(0, 10)
const mk = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d))
const nthWeekday = (y: number, m: number, wd: number, n: number) => {
  const first = mk(y, m, 1); const off = (wd - first.getUTCDay() + 7) % 7
  return mk(y, m, 1 + off + 7 * (n - 1))
}
const lastWeekday = (y: number, m: number, wd: number) => {
  const last = mk(y, m + 1, 0); const off = (last.getUTCDay() - wd + 7) % 7
  return mk(y, m, last.getUTCDate() - off)
}
const observed = (d: Date) => {
  const wd = d.getUTCDay()
  return wd === 6 ? mk(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate() - 1)
    : wd === 0 ? mk(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate() + 1) : d
}
const holidayCache = new Map<number, Set<string>>()
// Federal holidays + DC Emancipation Day (moves IRS April deadlines)
export function holidays(y: number) {
  if (holidayCache.has(y)) return holidayCache.get(y)!
  const s = new Set([
    observed(mk(y, 1, 1)), nthWeekday(y, 1, 1, 3), nthWeekday(y, 2, 1, 3), observed(mk(y, 4, 16)),
    lastWeekday(y, 5, 1), observed(mk(y, 6, 19)), observed(mk(y, 7, 4)), nthWeekday(y, 9, 1, 1),
    nthWeekday(y, 10, 1, 2), observed(mk(y, 11, 11)), nthWeekday(y, 11, 4, 4), observed(mk(y, 12, 25)),
  ].map(iso))
  holidayCache.set(y, s)
  return s
}
export function nextBusinessDay(d: string): string {
  let x = new Date(d + 'T00:00:00Z')
  while (x.getUTCDay() === 0 || x.getUTCDay() === 6 || holidays(x.getUTCFullYear()).has(iso(x)))
    x = new Date(x.getTime() + 86_400_000)
  return iso(x)
}

// Official quarterly deadlines (calendar-year filers), already moved to the next business day
//  individual (1040, NYC UBT / NYC-5UB): Apr 15, Jun 15, Sep 15, Jan 15
//  ny_corp (NYS CT-300/CT-400, NYC-300/NYC-400; first one = the mandatory first installment) and PTET: Mar 15, Jun 15, Sep 15, Dec 15
//  corporation (NJ CBT-150): Apr 15, Jun 15, Sep 15, Dec 15
export function deadlines(schedule: Schedule, year: number): string[] {
  // BAIT (PTE-150): Apr 15, Jun 15, Sep 15, Jan 15, like individuals
  const raw = schedule === 'individual' || schedule === 'bait'
    ? [mk(year, 4, 15), mk(year, 6, 15), mk(year, 9, 15), mk(year + 1, 1, 15)]
    : schedule === 'ptet' || schedule === 'ny_corp'
      ? [mk(year, 3, 15), mk(year, 6, 15), mk(year, 9, 15), mk(year, 12, 15)]
      : [mk(year, 4, 15), mk(year, 6, 15), mk(year, 9, 15), mk(year, 12, 15)]
  return raw.map((d) => nextBusinessDay(iso(d)))
}
// Date the full balance would otherwise be paid (return due date)
export const yearEndDue = (schedule: Schedule, year: number) =>
  nextBusinessDay(iso(isPassThrough(schedule) ? mk(year + 1, 3, 15) : mk(year + 1, 4, 15)))

// ---------- suggested target ----------
export type TargetInput = {
  department: string; schedule: Schedule; priorTax: number; priorAgi: number; marriedSeparate: boolean
  withholding: number; overpayment: number; currentEstimate: number; ptetElectedLastYear: boolean; ptetStarting: boolean
}
export type Suggestion = { amount: number; basis: string; explain: string; warning?: string }

export function suggestTarget(i: TargetInput): Suggestion {
  const credits = (i.withholding || 0) + (i.overpayment || 0)
  if (isPassThrough(i.schedule)) {
    if (i.ptetStarting) {
      const amt = Math.max(0, Math.round(1.2 * i.priorTax))
      return { amount: amt, basis: 'ptet_start_120', explain: '120% of last year’s relevant tax, split between PTET and personal estimates.',
        warning: 'Planning suggestion only. Not a safe harbor and does not satisfy the 90%-of-current-year test.' }
    }
    if (i.ptetElectedLastYear) {
      return { amount: Math.max(0, Math.round(i.priorTax - (i.overpayment || 0))), basis: 'ptet_prior_100', explain: `100% of last year’s ${passName(i.schedule)} liability (prior-year safe harbor).` }
    }
    return { amount: Math.max(0, Math.round(0.9 * i.currentEstimate - (i.overpayment || 0))), basis: 'ptet_current_90',
      explain: `Not elected last year, so the prior-year safe harbor isn’t available: 90% of this year’s expected ${passName(i.schedule)}.`,
      warning: i.currentEstimate ? undefined : `Enter this year’s expected ${passName(i.schedule)}.` }
  }
  if (i.schedule === 'corporation') {
    return { amount: Math.max(0, Math.round(i.priorTax - (i.overpayment || 0))), basis: 'corp_prior_100', explain: '100% of last year’s tax.',
      warning: 'Large corporations ($1M+ taxable income) can use last year’s tax only for the first installment.' }
  }
  if (i.department === 'NJ NR') {
    return { amount: Math.max(0, Math.round(i.priorTax - (i.overpayment || 0))), basis: 'nj_nr_prior_100', explain: '100% of last year’s NJ nonresident tax, less overpayment applied.' }
  }
  if (i.department === 'NJ') {
    return { amount: Math.max(0, Math.round(i.priorTax - credits)), basis: 'nj_prior_100', explain: '100% of last year’s NJ tax, less withholding and overpayment applied.' }
  }
  const limit = i.marriedSeparate ? 75_000 : 150_000
  const high = i.priorAgi > limit
  const pct = high ? 1.1 : 1
  return {
    amount: Math.max(0, Math.round(pct * i.priorTax - credits)),
    basis: high ? 'prior_110' : 'prior_100',
    explain: `${high ? '110' : '100'}% of last year’s tax (${i.department === 'IRS' ? 'AGI' : 'NY AGI'} ${high ? 'over' : 'not over'} $${limit.toLocaleString()}), less withholding and overpayment applied.`,
  }
}

// ---------- schedule ----------
export type PlannedPayment = { seq: number; due_date: string; installment_deadline: string; amount: number }

// Share of the total due by each of the 4 due dates (default 25% each).
//  NYS C corporation (CT-3): the March payment is the mandatory first installment = 40% of the second-preceding year's tax
//    when that tax was over $100,000, 25% when over $1,000, none at $1,000 or less; Jun / Sep / Dec split the rest.
//  NJ CBT with gross receipts of $50M or more: 25% / 50% / 0 / 25%.
export function installmentShares(o: { total: number; nysCorpTax2?: number | null; njLarge?: boolean }): number[] {
  if (o.njLarge) return [0.25, 0.5, 0, 0.25]
  if (o.nysCorpTax2 != null && o.total > 0) {
    const t = o.nysCorpTax2
    const mfi = Math.min(o.total, Math.round(t > 100_000 ? 0.4 * t : t > 1_000 ? 0.25 * t : 0))
    const first = mfi / o.total
    return [first, (1 - first) / 3, (1 - first) / 3, (1 - first) / 3]
  }
  return [0.25, 0.25, 0.25, 0.25]
}

export function buildSchedule(opts: { schedule: Schedule; year: number; frequency: Frequency; payDay: number; target: number; startMonth?: string; shares?: number[] }): PlannedPayment[] {
  const dl = deadlines(opts.schedule, opts.year)
  const shares = opts.shares ?? [0.25, 0.25, 0.25, 0.25]
  let dates: { date: string; deadline: number }[] = []

  if (opts.frequency === 'quarterly') {
    dates = dl.map((d, k) => {
      const [y, m] = d.split('-').map(Number)
      const want = iso(mk(y, m, opts.payDay))
      return { date: nextBusinessDay(want > d ? d : want), deadline: k }
    })
  } else {
    // Monthly: from the start month through the last deadline; each payment counts toward the next deadline
    const firstDl = new Date(dl[0] + 'T00:00:00Z')
    const startDefault = iso(mk(firstDl.getUTCFullYear(), opts.schedule === 'ptet' ? 1 : 1, 1))
    const start = new Date((opts.startMonth ? opts.startMonth + '-01' : startDefault) + 'T00:00:00Z')
    const end = new Date(dl[3] + 'T00:00:00Z')
    for (let y = start.getUTCFullYear(), m = start.getUTCMonth() + 1; mk(y, m, 1) <= end; m === 12 ? (y++, m = 1) : m++) {
      const date = nextBusinessDay(iso(mk(y, m, opts.payDay)))
      const k = dl.findIndex((d) => date <= d)
      if (k >= 0) dates.push({ date, deadline: k })
    }
  }

  // Monthly: one equal amount every month, the smallest that still has each due date's share paid by that date
  // (the payments stop once the total is reached, so the last one or two may be smaller or not needed)
  if (opts.frequency === 'monthly' && dates.length) {
    let cum = 0, x = 0
    for (let k = 0; k < 4; k++) {
      cum += opts.target * shares[k]
      const n = dates.filter((d) => d.deadline <= k).length
      if (n) x = Math.max(x, cum / n)
    }
    x = Math.ceil(x)
    const out: PlannedPayment[] = []
    let left = Math.round(opts.target)
    for (const d of dates) {
      if (left <= 0) break
      const amt = Math.min(x, left)
      out.push({ seq: out.length + 1, due_date: d.date, installment_deadline: dl[d.deadline], amount: amt })
      left -= amt
    }
    return out
  }

  // Each deadline needs its share by its date; a deadline with no payments rolls into the next one
  const out: PlannedPayment[] = []
  let carry = 0
  for (let k = 0; k < 4; k++) {
    const mine = dates.filter((d) => d.deadline === k)
    const need = opts.target * shares[k] + carry
    if (!mine.length) { carry = need; continue }
    carry = 0
    const each = Math.floor(need / mine.length)
    mine.forEach((d, i) => out.push({ seq: 0, due_date: d.date, installment_deadline: dl[k], amount: i === mine.length - 1 ? Math.round(need - each * (mine.length - 1)) : each }))
  }
  // Fix rounding so the total equals the target
  const diff = Math.round(opts.target) - out.reduce((s, p) => s + p.amount, 0)
  if (out.length) out[out.length - 1].amount += diff
  // a due date with a 0 share (NJ $50M+ September) has no payment
  return out.filter((p) => p.amount > 0).map((p, i) => ({ ...p, seq: i + 1 }))
}

// Penalty avoided by paying on schedule instead of everything at the return due date (simple interest, approximate)
export function penaltySavings(payments: { due_date: string; amount: number }[], schedule: Schedule, year: number, ratePct: number) {
  const end = new Date(yearEndDue(schedule, year) + 'T00:00:00Z').getTime()
  return Math.round(payments.reduce((s, p) => {
    const days = Math.max(0, (end - new Date(p.due_date + 'T00:00:00Z').getTime()) / 86_400_000)
    return s + p.amount * (ratePct / 100) * (days / 365)
  }, 0))
}

// ---------- The plan window's schedule: missed due dates, months after the last due date, added payments ----------
export type PlanRowOut = PlannedPayment & { kind: 'normal' | 'catchup' | 'late' | 'added'; missedFor?: string[] }

export function planSchedule(o: {
  schedule: Schedule; year: number; frequency: 'quarterly' | 'monthly'; payDay: number; target: number; shares: number[]
  startMonth: string; endMonth: string; today: string; catchUp: boolean; added: { date: string; amount: number }[]
}): { payments: PlanRowOut[]; missed: number; showMissed: boolean; nextDue: string | null } {
  const dl = deadlines(o.schedule, o.year)
  const idx = (d: string) => { const k = dl.findIndex((x) => d <= x); return k < 0 ? 4 : k }
  const target = Math.round(o.target)
  // all due dates passed: everything is late, spread evenly; no "missed" line
  const allLate = o.today > dl[3]
  const missedK = dl.map((_, k) => k).filter((k) => dl[k] < o.today && o.shares[k] > 0)
  const missed = allLate ? 0 : Math.round(target * missedK.reduce((s, k) => s + o.shares[k], 0))
  const showMissed = missed > 0
  // the missed amount is paid with the next due date
  const nextDue = dl.find((x) => x >= o.today) ?? null

  // payment dates from today on
  let dates: string[] = []
  if (o.frequency === 'quarterly') {
    dates = dl.map((d) => { const [y, m] = d.split('-').map(Number); const want = iso(mk(y, m, o.payDay)); return nextBusinessDay(want > d ? d : want) })
  } else {
    const [sy, sm] = o.startMonth.split('-').map(Number), [ey, em] = o.endMonth.split('-').map(Number)
    for (let y = sy, m = sm; y < ey || (y === ey && m <= em); m === 12 ? (y++, m = 1) : m++) dates.push(nextBusinessDay(iso(mk(y, m, o.payDay))))
  }
  dates = [...new Set(dates.filter((d) => d >= o.today))].sort()

  const out: { date: string; amount: number; kind: PlanRowOut['kind']; missedFor?: string[] }[] = []
  let rest = target
  // checked: everything is paid in full with the next due date, nothing after it
  if (showMissed && o.catchUp) {
    out.push({ date: nextDue!, amount: target, kind: 'catchup', missedFor: missedK.map((k) => dl[k]) })
    rest = 0
  }
  if (dates.length && rest > 0) {
    const even = allLate || (showMissed && !o.catchUp)
    if (even) {
      const each = Math.floor(rest / dates.length)
      dates.forEach((d, i) => out.push({ date: d, amount: i === dates.length - 1 ? rest - each * (dates.length - 1) : each, kind: idx(d) === 4 ? 'late' : 'normal' }))
    } else {
      // each due date still gets its share by then; payments after the last due date only carry what's left
      const sh = o.shares.map((s, k) => (missedK.includes(k) ? 0 : s))
      const tot = sh.reduce((a, b) => a + b, 0) || 1
      const hasLate = dates.some((d) => idx(d) === 4)
      if (o.frequency === 'quarterly') {
        let carry = 0
        for (let k = 0; k < 4; k++) {
          const mine = dates.filter((d) => idx(d) === k)
          const need = rest * sh[k] / tot + carry
          if (!mine.length) { carry = need; continue }
          carry = 0
          const each = Math.floor(need / mine.length)
          mine.forEach((d, i) => out.push({ date: d, amount: i === mine.length - 1 ? Math.round(need - each * (mine.length - 1)) : each, kind: 'normal' }))
        }
        if (carry > 0 && out.length) out[out.length - 1].amount += Math.round(carry)
      } else {
        let cum = 0, x = 0
        for (let k = 0; k < 4; k++) {
          cum += rest * sh[k] / tot
          if (k === 3 && hasLate) break
          const n = dates.filter((d) => idx(d) <= k).length
          if (n) x = Math.max(x, cum / n)
        }
        if (hasLate) x = Math.max(x, rest / dates.length)
        x = Math.ceil(x)
        let left = rest
        for (const d of dates) { if (left <= 0) break; const a = Math.min(x, left); out.push({ date: d, amount: a, kind: idx(d) === 4 ? 'late' : 'normal' }); left -= a }
      }
      // rounding: the regular payments add up to the rest exactly
      const reg = out.filter((p) => p.kind !== 'catchup')
      const diff = rest - reg.reduce((s, p) => s + p.amount, 0)
      if (reg.length && diff) reg[reg.length - 1].amount += diff
    }
  }
  // the catch-up and a regular payment on the same day are one payment
  const cu = out.find((p) => p.kind === 'catchup'), same = cu && out.find((p) => p !== cu && p.date === cu.date)
  if (cu && same) { same.amount += cu.amount; same.kind = 'catchup'; same.missedFor = cu.missedFor; out.splice(out.indexOf(cu), 1) }
  for (const a of o.added) if (a.date && a.amount > 0) out.push({ date: a.date, amount: Math.round(a.amount * 100) / 100, kind: 'added' })
  const payments = out.filter((p) => p.amount > 0).sort((a, b) => a.date.localeCompare(b.date) || (a.kind === 'added' ? 1 : -1))
    .map((p, i) => ({ seq: i + 1, due_date: p.date, installment_deadline: dl[Math.min(idx(p.date), 3)], amount: p.amount, kind: p.kind, missedFor: p.missedFor }))
  return { payments, missed, showMissed, nextDue }
}
