import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { AppLayout } from './components/AppLayout';
import { PublicLayout } from './components/PublicLayout';
import { AccountProvider, useAccount } from './lib/account';
import { supabase } from './lib/supabase';
import { useSession } from './lib/useSession';
import { LoginPage } from './pages/LoginPage';
import { SettingsPage } from './pages/SettingsPage';
import { TeamPage } from './pages/TeamPage';
import { WorkspacePage } from './pages/WorkspacePage';

/** Team and Settings need an organisation. This is for navigation only; the database enforces access. */
function MembersOnly() {
  return useAccount().me?.membership ? <Outlet /> : <Navigate to="/" replace />;
}

export function App() {
  const session = useSession();
  if (!supabase) return <PublicLayout><p className="mt-6">Add your Supabase URL and publishable key to .env.local, then restart.</p></PublicLayout>;
  if (session === undefined) return <PublicLayout><p className="mt-6" role="status">Loading…</p></PublicLayout>;
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={session ? <Navigate to="/" replace /> : <PublicLayout><LoginPage /></PublicLayout>} />
        {/* key: a different account never sees the previous account's data */}
        <Route element={session
          ? <AccountProvider key={session.user?.id} session={session}><AppLayout /></AccountProvider>
          : <Navigate to="/login" replace />}>
          <Route index element={<WorkspacePage />} />
          <Route element={<MembersOnly />}>
            <Route path="team" element={<TeamPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
