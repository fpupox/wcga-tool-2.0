import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');
const outDir = path.join(root, 'dist');

function copyTree(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

// Compatibility fallback for Vercel projects that run the default `vite build`
// command instead of the explicit `build:agent-ui` command from vercel.json.
// The real app is static under public/; this build copies it to dist/.
export default defineConfig({
  publicDir: false,
  plugins: [
    {
      name: 'wcga-copy-public',
      closeBundle() {
        fs.rmSync(outDir, { recursive: true, force: true });
        copyTree(publicDir, outDir);
      },
    },
  ],
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: path.join(publicDir, 'app.js'),
    },
  },
});
