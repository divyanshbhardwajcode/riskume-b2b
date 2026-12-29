import { Router } from 'express';

export const health = Router().get('/', (_req, res) => {
  res.json({ ok: true, geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_MODEL) });
});
