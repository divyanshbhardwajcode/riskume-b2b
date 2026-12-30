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

  beforeAll(async () => {
    if (!['localhost', '127.0.0.1'].includes(new URL(url!).hostname)) throw new Error('PG_TEST_URL must be a local throwaway database');
    [admin, one, two] = [await connect(), await connect(), await connect()];
    await admin.query('drop schema if exists auth cascade; drop schema public cascade; create schema public;');
    await admin.query(stub + migration());
  });
  afterAll(async () => { await Promise.all([admin, one, two].map((c) => c?.end())); });

  // One organisation: an owner, two recruiters, and one pending invitation.
  async function reset() {
    await admin.query('reset role; truncate auth.users, public.organisations cascade');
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

  test.each(races)('%s', async (_name, a, b, exactlyOne) => {
    for (let round = 0; round < 20; round++) {
      await reset();
      const run = async (c: pg.Client, [user, sql]: Step) => {
        if (user) await as(c, user); else await c.query('reset role');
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
