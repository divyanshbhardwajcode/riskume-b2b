// Real routes and real row-level security on local Postgres (PGlite); only the Supabase HTTP client is simulated.
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { id, migration, stub } from './helpers';

const state = vi.hoisted(() => ({ db: null as any, failSelectId: false, failPatchCode: '' }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (_u: string, _k: string, options: any) => {
    const user = options.global.headers.Authorization.slice(7); // the test token is the user id
    const run = async (sql: string, args: unknown[] = []) => {
      await state.db.exec(`reset role; set test.uid = '${user}'; set role authenticated;`);
      try {
        const rows = (await state.db.query(sql, args)).rows;
        return { data: JSON.parse(JSON.stringify(rows)), error: null };
      } catch (e: any) { return { data: null, error: { code: e.code, message: e.message } }; }
    };
    return {
      auth: { getUser: async () => ({ data: { user: { id: user } }, error: null }) },
      rpc: async (fn: string) => { const r = await run(`select public.${fn}() as v`); return { ...r, data: r.data?.[0].v }; },
      from: (table: string) => {
        let verb = 'select', cols = '*', values: Record<string, unknown> = {}, order = '', one = '';
        const filters: [string, unknown][] = [];
        const q: any = {
          select: (c = '*') => { cols = c; return q; },
          insert: (v: any) => { verb = 'insert'; values = v; return q; },
          update: (v: any) => { verb = 'update'; values = v; return q; },
          delete: () => { verb = 'delete'; return q; },
          eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
          order: (c: string) => { order = ` order by ${c} desc`; return q; },
          single: () => { one = 'yes'; return q; },
          maybeSingle: () => { one = 'maybe'; return q; },
          then: (ok: any, no: any) => {
            if (verb === 'select' && one === 'maybe' && cols.startsWith('id') && state.failSelectId) {
              return Promise.resolve({ data: null, error: { code: '08006', message: 'connection lost' } }).then(ok, no);
            }
            if (verb === 'update' && state.failPatchCode) {
              const code = state.failPatchCode;
              state.failPatchCode = '';
              return Promise.resolve({ data: null, error: { code, message: 'conflict' } }).then(ok, no);
            }
            const args: unknown[] = [];
            const p = (v: unknown) => `$${args.push(v)}`;
            const keys = Object.keys(values);
            let sql = verb === 'insert' ? `insert into ${table} (${keys}) values (${keys.map((k) => p(values[k]))})`
              : verb === 'update' ? `update ${table} set ${keys.map((k) => `${k} = ${p(values[k])}`)}`
              : verb === 'delete' ? `delete from ${table}` : `select ${cols} from ${table}`;
            if (filters.length) sql += ` where ${filters.map(([c, v]) => `${c} = ${p(v)}`).join(' and ')}`;
            sql += verb === 'select' ? order : ` returning ${cols}`;
            return run(sql, args).then((r) => (one && r.data ? { ...r, data: r.data[0] ?? null } : r)).then(ok, no);
          },
        };
        return q;
      },
    };
  },
}));

const [owner, rec, other, loner, unverified] = [1, 2, 3, 4, 5].map(id);
let url = '';
let server: any;
const call = async (user: string, method: string, path = '', body?: unknown) => {
  const r = await fetch(url + path, { method, headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, ...(await r.json()) };
};
const sql = async (user: string, q: string) => {
  await state.db.exec(`reset role; set test.uid = '${user}'; set role authenticated;`);
  return (await state.db.query(q)).rows as any[];
};
const adminSql = async (q: string) => {
  await state.db.exec(`reset role; set test.uid = '';`);
  return (await state.db.query(q)).rows as any[];
};
const jobRow = async (jobId: string) => (await adminSql(`select * from public.jobs where id = '${jobId}'`))[0];
const skillRows = async (jobId: string) => await adminSql(`select skill, required from public.job_skills where job_id = '${jobId}' order by skill`);
const ts = (v: Date | string) => new Date(v).getTime();

beforeAll(async () => {
  process.env.VITE_SUPABASE_URL = 'http://test';
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'test';
  state.db = new PGlite();
  await state.db.exec(stub + migration());
  for (const [u, email, company, verified] of [
    [owner, 'o@a.co', 'Acme', true],
    [rec, 'r@a.co', 'x', true],
    [other, 'x@b.co', 'Other', true],
    [loner, 'l@c.co', '', true],
    [unverified, 'u@a.co', 'Unv', false],
  ] as const) {
    await state.db.exec(`reset role; insert into auth.users(id, email, email_confirmed_at, raw_user_meta_data)
      values ('${u}', '${email}', ${verified ? 'now()' : 'null'}, '{"role":"recruiter","company":"${company}"}')`);
  }
  await sql(owner, 'select ensure_membership()');
  await sql(owner, `select create_invitation('r@a.co')`);
  await sql(rec, 'select accept_invitation((select id from my_invitations()))');
  await sql(other, 'select ensure_membership()');
  const { createApi } = await import('../server/app');
  server = createApi().listen(0);
  url = `http://localhost:${server.address().port}/api/jobs`;
}, 30000);
afterAll(() => server?.close());

test('owner and recruiter create, list, view, edit, close and reopen', async () => {
  const made = await call(owner, 'POST', '', {
    title: '  Python developer ', description: 'FastAPI', employmentType: 'full_time', status: 'active',
    organisation_id: id(99), created_by: other, updated_at: '1999-01-01T00:00:00.000Z',
  });
  expect(made).toMatchObject({ status: 201, data: { title: 'Python developer', status: 'draft', employment_type: 'full_time' } });
  expect(ts(made.data.updated_at)).toBeGreaterThan(Date.parse('2020-01-01T00:00:00.000Z'));
  expect((await jobRow(made.data.id)).created_by).toBe(owner);
  const path = `/${made.data.id}`;
  expect((await call(rec, 'POST', '', { title: 'React developer' })).status).toBe(201);
  expect((await call(rec, 'GET')).data).toHaveLength(2);
  const edit = await call(rec, 'PATCH', path, { department: 'Platform', updatedAt: made.data.updated_at });
  expect(edit).toMatchObject({ status: 200, data: { department: 'Platform', description: 'FastAPI' } });
  expect((await call(owner, 'PATCH', path, { title: 'Stale', updatedAt: made.data.updated_at })).status).toBe(409);
  const closed = await call(rec, 'PATCH', path, { status: 'closed', updatedAt: edit.data.updated_at });
  expect(closed.data.status).toBe('closed');
  expect(await call(rec, 'PATCH', path, { status: 'draft', updatedAt: closed.data.updated_at }))
    .toMatchObject({ status: 403, error: 'Only the owner can reopen a closed job' });
  expect((await call(owner, 'PATCH', path, { status: 'draft', updatedAt: closed.data.updated_at })).data.status).toBe('draft');
  expect((await call(rec, 'GET', path)).data.title).toBe('Python developer');
});

test('invalid input is rejected', async () => {
  for (const body of [{}, [], { title: '  ' }, { title: 'a'.repeat(201) }, { title: 'a', description: 'a'.repeat(20001) },
    { title: 'a', employmentType: 'gig' }, { title: 'a', department: 5 }, { title: 'a', description: null }, { title: 'a', experience: 'a'.repeat(501) }]) {
    expect((await call(owner, 'POST', '', body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
  }
  expect((await call(owner, 'GET', '/not-a-uuid')).status).toBe(404);
  const job = (await call(owner, 'GET')).data[0];
  expect((await call(owner, 'PATCH', `/${job.id}`, { updatedAt: job.updated_at })).status).toBe(400);
  expect((await call(owner, 'PATCH', `/${job.id}`, [])).status).toBe(400);
  expect((await call(owner, 'PATCH', `/${job.id}`, { title: 'x', employmentType: 'gig', updatedAt: job.updated_at })).status).toBe(400);
});

test('another organisation, and someone with none, get nothing', async () => {
  const job = (await call(owner, 'GET')).data[0];
  const path = `/${job.id}`;
  expect((await call(other, 'GET')).data).toEqual([]);
  expect((await call(other, 'GET', path)).status).toBe(404);
  expect((await call(other, 'PATCH', path, { title: 'x', updatedAt: job.updated_at })).status).toBe(404);
  expect((await call(other, 'DELETE', path)).status).toBe(404);
  expect((await call(loner, 'GET')).status).toBe(403);
  expect((await call(loner, 'POST', '', { title: 'x' })).status).toBe(403);
  expect((await fetch(url)).status).toBe(401);
  expect((await call(owner, 'GET', path)).data.title).toBe(job.title);
});

test('nobody can make a job active yet, even straight through the database', async () => {
  const job = (await call(owner, 'GET')).data[0];
  expect((await call(owner, 'PATCH', `/${job.id}`, { status: 'active', updatedAt: job.updated_at })).status).toBe(400);
  await expect(sql(owner, `update jobs set status = 'active'`)).rejects.toThrow('only through approval');
  await expect(sql(owner, `insert into jobs(title, status) values ('x', 'active')`)).rejects.toThrow('only through approval');
  await state.db.exec(`reset role; set test.uid = '';
    do $$ begin create role service_role bypassrls; exception when duplicate_object then null; end $$;
    grant usage on schema public to service_role;
    grant select, insert, update on public.jobs to service_role;`);
  await state.db.exec(`reset role; set test.uid = ''; set role service_role;`);
  await expect(state.db.query(`update public.jobs set status = 'active' where id = '${job.id}'`)).rejects.toThrow('only through approval');
  await expect(state.db.query(`insert into public.jobs(organisation_id, title, status) values ((select organisation_id from public.jobs where id = '${job.id}'), 'x', 'active')`)).rejects.toThrow('only through approval');
  await state.db.exec(`reset role; set test.uid = '';`);
});

test('only the owner deletes', async () => {
  const path = `/${(await call(rec, 'GET')).data[0].id}`;
  expect((await call(rec, 'DELETE', path)).status).toBe(403);
  expect((await call(owner, 'DELETE', path)).status).toBe(200);
  expect((await call(owner, 'GET', path)).status).toBe(404);
});

test('an approved job and its skills are locked until it returns to draft', async () => {
  const job = (await call(owner, 'POST', '', { title: 'Approved' })).data;
  await adminSql(`update jobs set status = 'active' where id = '${job.id}'`); // stands in for future approval
  const active = (await call(rec, 'GET', `/${job.id}`)).data;
  expect((await call(other, 'PATCH', `/${job.id}`, { status: 'draft', updatedAt: active.updated_at })).status).toBe(404);
  expect((await call(loner, 'PATCH', `/${job.id}`, { status: 'draft', updatedAt: active.updated_at })).status).toBe(403);
  expect((await fetch(`${url}/${job.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'draft', updatedAt: active.updated_at }) })).status).toBe(401);
  const edit = await call(rec, 'PATCH', `/${job.id}`, { title: 'Changed', updatedAt: active.updated_at });
  expect(edit).toMatchObject({ status: 409, error: 'Return the job to draft before editing it' });
  const closeWithEdit = await call(rec, 'PATCH', `/${job.id}`, { status: 'closed', title: 'Changed while closing', updatedAt: active.updated_at });
  expect(closeWithEdit).toMatchObject({ status: 409, error: 'Return the job to draft before editing it' });
  expect((await jobRow(job.id)).updated_at).toEqual(new Date(active.updated_at));
  await expect(sql(rec, `insert into job_skills(job_id, skill) values ('${job.id}', 'cobol')`)).rejects.toThrow('Return the job to draft');
  expect((await jobRow(job.id)).updated_at).toEqual(new Date(active.updated_at));
  // Recruiter cannot return an active job to draft (API fresh, API stale, or direct DB).
  expect(await call(rec, 'PATCH', `/${job.id}`, { status: 'draft', updatedAt: active.updated_at }))
    .toMatchObject({ status: 403, error: 'Only the owner can return an active job to draft' });
  expect(await call(rec, 'PATCH', `/${job.id}`, { status: 'draft', updatedAt: '2020-01-01T00:00:00.000Z' }))
    .toMatchObject({ status: 403, error: 'Only the owner can return an active job to draft' });
  await expect(sql(rec, `update jobs set status = 'draft' where id = '${job.id}'`)).rejects.toThrow('Only the owner can return an active job to draft');
  // Owner must return to draft separately before changing content.
  expect(await call(owner, 'PATCH', `/${job.id}`, { status: 'draft', title: 'Simultaneous', updatedAt: active.updated_at }))
    .toMatchObject({ status: 409, error: 'Return the job to draft before editing it' });
  const draft = await call(owner, 'PATCH', `/${job.id}`, { status: 'draft', updatedAt: active.updated_at });
  expect(draft.data.status).toBe('draft');
  await sql(rec, `insert into job_skills(job_id, skill) values ('${job.id}', 'python')`);
  const afterInsert = (await call(rec, 'GET', `/${job.id}`)).data;
  expect(ts(afterInsert.updated_at)).toBeGreaterThan(ts(draft.data.updated_at));
  expect((await call(rec, 'PATCH', `/${job.id}`, { title: 'Stale after skill insert', updatedAt: draft.data.updated_at })).status).toBe(409);
  await sql(rec, `update job_skills set required = false where job_id = '${job.id}' and skill = 'python'`);
  const afterUpdate = (await call(rec, 'GET', `/${job.id}`)).data;
  expect(ts(afterUpdate.updated_at)).toBeGreaterThan(ts(afterInsert.updated_at));
  await adminSql(`update jobs set status = 'active' where id = '${job.id}'`);
  const activeAgain = (await jobRow(job.id)).updated_at;
  for (const q of [
    `update job_skills set required = true where job_id = '${job.id}'`,
    `delete from job_skills where job_id = '${job.id}'`,
  ]) {
    await expect(sql(rec, q), q).rejects.toThrow('Return the job to draft');
    await expect(adminSql(q), `admin ${q}`).rejects.toThrow('Return the job to draft');
    expect((await jobRow(job.id)).updated_at).toEqual(activeAgain);
  }
  expect((await call(owner, 'DELETE', `/${job.id}`)).status, 'owner can still delete active job, skills cascade').toBe(200);
  expect(await adminSql(`select 1 from job_skills where job_id = '${job.id}'`)).toEqual([]);
});

test('skill deletion on draft job updates timestamp and invalidates stale edits', async () => {
  const job = (await call(owner, 'POST', '', { title: 'Skill delete' })).data;
  await sql(rec, `insert into job_skills(job_id, skill) values ('${job.id}', 'sql')`);
  const beforeDelete = (await call(rec, 'GET', `/${job.id}`)).data;
  await sql(rec, `delete from job_skills where job_id = '${job.id}' and skill = 'sql'`);
  const afterDelete = (await call(rec, 'GET', `/${job.id}`)).data;
  expect(ts(afterDelete.updated_at)).toBeGreaterThan(ts(beforeDelete.updated_at));
  expect((await call(owner, 'PATCH', `/${job.id}`, { title: 'Stale', updatedAt: beforeDelete.updated_at })).status).toBe(409);
  expect((await call(owner, 'DELETE', `/${job.id}`)).status).toBe(200);
});

test('skill movement between jobs enforces active lock on both jobs and updates both timestamps', async () => {
  const jobA = (await call(owner, 'POST', '', { title: 'Move A' })).data;
  const jobB = (await call(owner, 'POST', '', { title: 'Move B' })).data;
  const otherJob = (await call(other, 'POST', '', { title: 'Other org job' })).data;
  await sql(rec, `insert into job_skills(job_id, skill) values ('${jobA.id}', 'go'), ('${jobB.id}', 'rust')`);

  // Authenticated users cannot update job_id at all without explicit grant.
  await expect(sql(rec, `update job_skills set job_id = '${jobB.id}' where job_id = '${jobA.id}' and skill = 'go'`)).rejects.toThrow('permission denied');

  // Active -> Draft (as admin / privileged role)
  await adminSql(`update jobs set status = 'active' where id = '${jobA.id}'`);
  let tA = ts((await jobRow(jobA.id)).updated_at);
  let tB = ts((await jobRow(jobB.id)).updated_at);
  await expect(adminSql(`update job_skills set job_id = '${jobB.id}' where job_id = '${jobA.id}' and skill = 'go'`)).rejects.toThrow('Return the job to draft');
  expect(ts((await jobRow(jobA.id)).updated_at)).toBe(tA);
  expect(ts((await jobRow(jobB.id)).updated_at)).toBe(tB);
  expect(await skillRows(jobA.id)).toEqual([{ skill: 'go', required: true }]);

  // Active -> Active
  await adminSql(`update jobs set status = 'active' where id = '${jobB.id}'`);
  tA = ts((await jobRow(jobA.id)).updated_at);
  tB = ts((await jobRow(jobB.id)).updated_at);
  await expect(adminSql(`update job_skills set job_id = '${jobB.id}' where job_id = '${jobA.id}' and skill = 'go'`)).rejects.toThrow('Return the job to draft');
  expect(ts((await jobRow(jobA.id)).updated_at)).toBe(tA);
  expect(ts((await jobRow(jobB.id)).updated_at)).toBe(tB);

  // Draft -> Active
  await adminSql(`update jobs set status = 'draft' where id = '${jobA.id}'`);
  tA = ts((await jobRow(jobA.id)).updated_at);
  tB = ts((await jobRow(jobB.id)).updated_at);
  await expect(adminSql(`update job_skills set job_id = '${jobB.id}' where job_id = '${jobA.id}' and skill = 'go'`)).rejects.toThrow('Return the job to draft');
  expect(ts((await jobRow(jobA.id)).updated_at)).toBe(tA);
  expect(ts((await jobRow(jobB.id)).updated_at)).toBe(tB);
  expect(await skillRows(jobA.id)).toEqual([{ skill: 'go', required: true }]);

  // Cross-org Draft -> Draft blocked for privileged role too
  await expect(adminSql(`update job_skills set job_id = '${otherJob.id}' where job_id = '${jobA.id}' and skill = 'go'`)).rejects.toThrow('between organisations');

  // Draft -> Draft succeeds and updates BOTH source and destination timestamps
  await adminSql(`update jobs set status = 'draft' where id = '${jobB.id}'`);
  tA = ts((await jobRow(jobA.id)).updated_at);
  tB = ts((await jobRow(jobB.id)).updated_at);
  await adminSql(`update job_skills set job_id = '${jobB.id}' where job_id = '${jobA.id}' and skill = 'go'`);
  expect(ts((await jobRow(jobA.id)).updated_at)).toBeGreaterThan(tA);
  expect(ts((await jobRow(jobB.id)).updated_at)).toBeGreaterThan(tB);
  expect(await skillRows(jobA.id)).toEqual([]);
  expect(await skillRows(jobB.id)).toEqual([{ skill: 'go', required: true }, { skill: 'rust', required: true }]);

  // Failed Draft -> Draft move (case-insensitive duplicate) updates NEITHER timestamp
  await adminSql(`insert into job_skills(job_id, skill) values ('${jobA.id}', 'RUST')`);
  tA = ts((await jobRow(jobA.id)).updated_at);
  tB = ts((await jobRow(jobB.id)).updated_at);
  await expect(adminSql(`update job_skills set job_id = '${jobB.id}' where job_id = '${jobA.id}' and skill = 'RUST'`)).rejects.toThrow(/duplicate|unique/i);
  expect(ts((await jobRow(jobA.id)).updated_at)).toBe(tA);
  expect(ts((await jobRow(jobB.id)).updated_at)).toBe(tB);

  // Also test trigger directly as authenticated (temporary grant inside a rolled-back transaction).
  await adminSql(`grant update (job_id) on public.job_skills to authenticated`);
  try {
    // Active -> Draft as authenticated
    await adminSql(`update jobs set status = 'active' where id = '${jobB.id}'`);
    await expect(sql(rec, `update job_skills set job_id = '${jobA.id}' where job_id = '${jobB.id}' and skill = 'go'`)).rejects.toThrow('Return the job to draft');

    // Cross-org move as authenticated fails with RLS (does not leak existence of other org's active job)
    await adminSql(`update jobs set status = 'active' where id = '${otherJob.id}'`);
    await expect(sql(rec, `update job_skills set job_id = '${otherJob.id}' where job_id = '${jobA.id}' and skill = 'RUST'`)).rejects.toThrow('row-level security');

    // Draft -> Draft move as authenticated succeeds and bumps both timestamps
    await adminSql(`update jobs set status = 'draft' where id = '${jobB.id}'`);
    const beforeA = (await jobRow(jobA.id)).updated_at;
    const beforeB = (await jobRow(jobB.id)).updated_at;
    await sql(rec, `update job_skills set job_id = '${jobA.id}' where job_id = '${jobB.id}' and skill = 'go'`);
    const afterA = (await jobRow(jobA.id)).updated_at;
    const afterB = (await jobRow(jobB.id)).updated_at;
    expect(ts(afterA)).toBeGreaterThan(ts(beforeA));
    expect(ts(afterB)).toBeGreaterThan(ts(beforeB));
    expect((await call(owner, 'PATCH', `/${jobB.id}`, { title: 'Stale source', updatedAt: beforeB.toISOString() })).status).toBe(409);
    expect((await call(owner, 'PATCH', `/${jobA.id}`, { title: 'Stale dest', updatedAt: beforeA.toISOString() })).status).toBe(409);
  } finally {
    await adminSql(`revoke update (job_id) on public.job_skills from authenticated`);
  }
  await expect(sql(rec, `update job_skills set job_id = job_id`)).rejects.toThrow('permission denied');
});

test('rapid successive changes always advance updated_at with millisecond precision', async () => {
  const job = (await call(owner, 'POST', '', { title: 'Rapid' })).data;
  const times = [ts(job.updated_at)];
  for (let i = 0; i < 6; i++) {
    await sql(rec, `insert into job_skills(job_id, skill) values ('${job.id}', 's${i}')`);
    const raw = (await adminSql(`select updated_at::text as t, updated_at from public.jobs where id = '${job.id}'`))[0];
    expect(new Date(raw.updated_at).toISOString().endsWith('Z')).toBe(true);
    // Must not carry sub-millisecond microseconds.
    expect(raw.t).not.toMatch(/\.\d{4,}/);
    times.push(ts(raw.updated_at));
  }
  for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThan(times[i - 1]);
});

test('closed jobs and their skills are immutable until the owner reopens as draft', async () => {
  const closedJob = (await call(owner, 'POST', '', { title: 'Closed spec', description: 'Original', experience: '3 years', department: 'Core', employmentType: 'full_time' })).data;
  const draftJob = (await call(owner, 'POST', '', { title: 'Draft target' })).data;
  await sql(rec, `insert into job_skills(job_id, skill) values ('${closedJob.id}', 'python')`);
  const beforeClose = (await call(rec, 'GET', `/${closedJob.id}`)).data;
  const closed = (await call(rec, 'PATCH', `/${closedJob.id}`, { status: 'closed', updatedAt: beforeClose.updated_at })).data;
  expect(closed.status).toBe('closed');
  const closedTs = ts(closed.updated_at);

  // Content edits rejected on closed jobs (title, description, experience, department, employmentType).
  for (const patch of [
    { title: 'Edited title' },
    { description: 'Edited desc' },
    { experience: '10 years' },
    { department: 'Sales' },
    { employmentType: 'contract' },
  ]) {
    expect(await call(owner, 'PATCH', `/${closedJob.id}`, { ...patch, updatedAt: closed.updated_at }))
      .toMatchObject({ status: 409, error: 'Reopen the job as draft before editing it' });
    expect(await call(rec, 'PATCH', `/${closedJob.id}`, { ...patch, updatedAt: closed.updated_at }))
      .toMatchObject({ status: 409, error: 'Reopen the job as draft before editing it' });
  }
  await expect(sql(owner, `update jobs set title = 'Direct' where id = '${closedJob.id}'`)).rejects.toThrow('Reopen the job as draft');
  expect(ts((await jobRow(closedJob.id)).updated_at)).toBe(closedTs);

  // Owner cannot edit content in the same request as reopening.
  expect(await call(owner, 'PATCH', `/${closedJob.id}`, { status: 'draft', title: 'Simultaneous', updatedAt: closed.updated_at }))
    .toMatchObject({ status: 409, error: 'Reopen the job as draft before editing it' });

  // Recruiter, other org, loner, and unauthenticated users cannot reopen a closed job.
  expect(await call(rec, 'PATCH', `/${closedJob.id}`, { status: 'draft', updatedAt: closed.updated_at }))
    .toMatchObject({ status: 403, error: 'Only the owner can reopen a closed job' });
  expect(await call(rec, 'PATCH', `/${closedJob.id}`, { status: 'draft', updatedAt: '2020-01-01T00:00:00.000Z' }))
    .toMatchObject({ status: 403, error: 'Only the owner can reopen a closed job' });
  await expect(sql(rec, `update jobs set status = 'draft' where id = '${closedJob.id}'`)).rejects.toThrow('Only the owner can reopen a closed job');
  expect((await call(other, 'PATCH', `/${closedJob.id}`, { status: 'draft', updatedAt: closed.updated_at })).status).toBe(404);
  expect((await call(loner, 'PATCH', `/${closedJob.id}`, { status: 'draft', updatedAt: closed.updated_at })).status).toBe(403);
  expect((await fetch(`${url}/${closedJob.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'draft', updatedAt: closed.updated_at }) })).status).toBe(401);

  // Skill insert/update/delete rejected on closed job for both authenticated and privileged roles.
  for (const q of [
    `insert into job_skills(job_id, skill) values ('${closedJob.id}', 'rust')`,
    `update job_skills set required = false where job_id = '${closedJob.id}' and skill = 'python'`,
    `delete from job_skills where job_id = '${closedJob.id}' and skill = 'python'`,
  ]) {
    await expect(sql(owner, q), q).rejects.toThrow('Reopen the job as draft');
    await expect(adminSql(q), `admin ${q}`).rejects.toThrow('Reopen the job as draft');
    expect(ts((await jobRow(closedJob.id)).updated_at)).toBe(closedTs);
  }

  // Skill movement involving a closed job (closed -> draft, draft -> closed) is rejected with unchanged timestamps.
  await sql(rec, `insert into job_skills(job_id, skill) values ('${draftJob.id}', 'go')`);
  const draftTs = ts((await jobRow(draftJob.id)).updated_at);
  await expect(adminSql(`update job_skills set job_id = '${draftJob.id}' where job_id = '${closedJob.id}' and skill = 'python'`)).rejects.toThrow('Reopen the job as draft');
  await expect(adminSql(`update job_skills set job_id = '${closedJob.id}' where job_id = '${draftJob.id}' and skill = 'go'`)).rejects.toThrow('Reopen the job as draft');
  expect(ts((await jobRow(closedJob.id)).updated_at)).toBe(closedTs);
  expect(ts((await jobRow(draftJob.id)).updated_at)).toBe(draftTs);

  // Closed -> active still rejected even for privileged role.
  await expect(adminSql(`update jobs set status = 'active' where id = '${closedJob.id}'`)).rejects.toThrow('Only a draft');

  // Owner reopens as draft, then edits succeed again.
  const reopened = await call(owner, 'PATCH', `/${closedJob.id}`, { status: 'draft', updatedAt: closed.updated_at });
  expect(reopened.data.status).toBe('draft');
  const edited = await call(rec, 'PATCH', `/${closedJob.id}`, { title: 'Updated after reopen', updatedAt: reopened.data.updated_at });
  expect(edited).toMatchObject({ status: 200, data: { title: 'Updated after reopen' } });
  await sql(rec, `insert into job_skills(job_id, skill) values ('${closedJob.id}', 'sql')`);
  expect(await skillRows(closedJob.id)).toEqual([{ skill: 'python', required: true }, { skill: 'sql', required: true }]);

  // Closing again and deleting as owner cascades skills cleanly.
  const closedAgain = (await call(rec, 'PATCH', `/${closedJob.id}`, { status: 'closed', updatedAt: (await jobRow(closedJob.id)).updated_at.toISOString() })).data;
  expect(closedAgain.status).toBe('closed');
  expect((await call(owner, 'DELETE', `/${closedJob.id}`)).status).toBe(200);
  expect(await adminSql(`select 1 from job_skills where job_id = '${closedJob.id}'`)).toEqual([]);
});

test('a closed job cannot be activated, even by a privileged function', async () => {
  const job = (await call(owner, 'POST', '', { title: 'Old' })).data;
  await call(owner, 'PATCH', `/${job.id}`, { status: 'closed', updatedAt: job.updated_at });
  await expect(adminSql(`update jobs set status = 'active' where id = '${job.id}'`)).rejects.toThrow('Only a draft');
});

test('defense in depth: a buggy SECURITY DEFINER approval or un-approval function cannot cross organisations', async () => {
  const myJob = (await call(owner, 'POST', '', { title: 'Mine to approve' })).data;
  const theirJob = (await call(other, 'POST', '', { title: 'Theirs to protect' })).data;
  await state.db.exec(`reset role; set test.uid = '';
    create function public.test_unsafe_approve(j uuid) returns void
      language sql security definer set search_path = '' as
      $$ update public.jobs set status = 'active' where id = j $$;
    create function public.test_unsafe_reopen(j uuid) returns void
      language sql security definer set search_path = '' as
      $$ update public.jobs set status = 'draft' where id = j $$;
    grant execute on function public.test_unsafe_approve(uuid), public.test_unsafe_reopen(uuid) to anon, authenticated;
  `);
  try {
    await expect(sql(other, `select public.test_unsafe_approve('${myJob.id}')`)).rejects.toThrow('Not allowed');
    await expect(sql(loner, `select public.test_unsafe_approve('${myJob.id}')`)).rejects.toThrow('Not allowed');
    await expect(sql(unverified, `select public.test_unsafe_approve('${myJob.id}')`)).rejects.toThrow('Not allowed');
    await state.db.exec(`reset role; set test.uid = ''; set role anon;`);
    await expect(state.db.query(`select public.test_unsafe_approve('${myJob.id}')`)).rejects.toThrow('Not allowed');

    // Verified member of the same organisation can approve their own draft job.
    await sql(owner, `select public.test_unsafe_approve('${myJob.id}')`);
    expect((await jobRow(myJob.id)).status).toBe('active');

    // Cross-org, anonymous, and same-org recruiter callers cannot return an active job to draft either.
    await expect(sql(other, `select public.test_unsafe_reopen('${myJob.id}')`)).rejects.toThrow('Not allowed');
    await expect(sql(rec, `select public.test_unsafe_reopen('${myJob.id}')`)).rejects.toThrow('Only the owner can return an active job to draft');
    await state.db.exec(`reset role; set test.uid = ''; set role anon;`);
    await expect(state.db.query(`select public.test_unsafe_reopen('${myJob.id}')`)).rejects.toThrow('Not allowed');
    await sql(owner, `select public.test_unsafe_reopen('${myJob.id}')`);
    expect((await jobRow(myJob.id)).status).toBe('draft');
    await expect(sql(other, `select public.test_unsafe_approve('${theirJob.id}')`)).resolves.toBeDefined();
  } finally {
    await adminSql(`drop function public.test_unsafe_approve(uuid), public.test_unsafe_reopen(uuid)`);
  }
});

test('follow-up SELECT errors return 500 instead of 404, and DB conflicts return 409', async () => {
  const job = (await call(owner, 'POST', '', { title: 'Errors' })).data;
  state.failSelectId = true;
  try {
    expect((await call(owner, 'PATCH', `/${job.id}`, { title: 'x', updatedAt: '2020-01-01T00:00:00.000Z' })).status).toBe(500);
    state.failSelectId = true;
    expect((await call(rec, 'DELETE', `/${job.id}`)).status).toBe(500);
  } finally {
    state.failSelectId = false;
  }
  state.failPatchCode = '40P01';
  expect((await call(owner, 'PATCH', `/${job.id}`, { title: 'x', updatedAt: job.updated_at })).status).toBe(409);
  state.failPatchCode = '40001';
  expect((await call(owner, 'PATCH', `/${job.id}`, { title: 'x', updatedAt: job.updated_at })).status).toBe(409);
});

test('control characters, whitespace, bad timestamps, grants and cross-organisation skills are rejected', async () => {
  for (const body of [{ title: 'a\nb' }, { title: 'a', description: 'x\u0000' }, { title: 'a', department: 'x\u0000' }, { title: 'a', experience: 'x\u0007' }]) {
    expect((await call(owner, 'POST', '', body)).status, JSON.stringify(body)).toBe(400);
  }
  const job = (await call(owner, 'POST', '', { title: 'Lines', description: 'one\ntwo\ttab' })).data;
  for (const updatedAt of ['2026', 'yesterday', '', 5]) {
    expect((await call(owner, 'PATCH', `/${job.id}`, { title: 'x', updatedAt })).status).toBe(400);
  }
  await expect(sql(other, `insert into job_skills(job_id, skill) values ('${job.id}', 'x')`)).rejects.toThrow('row-level security');
  for (const q of [
    `insert into jobs(title, experience) values ('e', '  padded  ')`,
    `insert into jobs(title, experience) values ('e', 'a' || chr(10))`,
    `insert into jobs(title, department) values ('d', '  padded  ')`,
    `insert into jobs(title, department) values ('d', 'a' || chr(7))`,
    `insert into jobs(title, updated_at) values ('u', now())`,
    `update jobs set updated_at = now() where id = '${job.id}'`,
    `select public.guard_job()`,
    `select public.guard_job_skill()`,
    `select public.touch_job()`,
  ]) await expect(sql(owner, q), q).rejects.toThrow();
});

test('running 002 twice stops cleanly without changing schema or data', async () => {
  await state.db.exec(`reset role; set test.uid = '';`);
  const beforeJobs = (await adminSql('select count(*)::int as n from public.jobs'))[0].n;
  const beforeTriggers = (await adminSql(`select count(*)::int as n from pg_trigger where tgrelid in ('public.jobs'::regclass, 'public.job_skills'::regclass) and not tgisinternal`))[0].n;
  await expect(state.db.exec(migration('002'))).rejects.toThrow('already been applied');
  await state.db.exec('rollback');
  expect((await adminSql('select count(*)::int as n from public.jobs'))[0].n).toBe(beforeJobs);
  expect((await adminSql(`select count(*)::int as n from pg_trigger where tgrelid in ('public.jobs'::regclass, 'public.job_skills'::regclass) and not tgisinternal`))[0].n).toBe(beforeTriggers);
}, 30000);

test('migration 002 fails cleanly if 001 has not run', async () => {
  const fresh = new PGlite();
  await expect(fresh.exec(migration('002'))).rejects.toThrow('Run 001_organisations.sql first');
}, 30000);

test('migration 002 upgrades existing data without losing it', async () => {
  const db = new PGlite();
  await db.exec(stub + migration('001'));
  await db.exec(`insert into organisations(id, name) values ('${id(9)}', 'Old');
    insert into jobs(id, organisation_id, title, description, status) values
      ('${id(10)}', '${id(9)}', 'A', 'Desc A', 'open'),
      ('${id(11)}', '${id(9)}', 'B', 'Desc B', 'closed');
    insert into job_skills(job_id, skill, required) values ('${id(10)}', 'Python', true);`);
  const tokensBefore = (await db.query(`select title, apply_token, created_at from jobs order by title`)).rows;
  await db.exec(migration('002'));
  expect((await db.query('select title, description, status, department, experience, employment_type from jobs order by title')).rows).toEqual([
    { title: 'A', description: 'Desc A', status: 'draft', department: '', experience: '', employment_type: null },
    { title: 'B', description: 'Desc B', status: 'closed', department: '', experience: '', employment_type: null },
  ]);
  expect((await db.query(`select title, apply_token, created_at from jobs order by title`)).rows).toEqual(tokensBefore);
  expect((await db.query(`select job_id, skill, required from job_skills`)).rows).toEqual([
    { job_id: id(10), skill: 'Python', required: true },
  ]);
}, 30000);
