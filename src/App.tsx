import type { Session } from '@supabase/supabase-js';
import { createContext, useContext, useState } from 'react';
import { createBrowserRouter, createRoutesFromElements, Navigate, Outlet, Route, RouterProvider } from 'react-router-dom';
import { AppLayout } from './components/AppLayout';
import { PublicLayout } from './components/PublicLayout';
import { AccountProvider, useAccount } from './lib/account';
import { supabase } from './lib/supabase';
import { useSession } from './lib/useSession';
import { JobPage, NewJobPage } from './pages/JobPage';
import { JobsPage } from './pages/JobsPage';
import { LoginPage } from './pages/LoginPage';
import { SettingsPage } from './pages/SettingsPage';
import { TeamPage } from './pages/TeamPage';
import { WorkspacePage } from './pages/WorkspacePage';

const SessionContext = createContext<Session | null>(null);

/** Jobs, Team and Settings need an organisation. This is for navigation only; the database enforces access. */
function MembersOnly() {
  return useAccount().me?.membership ? <Outlet /> : <Navigate to="/" replace />;
}

function ProtectedShell() {
  const session = useContext(SessionContext)!;
  return (
    /* key: a different account never sees the previous account's data */
    <AccountProvider key={session.user?.id} session={session}>
      <AppLayout />
    </AccountProvider>
  );
}

function AppRouter({ signedIn }: { signedIn: boolean }) {
  // Data Router enables React Router's useBlocker so sidebar links and browser back/forward
  // are protected when a job form has unsaved edits. Keeping the router instance stable per
  // sign-in state/account ensures token refreshes never reset navigation.
  const [router] = useState(() => createBrowserRouter(
    createRoutesFromElements(
      <>
        <Route path="/login" element={signedIn ? <Navigate to="/" replace /> : <PublicLayout><LoginPage /></PublicLayout>} />
        <Route element={signedIn ? <ProtectedShell /> : <Navigate to="/login" replace />}>
          <Route index element={<WorkspacePage />} />
          <Route element={<MembersOnly />}>
            <Route path="jobs" element={<JobsPage />} />
            <Route path="jobs/new" element={<NewJobPage />} />
            <Route path="jobs/:id" element={<JobPage />} />
            <Route path="team" element={<TeamPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </>,
    ),
  ));
  return <RouterProvider router={router} />;
}

export function App() {
  const session = useSession();
  if (!supabase) return <PublicLayout><p className="mt-6">Add your Supabase URL and publishable key to .env.local, then restart.</p></PublicLayout>;
  if (session === undefined) return <PublicLayout><p className="mt-6" role="status">Loading…</p></PublicLayout>;
  const key = session ? `in:${session.user?.id ?? 'user'}` : 'out';
  return (
    <SessionContext.Provider value={session}>
      <AppRouter key={key} signedIn={Boolean(session)} />
    </SessionContext.Provider>
  );
}
