import dotenv from 'dotenv';
import express from 'express';
import path from 'node:path';
import { health } from './routes/health';

dotenv.config({ path: '.env.local' });

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use('/api/health', health);
app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }); });

if (process.env.NODE_ENV === 'production') {
  app.use(express.static('dist'));
  app.get('*', (_req, res) => res.sendFile(path.resolve('dist/index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
}

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`http://localhost:${port}`));
