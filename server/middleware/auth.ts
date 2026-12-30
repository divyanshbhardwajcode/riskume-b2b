import { createClient } from '@supabase/supabase-js';
import type { RequestHandler } from 'express';

/** Verifies the login and gives the route a client limited by row-level security. */
export const requireUser: RequestHandler = async (req, res, next) => {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  if (!token) return void res.status(401).json({ error: 'Log in first' });
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } = process.env;
  if (!url || !key) return void res.status(503).json({ error: 'Supabase is not configured' });
  try {
    const db = createClient(url, key, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false },
    });
    const { data, error } = await db.auth.getUser(token);
    if (error || !data.user) return void res.status(401).json({ error: 'Your login has expired' });
    res.locals.db = db;
    res.locals.userId = data.user.id;
    next();
  } catch {
    res.status(503).json({ error: 'Could not check your login' });
  }
};
