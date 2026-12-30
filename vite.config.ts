import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, loadEnv } from 'vite';

// Never add a `define` for secrets here: it copies them into browser code.
export default defineConfig(({ mode }) => {
  const key = loadEnv(mode, process.cwd()).VITE_SUPABASE_PUBLISHABLE_KEY ?? '';
  const claims = key.split('.')[1];
  if (key.startsWith('sb_secret_') || (claims && Buffer.from(claims, 'base64url').toString().includes('service_role'))) {
    throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY holds a secret key. Use the publishable key.');
  }
  return { plugins: [react(), tailwindcss()] };
});
