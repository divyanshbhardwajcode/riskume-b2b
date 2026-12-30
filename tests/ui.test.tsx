// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from '../src/App';

const auth = vi.hoisted(() => ({
  session: null as null | { access_token: string },
  silent: false,
  signUp: vi.fn(), signInWithPassword: vi.fn(), signOut: vi.fn(),
}));
vi.mock('../src/lib/supabase', () => ({
  supabase: { auth: {
    onAuthStateChange: (cb: (e: string, s: unknown) => void) => {
      if (!auth.silent) queueMicrotask(() => cb('INITIAL_SESSION', auth.session));
      return { data: { subscription: { unsubscribe() {} } } };
    },
    signUp: auth.signUp, signInWithPassword: auth.signInWithPassword, signOut: auth.signOut,
  } },
}));

let requests: string[] = [];
let failure: string | null = null; // next change request fails with this message
let offline = false;
let role: 'owner' | 'recruiter' | null = 'owner';
let pending: { id: string; organisation: string }[] = [];
const members = [
  { user_id: 'u1', name: 'Olive', email: 'o@a.co', role: 'owner' },
  { user_id: 'u2', name: 'Ray', email: 'r@a.co', role: 'recruiter' },
];

beforeEach(() => {
  requests = []; role = 'owner'; pending = []; failure = null; offline = false;
  auth.session = { access_token: 't' }; auth.silent = false;
  auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
  auth.signInWithPassword.mockResolvedValue({ data: {}, error: { message: 'Invalid login credentials' } });
  window.history.replaceState(null, '', '/');
  vi.stubGlobal('confirm', () => true);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    requests.push(`${init.method ?? 'GET'} ${url} ${init.body ?? ''}`.trim());
    if (offline) throw new Error('network');
    if (failure && (init.method ?? 'GET') !== 'GET') return new Response(JSON.stringify({ error: failure }), { status: 400 });
    const body = url === '/api/me'
      ? { userId: 'u1', invitations: pending, sent: role === 'owner' ? [{ id: 'i1', email: 'new@a.co' }] : [],
          membership: role && { name: 'Olive', role, organisations: { name: 'Acme' } } }
      : url === '/api/organisation/members' && !init.body && (init.method ?? 'GET') === 'GET' ? { data: members } : { ok: true };
    return new Response(JSON.stringify(body));
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = (line: string) => waitFor(() => expect(requests).toContain(line));

test('signed out: log in shows errors and sign up asks to confirm email', async () => {
  auth.session = null;
  render(<App />);
  await screen.findByRole('heading', { name: 'Recruiter log in' });
  fill(/Email/, 'a@b.co'); fill(/Password/, 'password1'); click('Log in');
  await screen.findByText('Invalid login credentials');
  click('Create an account');
  fill(/Your name/, 'A'); fill(/Company/, 'Acme'); click('Create account');
  await screen.findByText('Check your email to confirm your account, then log in.');
  expect(auth.signUp).toHaveBeenCalledWith({ email: 'a@b.co', password: 'password1', options: { data: { role: 'recruiter', name: 'A', company: 'Acme' } } });
  expect(requests).toEqual([]);
});

const open = async (path: string, heading: string) => {
  window.history.replaceState(null, '', path);
  render(<App />);
  await screen.findByRole('heading', { name: heading, level: 1 });
};
const button = (name: string) => screen.queryByRole('button', { name }) as HTMLButtonElement | null;

test('team, owner: transfer, remove, revoke and invite keep their API calls', async () => {
  await open('/team', 'Team');
  click('Make owner'); await sent('POST /api/organisation/transfer {"userId":"u2"}');
  await screen.findByText('r@a.co is now the owner.');
  click('Remove'); await sent('DELETE /api/organisation/members/u2');
  await waitFor(() => expect(button('Revoke')!.disabled).toBe(false));
  click('Revoke'); await sent('DELETE /api/organisation/invitations/i1');
  await screen.findByText('Invitation revoked.');
  fill(/Invite a recruiter/, 'x@y.co'); click('Save invitation'); await sent('POST /api/organisation/invitations {"email":"x@y.co"}');
});

test('team: cancelling a confirmation sends nothing', async () => {
  vi.stubGlobal('confirm', () => false);
  await open('/team', 'Team');
  click('Make owner'); click('Remove'); click('Revoke');
  expect(requests.filter((r) => !r.startsWith('GET'))).toEqual([]);
});

test('team: a failed invitation shows the reason and keeps the input', async () => {
  await open('/team', 'Team');
  failure = 'That person is already a member';
  fill(/Invite a recruiter/, 'r@a.co'); click('Save invitation');
  expect((await screen.findByRole('alert')).textContent).toBe(failure);
  expect((screen.getByLabelText(/Invite a recruiter/) as HTMLInputElement).value).toBe('r@a.co');
});

test('team and settings, recruiter: no owner actions', async () => {
  role = 'recruiter';
  await open('/team', 'Team');
  for (const name of ['Make owner', 'Remove', 'Revoke', 'Save invitation']) expect(button(name)).toBeNull();
  cleanup();
  await open('/settings', 'Settings');
  for (const name of ['Rename', 'Close organisation permanently']) expect(button(name)).toBeNull();
  expect(screen.queryByText('Danger zone')).toBeNull();
});

test('team, recruiter: leaving calls the API and returns to the workspace', async () => {
  role = 'recruiter';
  await open('/team', 'Team');
  click('Leave organisation'); await sent('POST /api/organisation/leave');
  await waitFor(() => expect(window.location.pathname).toBe('/'));
  await screen.findByText('You left the organisation.');
});

test('settings, owner: rename, and closure needs the exact name', async () => {
  await open('/settings', 'Settings');
  fill(/Organisation name/, 'New'); click('Rename'); await sent('PATCH /api/organisation {"name":"New"}');
  await screen.findByText('Organisation renamed.');
  fill(/to confirm/, 'acme'); expect(button('Close organisation permanently')!.disabled).toBe(true);
  fill(/to confirm/, 'Acme'); click('Close organisation permanently');
  await sent('POST /api/organisation/close {"confirmName":"Acme"}');
  await waitFor(() => expect(window.location.pathname).toBe('/'));
});

test('load failure offers a retry', async () => {
  offline = true;
  window.history.replaceState(null, '', '/team');
  render(<App />);
  await screen.findByText('Could not reach the server. Try again.');
  offline = false; click('Try again');
  await screen.findByRole('heading', { name: 'Team', level: 1 });
  click('Log out'); expect(auth.signOut).toHaveBeenCalled();
});

test('without an organisation, team and settings redirect home', async () => {
  role = null;
  for (const path of ['/team', '/settings']) {
    await open(path, 'Workspace');
    expect(window.location.pathname).toBe('/');
    expect(screen.queryByRole('link', { name: 'Team' })).toBeNull();
    cleanup();
  }
});

test('no organisation: can join an invitation or create one', async () => {
  role = null; pending = [{ id: 'i9', organisation: 'Beta' }];
  render(<App />);
  await screen.findByText('You are not in an organisation.');
  click('Join'); await sent('POST /api/organisation/invitations/i9/accept {"leaveCurrent":false}');
  fill(/New organisation name/, 'Mine'); click('Create organisation'); await sent('POST /api/organisation {"name":"Mine"}');
});

test('routing: guards, unknown addresses, and no redirect while the login is loading', async () => {
  auth.silent = true;
  window.history.replaceState(null, '', '/#access_token=abc');
  render(<App />);
  expect(screen.getByRole('status').textContent).toBe('Loading…');
  expect(window.location.hash).toBe('#access_token=abc');
  cleanup();
  auth.silent = false;
  for (const [signedIn, from, to] of [[false, '/', '/login'], [false, '/nope', '/login'], [true, '/login', '/'], [true, '/nope', '/']] as const) {
    auth.session = signedIn ? { access_token: 't' } : null;
    window.history.replaceState(null, '', from);
    render(<App />);
    await waitFor(() => expect(window.location.pathname, `${signedIn} ${from}`).toBe(to));
    cleanup();
  }
});

test('jobs: empty list, then creating a draft sends the form', async () => {
  const base = globalThis.fetch;
  const job = { id: 'j1', title: 'Dev', description: '', experience: '', department: '', employment_type: null, status: 'draft', updated_at: '2026-01-01T00:00:00.000Z' };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (!url.startsWith('/api/jobs')) return base(url, init);
    requests.push(`${init.method ?? 'GET'} ${url}`);
    return new Response(JSON.stringify({ data: url === '/api/jobs' && init.method === 'GET' ? [] : job }));
  });
  await open('/jobs', 'Jobs');
  await screen.findByText(/No jobs yet/);
  fireEvent.click(screen.getByRole('link', { name: 'New job' }));
  fill(/Job title/, 'Dev'); click('Save draft');
  await screen.findByText('Draft saved.');
  await screen.findByText('Status: Draft');
  expect(requests).toContain('POST /api/jobs');
  click('Delete job'); await sent('DELETE /api/jobs/j1');
});

test('jobs: an approved job is locked; only the owner can return it to draft; failed save keeps edits', async () => {
  const base = globalThis.fetch;
  let status = 'active';
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (!url.startsWith('/api/jobs')) return base(url, init);
    if (init.method === 'PATCH' && String(init.body).includes('title')) return new Response('{"error":"Someone else changed this job."}', { status: 409 });
    if (init.method === 'PATCH') status = 'draft';
    return new Response(JSON.stringify({ data: { id: 'j1', title: 'Dev', description: '', experience: '', department: '', employment_type: null, status, updated_at: status } }));
  });
  role = 'recruiter';
  await open('/jobs/j1', 'Dev');
  expect(screen.getByLabelText(/Job title/).matches(':disabled')).toBe(true);
  expect(button('Return to draft')).toBeNull();
  expect(button('Delete job')).toBeNull();
  expect(screen.getByText(/Only the owner can return it to draft/)).toBeTruthy();
  cleanup();

  role = 'owner';
  await open('/jobs/j1', 'Dev');
  expect(screen.getByLabelText(/Job title/).matches(':disabled')).toBe(true);
  click('Return to draft');
  await screen.findByText('Status: Draft');
  fill(/Job title/, 'My edit'); click('Save changes');
  await screen.findByText('Someone else changed this job.');
  expect((screen.getByLabelText(/Job title/) as HTMLInputElement).value).toBe('My edit');
});

test('jobs: closed jobs are locked and only owners can reopen them', async () => {
  const base = globalThis.fetch;
  let status = 'draft';
  let seq = 1;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (!url.startsWith('/api/jobs')) return base(url, init);
    if (init.method === 'PATCH') status = JSON.parse(String(init.body)).status ?? status;
    return new Response(JSON.stringify({
      data: { id: 'j1', title: 'Dev', description: '', experience: '', department: '', employment_type: null, status, updated_at: `2026-01-01T00:00:0${seq++}.000Z` },
    }));
  });
  await open('/jobs/j1', 'Dev');
  const cleanEvent = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(cleanEvent);
  expect(cleanEvent.defaultPrevented).toBe(false);

  click('Close job');
  await screen.findByText('Status: Closed');
  expect(screen.getByLabelText(/Job title/).matches(':disabled')).toBe(true);
  expect(screen.getByLabelText(/Job description/).matches(':disabled')).toBe(true);
  click('Reopen as draft');
  await screen.findByText('Status: Draft');
  expect(screen.getByLabelText(/Job title/).matches(':disabled')).toBe(false);

  fill(/Job title/, 'Unsaved title');
  const dirtyEvent = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(dirtyEvent);
  expect(dirtyEvent.defaultPrevented).toBe(true);

  const confirmMock = vi.fn(() => false);
  vi.stubGlobal('confirm', confirmMock);
  fireEvent.click(screen.getByRole('link', { name: 'Back to jobs' }));
  await waitFor(() => expect(confirmMock).toHaveBeenCalled());
  expect(window.location.pathname).toBe('/jobs/j1');
  expect((screen.getByLabelText(/Job title/) as HTMLInputElement).value).toBe('Unsaved title');
  cleanup();

  status = 'closed';
  role = 'recruiter';
  await open('/jobs/j1', 'Dev');
  expect(screen.getByLabelText(/Job title/).matches(':disabled')).toBe(true);
  expect(button('Reopen as draft')).toBeNull();
  expect(button('Close job')).toBeNull();
  expect(button('Delete job')).toBeNull();
  expect(screen.getByText(/Only the owner can reopen it as a draft/)).toBeTruthy();
});

test('jobs: sidebar navigation and browser back protect unsaved edits while clean forms navigate freely', async () => {
  const base = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (!url.startsWith('/api/jobs')) return base(url, init);
    if (url === '/api/jobs' && init.method === 'GET') return new Response(JSON.stringify({ data: [] }));
    if (url === '/api/jobs' && init.method === 'POST') {
      return new Response(JSON.stringify({
        data: { id: 'j2', title: 'Created', description: '', experience: '', department: '', employment_type: null, status: 'draft', updated_at: '2026-01-01T00:00:02.000Z' },
      }));
    }
    return new Response(JSON.stringify({
      data: { id: 'j1', title: 'Dev', description: '', experience: '', department: '', employment_type: null, status: 'draft', updated_at: '2026-01-01T00:00:01.000Z' },
    }));
  });

  // Clean form navigates to every sidebar link without prompting.
  for (const [linkName, expectedPath] of [['Workspace', '/'], ['Team', '/team'], ['Settings', '/settings'], ['Jobs', '/jobs']] as const) {
    const confirmMock = vi.fn(() => false);
    vi.stubGlobal('confirm', confirmMock);
    await open('/jobs/j1', 'Dev');
    fireEvent.click(screen.getByRole('link', { name: linkName }));
    await waitFor(() => expect(window.location.pathname).toBe(expectedPath));
    expect(confirmMock, `clean navigation to ${linkName}`).not.toHaveBeenCalled();
    cleanup();
  }

  // Dirty form prompts on every sidebar link; cancel stays and keeps edits, confirm navigates.
  for (const [linkName, expectedPath] of [['Workspace', '/'], ['Team', '/team'], ['Settings', '/settings'], ['Jobs', '/jobs']] as const) {
    await open('/jobs/j1', 'Dev');
    fill(/Job title/, 'Unsaved change');
    const cancelMock = vi.fn(() => false);
    vi.stubGlobal('confirm', cancelMock);
    fireEvent.click(screen.getByRole('link', { name: linkName }));
    await waitFor(() => expect(cancelMock).toHaveBeenCalledTimes(1));
    expect(window.location.pathname).toBe('/jobs/j1');
    expect((screen.getByLabelText(/Job title/) as HTMLInputElement).value).toBe('Unsaved change');

    const okMock = vi.fn(() => true);
    vi.stubGlobal('confirm', okMock);
    fireEvent.click(screen.getByRole('link', { name: linkName }));
    await waitFor(() => expect(window.location.pathname).toBe(expectedPath));
    expect(okMock).toHaveBeenCalledTimes(1);
    cleanup();
  }

  // Browser back navigation warns when dirty and cancelling preserves route and edits.
  window.history.replaceState(null, '', '/jobs');
  render(<App />);
  await screen.findByRole('heading', { name: 'Jobs', level: 1 });
  fireEvent.click(screen.getByRole('link', { name: 'New job' }));
  await screen.findByRole('heading', { name: 'New job', level: 1 });
  fill(/Job title/, 'Draft in progress');
  const backCancel = vi.fn(() => false);
  vi.stubGlobal('confirm', backCancel);
  window.history.back();
  await waitFor(() => expect(backCancel).toHaveBeenCalled());
  await waitFor(() => expect(window.location.pathname).toBe('/jobs/new'));
  expect((screen.getByLabelText(/Job title/) as HTMLInputElement).value).toBe('Draft in progress');

  // Saving a new draft clears dirty state and redirects without prompting.
  const saveConfirm = vi.fn(() => false);
  vi.stubGlobal('confirm', saveConfirm);
  click('Save draft');
  await screen.findByText('Draft saved.');
  expect(window.location.pathname).toBe('/jobs/j2');
  expect(saveConfirm).not.toHaveBeenCalled();
});

test('jobs: list failure retries, new job keeps input on error, and cancel reload keeps edits', async () => {
  const base = globalThis.fetch;
  let failList = true;
  let failReload = true;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (!url.startsWith('/api/jobs')) return base(url, init);
    if (url === '/api/jobs' && init.method === 'GET') {
      if (failList) { failList = false; return new Response('{"error":"Server busy"}', { status: 500 }); }
      return new Response(JSON.stringify({ data: [{ id: 'j1', title: 'Dev', department: '', employment_type: null, status: 'draft', updated_at: '2026-01-01T00:00:00.000Z' }] }));
    }
    if (url === '/api/jobs' && init.method === 'POST') return new Response('{"error":"Enter a job title"}', { status: 400 });
    if (init.method === 'PATCH' && failReload) { failReload = false; return new Response('{"error":"Conflict"}', { status: 409 }); }
    return new Response(JSON.stringify({ data: { id: 'j1', title: 'Saved', description: '', experience: '', department: '', employment_type: null, status: 'draft', updated_at: '2026-01-01T00:00:01.000Z' } }));
  });
  await open('/jobs', 'Jobs');
  await screen.findByText('Server busy');
  click('Try again');
  await screen.findByRole('link', { name: 'Dev' });
  fireEvent.click(screen.getByRole('link', { name: 'New job' }));
  fill(/Job title/, 'Kept title'); click('Save draft');
  await screen.findByText('Enter a job title');
  expect((screen.getByLabelText(/Job title/) as HTMLInputElement).value).toBe('Kept title');
  cleanup();

  await open('/jobs/j1', 'Saved');
  fill(/Job title/, 'Draft edit'); click('Save changes');
  await screen.findByText('Conflict');
  vi.stubGlobal('confirm', () => false);
  click('Reload job');
  expect((screen.getByLabelText(/Job title/) as HTMLInputElement).value).toBe('Draft edit');
  vi.stubGlobal('confirm', () => true);
  click('Reload job');
  await waitFor(() => expect((screen.getByLabelText(/Job title/) as HTMLInputElement).value).toBe('Saved'));
});

test('jobs: navigating between jobs clears messages and ignores stale responses', async () => {
  const base = globalThis.fetch;
  let resolveJ1!: (r: Response) => void;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url === '/api/jobs/j1') return new Promise<Response>((r) => { resolveJ1 = r; });
    if (url === '/api/jobs/j2') {
      return new Response(JSON.stringify({
        data: { id: 'j2', title: 'Job Two', description: '', experience: '', department: '', employment_type: null, status: 'draft', updated_at: '2026-01-01T00:00:02.000Z' },
      }));
    }
    return base(url, init);
  });
  window.history.replaceState(null, '', '/jobs/j1');
  const { rerender } = render(<App />);
  await waitFor(() => expect(resolveJ1).toBeDefined());
  window.history.pushState(null, '', '/jobs/j2');
  window.dispatchEvent(new PopStateEvent('popstate'));
  rerender(<App />);
  await screen.findByRole('heading', { name: 'Job Two', level: 1 });
  resolveJ1(new Response(JSON.stringify({
    data: { id: 'j1', title: 'Stale Job One', description: '', experience: '', department: '', employment_type: null, status: 'draft', updated_at: '2026-01-01T00:00:01.000Z' },
  })));
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.getByRole('heading', { name: 'Job Two', level: 1 })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Stale Job One' })).toBeNull();
});
