import type { Session } from '@supabase/supabase-js';
import { type FormEvent, useEffect, useState } from 'react';
import { supabase } from './lib/supabase';

const field = 'mt-1 block w-full rounded border border-gray-400 p-2';
const button = 'rounded bg-blue-700 px-4 py-2 text-white disabled:opacity-50';

function AuthForm() {
  const [signUp, setSignUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const { email, password, name, company } = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setMessage('');
    const { data, error } = signUp
      ? await supabase!.auth.signUp({ email, password, options: { data: { role: 'recruiter', name, company } } })
      : await supabase!.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) setMessage(error.message);
    else if (!data.session) setMessage('Check your email to confirm your account, then log in.');
  }

  return (
    <form onSubmit={submit} className="mt-6 space-y-4">
      <h2 className="text-lg font-semibold">{signUp ? 'Create a recruiter account' : 'Recruiter log in'}</h2>
      {signUp && (
        <>
          <label className="block">Your name<input name="name" required className={field} /></label>
          <label className="block">Company<input name="company" required className={field} /></label>
        </>
      )}
      <label className="block">Email<input name="email" type="email" required className={field} /></label>
      <label className="block">Password<input name="password" type="password" minLength={8} required className={field} /></label>
      <button disabled={busy} className={button}>{signUp ? 'Create account' : 'Log in'}</button>
      <button type="button" className="ml-4 underline" onClick={() => { setSignUp(!signUp); setMessage(''); }}>
        {signUp ? 'I have an account' : 'Create an account'}
      </button>
      <p role="status">{message}</p>
    </form>
  );
}

type Me = {
  userId: string;
  membership: { name: string; role: string; organisations: { name: string } } | null;
  invitations: { id: string; organisation: string }[];
  sent: { id: string; email: string }[];
};
type Member = { user_id: string; name: string; email: string; role: string };

function Home({ session }: { session: Session }) {
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [note, setNote] = useState('');
  const [version, setVersion] = useState(0);

  async function api(path: string, method = 'GET', body?: unknown) {
    const r = await fetch(`/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error);
    return json;
  }
  async function act(path: string, method: string, body?: unknown) {
    setNote('');
    try {
      await api(path, method, body);
      setNote('Done.');
    } catch (e) {
      setNote((e as Error).message);
    }
    setVersion((v) => v + 1);
  }
  function send(e: FormEvent<HTMLFormElement>, path: string, method: string) {
    e.preventDefault();
    act(path, method, Object.fromEntries(new FormData(e.currentTarget)));
    e.currentTarget.reset();
  }

  useEffect(() => {
    (async () => {
      const next: Me = await api('/me');
      setMe(next);
      setMembers(next.membership ? (await api('/organisation/members')).data : []);
    })().catch((e) => setNote(e.message));
  }, [session.access_token, version]);

  const m = me?.membership;
  const owner = m?.role === 'owner';
  return (
    <div className="mt-6 space-y-4">
      <p>{!me ? 'Loading…' : m ? `Signed in as ${m.name}, ${m.role} at ${m.organisations.name}.` : 'You are not in an organisation.'}</p>
      <p role="status">{note}</p>
      {me?.invitations.map((i) => (
        <div key={i.id} className="rounded border border-gray-400 p-3">
          <p>{i.organisation} invited you to join.{m && ' Accepting means leaving your current organisation. If you own it and it has no jobs or members, it is deleted.'}</p>
          <button className={button} onClick={() => act(`/organisation/invitations/${i.id}/accept`, 'POST', { leaveCurrent: Boolean(m) })}>{m ? 'Leave and join' : 'Join'}</button>
        </div>
      ))}
      {me && !m && (
        <form onSubmit={(e) => send(e, '/organisation', 'POST')} className="space-y-2">
          <label className="block">New organisation name<input name="name" required maxLength={200} className={field} /></label>
          <button className={button}>Create organisation</button>
        </form>
      )}
      {members.map((p) => (
        <p key={p.user_id}>
          {p.name || p.email} ({p.email}), {p.role}
          {owner && p.role !== 'owner' && (
            <>
              <button className="ml-2 underline" onClick={() => confirm(`Make ${p.email} the owner? You will become a recruiter.`) && act('/organisation/transfer', 'POST', { userId: p.user_id })}>Make owner</button>
              <button className="ml-2 underline" onClick={() => confirm(`Remove ${p.email}?`) && act(`/organisation/members/${p.user_id}`, 'DELETE')}>Remove</button>
            </>
          )}
        </p>
      ))}
      {owner && (
        <>
          {me!.sent.map((i) => (
            <p key={i.id}>Invited: {i.email}<button className="ml-2 underline" onClick={() => act(`/organisation/invitations/${i.id}`, 'DELETE')}>Revoke</button></p>
          ))}
          <form onSubmit={(e) => send(e, '/organisation/invitations', 'POST')} className="space-y-2">
            <label className="block">Invite a recruiter by email (lasts 7 days)<input name="email" type="email" required maxLength={254} className={field} /></label>
            <button className={button}>Save invitation</button>
          </form>
          <form onSubmit={(e) => send(e, '/organisation', 'PATCH')} className="space-y-2">
            <label className="block">Rename organisation<input name="name" required maxLength={200} className={field} /></label>
            <button className={button}>Rename</button>
          </form>
          <form onSubmit={(e) => send(e, '/organisation/close', 'POST')} className="space-y-2">
            <label className="block">To close the organisation and delete all its jobs, type its name<input name="confirmName" required className={field} /></label>
            <button className="rounded bg-red-700 px-4 py-2 text-white">Close organisation permanently</button>
          </form>
        </>
      )}
      {m && !owner && (
        <button className="underline" onClick={() => confirm('Leave this organisation?') && act('/organisation/leave', 'POST')}>Leave organisation</button>
      )}
      <button className={`${button} block`} onClick={() => supabase!.auth.signOut()}>Log out</button>
    </div>
  );
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    const listener = supabase?.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => listener?.data.subscription.unsubscribe();
  }, []);
  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="text-2xl font-semibold">Risk-Ume</h1>
      <p className="mt-2">Resume claims, checked against evidence.</p>
      {!supabase ? <p className="mt-6">Add your Supabase URL and publishable key to .env.local, then restart.</p>
        : session ? <Home session={session} /> : <AuthForm />}
    </main>
  );
}
