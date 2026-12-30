import { PGlite } from '@electric-sql/pglite';
import { beforeAll, expect, test } from 'vitest';
import { id, migration, stub } from './helpers';

const db = new PGlite();
const [owner, rec, other, unverified, fresh] = [1, 2, 3, 4, 5].map(id);
let job = '';
const as = async (user: string, sql: string) => {
  await db.exec(`reset role; set test.uid = '${user}'; set role authenticated;`);
  return (await db.query<any>(sql)).rows;
};
const admin = async (sql: string) => { await db.exec('reset role'); return (await db.query<any>(sql)).rows; };
const signUp = (u: string, email: string, company: string, verified = true) => admin(
  `insert into auth.users values ('${u}', '${email}', ${verified ? 'now()' : 'null'}, '{"role":"recruiter","company":"${company}"}')`);
const fails = (user: string, sql: string, message?: string) => expect(as(user, sql), sql).rejects.toThrow(message);

beforeAll(async () => {
  await db.exec(stub + migration());
  await signUp(owner, 'owner@acme.test', 'Acme');
  await as(owner, 'select ensure_membership()');
  await as(owner, `select create_invitation('rec@acme.test')`);
  await signUp(rec, 'rec@acme.test', 'x');
  await as(rec, 'select accept_invitation((select id from my_invitations()))');
  await signUp(other, 'o@other.test', 'Other');
  await as(other, 'select ensure_membership()');
  await signUp(unverified, 'u@x.test', 'U', false);
  job = (await as(owner, `insert into jobs(title) values ('Dev') returning id`))[0].id;
}, 30000);

test('anonymous users get nothing', async () => {
  await db.exec(`reset role; set test.uid = ''; set role anon;`);
  for (const t of ['organisations', 'memberships', 'onboarded', 'invitations', 'jobs', 'job_skills']) {
    for (const sql of [`select * from ${t}`, `delete from ${t}`, `insert into ${t} default values`]) {
      await expect(db.query(sql), sql).rejects.toThrow('permission denied');
    }
  }
  for (const f of ['my_org()', 'ensure_membership()', 'my_invitations()', 'list_members()', `create_organisation('x')`]) {
    await expect(db.query(`select ${f}`), f).rejects.toThrow('permission denied');
  }
});

test('unverified users cannot create or see anything', async () => {
  await as(unverified, 'select ensure_membership()');
  await fails(unverified, `select create_organisation('x')`, 'Confirm your email');
  expect(await as(unverified, 'select * from jobs')).toHaveLength(0);
  await fails(unverified, `insert into jobs(title) values ('x')`);
});

test('protected columns, tables and internal functions are closed', async () => {
  for (const sql of [
    `update jobs set organisation_id = gen_random_uuid()`, `update jobs set apply_token = gen_random_uuid()`,
    `update jobs set created_by = '${rec}'`, `insert into jobs(title, apply_token) values ('x', gen_random_uuid())`,
    `update memberships set role = 'owner'`, `delete from memberships`, `insert into invitations(email) values ('a@b.co')`,
    `update invitations set expires_at = now()`, `delete from invitations`, `delete from organisations`,
    `select * from onboarded`, `select new_organisation('x')`, `select require_owner()`, `select lock_membership()`,
  ]) await fails(rec, sql, 'permission denied');
});

test('another organisation cannot reach in', async () => {
  const org = (await as(owner, 'select my_org() as o'))[0].o;
  for (const sql of ['select * from jobs', `update jobs set title = 'x' returning id`, 'delete from jobs returning id',
    `select * from organisations where id = '${org}'`, `update organisations set name = 'x' where id = '${org}' returning id`,
    `select * from memberships where organisation_id = '${org}'`, `select * from invitations where organisation_id = '${org}'`,
  ]) expect(await as(other, sql), sql).toHaveLength(0);
  await fails(other, `insert into job_skills(job_id, skill) values ('${job}', 'x')`);
  for (const f of [`remove_member('${rec}')`, `transfer_ownership('${rec}')`]) await fails(other, `select ${f}`);
});

test('only one owner is possible, even for the database administrator', async () => {
  await expect(admin(`update memberships set role = 'owner' where user_id = '${rec}'`)).rejects.toThrow('one_owner_per_org');
});

test('invitation emails are validated', async () => {
  for (const bad of ['', '   ', 'junk', 'a@b', 'a b@c.com', `${'a'.repeat(65)}@b.co`, `a@${'b'.repeat(300)}.co`]) {
    await fails(owner, `select create_invitation('${bad}')`, 'valid email');
  }
  await fails(owner, 'select create_invitation(null)', 'valid email');
  await as(owner, `select create_invitation('  New@Acme.TEST ')`);
  expect((await as(owner, `select email from invitations where accepted_at is null`))[0].email).toBe('new@acme.test');
});

test('job, skill and organisation text is validated', async () => {
  for (const v of [`''`, `'   '`, `repeat('a', 201)`, `'a' || chr(10)`]) {
    await fails(owner, `insert into jobs(title) values (${v})`);
    await fails(owner, `insert into job_skills(job_id, skill) values ('${job}', ${v})`);
    await fails(owner, `update organisations set name = ${v}`);
  }
  await fails(owner, `insert into jobs(title, description) values ('a', repeat('a', 20001))`);
  await as(owner, `insert into job_skills(job_id, skill) values ('${job}', 'React')`);
  await fails(owner, `insert into job_skills(job_id, skill) values ('${job}', 'react')`);
});

test('only the owner renames the organisation', async () => {
  expect(await as(rec, `update organisations set name = 'x' returning id`)).toHaveLength(0);
  expect(await as(owner, `update organisations set name = 'Acme Ltd' returning id`)).toHaveLength(1);
});

test('transfer, owner deletion, leaving, removal and closure', async () => {
  await expect(admin(`delete from auth.users where id = '${owner}'`)).rejects.toThrow('Transfer ownership');
  await fails(rec, `select transfer_ownership('${rec}')`, 'Only the owner');
  await fails(owner, `select transfer_ownership('${other}')`, 'verified recruiter');
  await fails(owner, 'select leave_organisation()', 'Owners must');
  await as(owner, `select transfer_ownership('${rec}')`);
  await fails(owner, `select create_invitation('z@z.co')`, 'Only the owner');
  await as(owner, 'select leave_organisation()');
  await as(owner, 'select ensure_membership()'); // no surprise new organisation
  expect(await as(owner, 'select * from jobs')).toHaveLength(0);
  expect(await as(owner, 'select my_org() as o')).toEqual([{ o: null }]);
  await as(owner, `select create_organisation('Second start')`);
  await fails(owner, `select create_organisation('Third')`, 'already belong');
  await fails(rec, `select close_organisation('wrong')`, 'does not match');
  await as(rec, `select close_organisation('Acme Ltd')`);
  expect(await admin(`select * from jobs where id = '${job}'`)).toHaveLength(0);
  await admin(`delete from auth.users where id = '${rec}'`); // allowed once nothing is owned
});

test('a pending invitation does not stop someone creating their own organisation', async () => {
  await as(other, `select create_invitation('fresh@x.test')`);
  await signUp(fresh, 'fresh@x.test', 'Mine');
  await as(fresh, 'select ensure_membership()');
  await as(fresh, `select create_organisation('Mine')`);
});
