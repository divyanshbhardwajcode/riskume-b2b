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
