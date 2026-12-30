import { Router } from 'express';
import { requireUser } from '../middleware/auth';

export const me = Router().get('/', requireUser, async (_req, res) => {
  try {
    const db = res.locals.db;
    const joined = await db.rpc('ensure_membership');
    if (joined.error) throw joined.error;
    const [mine, pending] = await Promise.all([
      db.from('memberships').select('name, role, organisation_id, organisations(name)').eq('user_id', res.locals.userId).maybeSingle(),
      db.rpc('my_invitations'),
    ]);
    if (mine.error || pending.error) throw mine.error ?? pending.error;
    const owner = mine.data?.role === 'owner';
    const sent = owner
      ? await db.from('invitations').select('id, email, expires_at').is('accepted_at', null)
      : { data: [], error: null };
    if (sent.error) throw sent.error;
    res.json({ userId: res.locals.userId, membership: mine.data, invitations: pending.data, sent: sent.data });
  } catch {
    res.status(500).json({ error: 'Could not load your profile' });
  }
});
