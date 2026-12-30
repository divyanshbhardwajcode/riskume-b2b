// Runs the live-check script against local Postgres through a small stand-in for supabase-js.
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';
// @ts-expect-error plain JavaScript script
import { runChecks } from '../scripts/check-access.mjs';
import { id, migration, stub } from './helpers';

const db = new PGlite();
function client(user: string) {
  const run = async (sql: string, args: unknown[]) => {
    await db.exec(`reset role; set test.uid = '${user}'; set role authenticated;`);
    try { return { data: (await db.query<any>(sql, args)).rows as any, error: null }; }
    catch (e) { return { data: null as any, error: { message: (e as Error).message } }; }
  };
  const from = (table: string) => {
    let verb = 'select', values: Record<string, unknown> = {}, single = false, returning = false;
    const filters: [string, unknown][] = [];
    const q: any = {
      select: () => { returning = true; return q; },
      insert: (v: any) => { verb = 'insert'; values = v; return q; },
      update: (v: any) => { verb = 'update'; values = v; return q; },
      delete: () => { verb = 'delete'; return q; },
      eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
      single: () => { single = true; return q; },
      then: (ok: any, fail: any) => {
        const args: unknown[] = [];
        const p = (v: unknown) => `$${args.push(v)}`;
        const keys = Object.keys(values);
        let sql = verb === 'insert' ? `insert into ${table} (${keys}) values (${keys.map((k) => p(values[k]))})`
          : verb === 'update' ? `update ${table} set ${keys.map((k) => `${k} = ${p(values[k])}`)}`
          : verb === 'delete' ? `delete from ${table}` : `select * from ${table}`;
        if (filters.length) sql += ` where ${filters.map(([c, v]) => `${c} = ${p(v)}`).join(' and ')}`;
        if (verb !== 'select' && returning) sql += ' returning *';
        return run(sql, args).then((r) => (single && r.data ? { ...r, data: r.data[0] } : r)).then(ok, fail);
      },
    };
    return q;
  };
  const rpc = async (fn: string, params: Record<string, unknown> = {}) => {
    const keys = Object.keys(params);
    const r = await run(`select * from public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`)})`, keys.map((k) => params[k]));
    return fn === 'my_org' && r.data ? { ...r, data: r.data[0].my_org } : r;
  };
  return { from, rpc };
}

test('live-check script passes against the migration', async () => {
  await db.exec(stub + migration());
  const [owner, mate, outsider] = [1, 2, 3].map((n) => client(id(n)));
  for (const [n, email] of [[1, 'o@a.co'], [2, 'm@a.co'], [3, 'x@b.co']] as const) {
    await db.exec(`reset role; insert into auth.users(id, email, email_confirmed_at, raw_user_meta_data)
      values ('${id(n)}', '${email}', now(), '{"role":"recruiter","company":"C${n}"}')`);
  }
  await owner.rpc('ensure_membership');
  await owner.rpc('create_invitation', { invitee: 'm@a.co' });
  const pending = await mate.rpc('my_invitations');
  await mate.rpc('accept_invitation', { invite: pending.data[0].id });
  await outsider.rpc('ensure_membership');
  const lines: string[] = [];
  const failures = await runChecks(owner, mate, outsider, (l: string) => lines.push(l));
  expect(lines.filter((l) => l.startsWith('FAIL'))).toEqual([]);
  expect(failures).toBe(0);
  expect(lines.length).toBeGreaterThan(25);
}, 30000);
