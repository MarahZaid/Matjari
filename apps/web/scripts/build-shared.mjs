import { mkdir } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const [outDir, mode, ...extra] = process.argv.slice(2);
if (!outDir || !isAbsolute(outDir) || !outDir.endsWith('/dist-shared') ||
    !['mysql', 'relevance'].includes(mode) || extra.length) {
  throw new Error('Usage: build-shared.mjs /absolute/new-release/dist-shared mysql|relevance');
}
// Refuse an existing output directory, including a symlink at this path.
await mkdir(outDir);
for (const name of Object.keys(process.env)) {
  if (name.startsWith('VITE_')) delete process.env[name];
}
process.env.VITE_API_URL = '/';
process.env.VITE_PRODUCT_SEARCH_ENABLED = mode === 'relevance' ? '1' : '0';
await build({ root: fileURLToPath(new URL('../', import.meta.url)), mode: 'shared',
  envDir: false, build: { outDir, emptyOutDir: false } });
