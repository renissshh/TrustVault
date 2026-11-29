import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  // API_URL lets a test run point the site at another API; normally it is the local server on 5000.
  server: { port: 5173, proxy: { '/api': process.env.API_URL || 'http://localhost:5000' } },
  build: {
    // three.js (~600 kB) gets its own chunk, so a change to the 3D scene does not make returning visitors download it
    // again. It is loaded only when the main page shows the 3D model (Landing.jsx imports that lazily).
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'three', test: /node_modules[\\/]three[\\/]/ }] } } },
    // ponytail: only two chunks pass 500 kB, and both load on demand: three (the 3D model) and heic2any (1.3 MB, only
    // when someone picks an iPhone HEIC photo). The limit sits above them; lower it if either one gets split up.
    chunkSizeWarningLimit: 1400,
  },
});
