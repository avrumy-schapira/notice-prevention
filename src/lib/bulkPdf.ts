// The payments summary attached to a bulk review email: one section per entity with its payments.
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'

export type BulkPdfLine = { department: string; owner?: string | null; direction: string | null; amount: number | null; method: string | null; bank_last4: string | null; payment_date: string | null }
export type BulkPdfEntity = { name: string; label: string; lines: BulkPdfLine[] }

const AUTH: Record<string, string> = { IRS: 'IRS', NYS: 'New York State', NYC: 'New York City', NJ: 'New Jersey' }
const money = (n: number) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (d: string | null) => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : 'When filed'
const INK: [number, number, number] = [24, 24, 27]
const GREY: [number, number, number] = [113, 113, 122]

export function bulkPdf(group: string, year: number, ents: BulkPdfEntity[]) {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const M = 54
  doc.setFont('times', 'bold').setFontSize(12).setTextColor(...INK).text('Schapira CPA, P.C.', M, 60)
  doc.setFont('times', 'bold').setFontSize(20).text(group, M, 96)
  doc.setFont('times', 'normal').setFontSize(11).setTextColor(...GREY)
    .text(`${year} tax payments · ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}`, M, 114)
  let y = 140
  for (const e of ents) {
    if (y > 680) { doc.addPage(); y = 60 }
    doc.setFont('times', 'bold').setFontSize(13).setTextColor(...INK).text(e.name, M, y)
    doc.setFont('times', 'normal').setFontSize(11).setTextColor(...GREY).text(`  ·  ${e.label}`, M + doc.getTextWidth(e.name) + 2, y)
    const body = e.lines.length ? e.lines.map((l) => [
      (l.direction === 'refund' ? 'Refund from ' : '') + (AUTH[l.department] ?? l.department),
      l.direction === 'refund' ? '' : l.method === 'efw' ? day(l.payment_date) : l.payment_date ? `by ${day(l.payment_date)}` : '',
      l.direction === 'refund' ? (l.bank_last4 ? `Deposit to ••${l.bank_last4}` : 'Paper check') : l.method === 'efw' ? `Direct debit ••${l.bank_last4 ?? '—'}` : 'You pay this one',
      money(Number(l.amount ?? 0)),
    ]) : [['No payments', '', '', '']]
    autoTable(doc, {
      startY: y + 8, margin: { left: M, right: M }, head: [['Pay to', 'Date', 'From', 'Amount']], body,
      styles: { font: 'times', fontSize: 10.5, textColor: INK, cellPadding: { top: 5, bottom: 5, left: 0, right: 6 }, lineWidth: 0 },
      headStyles: { fontStyle: 'normal', textColor: GREY, fontSize: 9, fillColor: [255, 255, 255] },
      columnStyles: { 0: { cellWidth: 170 }, 1: { cellWidth: 110 }, 2: { cellWidth: 140 }, 3: { halign: 'right', fontStyle: 'bold' } },
      theme: 'plain',
    })
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 26
  }
  return doc.output('datauristring').split(',')[1]
}
