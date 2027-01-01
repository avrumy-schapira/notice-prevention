export type Role = 'admin' | 'manager' | 'staff'
export type Profile = { id: string; email: string; full_name: string | null; role: Role; is_owner?: boolean }

export type FilingStatus =
  | 'not_started' | 'pulled_flags_open' | 'ready_to_email' | 'emailed_waiting'
  | 'client_confirmed' | 'client_modified_ach' | 'client_modified_method' | 'filed'

export const STATUS_LABEL: Record<FilingStatus, string> = {
  not_started: 'Not started',
  pulled_flags_open: 'Flags open',
  ready_to_email: 'Ready to email',
  emailed_waiting: 'Waiting on client',
  client_confirmed: 'Client confirmed',
  client_modified_ach: 'Client changed bank',
  client_modified_method: 'Client changed method',
  filed: 'Filed',
}

export type Entity = {
  id: string
  name: string
  client_id: string | null
  return_type: string | null
  assigned_preparer: string | null
  karbon_url: string | null
  karbon_status?: string | null
  client_group_id?: string | null
  client_groups: { id?: string; name: string; bulk_email?: boolean } | null
}

export type PaymentLine = {
  id: string
  filing_id: string
  department: string
  tax_type: string
  owner: string | null
  direction: 'due' | 'refund' | null
  amount: number | null
  method: string | null
  payment_date: string | null
  bank_last4: string | null
  bank_type: string | null
  response: 'waiting' | 'confirmed' | 'modified'
  new_method: string | null
  new_last4: string | null
  new_account_type: string | null
  responded_at: string | null
  sent_amount: number | null
  sent_method: string | null
  efile_suppressed: boolean
  efw_on_requested_at: string | null
  date_fix_requested_at: string | null
  date_fix_to?: string | null
  manual_entry?: boolean
  sent_payment_date: string | null
  entered_in_ultratax_at: string | null
  phone_confirmed_at?: string | null
  date_from_due: boolean
  reminder_sent_at: string | null
  confirmation_sent_at: string | null
  client_paid_response: 'paid' | 'not_paid' | null
  manual_payment_needed: boolean
  payment_status: 'pending' | 'verified' | 'manual_paid'
}

export type Filing = {
  id: string
  tax_year: number
  stage: 'extension' | 'return'
  status: FilingStatus
  last_pull_at: string | null
  email_sent_at: string | null
  client_responded_at: string | null
  auto_emails: boolean
  final_pull_at: string | null
  filed_at: string | null
  states_filed: string[] | null
  ultratax_entered_at: string | null
  diagnostics?: string | null
  entities: Entity
  payment_lines: PaymentLine[]
  flags?: { status: string; check_code: string; payment_line_id: string | null; box?: string | null }[]
  box_fix_requests?: { box: string; requested_at?: string }[]
  sign_needed?: boolean
  sign_status?: 'not_sent' | 'preparing' | 'ready' | 'sent' | 'signed' | 'declined' | 'voided' | 'error'
  signed_at?: string | null
  sign_error?: string | null
  client_links?: { created_at: string; expires_at: string; used_at: string | null; cancelled_at: string | null; purpose?: string; opened_at?: string | null; last_opened_at?: string | null; open_count?: number }[]
  sign_signers?: { name: string; signed_at: string | null }[] | null
  bulk_separate?: boolean
}

export const FILING_SELECT =
  'id, tax_year, stage, status, auto_emails, sign_signers, last_pull_at, email_sent_at, client_responded_at, final_pull_at, filed_at, states_filed, ultratax_entered_at, sign_status, signed_at, sign_error, sign_needed, bulk_separate, ' +
  'entities(id, name, client_id, return_type, assigned_preparer, karbon_url, client_group_id, client_groups(id, name, bulk_email)), ' +
  'payment_lines(*), flags(status, check_code, payment_line_id, box), box_fix_requests(box, requested_at), client_links(created_at, expires_at, used_at, cancelled_at, purpose, opened_at, last_opened_at, open_count)'

export const yearPath = (f: Pick<Filing, 'tax_year' | 'stage'> & { entities: { id: string } }) =>
  `/entity/${f.entities.id}/${f.tax_year}/work?stage=${f.stage}`
