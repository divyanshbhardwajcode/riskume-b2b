import { PGlite } from '@electric-sql/pglite';
import { beforeAll, expect, test } from 'vitest';
import { id, migration, stub } from './helpers';

const db = new PGlite();
const [owner, r1, r2, other] = [1, 2, 3, 4].map(id);
const as = async (user: string, sql: string) => {
  await db.exec(`reset role; set test.uid = '${user}'; set role authenticated;`);
  return (await db.query<any>(sql)).rows;
};
const admin = async (sql: string) => { await db.exec('reset role'); return (await db.query<any>(sql)).rows; };
const count = async (table: string) => (await admin(`select count(*)::int as n from ${table}`))[0].n;
const signUp = async (u: string, email: string, company: string) => {
  await admin(`insert into auth.users(id, email, email_confirmed_at, raw_user_meta_data)
    values ('${u}', '${email}', now(), '{"role":"recruiter","company":"${company}"}')`);
  await as(u, 'select ensure_membership()');
};

beforeAll(async () => {
  await db.exec(stub + migration());
  await signUp(owner, 'owner@a.co', 'Acme');
  for (const [u, email] of [[r1, 'r1@a.co'], [r2, 'r2@a.co']]) {
    await as(owner, `select create_invitation('${email}')`);
    await signUp(u, email, 'x');
    await as(u, 'select accept_invitation((select id from my_invitations()))');
  }
  await signUp(other, 'o@b.co', 'Other');
  await as(owner, `select create_invitation('pending@a.co')`);
  for (const u of [owner, r1, other]) await as(u, `insert into jobs(title) values ('Job')`);
  await admin(`insert into job_skills(job_id, skill) select id, 'react' from jobs`);
}, 30000);

test('every function that changes memberships or invitations takes the lock', async () => {
  const fns = await admin(`select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace`);
  const writers = fns.filter((f) => /(insert into|update|delete from) public\.(memberships|invitations|organisations)/.test(f.prosrc));
  expect(writers.length).toBeGreaterThan(7);
  for (const f of writers) {
    // new_organisation is internal: not executable by users, and only called by functions that hold the lock.
    if (f.proname === 'new_organisation') continue;
    expect(f.prosrc, f.proname).toMatch(/require_user\(|require_owner\(|lock_membership\(|advisory_xact_lock\(727001\)/);
  }
});

test('a recruiter cannot transfer, close or edit protected columns', async () => {
  for (const sql of [`select transfer_ownership('${r2}')`, `select transfer_ownership('${r1}')`, `select close_organisation('Acme')`, `select remove_member('${r2}')`]) {
    await expect(as(r1, sql), sql).rejects.toThrow('Only the owner');
  }
  for (const col of ['id', 'organisation_id', 'created_by', 'apply_token', 'created_at']) {
    await expect(as(r1, `update jobs set ${col} = ${col}`), col).rejects.toThrow('permission denied');
  }
  await expect(as(r1, `update job_skills set job_id = job_id`)).rejects.toThrow('permission denied');
});

test('soft delete: blocked for an owner, removes a recruiter', async () => {
  await expect(admin(`update auth.users set deleted_at = now() where id = '${owner}'`)).rejects.toThrow('Transfer ownership');
  await admin(`update auth.users set deleted_at = now() where id = '${r2}'`);
  expect(await as(r2, 'select * from jobs')).toHaveLength(0);
  await expect(as(r2, `select create_organisation('Back')`)).rejects.toThrow('Confirm your email');
});

test('closure removes everything belonging to that organisation only', async () => {
  await as(owner, `select close_organisation('Acme')`);
  for (const [table, left] of [['organisations', 1], ['memberships', 1], ['jobs', 1], ['job_skills', 1], ['invitations', 0]] as const) {
    expect(await count(table), table).toBe(left);
  }
  expect(await count('auth.users'), 'accounts are kept').toBe(4);
  for (const u of [owner, r1]) {
    await as(u, 'select ensure_membership()');
    expect(await as(u, 'select * from jobs')).toHaveLength(0);
    expect(await as(u, 'select my_org() as o')).toEqual([{ o: null }]);
  }
});
