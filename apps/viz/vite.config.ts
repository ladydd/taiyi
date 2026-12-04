import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' so the static build works from any path (GitHub Pages serves under /taiyi/).
export default defineConfig({
  base: './',
  plugins: [react()],
  server: { port: 5173, host: '127.0.0.1' },
  build: { outDir: 'dist', sourcemap: true },
});
