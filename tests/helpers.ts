import { readdirSync, readFileSync } from 'node:fs';

export const stub = `
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
  create schema auth;
  create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb, deleted_at timestamptz);
  create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  grant usage on schema auth, public to authenticated, anon;
  -- Supabase grants new objects to these roles by default; the migration must revoke that.
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;`;
export const migration = (only?: string) => readdirSync('supabase/migrations').sort()
  .filter((f) => !only || f.startsWith(only))
  .map((f) => readFileSync(`supabase/migrations/${f}`, 'utf8')).join('\n');
export const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
