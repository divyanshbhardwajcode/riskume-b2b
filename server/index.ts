import dotenv from 'dotenv';
import express from 'express';
import path from 'node:path';
import { createApi } from './app';

dotenv.config({ path: '.env.local' });

const production = process.env.NODE_ENV === 'production';
const app = createApi();

if (production) {
  app.use(express.static('dist'));
  app.get('*', (_req, res) => res.sendFile(path.resolve('dist/index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
}

const port = Number(process.env.PORT) || 3000;
// The dev server is reachable from this computer only.
app.listen(port, production ? '0.0.0.0' : '127.0.0.1', () => console.log(`http://localhost:${port}`));
