import type { FormEvent } from 'react';
import { button, card, field } from '../components/styles';
import { useAccount } from '../lib/account';

export function WorkspacePage() {
  const { me, busy, act } = useAccount();
  const m = me!.membership;

  function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    act('/organisation', 'POST', 'Organisation created.', Object.fromEntries(new FormData(e.currentTarget)));
  }

  return (
    <>
      <h1 className="text-2xl font-semibold">Workspace</h1>
      <p>{m ? `Signed in as ${m.name}, ${m.role} at ${m.organisations.name}.` : 'You are not in an organisation.'}</p>
      {me!.invitations.map((i) => (
        <div key={i.id} className={card}>
          <p>{i.organisation} invited you to join.{m && ' Accepting means leaving your current organisation. If you own it and it has no jobs or members, it is deleted.'}</p>
          <button className={button} disabled={busy}
            onClick={() => act(`/organisation/invitations/${i.id}/accept`, 'POST', `You joined ${i.organisation}.`, { leaveCurrent: Boolean(m) })}>
            {m ? 'Leave and join' : 'Join'}
          </button>
        </div>
      ))}
      {!m && (
        <form onSubmit={create} className={card}>
          <label className="block">New organisation name<input name="name" required maxLength={200} className={field} /></label>
          <button className={button} disabled={busy}>Create organisation</button>
        </form>
      )}
    </>
  );
}
