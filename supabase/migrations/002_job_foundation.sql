-- Run ONCE, after 001_organisations.sql.
-- It is not repeatable: a second run stops with an error inside a transaction and changes nothing.
-- It deletes no rows and no columns. The only data change is job status 'open' -> 'draft'.
begin;
set local lock_timeout = '5s';

do $$ begin
  if to_regclass('public.jobs') is null or to_regclass('public.job_skills') is null then
    raise exception 'Run 001_organisations.sql first';
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'jobs' and column_name = 'updated_at') then
    raise exception 'Migration 002 has already been applied';
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint
                 where conrelid = 'public.jobs'::regclass and conname = 'jobs_status_check') then
    raise exception 'Expected constraint jobs_status_check from 001_organisations.sql is missing';
  end if;
  if exists (select 1 from pg_catalog.pg_proc p
             join pg_catalog.pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname in ('guard_job', 'guard_job_skill', 'touch_job')) then
    raise exception 'Migration 002 objects already exist';
  end if;
end $$;

alter table public.jobs
  add column experience text not null default ''
    check (experience = btrim(experience) and length(experience) <= 500 and experience !~ '[[:cntrl:]]'),
  add column employment_type text
    check (employment_type in ('full_time', 'part_time', 'contract', 'internship')),
  add column department text not null default ''
    check (department = btrim(department) and length(department) <= 100 and department !~ '[[:cntrl:]]'),
  add column updated_at timestamptz not null default pg_catalog.date_trunc('milliseconds', now());

-- 'open' becomes 'draft' because no existing job has been approved yet.
alter table public.jobs drop constraint jobs_status_check;
update public.jobs set status = 'draft' where status = 'open';
alter table public.jobs
  alter column status set default 'draft',
  add constraint jobs_status_check check (status in ('draft', 'active', 'closed'));

-- Status and content rules.
--   draft -> active  (approval only, via a future SECURITY DEFINER RPC)
--   draft -> closed  (owner or recruiter in organisation)
--   active -> closed (owner or recruiter in organisation; content cannot change)
--   active -> draft  (organisation owner only; content cannot change in the same update)
--   closed -> draft  (organisation owner only; content cannot change in the same update)
--   closed -> active is forbidden even for privileged callers
-- Both active and closed jobs are immutable specifications: content and skills can only change in draft.
create function public.guard_job() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'active' and (tg_op = 'INSERT' or old.status <> 'active') then
    -- current_user is the API role for direct requests, and the function owner inside SECURITY DEFINER.
    if current_user in ('anon', 'authenticated', 'service_role') then
      raise exception 'A job becomes active only through approval';
    end if;
    -- Defense in depth: even a future SECURITY DEFINER approval function cannot cross organisations
    -- or bypass email verification when invoked on behalf of an API user.
    if pg_catalog.current_setting('role', true) in ('anon', 'authenticated') or auth.uid() is not null then
      if public.my_verified_email() is null
         or public.my_org() is distinct from new.organisation_id
         or (tg_op = 'UPDATE' and public.my_org() is distinct from old.organisation_id) then
        raise exception 'Not allowed';
      end if;
    end if;
    if tg_op = 'UPDATE' and old.status <> 'draft' then
      raise exception 'Only a draft job can be approved';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    -- Enforce organisation membership and owner-only transitions out of active/closed into draft.
    if old.status in ('active', 'closed') and new.status <> old.status
       and (pg_catalog.current_setting('role', true) in ('anon', 'authenticated') or auth.uid() is not null) then
      if public.my_org() is distinct from old.organisation_id
         or public.my_org() is distinct from new.organisation_id then
        raise exception 'Not allowed';
      end if;
      if new.status = 'draft' and public.my_role() is distinct from 'owner' then
        if old.status = 'active' then
          raise exception 'Only the owner can return an active job to draft';
        end if;
        raise exception 'Only the owner can reopen a closed job';
      end if;
    end if;

    -- Active and closed jobs are immutable: return/reopen to draft first in a separate update.
    if old.status in ('active', 'closed')
       and (new.title, new.description, new.experience, new.employment_type, new.department, new.organisation_id)
           is distinct from (old.title, old.description, old.experience, old.employment_type, old.department, old.organisation_id) then
      if old.status = 'active' then
        raise exception 'Return the job to draft before editing it';
      end if;
      raise exception 'Reopen the job as draft before editing it';
    end if;

    -- Always advance by at least 1 ms at millisecond precision, so rapid saves within the same
    -- millisecond cannot look identical and JavaScript Date round-trips match exactly.
    new.updated_at := greatest(
      pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp()),
      pg_catalog.date_trunc('milliseconds', old.updated_at) + interval '1 millisecond'
    );
  else
    new.updated_at := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  end if;
  return new;
end $$;
create trigger guard_job before insert or update on public.jobs
  for each row execute function public.guard_job();

-- Skills are part of the job specification: locked while the job is active or closed.
-- Handles INSERT, DELETE, same-job UPDATE, and cross-job UPDATE (checks both source and destination).
-- Uses FOR NO KEY UPDATE in ascending UUID order to serialize against approvals, edits, and opposing
-- skill moves (A -> B vs B -> A) without FOR SHARE -> FOR NO KEY UPDATE upgrade deadlocks.
-- During ON DELETE CASCADE from public.jobs, the parent row is already deleted and invisible here,
-- so legitimate cascading deletion succeeds while direct skill changes on active or closed jobs are
-- rejected for every role (including future SECURITY DEFINER functions).
create function public.guard_job_skill() returns trigger language plpgsql set search_path = '' as $$
declare
  first_job uuid;
  second_job uuid;
  first_state text;
  first_org uuid;
  second_state text;
  second_org uuid;
begin
  if tg_op = 'INSERT' then
    first_job := new.job_id;
  elsif tg_op = 'DELETE' then
    first_job := old.job_id;
  elsif old.job_id = new.job_id then
    first_job := new.job_id;
  elsif old.job_id < new.job_id then
    first_job := old.job_id;
    second_job := new.job_id;
  else
    first_job := new.job_id;
    second_job := old.job_id;
  end if;

  select status, organisation_id into first_state, first_org
    from public.jobs where id = first_job for no key update;
  if first_state = 'active' then
    raise exception 'Return the job to draft before changing its skills';
  end if;
  if first_state = 'closed' then
    raise exception 'Reopen the job as draft before changing its skills';
  end if;

  if second_job is not null then
    select status, organisation_id into second_state, second_org
      from public.jobs where id = second_job for no key update;
    if second_state = 'active' then
      raise exception 'Return the job to draft before changing its skills';
    end if;
    if second_state = 'closed' then
      raise exception 'Reopen the job as draft before changing its skills';
    end if;
    -- Only compare when both rows are visible. For API roles, RLS hides cross-organisation rows
    -- and rejects the move in WITH CHECK without leaking another organisation's job existence.
    if first_org is not null and second_org is not null and first_org <> second_org then
      raise exception 'Cannot move a skill between organisations';
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
create trigger guard_job_skill before insert or update or delete on public.job_skills
  for each row execute function public.guard_job_skill();

-- Every accepted skill change counts as a job change so stale edits and approvals are rejected.
-- On a skill move, both source and destination jobs are touched in the same ascending UUID order
-- already locked by guard_job_skill().
-- SECURITY DEFINER only because API users may not write jobs.updated_at; it changes nothing else.
create function public.touch_job() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  first_job uuid;
  second_job uuid;
begin
  if tg_op = 'INSERT' then
    first_job := new.job_id;
  elsif tg_op = 'DELETE' then
    first_job := old.job_id;
  elsif old.job_id = new.job_id then
    first_job := new.job_id;
  elsif old.job_id < new.job_id then
    first_job := old.job_id;
    second_job := new.job_id;
  else
    first_job := new.job_id;
    second_job := old.job_id;
  end if;

  update public.jobs set updated_at = updated_at where id = first_job;
  if second_job is not null then
    update public.jobs set updated_at = updated_at where id = second_job;
  end if;
  return null;
end $$;
create trigger touch_job after insert or update or delete on public.job_skills
  for each row execute function public.touch_job();

revoke execute on function public.guard_job(), public.guard_job_skill(), public.touch_job() from public, anon, authenticated;

grant insert (experience, employment_type, department), update (experience, employment_type, department)
  on public.jobs to authenticated;

-- Delivered atomically on commit; discarded if the transaction rolls back.
notify pgrst, 'reload schema';
commit;
