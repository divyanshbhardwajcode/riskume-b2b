// Live check against your Supabase project. Use TEST accounts only.
// First, in the app: owner signs up, invites colleague, colleague joins, outsider signs up separately.
//   node --env-file=.env.local scripts/check-access.mjs owner pass colleague pass outsider pass
import { createClient } from '@supabase/supabase-js';
import { pathToFileURL } from 'node:url';

export async function runChecks(owner, mate, outsider, log = console.log) {
  let failures = 0;
  const check = (label, ok) => { log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failures++; };
  const none = (r) => !r.error && r.data.length === 0;
  const denied = (r, message) => Boolean(r.error) && (!message || r.error.message.includes(message));
  const must = async (request) => { const r = await request; if (r.error) throw new Error(r.error.message); return r.data; };

  const orgId = await must(owner.rpc('my_org'));
  const otherId = await must(outsider.rpc('my_org'));
  if (!orgId || (await must(mate.rpc('my_org'))) !== orgId || !otherId || otherId === orgId) {
    throw new Error('Set up first: owner and colleague in one organisation, outsider in another');
  }
  const org = await must(owner.from('organisations').select('name').eq('id', orgId).single());
  const members = await must(owner.rpc('list_members'));
  const email = `access-check-${Date.now()}@example.com`;
  let job;
  try {
    job = await must(owner.from('jobs').insert({ title: 'Access check' }).select().single());
    await must(owner.from('job_skills').insert({ job_id: job.id, skill: 'react' }));
    await must(owner.rpc('create_invitation', { invitee: email }));
    const invite = await must(owner.from('invitations').select('id').eq('email', email).single());

    // Jobs and skills
    check('colleague can read the job', (await mate.from('jobs').select().eq('id', job.id)).data?.length === 1);
    check('colleague can update the job', (await mate.from('jobs').update({ title: 'Edited' }).eq('id', job.id).select()).data?.length === 1);
    check('colleague cannot delete the job', none(await mate.from('jobs').delete().eq('id', job.id).select()));
    check('colleague cannot change protected columns', denied(await mate.from('jobs').update({ organisation_id: otherId }).eq('id', job.id)));
    check('outsider cannot read the job', none(await outsider.from('jobs').select().eq('id', job.id)));
    check('outsider cannot update the job', none(await outsider.from('jobs').update({ title: 'x' }).eq('id', job.id).select()));
    check('outsider cannot delete the job', none(await outsider.from('jobs').delete().eq('id', job.id).select()));
    check('outsider cannot read skills', none(await outsider.from('job_skills').select().eq('job_id', job.id)));
    check('outsider cannot add skills', denied(await outsider.from('job_skills').insert({ job_id: job.id, skill: 'x' })));
    check('outsider cannot add a job to this organisation', denied(await outsider.from('jobs').insert({ organisation_id: orgId, title: 'x' })));

    // Memberships
    check('colleague sees the members', (await mate.from('memberships').select().eq('organisation_id', orgId)).data?.length === members.length);
    check('outsider cannot read memberships', none(await outsider.from('memberships').select().eq('organisation_id', orgId)));
    check('outsider member list has no one from here', !(await must(outsider.rpc('list_members'))).some((p) => members.some((m) => m.user_id === p.user_id)));
    check('colleague cannot change roles', denied(await mate.from('memberships').update({ role: 'owner' }).eq('organisation_id', orgId)));
    check('colleague cannot transfer ownership', denied(await mate.rpc('transfer_ownership', { new_owner: members.find((m) => m.role === 'owner').user_id }), 'Only the owner'));
    check('colleague cannot close the organisation', denied(await mate.rpc('close_organisation', { confirm_name: 'not-the-name' }), 'Only the owner'));
    check('outsider cannot remove a member', denied(await outsider.rpc('remove_member', { member: members.find((m) => m.role === 'recruiter').user_id })));

    // Invitations
    check('colleague cannot read invitations', none(await mate.from('invitations').select().eq('organisation_id', orgId)));
    check('outsider cannot read invitations', none(await outsider.from('invitations').select().eq('organisation_id', orgId)));
    check('colleague cannot invite', denied(await mate.rpc('create_invitation', { invitee: email }), 'Only the owner'));
    check('outsider cannot accept someone else\'s invitation', denied(await outsider.rpc('accept_invitation', { invite: invite.id, leave_current: false }), 'not valid'));
    check('outsider cannot revoke it', denied(await outsider.rpc('revoke_invitation', { invite: invite.id })));
    check('colleague cannot revoke it', denied(await mate.rpc('revoke_invitation', { invite: invite.id }), 'Only the owner'));

    // Renaming
    check('colleague cannot rename', none(await mate.from('organisations').update({ name: 'x' }).eq('id', orgId).select()));
    check('outsider cannot read the organisation', none(await outsider.from('organisations').select().eq('id', orgId)));
    check('outsider cannot rename', none(await outsider.from('organisations').update({ name: 'x' }).eq('id', orgId).select()));
    check('owner can rename', (await owner.from('organisations').update({ name: 'Access check name' }).eq('id', orgId).select()).data?.length === 1);

    check('owner can revoke', !(await owner.rpc('revoke_invitation', { invite: invite.id })).error);
    check('job is intact', (await owner.from('jobs').select().eq('id', job.id)).data?.[0]?.title === 'Edited');
  } finally {
    await owner.from('organisations').update({ name: org.name }).eq('id', orgId);
    await owner.from('invitations').select('id').eq('email', email).then(async (r) => {
      for (const i of r.data ?? []) await owner.rpc('revoke_invitation', { invite: i.id });
    });
    if (job) await owner.from('jobs').delete().eq('id', job.id);
  }
  return failures;
}

async function main(args) {
  if (args.length !== 6) throw new Error('Give three email and password pairs: owner, colleague, outsider');
  const login = async (email, password) => {
    const db = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
    const { error } = await db.auth.signInWithPassword({ email, password });
    if (error) throw new Error(`${email}: ${error.message}`);
    return db;
  };
  const failures = await runChecks(await login(args[0], args[1]), await login(args[2], args[3]), await login(args[4], args[5]));
  console.log(failures ? `${failures} check(s) FAILED` : 'All checks passed');
  process.exitCode = failures ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
