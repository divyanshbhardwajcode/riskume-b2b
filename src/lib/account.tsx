import type { Session } from '@supabase/supabase-js';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';

export type Me = {
  userId: string;
  membership: { name: string; role: 'owner' | 'recruiter'; organisations: { name: string } } | null;
  invitations: { id: string; organisation: string }[];
  sent: { id: string; email: string; expires_at?: string }[];
};
export type Member = { user_id: string; name: string; email: string; role: string };
export type Notice = { kind: 'success' | 'error'; text: string } | null;

type Account = {
  email: string;
  me: Me | null;
  members: Member[];
  loadError: string;
  busy: boolean;
  notice: Notice;
  clearNotice: () => void;
  api: (path: string, method?: string, body?: unknown) => Promise<any>;
  reload: () => Promise<void>;
  act: (path: string, method: string, success: string, body?: unknown) => Promise<boolean>;
};
const Context = createContext<Account | null>(null);

export function useAccount() {
  const account = useContext(Context);
  if (!account) throw new Error('useAccount needs AccountProvider');
  return account;
}

/** Loads the signed-in user's organisation once and shares it between pages. */
export function AccountProvider({ session, children }: { session: Session; children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const token = useRef(session.access_token);
  token.current = session.access_token;
  const latest = useRef(0);

  const api = useCallback(async (path: string, method = 'GET', body?: unknown) => {
    const r = await fetch(`/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${token.current}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => null);
    const json = await r?.json().catch(() => null);
    if (!r || !json) throw new Error('Could not reach the server. Try again.');
    if (!r.ok) throw new Error(json.error ?? 'Request failed');
    return json;
  }, []);

  const reload = useCallback(async () => {
    const run = ++latest.current;
    try {
      const next: Me = await api('/me');
      const list: Member[] = next.membership ? (await api('/organisation/members')).data : [];
      if (run !== latest.current) return; // a newer load has started
      setMe(next);
      setMembers(list);
      setLoadError('');
    } catch (e) {
      if (run === latest.current) setLoadError((e as Error).message);
    }
  }, [api]);

  useEffect(() => { void reload(); }, [reload]);

  const clearNotice = useCallback(() => setNotice(null), []);

  async function act(path: string, method: string, success: string, body?: unknown) {
    setBusy(true);
    setNotice(null);
    let ok = true;
    try {
      await api(path, method, body);
      setNotice({ kind: 'success', text: success });
    } catch (e) {
      ok = false;
      setNotice({ kind: 'error', text: (e as Error).message });
    }
    await reload(); // also after a failure: the screen may be out of date
    setBusy(false);
    return ok;
  }

  return (
    <Context.Provider value={{ email: session.user?.email ?? '', me, members, loadError, busy, notice, clearNotice, api, reload, act }}>
      {children}
    </Context.Provider>
  );
}
