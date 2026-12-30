-- Run once, on a project where no earlier Risk-Ume migration has run.
create table public.organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and length(name) between 1 and 200 and name !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now()
);
create table public.memberships (
  user_id uuid primary key references auth.users(id) on delete cascade,
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  role text not null check (role in ('owner', 'recruiter')),
  name text not null default '' check (length(name) <= 100)
);
create unique index one_owner_per_org on public.memberships (organisation_id) where role = 'owner';
create index memberships_org on public.memberships (organisation_id);

-- Users who have ever belonged somewhere: they never get an organisation created automatically again.
create table public.onboarded (user_id uuid primary key references auth.users(id) on delete cascade);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and length(email) <= 254
    and email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]{1,64}@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null
);
create unique index one_pending_invite on public.invitations (organisation_id, email) where accepted_at is null;

create function public.my_org() returns uuid language sql stable security definer set search_path = '' as
$$ select organisation_id from public.memberships where user_id = auth.uid() $$;
create function public.my_role() returns text language sql stable security definer set search_path = '' as
$$ select role from public.memberships where user_id = auth.uid() $$;
create function public.my_verified_email() returns text language sql stable security definer set search_path = '' as
$$ select lower(email) from auth.users where id = auth.uid() and email_confirmed_at is not null and deleted_at is null $$;

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null default public.my_org() references public.organisations(id) on delete cascade,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  title text not null check (title = btrim(title) and length(title) between 1 and 200 and title !~ '[[:cntrl:]]'),
  description text not null default '' check (length(description) <= 20000),
  apply_token uuid not null unique default gen_random_uuid(),
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now()
);
create index jobs_org on public.jobs (organisation_id);
create table public.job_skills (
  job_id uuid not null references public.jobs(id) on delete cascade,
  skill text not null check (skill = btrim(skill) and length(skill) between 1 and 60 and skill !~ '[[:cntrl:]]'),
  required boolean not null default true,
  primary key (job_id, skill)
);
create unique index job_skills_no_case_dupes on public.job_skills (job_id, lower(skill));

-- Every function that changes membership takes this lock, so those changes run one at a time.
create function public.lock_membership() returns void language sql security definer set search_path = '' as
$$ select pg_catalog.pg_advisory_xact_lock(727001) $$;

create function public.require_user() returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.my_verified_email() is null then raise exception 'Confirm your email first'; end if;
  perform public.lock_membership();
end $$;
create function public.require_owner() returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_user();
  if public.my_role() is distinct from 'owner' then raise exception 'Only the owner can do this'; end if;
  return public.my_org();
end $$;

create function public.new_organisation(org_name text) returns void language plpgsql security definer set search_path = '' as $$
declare org uuid;
begin
  if public.my_org() is not null then raise exception 'You already belong to an organisation'; end if;
  insert into public.organisations (name) values (btrim(org_name)) returning id into org;
  insert into public.memberships select id, org, 'owner', left(coalesce(raw_user_meta_data->>'name', ''), 100)
    from auth.users where id = auth.uid();
  insert into public.onboarded values (auth.uid()) on conflict do nothing;
end $$;

create function public.create_organisation(org_name text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_user();
  perform public.new_organisation(org_name);
end $$;

create function public.my_invitations() returns table (id uuid, organisation text, expires_at timestamptz)
language sql stable security definer set search_path = '' as
$$ select i.id, o.name, i.expires_at from public.invitations i join public.organisations o on o.id = i.organisation_id
   where i.email = public.my_verified_email() and i.accepted_at is null and i.expires_at > now() $$;

-- First login after sign-up only.
create function public.ensure_membership() returns void language plpgsql security definer set search_path = '' as $$
declare meta jsonb; org_name text;
begin
  if public.my_verified_email() is null then return; end if;
  perform public.lock_membership();
  if public.my_org() is not null or exists (select 1 from public.onboarded where user_id = auth.uid())
     or exists (select 1 from public.my_invitations()) then return; end if;
  select raw_user_meta_data into meta from auth.users where id = auth.uid();
  org_name := btrim(left(regexp_replace(coalesce(meta->>'company', ''), '[[:cntrl:]]', '', 'g'), 200));
  if meta->>'role' = 'recruiter' and org_name <> '' then perform public.new_organisation(org_name); end if;
end $$;

create function public.create_invitation(invitee text) returns void language plpgsql security definer set search_path = '' as $$
declare org uuid := public.require_owner(); addr text := lower(btrim(invitee));
begin
  if addr is null or addr = '' then raise exception 'Enter a valid email'; end if;
  if exists (select 1 from public.memberships m join auth.users u on u.id = m.user_id
             where m.organisation_id = org and lower(u.email) = addr) then
    raise exception 'That person is already a member';
  end if;
  delete from public.invitations where organisation_id = org and accepted_at is null and (email = addr or expires_at <= now());
  if (select count(*) from public.invitations where organisation_id = org and accepted_at is null) >= 50 then
    raise exception 'Too many pending invitations';
  end if;
  begin
    insert into public.invitations (organisation_id, email) values (org, addr);
  exception when check_violation then raise exception 'Enter a valid email';
  end;
end $$;

create function public.revoke_invitation(invite uuid) returns void language plpgsql security definer set search_path = '' as $$
declare org uuid := public.require_owner();
begin
  delete from public.invitations where id = invite and organisation_id = org and accepted_at is null;
  if not found then raise exception 'No pending invitation found'; end if;
end $$;

create function public.accept_invitation(invite uuid, leave_current boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare inv public.invitations; cur public.memberships;
begin
  perform public.require_user();
  select * into inv from public.invitations where id = invite;
  if inv.id is null or inv.email is distinct from public.my_verified_email()
     or inv.accepted_at is not null or inv.expires_at <= clock_timestamp() then
    raise exception 'This invitation is not valid for your account';
  end if;
  select * into cur from public.memberships where user_id = auth.uid();
  if cur.user_id is not null then
    if cur.organisation_id = inv.organisation_id then raise exception 'You are already a member'; end if;
    if leave_current is not true then raise exception 'Confirm that you want to leave your current organisation'; end if;
    if cur.role = 'owner' then
      -- Blocks a job being added between the check and the delete.
      perform 1 from public.organisations where id = cur.organisation_id for update;
      if exists (select 1 from public.memberships where organisation_id = cur.organisation_id and user_id <> auth.uid())
         or exists (select 1 from public.jobs where organisation_id = cur.organisation_id) then
        raise exception 'Transfer ownership or close your organisation first';
      end if;
      delete from public.organisations where id = cur.organisation_id;
    else
      delete from public.memberships where user_id = auth.uid();
    end if;
  end if;
  insert into public.memberships select id, inv.organisation_id, 'recruiter', left(coalesce(raw_user_meta_data->>'name', ''), 100)
    from auth.users where id = auth.uid();
  insert into public.onboarded values (auth.uid()) on conflict do nothing;
  update public.invitations set accepted_at = now(), accepted_by = auth.uid() where id = inv.id;
end $$;

create function public.list_members() returns table (user_id uuid, name text, email text, role text)
language sql stable security definer set search_path = '' as
$$ select m.user_id, m.name, u.email::text, m.role from public.memberships m join auth.users u on u.id = m.user_id
   where m.organisation_id = public.my_org() order by m.role, u.email $$;

create function public.transfer_ownership(new_owner uuid) returns void language plpgsql security definer set search_path = '' as $$
declare org uuid := public.require_owner();
begin
  if not exists (select 1 from public.memberships m join auth.users u on u.id = m.user_id
      where m.user_id = new_owner and m.organisation_id = org and m.role = 'recruiter' and u.email_confirmed_at is not null) then
    raise exception 'The new owner must be a verified recruiter in your organisation';
  end if;
  update public.memberships set role = 'recruiter' where user_id = auth.uid();
  update public.memberships set role = 'owner' where user_id = new_owner;
end $$;

create function public.remove_member(member uuid) returns void language plpgsql security definer set search_path = '' as $$
declare org uuid := public.require_owner();
begin
  delete from public.memberships where user_id = member and organisation_id = org and role = 'recruiter';
  if not found then raise exception 'No such recruiter in your organisation'; end if;
end $$;

create function public.leave_organisation() returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_user();
  delete from public.memberships where user_id = auth.uid() and role = 'recruiter';
  if not found then raise exception 'Owners must transfer ownership or close the organisation'; end if;
end $$;

-- Permanently deletes the organisation, its jobs, skills, invitations and memberships.
create function public.close_organisation(confirm_name text) returns void language plpgsql security definer set search_path = '' as $$
declare org uuid := public.require_owner();
begin
  delete from public.organisations where id = org and name = confirm_name;
  if not found then raise exception 'The name does not match'; end if;
end $$;

-- Covers hard delete (row removed) and soft delete (deleted_at set).
-- The trigger already holds the user's row lock, so it must not wait for the membership lock (deadlock).
create function public.guard_account_deletion() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.deleted_at is not null or new.deleted_at is null) then return new; end if;
  if not pg_catalog.pg_try_advisory_xact_lock(727001) then
    raise exception 'A membership change is in progress. Try deleting again.';
  end if;
  if exists (select 1 from public.memberships where user_id = old.id and role = 'owner') then
    raise exception 'Transfer ownership or close the organisation before deleting this account';
  end if;
  if tg_op = 'UPDATE' then
    delete from public.memberships where user_id = old.id;
    return new;
  end if;
  return old;
end $$;
create trigger guard_account_deletion before delete or update of deleted_at on auth.users
  for each row execute function public.guard_account_deletion();

alter table public.organisations enable row level security;
alter table public.memberships enable row level security;
alter table public.onboarded enable row level security;
alter table public.invitations enable row level security;
alter table public.jobs enable row level security;
alter table public.job_skills enable row level security;

create policy org_read on public.organisations for select to authenticated using (id = public.my_org());
create policy org_rename on public.organisations for update to authenticated
  using (id = public.my_org() and public.my_role() = 'owner') with check (id = public.my_org() and public.my_role() = 'owner');
create policy member_read on public.memberships for select to authenticated using (organisation_id = public.my_org());
create policy invite_read on public.invitations for select to authenticated
  using (organisation_id = public.my_org() and public.my_role() = 'owner');
create policy job_read on public.jobs for select to authenticated using (organisation_id = public.my_org());
create policy job_create on public.jobs for insert to authenticated
  with check (organisation_id = public.my_org() and created_by = auth.uid());
create policy job_update on public.jobs for update to authenticated
  using (organisation_id = public.my_org()) with check (organisation_id = public.my_org());
create policy job_delete on public.jobs for delete to authenticated
  using (organisation_id = public.my_org() and public.my_role() = 'owner');
create policy skill_all on public.job_skills for all to authenticated
  using (exists (select 1 from public.jobs j where j.id = job_id and j.organisation_id = public.my_org()))
  with check (exists (select 1 from public.jobs j where j.id = job_id and j.organisation_id = public.my_org()));

-- Tables: nothing for anon; only named columns are writable.
revoke all on public.organisations, public.memberships, public.onboarded, public.invitations, public.jobs, public.job_skills
  from public, anon, authenticated;
grant select, update (name) on public.organisations to authenticated;
grant select on public.memberships, public.invitations to authenticated;
grant select, delete, insert (title, description, status), update (title, description, status) on public.jobs to authenticated;
grant select, delete, insert (job_id, skill, required), update (required) on public.job_skills to authenticated;

-- Functions: revoke everything, then allow only what the app calls (and what policies need).
revoke execute on function public.my_org(), public.my_role(), public.my_verified_email(), public.lock_membership(),
  public.require_user(), public.require_owner(), public.new_organisation(text), public.create_organisation(text),
  public.my_invitations(), public.ensure_membership(), public.create_invitation(text), public.revoke_invitation(uuid),
  public.accept_invitation(uuid, boolean), public.list_members(), public.transfer_ownership(uuid), public.remove_member(uuid),
  public.leave_organisation(), public.close_organisation(text), public.guard_account_deletion() from public, anon, authenticated;
grant execute on function public.my_org(), public.my_role(), public.create_organisation(text), public.my_invitations(),
  public.ensure_membership(), public.create_invitation(text), public.revoke_invitation(uuid),
  public.accept_invitation(uuid, boolean), public.list_members(), public.transfer_ownership(uuid), public.remove_member(uuid),
  public.leave_organisation(), public.close_organisation(text) to authenticated;
