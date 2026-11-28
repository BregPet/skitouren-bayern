import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const root = import.meta.dirname;

// The build holds the app only. The mockups/*.html test and review pages run on the dev server;
// `BUILD_MOCKUPS=1 npm run build` adds them (they pull in the recorded test data).
const input = {};
if (existsSync(resolve(root, 'index.html'))) input.main = resolve(root, 'index.html');
if (process.env.BUILD_MOCKUPS === '1' && existsSync(resolve(root, 'mockups'))) {
  for (const file of readdirSync(resolve(root, 'mockups'))) {
    if (file.endsWith('.html')) input[`mockups/${file.slice(0, -5)}`] = resolve(root, 'mockups', file);
  }
}

export default defineConfig({
  base: './', // relative URLs, so dist/ can be served from any sub-path later
  build: {
    target: 'es2022',
    rollupOptions: { input },
  },
});
