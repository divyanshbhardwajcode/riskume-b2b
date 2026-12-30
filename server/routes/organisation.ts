import { type Response, Router } from 'express';
import { requireUser } from '../middleware/auth';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);

/** Calls one database function. All permission checks live in the database. */
async function call(res: Response, fn: string, args: Record<string, unknown> = {}) {
  try {
    const { data, error } = await res.locals.db.rpc(fn, args);
    // P0001 marks our own messages; other database errors stay private.
    if (error) return void res.status(400).json({ error: error.code === 'P0001' ? error.message : 'Request not allowed' });
    res.json({ ok: true, data });
  } catch {
    res.status(500).json({ error: 'Something went wrong' });
  }
}
const bad = (res: Response) => void res.status(400).json({ error: 'Check what you entered' });

export const organisation = Router().use(requireUser)
  .post('/', (req, res) => { const n = text(req.body?.name, 200); return n ? call(res, 'create_organisation', { org_name: n }) : bad(res); })
  .patch('/', async (req, res) => {
    const name = text(req.body?.name, 200);
    if (!name) return bad(res);
    try {
      const org = await res.locals.db.rpc('my_org');
      const { data, error } = await res.locals.db.from('organisations').update({ name }).eq('id', org.data).select('id');
      if (error || !data?.length) return void res.status(400).json({ error: 'Only the owner can rename the organisation' });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: 'Something went wrong' });
    }
  })
  .get('/members', (_req, res) => call(res, 'list_members'))
  .delete('/members/:id', (req, res) => (UUID.test(req.params.id) ? call(res, 'remove_member', { member: req.params.id }) : bad(res)))
  .post('/transfer', (req, res) => (UUID.test(req.body?.userId) ? call(res, 'transfer_ownership', { new_owner: req.body.userId }) : bad(res)))
  .post('/leave', (_req, res) => call(res, 'leave_organisation'))
  .post('/close', (req, res) => { const n = text(req.body?.confirmName, 200); return n ? call(res, 'close_organisation', { confirm_name: n }) : bad(res); })
  .post('/invitations', (req, res) => { const e = text(req.body?.email, 254); return e ? call(res, 'create_invitation', { invitee: e }) : bad(res); })
  .delete('/invitations/:id', (req, res) => (UUID.test(req.params.id) ? call(res, 'revoke_invitation', { invite: req.params.id }) : bad(res)))
  .post('/invitations/:id/accept', (req, res) => (UUID.test(req.params.id)
    ? call(res, 'accept_invitation', { invite: req.params.id, leave_current: req.body?.leaveCurrent === true }) : bad(res)));
