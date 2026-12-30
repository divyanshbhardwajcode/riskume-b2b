import { type FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { button, card, dangerButton, field } from '../components/styles';
import { useAccount } from '../lib/account';

export function SettingsPage() {
  const { me, email, busy, act } = useAccount();
  const navigate = useNavigate();
  const [confirmName, setConfirmName] = useState('');
  const m = me!.membership!;
  const owner = m.role === 'owner';
  const name = m.organisations.name;

  function rename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    act('/organisation', 'PATCH', 'Organisation renamed.', Object.fromEntries(new FormData(e.currentTarget)));
  }
  async function close(e: FormEvent) {
    e.preventDefault();
    if (confirmName !== name || !confirm(`Permanently close ${name}? All its jobs are deleted and this cannot be undone.`)) return;
    if (await act('/organisation/close', 'POST', 'Organisation closed.', { confirmName })) navigate('/');
  }

  return (
    <>
      <h1 className="text-2xl font-semibold">Settings</h1>
      <section aria-labelledby="account" className={card}>
        <h2 id="account" className="text-lg font-semibold">Your account</h2>
        <p className="break-all">{m.name}{email && `, ${email}`}</p>
        <p>Role: {m.role}</p>
      </section>
      <section aria-labelledby="organisation" className={card}>
        <h2 id="organisation" className="text-lg font-semibold">Organisation</h2>
        {owner ? (
          <form key={name} onSubmit={rename} className="space-y-2">
            <label className="block">Organisation name<input name="name" defaultValue={name} required maxLength={200} className={field} /></label>
            <button className={button} disabled={busy}>Rename</button>
          </form>
        ) : (
          <p>{name}. Only the owner can change it.</p>
        )}
      </section>
      {owner && (
        <section aria-labelledby="danger" className="mt-12 space-y-3 rounded border-2 border-red-700 p-4">
          <h2 id="danger" className="text-lg font-semibold text-red-800">Danger zone</h2>
          <p>Closing deletes this organisation, its jobs and invitations, and removes every member. It cannot be undone.</p>
          <form onSubmit={close} className="space-y-2">
            <label className="block">Type <strong>{name}</strong> to confirm
              <input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} autoComplete="off" className={field} />
            </label>
            <button className={dangerButton} disabled={busy || confirmName !== name}>Close organisation permanently</button>
          </form>
        </section>
      )}
    </>
  );
}
