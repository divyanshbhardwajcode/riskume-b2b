import { type FormEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useBlocker, useLocation, useNavigate, useParams } from 'react-router-dom';
import { button, card, dangerButton, field, link } from '../components/styles';
import { useAccount } from '../lib/account';
import { type Job, STATUS_LABELS, TYPE_LABELS } from '../lib/jobs';

function isDirty(form: HTMLFormElement, job?: Job) {
  const data = new FormData(form);
  const initial: Record<string, string> = {
    title: job?.title ?? '',
    description: job?.description ?? '',
    experience: job?.experience ?? '',
    employmentType: job?.employment_type ?? '',
    department: job?.department ?? '',
  };
  return Object.entries(initial).some(([k, v]) => String(data.get(k) ?? '') !== v);
}

function useUnsavedChangesGuard(dirtyRef: RefObject<boolean>, dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Blocks all internal React Router navigation (sidebar links, Back to jobs, and browser back/forward).
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      Boolean(dirtyRef.current) && currentLocation.pathname !== nextLocation.pathname,
  );
  const prompted = useRef<unknown>(null);
  useEffect(() => {
    if (blocker.state !== 'blocked') {
      prompted.current = null;
      return;
    }
    if (prompted.current === blocker.location) return;
    prompted.current = blocker.location;
    if (confirm('Leave this page? Your unsaved edits are lost.')) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
}

function JobForm({ job, busy, locked, submit, onSubmit, onDirtyChange }: {
  job?: Job; busy: boolean; locked?: boolean; submit: string;
  onSubmit: (values: object) => void; onDirtyChange?: (dirty: boolean) => void;
}) {
  function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || locked) return;
    onSubmit(Object.fromEntries(new FormData(e.currentTarget)));
  }
  function checkDirty(e: FormEvent<HTMLFormElement>) {
    onDirtyChange?.(isDirty(e.currentTarget, job));
  }
  return (
    <form onSubmit={send} onInput={checkDirty} onChange={checkDirty}>
      <fieldset disabled={locked || busy} className="space-y-4">
        <label className="block">Job title<input name="title" required maxLength={200} defaultValue={job?.title} className={field} /></label>
        <label className="block">Job description<textarea name="description" rows={12} maxLength={20000} defaultValue={job?.description} className={field} /></label>
        <label className="block">Experience required<input name="experience" maxLength={500} placeholder="For example: 2+ years with Python" defaultValue={job?.experience} className={field} /></label>
        <label className="block">Employment type
          <select name="employmentType" defaultValue={job?.employment_type ?? ''} className={field}>
            <option value="">Not specified</option>
            {Object.entries(TYPE_LABELS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
        <label className="block">Department<input name="department" maxLength={100} defaultValue={job?.department} className={field} /></label>
        <button className={button} disabled={busy}>{submit}</button>
      </fieldset>
    </form>
  );
}

export function NewJobPage() {
  const { api } = useAccount();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const updateDirty = useCallback((next: boolean) => { dirtyRef.current = next; setDirty(next); }, []);
  useUnsavedChangesGuard(dirtyRef, dirty);

  async function create(values: object) {
    setBusy(true);
    setError('');
    try {
      const { data } = await api('/jobs', 'POST', values);
      updateDirty(false);
      navigate(`/jobs/${data.id}`, { state: { message: 'Draft saved.' } });
    } catch (e) {
      setError((e as Error).message); // the form keeps what was typed
      setBusy(false);
    }
  }
  return (
    <>
      <Link to="/jobs" className={link}>Back to jobs</Link>
      <h1 className="text-2xl font-semibold">New job</h1>
      {error && <p role="alert" className="text-red-800">{error}</p>}
      <JobForm busy={busy} submit="Save draft" onSubmit={create} onDirtyChange={updateDirty} />
    </>
  );
}

export function JobPage() {
  const { id } = useParams();
  const { api, me } = useAccount();
  const navigate = useNavigate();
  const location = useLocation();
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const updateDirty = useCallback((next: boolean) => { dirtyRef.current = next; setDirty(next); }, []);
  const [message, setMessage] = useState<string>(location.state?.message ?? '');
  const latest = useRef(0);
  const activeId = useRef(id);
  activeId.current = id;
  const owner = me!.membership!.role === 'owner';
  useUnsavedChangesGuard(dirtyRef, dirty);

  // Forget the one-off navigation message so a browser refresh does not repeat it.
  useEffect(() => {
    if (location.state) navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate]);

  const load = useCallback((initial = false) => {
    const run = ++latest.current;
    setError('');
    setJob(null);
    updateDirty(false);
    setBusy(false);
    if (!initial) setMessage('');
    api(`/jobs/${id}`).then(
      (r) => { if (run === latest.current) setJob(r.data); },
      (e) => { if (run === latest.current) setError(e.message); },
    );
  }, [api, id, updateDirty]);

  const prevId = useRef<string | undefined>(id);
  useEffect(() => {
    const changed = prevId.current !== id;
    prevId.current = id;
    load(!changed);
    return () => { latest.current++; };
  }, [id, load]);

  async function run(work: () => Promise<void>) {
    const targetId = id;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
    } catch (e) {
      if (activeId.current === targetId) setError((e as Error).message);
    }
    if (activeId.current === targetId) setBusy(false);
  }
  const update = (values: object, done: string) => run(async () => {
    const targetId = id;
    const { data } = await api(`/jobs/${targetId}`, 'PATCH', { ...values, updatedAt: job!.updated_at });
    if (activeId.current !== targetId) return;
    setJob(data);
    updateDirty(false);
    setMessage(done);
  });
  function remove() {
    if (!confirm(`Delete "${job!.title}" permanently?`)) return;
    run(async () => {
      const targetId = id;
      await api(`/jobs/${targetId}`, 'DELETE');
      if (activeId.current === targetId) {
        updateDirty(false);
        navigate('/jobs');
      }
    });
  }
  function reloadJob() {
    if (dirtyRef.current && !confirm('Reload the saved job? Your unsaved edits are lost.')) return;
    load();
  }

  const locked = job ? job.status !== 'draft' : false;
  const canReopen = job?.status === 'closed' && owner;
  const canClose = job ? job.status !== 'closed' : false;

  return (
    <>
      <Link to="/jobs" className={link}>Back to jobs</Link>
      {message && <p role="status" className="text-green-800">{message}</p>}
      {error && (
        <div role="alert" className="space-y-2 text-red-800">
          <p>{error}</p>
          {/* Reloading replaces the form, so warn only when there are unsaved edits. Other errors keep what was typed. */}
          <button type="button" className={link} onClick={reloadJob}>Reload job</button>
        </div>
      )}
      {!job && !error && <p role="status">Loading job…</p>}
      {job && (
        <>
          <h1 className="text-2xl font-semibold break-words">{job.title}</h1>
          <p>Status: {STATUS_LABELS[job.status]}</p>
          {job.status === 'active' && (
            owner
              ? <p>This job is approved. <button type="button" className={link} disabled={busy} onClick={() => update({ status: 'draft' }, 'Job returned to draft.')}>Return to draft</button> to edit it.</p>
              : <p>This job is approved. Only the owner can return it to draft to edit it.</p>
          )}
          {job.status === 'closed' && (
            <p>{owner ? 'This job is closed. Reopen it as a draft to edit it.' : 'This job is closed. Only the owner can reopen it as a draft to edit it.'}</p>
          )}
          <JobForm key={job.updated_at} locked={locked} job={job} busy={busy} submit="Save changes" onSubmit={(v) => update(v, 'Changes saved.')} onDirtyChange={updateDirty} />
          {(canReopen || canClose || owner) && (
            <div className={card}>
              {canReopen && (
                <button type="button" className={link} disabled={busy} onClick={() => update({ status: 'draft' }, 'Job reopened as a draft.')}>Reopen as draft</button>
              )}
              {canClose && (
                <button type="button" className={link} disabled={busy} onClick={() => confirm(dirtyRef.current ? 'Close this job? Unsaved edits are lost.' : 'Close this job?') && update({ status: 'closed' }, 'Job closed.')}>Close job</button>
              )}
              {owner && <button type="button" className={`${dangerButton} block`} disabled={busy} onClick={remove}>Delete job</button>}
            </div>
          )}
        </>
      )}
    </>
  );
}
