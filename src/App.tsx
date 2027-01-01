import { BulkClientPage } from './pages/BulkClientPage'
import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { AuthProvider, useAuth } from './lib/auth'
import { supabase } from './lib/supabase'
import { Layout } from './components/Layout'
import { Loading } from './components/ui'
import { Login } from './pages/Login'
import { ClientsPage } from './pages/ClientsPage'
import { GroupPage } from './pages/GroupPage'
import { EntityPage } from './pages/EntityPage'
import { YearPage } from './pages/YearPage'
import { WorkPage } from './pages/WorkPage'
import { Workload } from './pages/Workload'
import { PendingApprovals } from './pages/PendingApprovals'
import { PaymentConfirmations } from './pages/PaymentConfirmations'
import { UpcomingPayments } from './pages/UpcomingPayments'
import { Settings } from './pages/Settings'
import { ClientPage } from './pages/ClientPage'

// Old /filing/:id links -> year page
function FilingRedirect() {
  const { id } = useParams()
  const [to, setTo] = useState<string | null>(null)
  useEffect(() => {
    supabase.from('filings').select('entity_id, tax_year, stage').eq('id', id!).single()
      .then(({ data }) => setTo(data ? `/entity/${data.entity_id}/${data.tax_year}/work?stage=${data.stage}` : '/clients'))
  }, [id])
  return to ? <Navigate to={to} replace /> : <Loading />
}

function Routed() {
  const { session, profile, loading } = useAuth()
  if (loading) return <div className="p-10"><Loading /></div>
  if (!session) return <Login />
  if (!profile) return <div className="p-10 text-sm text-red-600">Your account isn't set up yet.</div>
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/clients" element={<ClientsPage />} />
        <Route path="/clients/:groupId" element={<GroupPage />} />
        <Route path="/entity/:id" element={<EntityPage />} />
        <Route path="/entity/:id/:year" element={<YearPage />} />
        <Route path="/entity/:id/:year/work" element={<WorkPage />} />
        <Route path="/filing/:id" element={<FilingRedirect />} />
        {(profile.role === 'admin' || profile.role === 'manager') && <Route path="/work" element={<Workload />} />}
        <Route path="/workload" element={<Navigate to="/work" replace />} />
        <Route path="/upcoming" element={<UpcomingPayments />} />
        {profile.is_owner && <Route path="/settings" element={<Settings />} />}
        <Route path="/approvals" element={<PendingApprovals />} />
        <Route path="/payments" element={<PaymentConfirmations />} />
        <Route path="*" element={<Navigate to="/clients" replace />} />
      </Route>
    </Routes>
  )
}

// DocuSign's preparing screen comes back here (in the pop-up): tell the filing page, then close
function DsPrepared() {
  useEffect(() => { try { window.opener?.postMessage('ds-prepared', '*') } catch { /* no opener */ } const t = setTimeout(() => window.close(), 400); return () => clearTimeout(t) }, [])
  return <div className="mx-auto max-w-md p-10 text-center text-sm text-zinc-700"><h1 className="mb-2 text-lg font-semibold text-zinc-900">Done in DocuSign</h1>You can close this window.</div>
}

// a bulk review link (token b_…) opens every filing of the batch
function ClientLink() {
  const { token } = useParams()
  return token?.startsWith('b_') ? <BulkClientPage /> : <ClientPage />
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter basename={location.hostname === 'access.schapiracpa.com' ? '/review' : undefined}>
        <Routes>
          <Route path="/c/:token" element={<ClientLink />} />
          <Route path="/ds-prepared" element={<DsPrepared />} />
          <Route path="/ds-template-done" element={<div className="mx-auto max-w-md p-10 text-center text-sm text-zinc-700"><h1 className="mb-2 text-lg font-semibold text-zinc-900">Template saved</h1>You can close this tab and go back to the filing.</div>} />
          <Route path="/ds-consent" element={<div className="mx-auto max-w-md p-10 text-center text-sm text-zinc-700"><h1 className="mb-2 text-lg font-semibold text-zinc-900">DocuSign is connected</h1>You can close this page.</div>} />
          <Route path="*" element={<Routed />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
