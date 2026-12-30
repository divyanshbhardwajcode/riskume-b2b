import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './components/AppLayout';
import { PublicLayout } from './components/PublicLayout';
import { supabase } from './lib/supabase';
import { useSession } from './lib/useSession';
import { LoginPage } from './pages/LoginPage';
import { WorkspacePage } from './pages/WorkspacePage';

export function App() {
  const session = useSession();
  if (!supabase) return <PublicLayout><p className="mt-6">Add your Supabase URL and publishable key to .env.local, then restart.</p></PublicLayout>;
  if (session === undefined) return <PublicLayout><p className="mt-6" role="status">Loading…</p></PublicLayout>;
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={session ? <Navigate to="/" replace /> : <PublicLayout><LoginPage /></PublicLayout>} />
        <Route element={session ? <AppLayout /> : <Navigate to="/login" replace />}>
          {/* key: a different account never sees the previous account's data */}
          <Route index element={session && <WorkspacePage key={session.user?.id} session={session} />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
