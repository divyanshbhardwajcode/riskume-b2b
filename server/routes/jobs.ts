import { type Request, type Response, Router } from 'express';
import { requireUser } from '../middleware/auth';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = 'id, title, description, experience, employment_type, department, status, created_at, updated_at';
const TYPES = ['full_time', 'part_time', 'contract', 'internship'];
// [request field, column, maximum length]
const TEXT = [['title', 'title', 200], ['description', 'description', 20000], ['experience', 'experience', 500], ['department', 'department', 100]] as const;

/** Returns only known columns, or an error message. Unknown fields are ignored. */
function parse(body: any, creating: boolean): { values: Record<string, unknown> } | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Check what you entered' };
  const values: Record<string, unknown> = {};
  for (const [field, column, max] of TEXT) {
    const raw = body?.[field];
    if (raw === undefined && !(creating && field === 'title')) continue;
    if (typeof raw !== 'string' || raw.trim().length > max) return { error: `Check the ${field}: up to ${max} characters` };
    const value = raw.trim();
    if (field === 'title' && !value) return { error: 'Enter a job title' };
    // Only the description may span lines. Other control characters break the database or the display.
    const banned = field === 'description' ? /[^\P{Cc}\n\r\t]/u : /\p{Cc}/u;
    if (banned.test(value)) return { error: `The ${field} contains characters that are not allowed` };
    values[column] = value;
  }
  const type = body?.employmentType;
  if (type !== undefined) {
    if (type !== null && type !== '' && !TYPES.includes(type)) return { error: 'Choose a valid employment type' };
    values.employment_type = type || null;
  }
  return { values };
}

const fail = (res: Response, status: number, error: string) => void res.status(status).json({ error });
const missing = (res: Response) => fail(res, 404, 'Job not found'); // also for other organisations' jobs

// What Supabase returns, e.g. 2026-12-30T10:00:00.12+00:00
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/;

/** Turns expected database errors into useful responses without exposing internals. */
function databaseError(res: Response, code?: string, message?: string) {
  if (code === 'P0001') {
    const forbidden = message === 'Not allowed' || message?.startsWith('Only the owner');
    return fail(res, forbidden ? 403 : 409, message!); // our own rule messages
  }
  if (code === '40001' || code === '40P01') {
    console.error('Job request conflict:', code);
    return fail(res, 409, 'This job was being changed at the same time. Reload and try again.');
  }
  if (code === '23514' || code?.startsWith('22')) return fail(res, 400, 'Check what you entered');
  if (code === '42501') return fail(res, 403, 'Not allowed');
  console.error('Job request failed:', code ?? 'unknown');
  fail(res, 500, 'Something went wrong');
}

const handle = (work: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
  try {
    if (req.params.id !== undefined && !UUID.test(req.params.id)) return missing(res);
    const org = await res.locals.db.rpc('my_org');
    if (org.error) throw org.error;
    if (!org.data) return fail(res, 403, 'Join an organisation first');
    await work(req, res);
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    databaseError(res, code, message);
  }
};

// Every query runs with the user's own token, so row-level security limits it to their organisation.
export const jobs = Router().use(requireUser)
  .get('/', handle(async (_req, res) => {
    const { data, error } = await res.locals.db.from('jobs')
      .select('id, title, department, employment_type, status, updated_at').order('updated_at', { ascending: false });
    if (error) throw error;
    res.json({ data });
  }))
  .post('/', handle(async (req, res) => {
    const parsed = parse(req.body, true);
    if ('error' in parsed) return fail(res, 400, parsed.error);
    const { data, error } = await res.locals.db.from('jobs').insert(parsed.values).select(COLUMNS).single();
    if (error) throw error;
    res.status(201).json({ data });
  }))
  .get('/:id', handle(async (req, res) => {
    const { data, error } = await res.locals.db.from('jobs').select(COLUMNS).eq('id', req.params.id).maybeSingle();
    if (error) throw error;
    if (!data) return missing(res);
    res.json({ data });
  }))
  .patch('/:id', handle(async (req, res) => {
    const parsed = parse(req.body, false);
    if ('error' in parsed) return fail(res, 400, parsed.error);
    const { status, updatedAt } = req.body ?? {};
    if (status !== undefined) {
      if (status !== 'draft' && status !== 'closed') return fail(res, 400, 'A job can only be closed or returned to draft');
      parsed.values.status = status;
    }
    if (typeof updatedAt !== 'string' || !TIMESTAMP.test(updatedAt) || Number.isNaN(Date.parse(updatedAt)) || !Object.keys(parsed.values).length) {
      return fail(res, 400, 'Check what you entered');
    }
    // Matching updated_at stops one person silently overwriting another's changes.
    const { data, error } = await res.locals.db.from('jobs').update(parsed.values)
      .eq('id', req.params.id).eq('updated_at', updatedAt).select(COLUMNS);
    if (error) throw error;
    if (data?.length) return void res.json({ data: data[0] });
    const current = await res.locals.db.from('jobs').select('id, status').eq('id', req.params.id).maybeSingle();
    if (current.error) throw current.error;
    if (!current.data) return missing(res);
    if (parsed.values.status === 'draft' && (current.data.status === 'active' || current.data.status === 'closed')) {
      const role = await res.locals.db.rpc('my_role');
      if (role.error) throw role.error;
      if (role.data !== 'owner') {
        return fail(res, 403, current.data.status === 'active'
          ? 'Only the owner can return an active job to draft'
          : 'Only the owner can reopen a closed job');
      }
    }
    fail(res, 409, 'Someone else changed this job. Reload the page before saving.');
  }))
  .delete('/:id', handle(async (req, res) => {
    const { data, error } = await res.locals.db.from('jobs').delete().eq('id', req.params.id).select('id');
    if (error) throw error;
    if (data?.length) return void res.json({ ok: true });
    const current = await res.locals.db.from('jobs').select('id').eq('id', req.params.id).maybeSingle();
    if (current.error) throw current.error;
    if (!current.data) return missing(res);
    fail(res, 403, 'Only the owner can delete a job');
  }));
