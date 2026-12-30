import express, { type ErrorRequestHandler } from 'express';
import { health } from './routes/health';
import { jobs } from './routes/jobs';
import { me } from './routes/me';
import { organisation } from './routes/organisation';

export function createApi() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use('/api/health', health);
  app.use('/api/me', me);
  app.use('/api/jobs', jobs);
  app.use('/api/organisation', organisation);
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }); });
  // Never send stack traces to the browser.
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(err.status === 413 ? 413 : err.status === 400 ? 400 : 500).json({ error: 'Request failed' });
  };
  app.use(onError);
  return app;
}
