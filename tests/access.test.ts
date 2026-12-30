import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';

// Real Postgres with a minimal stand-in for Supabase's auth schema.
const db = new PGlite();
const A = '00000000-0000-0000-0000-00000000000a'; // owner, Acme
const B = '00000000-0000-0000-0000-00000000000b'; // invited to Acme
const C = '00000000-0000-0000-0000-00000000000c'; // owner, another organisation
let job = '';

async function as(user: string, sql: string) {
  await db.exec(`reset role; set test.uid = '${user}'; set role authenticated;`);
  return db.query<any>(sql);
}
const signUp = (id: string, email: string, company: string) => db.exec(`reset role;
  insert into auth.users(id, email, email_confirmed_at, raw_user_meta_data) values ('${id}', '${email}', now(), '{"role":"recruiter","company":"${company}"}')`);

beforeAll(async () => {
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb, deleted_at timestamptz);
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth, public to authenticated, anon;`);
  await db.exec(readFileSync('supabase/migrations/001_organisations.sql', 'utf8'));
  await signUp(A, 'a@acme.test', 'Acme');
  await as(A, 'select ensure_membership()');
  await as(A, `select create_invitation('b@acme.test')`);
  await signUp(B, 'b@acme.test', 'Ignored');
  await signUp(C, 'c@other.test', 'Other');
  await as(B, 'select ensure_membership()');
  await as(B, `select accept_invitation((select id from my_invitations()))`);
  await as(C, 'select ensure_membership()');
  job = (await as(A, `insert into jobs(title) values ('Dev') returning id`)).rows[0].id;
  await as(A, `insert into job_skills values ('${job}', 'react')`);
}, 30000);

describe('same organisation', () => {
  test('a colleague can read, update and add jobs', async () => {
    expect((await as(B, 'select * from jobs')).rows).toHaveLength(1);
    expect((await as(B, `update jobs set title = 'Senior dev' returning id`)).rows).toHaveLength(1);
    await as(B, `insert into job_skills values ('${job}', 'node')`);
    await as(B, `insert into jobs(title) values ('Second')`);
    expect((await as(A, 'select * from jobs')).rows).toHaveLength(2);
  });
  test('a recruiter cannot delete jobs or invite people', async () => {
    expect((await as(B, 'delete from jobs returning id')).rows).toHaveLength(0);
    await expect(as(B, `select create_invitation('x@x.test')`)).rejects.toThrow('Only the owner');
  });
});

describe('another organisation', () => {
  test('cannot read, update or delete jobs or skills', async () => {
    for (const sql of [
      'select * from jobs', `update jobs set title = 'x' returning id`, 'delete from jobs returning id',
      'select * from job_skills', 'update job_skills set required = false returning skill', 'delete from job_skills returning skill',
    ]) expect((await as(C, sql)).rows, sql).toHaveLength(0);
    expect((await as(A, 'select * from jobs')).rows).toHaveLength(2);
    expect((await as(A, 'select * from job_skills')).rows).toHaveLength(2);
  });
  test('cannot plant data in or join the organisation', async () => {
    const org = (await as(A, 'select my_org() as id')).rows[0].id;
    await expect(as(C, `insert into jobs(organisation_id, title) values ('${org}', 'x')`)).rejects.toThrow();
    await expect(as(C, `insert into job_skills values ('${job}', 'x')`)).rejects.toThrow();
    await expect(as(C, `insert into memberships values ('${C}', '${org}', 'owner', '')`)).rejects.toThrow();
    expect((await as(C, 'select * from memberships')).rows).toHaveLength(1);
  });
});

test('owner can delete a job; a removed recruiter loses access', async () => {
  expect((await as(A, `delete from jobs where title = 'Second' returning id`)).rows).toHaveLength(1);
  await as(A, `select remove_member('${B}')`);
  expect((await as(B, 'select * from jobs')).rows).toHaveLength(0);
});

describe('invitations for existing accounts', () => {
  const D = '00000000-0000-0000-0000-00000000000d'; // already owns an empty organisation
  const E = '00000000-0000-0000-0000-00000000000e'; // unverified copy of an invited address
  const invite = async (email: string) => {
    await as(A, `select create_invitation('${email}')`);
    return (await as(A, `select id from invitations where email = '${email}' and accepted_at is null`)).rows[0].id as string;
  };
  const accept = (user: string, id: string, leave = true) => as(user, `select accept_invitation('${id}', ${leave})`);

  test('only the verified, invited account can accept, once', async () => {
    await signUp(D, 'd@old.test', 'Old Co');
    await as(D, 'select ensure_membership()');
    const id = await invite('d@old.test');
    await expect(accept(C, id)).rejects.toThrow('not valid');
    await db.exec(`reset role; insert into auth.users(id, email, email_confirmed_at, raw_user_meta_data) values ('${E}', 'D@old.test', null, '{}')`);
    await expect(accept(E, id)).rejects.toThrow('Confirm your email');
    await expect(accept(D, id, false)).rejects.toThrow('Confirm');
    await accept(D, id);
    expect((await as(D, 'select * from memberships where user_id = auth.uid()')).rows).toHaveLength(1);
    expect((await as(D, 'select * from organisations')).rows[0].name).toBe('Acme');
    await expect(accept(D, id)).rejects.toThrow('not valid');
    await as(A, `select remove_member('${D}')`);
    await expect(accept(D, id)).rejects.toThrow('not valid');
  });
  test('expired and revoked invitations fail', async () => {
    const id = await invite('d@old.test');
    await db.exec(`reset role; update invitations set expires_at = now() - interval '1 second' where id = '${id}'`);
    expect((await as(D, 'select * from my_invitations()')).rows).toHaveLength(0);
    await expect(accept(D, id)).rejects.toThrow('not valid');
    const fresh = await invite('d@old.test');
    await as(A, `select revoke_invitation('${fresh}')`);
    await expect(accept(D, fresh)).rejects.toThrow('not valid');
  });
  test('an owner with jobs cannot leave, and keeps the invitation', async () => {
    await as(C, `insert into jobs(title) values ('Theirs')`);
    const id = await invite('c@other.test');
    await expect(accept(C, id)).rejects.toThrow('Transfer ownership');
    expect((await as(C, 'select * from jobs')).rows).toHaveLength(1);
    expect((await as(C, 'select * from my_invitations()')).rows).toHaveLength(1);
  });
});
