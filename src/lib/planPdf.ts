// Client PDF of a year's estimated payment plans: every payment by date, then one section per department.
// Same payments and wording as the plan email (send-email buildPlanReport): missed and skipped payments are left out.
import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { deptLabel } from './plans'

type Pay = { due_date: string; amount: number; status: string; who_pays: string }
export type PdfPlan = { department: string; tax_year: number; frequency: string; target_amount: number; who_pays: string
  bank_accounts?: { last4: string } | null; plan_payments: Pay[] }

const money = (n: number) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const how = (p: Pay, plan: PdfPlan) => p.who_pays === 'richelle' && plan.bank_accounts ? `Direct debit, account ending ${plan.bank_accounts.last4}` : 'You pay'

export function planPdf(client: string, year: number, plans: PdfPlan[], savings?: number, asBase64 = false) {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const M = 54
  const ink: [number, number, number] = [24, 24, 27]
  const grey: [number, number, number] = [113, 113, 122]

  doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(...ink).text('Schapira CPA, P.C.', M, 60)
  doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...grey)
    .text(`Prepared ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`, W - M, 60, { align: 'right' })
  doc.setDrawColor(228, 228, 231).line(M, 72, W - M, 72)
  doc.setFont('helvetica', 'bold').setFontSize(18).setTextColor(...ink).text(`${year} Estimated Tax Payments`, M, 108)
  doc.setFont('helvetica', 'normal').setFontSize(11).setTextColor(...grey).text(client, M, 128)

  const all = plans.flatMap((pl) => pl.plan_payments.filter((p) => p.status !== 'missed' && p.status !== 'skipped').map((p) => ({ p, pl })))
    .sort((a, b) => a.p.due_date.localeCompare(b.p.due_date))
  const total = all.reduce((s, x) => s + Number(x.p.amount), 0)

  // summary boxes
  const boxes: [string, string][] = [['Total for the year', money(total)], ['Payments', String(all.length)], ['Departments', String(plans.length)]]
  if (savings && savings > 0) boxes.push(['Penalties avoided', money(savings)])
  const bw = (W - 2 * M - (boxes.length - 1) * 10) / boxes.length
  boxes.forEach(([l, v], i) => {
    const x = M + i * (bw + 10)
    doc.setFillColor(244, 244, 245).roundedRect(x, 146, bw, 50, 6, 6, 'F')
    doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...grey).text(l, x + 12, 164)
    doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(...ink).text(v, x + 12, 184)
  })

  // every payment by date
  autoTable(doc, {
    startY: 216, margin: { left: M, right: M },
    head: [['Date', 'Paid to', 'Amount', 'How']],
    body: all.map(({ p, pl }) => [day(p.due_date), deptLabel(pl.department), money(p.amount), how(p, pl)]),
    foot: [['Total', '', money(total), '']],
    styles: { font: 'helvetica', fontSize: 9.5, cellPadding: 6, textColor: ink, lineColor: [228, 228, 231], lineWidth: { bottom: 0.5 } },
    headStyles: { fillColor: [255, 255, 255], textColor: grey, fontStyle: 'normal', lineWidth: { bottom: 0.8 } },
    footStyles: { fillColor: [244, 244, 245], textColor: ink, fontStyle: 'bold' },
    columnStyles: { 0: { cellWidth: 90 }, 2: { halign: 'right', cellWidth: 90 } },
    didParseCell: (d) => { if (d.column.index === 2 && d.section !== 'body') d.cell.styles.halign = 'right' },
  })

  // by department
  let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 28
  doc.setFont('helvetica', 'bold').setFontSize(12).setTextColor(...ink)
  if (y > 680) { doc.addPage(); y = 60 }
  doc.text('By department', M, y)
  autoTable(doc, {
    startY: y + 10, margin: { left: M, right: M },
    head: [['Department', 'Schedule', 'Paid from', 'Total']],
    body: plans.map((pl) => [deptLabel(pl.department), pl.frequency === 'monthly' ? 'Monthly' : 'Quarterly',
      pl.bank_accounts ? `Account ending ${pl.bank_accounts.last4}` : 'You pay', money(pl.target_amount)]),
    styles: { font: 'helvetica', fontSize: 9.5, cellPadding: 6, textColor: ink, lineColor: [228, 228, 231], lineWidth: { bottom: 0.5 } },
    headStyles: { fillColor: [255, 255, 255], textColor: grey, fontStyle: 'normal', lineWidth: { bottom: 0.8 } },
    columnStyles: { 3: { halign: 'right', cellWidth: 90 } },
    didParseCell: (d) => { if (d.column.index === 3 && d.section === 'head') d.cell.styles.halign = 'right' },
  })

  // footer on every page
  const n = doc.getNumberOfPages()
  for (let i = 1; i <= n; i++) {
    doc.setPage(i)
    const h = doc.internal.pageSize.getHeight()
    doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(...grey)
      .text('Payments due on a weekend or holiday are moved to the next business day. Please make sure the funds are in the account before each direct debit.', M, h - 36, { maxWidth: W - 2 * M - 40 })
      .text(`${i} / ${n}`, W - M, h - 36, { align: 'right' })
  }
  const name = `${client.replace(/[^\w\- ]+/g, ' ').replace(/\s+/g, ' ').trim()} - ${year} estimated payments.pdf`
  if (asBase64) return { name, base64: doc.output('datauristring').split(',')[1] }
  doc.save(name)
  return null
}
