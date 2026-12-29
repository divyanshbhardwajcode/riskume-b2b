import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

function App() {
  const [status, setStatus] = useState('Checking the server…');
  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => setStatus(d.geminiConfigured ? 'Server running. Gemini is configured.' : 'Server running. Gemini is not configured yet.'))
      .catch(() => setStatus('Could not reach the server. Start it with npm run dev.'));
  }, []);
  return (
    <main className="mx-auto max-w-xl p-8">
      <h1 className="text-2xl font-semibold">Risk-Ume</h1>
      <p className="mt-2">Resume claims, checked against evidence.</p>
      <p className="mt-6 border-t pt-4 text-sm" role="status">{status}</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
