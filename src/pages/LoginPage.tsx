import { type FormEvent, useState } from 'react';
import { button, field } from '../components/styles';
import { supabase } from '../lib/supabase';

export function LoginPage() {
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
