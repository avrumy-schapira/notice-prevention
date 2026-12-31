// Client PDF of a year's estimated payment plans.
// Same payments and wording as the plan email (send-email buildPlanReport): missed and skipped payments are left out.
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'

type Pay = { due_date: string; amount: number; status: string; who_pays: string }
export type PdfPlan = { department: string; tax_year: number; frequency: string; target_amount: number; who_pays: string
  bank_accounts?: { last4: string } | null; plan_payments: Pay[] }

// the tax authority as the client sees it (same names as the email)
export const AUTHORITY: Record<string, string> = { IRS: 'IRS', NY: 'New York State', NJ: 'New Jersey', NYS: 'New York State', NYC: 'New York City',
  'NJ CBT': 'New Jersey', 'NJ NR': 'New Jersey (nonresident tax)', 'NYC UBT': 'New York City (UBT)', 'PTET NY': 'New York State (PTET)', 'BAIT NJ': 'New Jersey (BAIT)' }
export const authority = (d: string) => AUTHORITY[d] ?? d
export const DIRECT = 'Direct debit'
export const BY_CLIENT = 'Paid by client'
// who makes each payment is set per payment: ours is a direct debit (account shown when one is on file)
export const methodOf = (p: { who_pays: string }, bank: { last4: string } | null | undefined) => p.who_pays === 'richelle' ? `${DIRECT}${bank ? `, acct. ${bank.last4}` : ''}` : BY_CLIENT

const money = (n: number) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

const INK: [number, number, number] = [24, 24, 27]
const GREY: [number, number, number] = [113, 113, 122]
const LINE: [number, number, number] = [228, 228, 231]
const NAVY: [number, number, number] = [31, 58, 95]
const SOFT: [number, number, number] = [246, 247, 249]

export function planPdf(client: string, year: number, plans: PdfPlan[], savings?: number, asBase64 = false) {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 54

  // letterhead band
  doc.setFillColor(...NAVY).rect(0, 0, W, 64, 'F')
  doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(255, 255, 255).text('Schapira CPA, P.C.', M, 39)
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(214, 222, 235)
    .text(`Prepared ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`, W - M, 39, { align: 'right' })

  doc.setFont('helvetica', 'bold').setFontSize(20).setTextColor(...INK).text(`${year} Estimated Tax Payment Plan`, M, 108)
  doc.setFont('helvetica', 'normal').setFontSize(11.5).setTextColor(...GREY).text(client, M, 128)

  const all = plans.flatMap((pl) => pl.plan_payments.filter((p) => p.status !== 'missed' && p.status !== 'skipped').map((p) => ({ p, pl })))
    .sort((a, b) => a.p.due_date.localeCompare(b.p.due_date))
  const total = all.reduce((s, x) => s + Number(x.p.amount), 0)
  // next payment date: everything due that day together
  const nextDay = all.find((x) => x.p.due_date >= todayIso())?.p.due_date
  const nextAmt = all.filter((x) => x.p.due_date === nextDay).reduce((t, x) => t + Number(x.p.amount), 0)

  // summary boxes
  const boxes: [string, string, string?][] = [
    ['Total for the year', money(total)],
    ['Number of payments', String(all.length)],
    ['Next payment', nextDay ? day(nextDay) : '—', nextDay ? money(nextAmt) : undefined],
  ]
  if (savings && savings > 0) boxes.push(['Penalties avoided', money(savings), 'by paying on schedule'])
  const bw = (W - 2 * M - (boxes.length - 1) * 10) / boxes.length
  boxes.forEach(([l, v, sub], i) => {
    const x = M + i * (bw + 10)
    doc.setFillColor(...SOFT).setDrawColor(...LINE).roundedRect(x, 148, bw, 62, 6, 6, 'FD')
    doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...GREY).text(l, x + 12, 166)
    doc.setFont('helvetica', 'bold').setFontSize(13.5).setTextColor(...INK).text(v, x + 12, 186)
    if (sub) doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...GREY).text(sub, x + 12, 200)
  })

  const tableStyle = {
    styles: { font: 'helvetica', fontSize: 9.5, cellPadding: { top: 7, bottom: 7, left: 8, right: 8 }, textColor: INK, lineColor: LINE, lineWidth: { bottom: 0.5 } },
    headStyles: { fillColor: [255, 255, 255] as [number, number, number], textColor: GREY, fontStyle: 'normal' as const, fontSize: 8.5, lineWidth: { bottom: 0.8 } },
    alternateRowStyles: { fillColor: [252, 252, 253] as [number, number, number] },
  }
  const heading = (t: string, y: number) => { doc.setFont('helvetica', 'bold').setFontSize(12).setTextColor(...INK).text(t, M, y) }
  const lastY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY

  // payment schedule
  heading('Payment schedule', 238)
  autoTable(doc, {
    startY: 248, margin: { left: M, right: M, bottom: 70 },
    head: [['Date', 'Tax authority', 'Amount', 'Payment method']],
    body: all.map(({ p, pl }) => [day(p.due_date), authority(pl.department), money(p.amount), methodOf(p, pl.bank_accounts)]),
    foot: [['Total', '', money(total), '']],
    ...tableStyle,
    footStyles: { fillColor: SOFT, textColor: INK, fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 92 }, 2: { halign: 'right', cellWidth: 96 } },
    didParseCell: (d) => { if (d.column.index === 2 && d.section !== 'body') d.cell.styles.halign = 'right' },
  })

  // by tax authority
  const byAuth = new Map<string, { n: number; total: number; method: string }>()
  for (const { p, pl } of all) {
    const k = authority(pl.department)
    const r = byAuth.get(k) ?? { n: 0, total: 0, method: methodOf(p, pl.bank_accounts) }
    r.n += 1; r.total += Number(p.amount); byAuth.set(k, r)
  }
  let y = lastY() + 30
  if (y > H - 200) { doc.addPage(); y = 70 }
  heading('By tax authority', y)
  autoTable(doc, {
    startY: y + 10, margin: { left: M, right: M, bottom: 70 },
    head: [['Tax authority', 'Payments', 'Payment method', 'Total']],
    body: [...byAuth].map(([k, r]) => [k, String(r.n), r.method, money(r.total)]),
    ...tableStyle,
    columnStyles: { 1: { cellWidth: 70 }, 3: { halign: 'right', cellWidth: 96 } },
    didParseCell: (d) => { if (d.column.index === 3 && d.section === 'head') d.cell.styles.halign = 'right' },
  })

  // how the payments are made
  const notes: string[] = []
  if (all.some(({ p, pl }) => methodOf(p, pl.bank_accounts) !== BY_CLIENT)) notes.push('Direct debit: our office submits the payment electronically from your account on the date shown. Please make sure the funds are available.')
  if (all.some(({ p, pl }) => methodOf(p, pl.bank_accounts) === BY_CLIENT)) notes.push('Paid by client: please submit the payment on or before the date shown and send us a copy of the confirmation.')
  if (notes.length) {
    y = lastY() + 26
    const lines = notes.map((n) => doc.setFontSize(9.5).splitTextToSize(n, W - 2 * M - 28) as string[])
    const h = 34 + lines.reduce((s, l) => s + l.length * 13 + 6, 0)
    if (y + h > H - 70) { doc.addPage(); y = 70 }
    doc.setFillColor(...SOFT).setDrawColor(...LINE).roundedRect(M, y, W - 2 * M, h, 6, 6, 'FD')
    doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(...INK).text('How the payments are made', M + 14, y + 20)
    let ly = y + 38
    doc.setFont('helvetica', 'normal').setFontSize(9.5).setTextColor(...INK)
    for (const l of lines) { doc.text(l, M + 14, ly); ly += l.length * 13 + 6 }
  }

  // footer on every page
  const n = doc.getNumberOfPages()
  for (let i = 1; i <= n; i++) {
    doc.setPage(i)
    doc.setDrawColor(...LINE).line(M, H - 52, W - M, H - 52)
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...GREY)
      .text('A payment due on a weekend or holiday is made on the next business day.', M, H - 36)
      .text(`Page ${i} of ${n}`, W - M, H - 36, { align: 'right' })
  }
  const name = `${client.replace(/[^\w\- ]+/g, ' ').replace(/\s+/g, ' ').trim()} - ${year} estimated tax payment plan.pdf`
  if (asBase64) return { name, base64: doc.output('datauristring').split(',')[1] }
  doc.save(name)
  return null
}
