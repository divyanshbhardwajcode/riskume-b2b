import { useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAccount } from '../lib/account';
import { supabase } from '../lib/supabase';
import { button } from './styles';

const navClass = ({ isActive }: { isActive: boolean }) => (isActive ? 'font-semibold text-blue-700' : 'underline');

export function AppLayout() {
  const { me, loadError, notice, clearNotice, reload } = useAccount();
  const { pathname } = useLocation();
  const previous = useRef(pathname);
  const member = Boolean(me?.membership);

  // A message belongs to the page it was shown on, except when leaving or closing sends you home.
  useEffect(() => {
    if (previous.current !== pathname && pathname !== '/') clearNotice();
    previous.current = pathname;
  }, [pathname, clearNotice]);

  return (
    <div className="min-h-screen md:flex">
      <header className="flex flex-wrap items-center gap-4 border-b border-gray-300 p-4 md:w-56 md:flex-col md:items-start md:border-r md:border-b-0">
        <p className="text-xl font-semibold">Risk-Ume</p>
        <nav aria-label="Main" className="flex flex-wrap gap-4 md:flex-col md:gap-2">
          <NavLink to="/" end className={navClass}>Workspace</NavLink>
          {member && <NavLink to="/jobs" className={navClass}>Jobs</NavLink>}
          {member && <NavLink to="/team" className={navClass}>Team</NavLink>}
          {member && <NavLink to="/settings" className={navClass}>Settings</NavLink>}
        </nav>
        <button className="ml-auto underline md:mt-auto md:ml-0" onClick={() => supabase!.auth.signOut()}>Log out</button>
      </header>
      <main className="w-full max-w-2xl space-y-4 p-4 md:p-6">
        {notice && (
          <p role={notice.kind === 'error' ? 'alert' : 'status'}
            className={`rounded border p-3 ${notice.kind === 'error' ? 'border-red-700 text-red-800' : 'border-green-700 text-green-800'}`}>
            {notice.text}
          </p>
        )}
        {loadError && (
          <div role="alert" className="space-y-2 rounded border border-red-700 p-3 text-red-800">
            <p>{loadError}</p>
            <button className={button} onClick={() => reload()}>Try again</button>
          </div>
        )}
        {me ? <Outlet /> : !loadError && <p role="status">Loading…</p>}
      </main>
    </div>
  );
}
