import { NavLink, Outlet } from 'react-router-dom';
import { supabase } from '../lib/supabase';

export function AppLayout() {
  return (
    <div className="min-h-screen md:flex">
      <header className="flex flex-wrap items-center gap-4 border-b border-gray-300 p-4 md:w-56 md:flex-col md:items-start md:border-r md:border-b-0">
        <p className="text-xl font-semibold">Risk-Ume</p>
        <nav aria-label="Main">
          <NavLink to="/" end className={({ isActive }) => (isActive ? 'font-semibold text-blue-700' : 'underline')}>Workspace</NavLink>
        </nav>
        <button className="ml-auto underline md:mt-auto md:ml-0" onClick={() => supabase!.auth.signOut()}>Log out</button>
      </header>
      <main className="w-full max-w-2xl p-6">
        <Outlet />
      </main>
    </div>
  );
}
