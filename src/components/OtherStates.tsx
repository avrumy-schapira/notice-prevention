import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import type { PaymentLine } from '../lib/types'
import { Badge, Button, Card, Table, Td, Tr, control } from './ui'
import { Field, Modal, inputCls } from './Modal'

// States the agent doesn't read (pull "otherStates", e.g. CA, CT): enter the payment by hand, or mark nothing due
export type OtherState = { state: string; status: 'pending' | 'manual' | 'nothing_due'; gone_at: string | null }
type Bank = { id: string; label: string | null; bank_name: string | null; account_type: string; last4: string }

export function OtherStates({ filingId, entityId, rows, lines, isAdmin, onChanged }: {
  filingId: string; entityId: string; rows: OtherState[]; lines: PaymentLine[]; isAdmin: boolean; onChanged: () => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  if (!rows.length) return null
  const act = async (state: string, action: string, ask?: string) => {
    if (ask && !confirm(ask)) return
    const { error } = await supabase.rpc('set_other_state', { p_filing: filingId, p_state: state, p_action: action })
    if (error) return alert(error.message)
    onChanged()
  }
  return (
    <>
      {open && <ManualPayment filingId={filingId} entityId={entityId} state={open} line={lines.find((l) => l.department === open && l.manual_entry)} onClose={() => setOpen(null)} onSaved={onChanged} />}
      <Card className="mt-3">
        <Table cols={[['Other states'], ['', '420px', 'right']]}>
          {rows.map((s) => (
            <Tr key={s.state}>
              <Td>
                <div className={`font-medium ${s.status === 'nothing_due' ? 'text-zinc-400' : ''}`}>{s.state}</div>
                <div className="text-xs text-zinc-500">
                  {s.gone_at ? <span className="text-red-600">No longer in the states filed in UltraTax</span>
                    : s.status === 'pending' ? 'Added in UltraTax, not checked by the agent'
                      : s.status === 'manual' ? 'Payment entered by hand (in Payments above)' : 'Nothing due'}
                </div>
              </Td>
              <Td right>
                {isAdmin && (
                  <div className="flex justify-end gap-2">
                    {s.gone_at && <Button onClick={() => act(s.state, 'remove', `Remove ${s.state} from this return?${s.status === 'manual' ? ' Its manual payment is deleted too.' : ''}`)}>Remove</Button>}
                    {!s.gone_at && s.status === 'pending' && <><Button onClick={() => setOpen(s.state)}>Enter payment manually</Button><Button onClick={() => act(s.state, 'nothing_due')}>Nothing due</Button></>}
                    {!s.gone_at && s.status === 'manual' && <><Button onClick={() => setOpen(s.state)}>Edit payment</Button><Button onClick={() => act(s.state, 'nothing_due', `Mark ${s.state} nothing due? The payment you entered is deleted.`)}>Nothing due</Button></>}
                    {!s.gone_at && s.status === 'nothing_due' && <><Badge>Nothing due</Badge><Button variant="ghost" onClick={() => act(s.state, 'undo')}>Undo</Button></>}
                  </div>
                )}
              </Td>
            </Tr>
          ))}
        </Table>
      </Card>
    </>
  )
}

function ManualPayment({ filingId, entityId, state, line, onClose, onSaved }: {
  filingId: string; entityId: string; state: string; line?: PaymentLine; onClose: () => void; onSaved: () => void
}) {
  const [amount, setAmount] = useState(line?.amount != null ? String(line.amount) : '')
  const [day, setDay] = useState(line?.payment_date ?? '')
  const [method, setMethod] = useState<'efw' | 'credit_card' | 'check'>((line?.method as 'efw' | 'credit_card' | 'check') ?? 'efw')
  const [banks, setBanks] = useState<Bank[]>([])
  const [bank, setBank] = useState('')
  const [adding, setAdding] = useState(false)
  const [nb, setNb] = useState({ routing: '', account: '', type: 'checking' })
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    supabase.from('bank_accounts').select('id, label, bank_name, account_type, last4').eq('entity_id', entityId).is('retired_at', null).order('last_used_at', { ascending: false, nullsFirst: false })
      .then(({ data }) => {
        const b = (data as Bank[]) ?? []
        setBanks(b)
        setBank(b.find((x) => x.last4 === line?.bank_last4)?.id ?? b[0]?.id ?? '')
        if (!b.length) setAdding(true)
      })
  }, [entityId, line?.bank_last4])
  const save = async () => {
    setErr(null); setBusy(true)
    let bankId: string | null = method === 'efw' ? bank : null
    if (method === 'efw' && adding) {
      const { data, error } = await supabase.rpc('save_bank_account', { p_entity: entityId, p_label: null, p_bank_name: null, p_routing: nb.routing.trim(), p_account: nb.account.trim(), p_type: nb.type })
      if (error) { setBusy(false); return setErr(error.message) }
      bankId = data as string
    }
    const { error } = await supabase.rpc('save_manual_payment', { p_filing: filingId, p_state: state, p_amount: Number(amount.replace(/[$,]/g, '')), p_date: day || null, p_method: method, p_bank: bankId })
    setBusy(false)
    if (error) return setErr(error.message)
    onSaved(); onClose()
  }
  const label = (b: Bank) => `${b.label ?? b.bank_name ?? (b.account_type === 'savings' ? 'Savings' : 'Checking')} ••••${b.last4}`
  return (
    <Modal title={`${state} payment`} onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label="Amount"><input className={inputCls} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></Field>
          <Field label="Date"><input type="date" className={inputCls} value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        </div>
        <Field label="Method">
          <div className="flex gap-2">
            {([['efw', 'Direct debit'], ['credit_card', 'Credit card'], ['check', 'Check']] as const).map(([k, t]) => (
              <button key={k} type="button" onClick={() => setMethod(k)} className={`h-9 flex-1 rounded-lg border text-sm font-medium ${method === k ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 hover:bg-zinc-50'}`}>{t}</button>
            ))}
          </div>
        </Field>
        {method === 'efw' && (adding ? (
          <div className="space-y-3 rounded-lg border border-zinc-200 p-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Routing"><input className={inputCls} inputMode="numeric" maxLength={9} value={nb.routing} onChange={(e) => setNb({ ...nb, routing: e.target.value.replace(/\D/g, '') })} /></Field>
              <Field label="Account"><input className={inputCls} inputMode="numeric" maxLength={17} value={nb.account} onChange={(e) => setNb({ ...nb, account: e.target.value.replace(/\D/g, '') })} /></Field>
            </div>
            <select className={`${control} w-full`} value={nb.type} onChange={(e) => setNb({ ...nb, type: e.target.value })}><option value="checking">Checking</option><option value="savings">Savings</option></select>
            {banks.length > 0 && <button type="button" onClick={() => setAdding(false)} className="text-xs text-zinc-500 hover:text-zinc-900">Use one of the client’s banks</button>}
          </div>
        ) : (
          <Field label="Bank account">
            <select className={`${control} w-full`} value={bank} onChange={(e) => setBank(e.target.value)}>{banks.map((b) => <option key={b.id} value={b.id}>{label(b)}</option>)}</select>
            <button type="button" onClick={() => setAdding(true)} className="mt-1.5 text-xs text-zinc-500 hover:text-zinc-900">+ Add a bank</button>
          </Field>
        ))}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={save}>Save</Button></div>
      </div>
    </Modal>
  )
}
