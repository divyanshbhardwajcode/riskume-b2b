import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { button, card } from '../components/styles';
import { useAccount } from '../lib/account';
import { type JobSummary, STATUS_LABELS, TYPE_LABELS } from '../lib/jobs';

export function JobsPage() {
  const { api } = useAccount();
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(0);

  const load = useCallback(() => {
    const run = ++latest.current;
    setError('');
    api('/jobs').then(
      (r) => { if (run === latest.current) setJobs(r.data); },
      (e) => { if (run === latest.current) setError(e.message); },
    );
  }, [api]);
  useEffect(() => {
    load();
    return () => { latest.current++; };
  }, [load]);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Jobs</h1>
        <Link to="/jobs/new" className={button}>New job</Link>
      </div>
      {error && <div role="alert" className={card}><p>{error}</p><button type="button" className={button} onClick={load}>Try again</button></div>}
      {!jobs && !error && <p role="status">Loading jobs…</p>}
      {jobs?.length === 0 && <p className={card}>No jobs yet. Create one to get started.</p>}
      {jobs && jobs.length > 0 && (
        <ul className="space-y-2">
          {jobs.map((j) => (
            <li key={j.id} className={card}>
              <Link to={`/jobs/${j.id}`} className="font-semibold break-words text-blue-700 underline">{j.title}</Link>
              <p className="text-sm">{[STATUS_LABELS[j.status], j.department, j.employment_type && TYPE_LABELS[j.employment_type]].filter(Boolean).join(' · ')}</p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
