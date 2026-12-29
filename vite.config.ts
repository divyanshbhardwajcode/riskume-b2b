import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// Never add a `define` for secrets here: it copies them into browser code.
export default defineConfig({ plugins: [react(), tailwindcss()] });
