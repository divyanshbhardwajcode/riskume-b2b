import { createApi } from '../server/app';
import express from 'express';
import { expect, test } from 'vitest';
import { me } from '../server/routes/me';

test('rejects a request with no login', async () => {
  const server = express().use('/api/me', me).listen(0);
  const { port } = server.address() as { port: number };
  const res = await fetch(`http://localhost:${port}/api/me`);
  server.close();
  expect(res.status).toBe(401);
});

test('every organisation route needs a login, and bad JSON leaks nothing', async () => {
  const server = createApi().listen(0);
  const url = `http://localhost:${(server.address() as { port: number }).port}/api/organisation`;
  for (const [method, path] of [['POST', ''], ['PATCH', ''], ['GET', '/members'], ['DELETE', '/members/x'], ['POST', '/transfer'],
    ['POST', '/leave'], ['POST', '/close'], ['POST', '/invitations'], ['DELETE', '/invitations/x'], ['POST', '/invitations/x/accept']]) {
    expect((await fetch(url + path, { method })).status, `${method} ${path}`).toBe(401);
  }
  const broken = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  expect(await broken.json()).toEqual({ error: 'Request failed' });
  server.close();
});
