// Needs a disposable local Postgres: PG_TEST_URL=postgres://... npm test (skipped otherwise). Erases it.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { id, migration, stub } from './helpers';

const url = process.env.PG_TEST_URL;
const [owner, r1, r2, joiner] = [1, 2, 3, 4].map(id);

describe.skipIf(!url)('simultaneous requests', () => {
  let admin: pg.Client, one: pg.Client, two: pg.Client;
  let invite = '';
  const connect = async () => { const c = new pg.Client({ connectionString: url }); await c.connect(); return c; };
  const as = async (c: pg.Client, user: string) => c.query(`reset role; set test.uid = '${user}'; set role authenticated`);
  const asAdmin = async (c: pg.Client) => c.query(`reset role; set test.uid = ''`);

  beforeAll(async () => {
    if (!['localhost', '127.0.0.1'].includes(new URL(url!).hostname)) throw new Error('PG_TEST_URL must be a local throwaway database');
    [admin, one, two] = [await connect(), await connect(), await connect()];
    await admin.query('drop schema if exists auth cascade; drop schema public cascade; create schema public;');
    await admin.query(stub + migration());
  });
  afterAll(async () => { await Promise.all([admin, one, two].map((c) => c?.end())); });

  // One organisation: an owner, two recruiters, and one pending invitation.
  async function reset() {
    await asAdmin(admin);
    await admin.query('truncate auth.users, public.organisations cascade');
    for (const [u, email] of [[owner, 'o@t.co'], [r1, 'r1@t.co'], [r2, 'r2@t.co'], [joiner, 'j@t.co']]) {
      await admin.query(`insert into auth.users(id, email, email_confirmed_at, raw_user_meta_data)
        values ('${u}', '${email}', now(), '{"role":"recruiter","company":"Acme"}')`);
    }
    await as(one, owner);
    await one.query('select ensure_membership()');
    for (const [u, email] of [[r1, 'r1@t.co'], [r2, 'r2@t.co']]) {
      await as(one, owner);
      await one.query(`select create_invitation('${email}')`);
      await as(one, u);
      await one.query('select accept_invitation((select id from my_invitations()))');
    }
    await as(one, owner);
    await one.query(`select create_invitation('j@t.co')`);
    invite = (await admin.query('select id from invitations where accepted_at is null')).rows[0].id;
  }

  type Step = [user: string | null, sql: () => string]; // null = database administrator
  const accept: Step = [joiner, () => `select accept_invitation('${invite}')`];
  const transfer = (to: string): Step => [owner, () => `select transfer_ownership('${to}')`];
  const close: Step = [owner, () => `select close_organisation('Acme')`];
  const hard = (u: string): Step => [null, () => `delete from auth.users where id = '${u}'`];
  const soft = (u: string): Step => [null, () => `update auth.users set deleted_at = now() where id = '${u}'`];

  const races: [string, Step, Step, exactlyOne: boolean][] = [
    ['accept twice', accept, accept, true],
    ['accept and revoke', accept, [owner, () => `select revoke_invitation('${invite}')`], true],
    ['two transfers', transfer(r1), transfer(r2), true],
    ['transfer and remove', transfer(r1), [owner, () => `select remove_member('${r1}')`], true],
    ['transfer and delete target', transfer(r1), hard(r1), true],
    ['transfer and soft-delete target', transfer(r1), soft(r1), true],
    ['transfer and delete old owner', transfer(r1), hard(owner), false],
    ['close and accept', close, accept, false],
    ['close and add job', close, [r1, () => `insert into jobs(title) values ('x')`], false],
    ['close and delete recruiter', close, hard(r1), false],
    ['accept and delete joiner', accept, hard(joiner), false],
  ];

  test('two saves of the same job version: only one wins', async () => {
    for (let round = 0; round < 20; round++) {
      await reset();
      await as(one, owner);
      const job = (await one.query(`insert into public.jobs(title) values ('t') returning id, updated_at::text as v`)).rows[0];
      await as(two, r1);
      const results = await Promise.all([one, two].map((c) =>
        c.query(`update public.jobs set title = 'new' where id = $1 and updated_at = $2`, [job.id, job.v])));
      expect(results.map((r) => r.rowCount).sort()).toEqual([0, 1]);
    }
  }, 60000);

  test('two concurrent skill inserts on the same draft job do not deadlock', async () => {
    for (let round = 0; round < 20; round++) {
      await reset();
      await as(one, owner);
      const job = (await one.query(`insert into public.jobs(title) values ('t') returning id, updated_at::text as v`)).rows[0];
      await as(two, r1);
      const results = await Promise.allSettled([
        one.query(`insert into public.job_skills(job_id, skill) values ($1, 'python')`, [job.id]),
        two.query(`insert into public.job_skills(job_id, skill) values ($1, 'sql')`, [job.id]),
      ]);
      for (const r of results) expect(r.status === 'fulfilled', r.status === 'rejected' ? r.reason.message : '').toBe(true);
      const after = (await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [job.id])).rows[0].v;
      expect(Date.parse(after)).toBeGreaterThan(Date.parse(job.v));
      const skills = await admin.query(`select skill from public.job_skills where job_id = $1 order by skill`, [job.id]);
      expect(skills.rows).toEqual([{ skill: 'python' }, { skill: 'sql' }]);
    }
  }, 60000);

  test('skill modification vs conditional job approval: no deadlock and stale approval rejected', async () => {
    for (let round = 0; round < 20; round++) {
      await reset();
      await as(one, owner);
      const job = (await one.query(`insert into public.jobs(title) values ('t') returning id, updated_at::text as v`)).rows[0];
      await as(one, r1);
      await asAdmin(two);
      const approve = () => two.query(`update public.jobs set status = 'active' where id = $1 and updated_at = $2`, [job.id, job.v]);
      const addSkill = () => one.query(`insert into public.job_skills(job_id, skill) values ($1, 'python')`, [job.id]);
      const calls = round % 2 ? [approve, addSkill] : [addSkill, approve];
      const results = await Promise.allSettled(calls.map((fn) => fn()));
      for (const r of results) {
        if (r.status === 'rejected') {
          expect(r.reason.code, r.reason.message).not.toBe('40P01');
          expect(r.reason.message).toContain('Return the job to draft');
        }
      }
      const finalJob = (await admin.query(`select status, updated_at::text as v from public.jobs where id = $1`, [job.id])).rows[0];
      const skills = (await admin.query(`select skill from public.job_skills where job_id = $1`, [job.id])).rows;
      const approveRes = results[round % 2 ? 0 : 1];
      const skillRes = results[round % 2 ? 1 : 0];
      const approved = approveRes.status === 'fulfilled' && approveRes.value.rowCount === 1;
      if (approved) {
        expect(finalJob.status).toBe('active');
        expect(skillRes.status).toBe('rejected');
        expect(skills).toHaveLength(0);
      } else {
        expect(finalJob.status).toBe('draft');
        expect(skillRes.status).toBe('fulfilled');
        expect(skills).toHaveLength(1);
        expect(Date.parse(finalJob.v)).toBeGreaterThan(Date.parse(job.v));
      }
    }
  }, 60000);

  test('two opposing skill moves (A -> B and B -> A) do not deadlock and advance both timestamps', async () => {
    await admin.query(`grant update (job_id) on public.job_skills to authenticated`);
    try {
      for (let round = 0; round < 20; round++) {
        await reset();
        await as(one, owner);
        const jobA = (await one.query(`insert into public.jobs(title) values ('A') returning id, updated_at::text as v`)).rows[0];
        const jobB = (await one.query(`insert into public.jobs(title) values ('B') returning id, updated_at::text as v`)).rows[0];
        await one.query(`insert into public.job_skills(job_id, skill) values ($1, 's1'), ($2, 's2')`, [jobA.id, jobB.id]);
        const beforeA = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [jobA.id])).rows[0].v);
        const beforeB = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [jobB.id])).rows[0].v);
        await as(two, r1);
        const moveAB = () => one.query(`update public.job_skills set job_id = $1 where job_id = $2 and skill = 's1'`, [jobB.id, jobA.id]);
        const moveBA = () => two.query(`update public.job_skills set job_id = $1 where job_id = $2 and skill = 's2'`, [jobA.id, jobB.id]);
        const calls = round % 2 ? [moveBA, moveAB] : [moveAB, moveBA];
        const results = await Promise.allSettled(calls.map((fn) => fn()));
        for (const r of results) expect(r.status === 'fulfilled', r.status === 'rejected' ? `${r.reason.code}: ${r.reason.message}` : '').toBe(true);
        const afterA = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [jobA.id])).rows[0].v);
        const afterB = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [jobB.id])).rows[0].v);
        expect(afterA).toBeGreaterThan(beforeA);
        expect(afterB).toBeGreaterThan(beforeB);
      }
    } finally {
      await asAdmin(admin);
      await admin.query(`revoke update (job_id) on public.job_skills from authenticated`);
    }
  }, 60000);

  test('skill move vs approval of source or destination job: no deadlock and active job never changes', async () => {
    await admin.query(`grant update (job_id) on public.job_skills to authenticated`);
    try {
      for (const target of ['source', 'dest'] as const) {
        for (let round = 0; round < 15; round++) {
          await reset();
          await as(one, owner);
          const jobA = (await one.query(`insert into public.jobs(title) values ('A') returning id`)).rows[0];
          const jobB = (await one.query(`insert into public.jobs(title) values ('B') returning id`)).rows[0];
          await one.query(`insert into public.job_skills(job_id, skill) values ($1, 'go')`, [jobA.id]);
          const approveId = target === 'source' ? jobA.id : jobB.id;
          const v = (await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [approveId])).rows[0].v;
          await as(one, r1);
          await asAdmin(two);
          const move = () => one.query(`update public.job_skills set job_id = $1 where job_id = $2 and skill = 'go'`, [jobB.id, jobA.id]);
          const approve = () => two.query(`update public.jobs set status = 'active' where id = $1 and updated_at = $2`, [approveId, v]);
          const calls = round % 2 ? [approve, move] : [move, approve];
          const results = await Promise.allSettled(calls.map((fn) => fn()));
          for (const r of results) {
            if (r.status === 'rejected') {
              expect(r.reason.code, r.reason.message).not.toBe('40P01');
              expect(r.reason.message).toContain('Return the job to draft');
            }
          }
          const approveRes = results[round % 2 ? 0 : 1];
          const moveRes = results[round % 2 ? 1 : 0];
          const approved = approveRes.status === 'fulfilled' && approveRes.value.rowCount === 1;
          const moved = moveRes.status === 'fulfilled' && moveRes.value.rowCount === 1;
          expect(approved && moved, `target=${target} round=${round}`).toBe(false);
          const ownerOfGo = (await admin.query(`select job_id from public.job_skills where skill = 'go'`)).rows[0].job_id;
          expect(ownerOfGo).toBe(moved ? jobB.id : jobA.id);
        }
      }
    } finally {
      await asAdmin(admin);
      await admin.query(`revoke update (job_id) on public.job_skills from authenticated`);
    }
  }, 60000);

  test('owner deleting a job vs recruiter adding a skill: no deadlock and no orphans', async () => {
    for (let round = 0; round < 20; round++) {
      await reset();
      await as(one, owner);
      const job = (await one.query(`insert into public.jobs(title) values ('Del') returning id`)).rows[0];
      await one.query(`insert into public.job_skills(job_id, skill) values ($1, 'initial')`, [job.id]);
      await as(two, r1);
      const results = await Promise.allSettled([
        one.query(`delete from public.jobs where id = $1`, [job.id]),
        two.query(`insert into public.job_skills(job_id, skill) values ($1, 'race')`, [job.id]),
      ]);
      for (const r of results) {
        if (r.status === 'rejected') expect(r.reason.code, r.reason.message).not.toBe('40P01');
      }
      expect((await admin.query(`select 1 from public.job_skills where job_id = $1`, [job.id])).rows).toHaveLength(0);
    }
  }, 60000);

  test('concurrent job edit vs skill insert: no deadlock and stale edit fails', async () => {
    for (let round = 0; round < 20; round++) {
      await reset();
      await as(one, owner);
      const job = (await one.query(`insert into public.jobs(title) values ('Edit') returning id, updated_at::text as v`)).rows[0];
      await as(two, r1);
      const edit = () => one.query(`update public.jobs set title = 'Renamed' where id = $1 and updated_at = $2`, [job.id, job.v]);
      const addSkill = () => two.query(`insert into public.job_skills(job_id, skill) values ($1, 'node')`, [job.id]);
      const calls = round % 2 ? [addSkill, edit] : [edit, addSkill];
      const results = await Promise.allSettled(calls.map((fn) => fn()));
      for (const r of results) expect(r.status === 'fulfilled', r.status === 'rejected' ? r.reason.message : '').toBe(true);
    }
  }, 60000);

  async function waitForLock(client: pg.Client) {
    const pid = (client as any).processID;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const r = await admin.query(`select wait_event_type from pg_stat_activity where pid = $1`, [pid]);
      if (r.rows[0]?.wait_event_type === 'Lock') return;
      await new Promise((res) => setTimeout(res, 15));
    }
    throw new Error(`connection ${pid} did not enter Lock wait within 5s`);
  }

  test('barrier: same-job skill inserts serialize cleanly without FOR SHARE upgrade deadlock', async () => {
    await reset();
    await as(one, owner);
    const job = (await one.query(`insert into public.jobs(title) values ('Barrier') returning id, updated_at::text as v`)).rows[0];
    await as(two, r1);
    await one.query('begin');
    await one.query(`insert into public.job_skills(job_id, skill) values ($1, 'p1')`, [job.id]);
    const t1 = Date.parse((await one.query(`select updated_at::text as v from public.jobs where id = $1`, [job.id])).rows[0].v);
    const p2 = two.query(`insert into public.job_skills(job_id, skill) values ($1, 'p2')`, [job.id]);
    await waitForLock(two);
    await one.query('commit');
    await p2;
    const t2 = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [job.id])).rows[0].v);
    expect(t1).toBeGreaterThan(Date.parse(job.v));
    expect(t2).toBeGreaterThan(t1);
    expect((await admin.query(`select skill from public.job_skills where job_id = $1 order by skill`, [job.id])).rows)
      .toEqual([{ skill: 'p1' }, { skill: 'p2' }]);
  }, 30000);

  test('barrier: opposing skill moves A->B and B->A wait on deterministic lock order without deadlock', async () => {
    await asAdmin(admin);
    await admin.query(`grant update (job_id) on public.job_skills to authenticated`);
    try {
      await reset();
      await as(one, owner);
      const jobA = (await one.query(`insert into public.jobs(title) values ('A') returning id`)).rows[0];
      const jobB = (await one.query(`insert into public.jobs(title) values ('B') returning id`)).rows[0];
      await one.query(`insert into public.job_skills(job_id, skill) values ($1, 's1'), ($2, 's2')`, [jobA.id, jobB.id]);
      const beforeA = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [jobA.id])).rows[0].v);
      const beforeB = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [jobB.id])).rows[0].v);
      await as(two, r1);
      await one.query('begin');
      await one.query(`update public.job_skills set job_id = $1 where job_id = $2 and skill = 's1'`, [jobB.id, jobA.id]);
      const p2 = two.query(`update public.job_skills set job_id = $1 where job_id = $2 and skill = 's2'`, [jobA.id, jobB.id]);
      await waitForLock(two);
      await one.query('commit');
      await p2;
      const afterA = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [jobA.id])).rows[0].v);
      const afterB = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [jobB.id])).rows[0].v);
      expect(afterA).toBeGreaterThan(beforeA);
      expect(afterB).toBeGreaterThan(beforeB);
      expect((await admin.query(`select job_id, skill from public.job_skills order by skill`)).rows)
        .toEqual([{ job_id: jobB.id, skill: 's1' }, { job_id: jobA.id, skill: 's2' }]);
    } finally {
      await asAdmin(admin);
      await admin.query(`revoke update (job_id) on public.job_skills from authenticated`);
    }
  }, 30000);

  test('barrier: skill move waits for concurrent approval of source or destination and then rejects', async () => {
    await asAdmin(admin);
    await admin.query(`grant update (job_id) on public.job_skills to authenticated`);
    try {
      for (const target of ['source', 'dest'] as const) {
        await reset();
        await as(one, owner);
        const jobA = (await one.query(`insert into public.jobs(title) values ('A') returning id`)).rows[0];
        const jobB = (await one.query(`insert into public.jobs(title) values ('B') returning id`)).rows[0];
        await one.query(`insert into public.job_skills(job_id, skill) values ($1, 'go')`, [jobA.id]);
        const otherJobId = target === 'source' ? jobB.id : jobA.id;
        const approveJobId = target === 'source' ? jobA.id : jobB.id;
        const otherBefore = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [otherJobId])).rows[0].v);
        await asAdmin(one);
        await as(two, r1);
        await one.query('begin');
        await one.query(`update public.jobs set status = 'active' where id = $1`, [approveJobId]);
        const p2 = two.query(`update public.job_skills set job_id = $1 where job_id = $2 and skill = 'go'`, [jobB.id, jobA.id]);
        await waitForLock(two);
        await one.query('commit');
        await expect(p2).rejects.toThrow('Return the job to draft');
        expect((await admin.query(`select job_id from public.job_skills where skill = 'go'`)).rows[0].job_id).toBe(jobA.id);
        expect(Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [otherJobId])).rows[0].v)).toBe(otherBefore);
      }
    } finally {
      await asAdmin(admin);
      await admin.query(`revoke update (job_id) on public.job_skills from authenticated`);
    }
  }, 30000);

  test('barrier: conditional approval waits for uncommitted skill move and rejects as stale on both source and destination', async () => {
    await asAdmin(admin);
    await admin.query(`grant update (job_id) on public.job_skills to authenticated`);
    try {
      for (const target of ['source', 'dest'] as const) {
        await reset();
        await as(one, owner);
        const jobA = (await one.query(`insert into public.jobs(title) values ('A') returning id`)).rows[0];
        const jobB = (await one.query(`insert into public.jobs(title) values ('B') returning id`)).rows[0];
        await one.query(`insert into public.job_skills(job_id, skill) values ($1, 'go')`, [jobA.id]);
        const approveJobId = target === 'source' ? jobA.id : jobB.id;
        const oldV = (await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [approveJobId])).rows[0].v;
        await as(one, r1);
        await asAdmin(two);
        await one.query('begin');
        await one.query(`update public.job_skills set job_id = $1 where job_id = $2 and skill = 'go'`, [jobB.id, jobA.id]);
        const p2 = two.query(`update public.jobs set status = 'active' where id = $1 and updated_at = $2`, [approveJobId, oldV]);
        await waitForLock(two);
        await one.query('commit');
        const res = await p2;
        expect(res.rowCount, `target=${target} stale approval must update 0 rows`).toBe(0);
        expect((await admin.query(`select status from public.jobs where id = $1`, [approveJobId])).rows[0].status).toBe('draft');
      }
    } finally {
      await asAdmin(admin);
      await admin.query(`revoke update (job_id) on public.job_skills from authenticated`);
    }
  }, 30000);

  test('barrier: skill move waits for concurrent close of source or destination and then rejects', async () => {
    await asAdmin(admin);
    await admin.query(`grant update (job_id) on public.job_skills to authenticated`);
    try {
      for (const target of ['source', 'dest'] as const) {
        await reset();
        await as(one, owner);
        const jobA = (await one.query(`insert into public.jobs(title) values ('A') returning id`)).rows[0];
        const jobB = (await one.query(`insert into public.jobs(title) values ('B') returning id`)).rows[0];
        await one.query(`insert into public.job_skills(job_id, skill) values ($1, 'go')`, [jobA.id]);
        const otherJobId = target === 'source' ? jobB.id : jobA.id;
        const closeJobId = target === 'source' ? jobA.id : jobB.id;
        const otherBefore = Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [otherJobId])).rows[0].v);
        await as(one, owner);
        await as(two, r1);
        await one.query('begin');
        await one.query(`update public.jobs set status = 'closed' where id = $1`, [closeJobId]);
        const p2 = two.query(`update public.job_skills set job_id = $1 where job_id = $2 and skill = 'go'`, [jobB.id, jobA.id]);
        await waitForLock(two);
        await one.query('commit');
        await expect(p2).rejects.toThrow('Reopen the job as draft');
        expect((await admin.query(`select job_id from public.job_skills where skill = 'go'`)).rows[0].job_id).toBe(jobA.id);
        expect(Date.parse((await admin.query(`select updated_at::text as v from public.jobs where id = $1`, [otherJobId])).rows[0].v)).toBe(otherBefore);
      }
    } finally {
      await asAdmin(admin);
      await admin.query(`revoke update (job_id) on public.job_skills from authenticated`);
    }
  }, 30000);

  test('barrier: uncommitted skill insert blocks approval, then stale approval updates 0 rows', async () => {
    await reset();
    await as(one, owner);
    const job = (await one.query(`insert into public.jobs(title) values ('Draft') returning id, updated_at::text as v`)).rows[0];
    await as(one, r1);
    await asAdmin(two);
    await one.query('begin');
    await one.query(`insert into public.job_skills(job_id, skill) values ($1, 'python')`, [job.id]);
    const p2 = two.query(`update public.jobs set status = 'active' where id = $1 and updated_at = $2`, [job.id, job.v]);
    await waitForLock(two);
    await one.query('commit');
    expect((await p2).rowCount).toBe(0);
    expect((await admin.query(`select status from public.jobs where id = $1`, [job.id])).rows[0].status).toBe('draft');
  }, 30000);

  test.each(races)('%s', async (_name, a, b, exactlyOne) => {
    for (let round = 0; round < 20; round++) {
      await reset();
      const run = async (c: pg.Client, [user, sql]: Step) => {
        if (user) await as(c, user); else await asAdmin(c);
        return () => c.query(sql());
      };
      const calls = [await run(one, a), await run(two, b)];
      if (round % 2) calls.reverse();
      const results = await Promise.allSettled(calls.map((call) => call()));
      for (const r of results) if (r.status === 'rejected') expect(r.reason.code, r.reason.message).not.toBe('40P01');
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      if (exactlyOne) expect(ok).toBe(1);
      const broken = await admin.query(`select o.id from public.organisations o
        where (select count(*) from public.memberships m join auth.users u on u.id = m.user_id
               where m.organisation_id = o.id and m.role = 'owner' and u.deleted_at is null) <> 1`);
      expect(broken.rows, 'every organisation has exactly one live owner').toHaveLength(0);
    }
  }, 60000);
});
