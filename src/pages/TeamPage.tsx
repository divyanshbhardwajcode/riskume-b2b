import type { FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { button, card, field, link } from '../components/styles';
import { useAccount } from '../lib/account';

export function TeamPage() {
  const { me, members, busy, act } = useAccount();
  const navigate = useNavigate();
  const owner = me!.membership!.role === 'owner';

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const email = String(new FormData(form).get('email'));
    const ok = await act('/organisation/invitations', 'POST',
      `Invitation saved. Ask ${email} to log in or create an account.`, { email });
    if (ok) form.reset(); // keep what was typed if it failed
  }
  async function leave() {
    if (!confirm('Leave this organisation? You will lose access to its jobs.')) return;
    if (await act('/organisation/leave', 'POST', 'You left the organisation.')) navigate('/');
  }

  return (
    <>
      <h1 className="text-2xl font-semibold">Team</h1>
      <section aria-labelledby="members" className={card}>
        <h2 id="members" className="text-lg font-semibold">Members</h2>
        <ul className="divide-y divide-gray-200">
          {members.map((p) => (
            <li key={p.user_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 break-all">
              <span className="mr-auto">{p.name || p.email} ({p.email}), {p.role}</span>
              {owner && p.role !== 'owner' && (
                <>
                  <button className={link} disabled={busy} onClick={() => confirm(`Make ${p.email} the owner? You will become a recruiter.`)
                    && act('/organisation/transfer', 'POST', `${p.email} is now the owner.`, { userId: p.user_id })}>Make owner</button>
                  <button className={link} disabled={busy} onClick={() => confirm(`Remove ${p.email}?`)
                    && act(`/organisation/members/${p.user_id}`, 'DELETE', `${p.email} was removed.`)}>Remove</button>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>
      {owner ? (
        <section aria-labelledby="invitations" className={card}>
          <h2 id="invitations" className="text-lg font-semibold">Invitations</h2>
          {!me!.sent.length && <p>No pending invitations.</p>}
          <ul>
            {me!.sent.map((i) => (
              <li key={i.id} className="flex flex-wrap gap-4 py-1 break-all">
                <span className="mr-auto">{i.email}{i.expires_at && (new Date(i.expires_at) < new Date() ? ' (expired)' : ` (expires ${new Date(i.expires_at).toLocaleDateString()})`)}</span>
                <button className={link} disabled={busy} onClick={() => confirm(`Revoke the invitation for ${i.email}?`)
                  && act(`/organisation/invitations/${i.id}`, 'DELETE', 'Invitation revoked.')}>Revoke</button>
              </li>
            ))}
          </ul>
          <form onSubmit={invite} className="space-y-2">
            <label className="block">Invite a recruiter by email (lasts 7 days)<input name="email" type="email" required maxLength={254} className={field} /></label>
            <button className={button} disabled={busy}>Save invitation</button>
          </form>
        </section>
      ) : (
        <section className={card}>
          <p>Only the owner can invite or remove people.</p>
          <button className={link} disabled={busy} onClick={leave}>Leave organisation</button>
        </section>
      )}
    </>
  );
}
