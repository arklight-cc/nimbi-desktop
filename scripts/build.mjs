// Builds the Electron main process and the body page's preload into dist/ (electron itself stays outside).
import { build } from 'esbuild';

for (const [entry, out] of [['src/main.ts', 'dist/main.cjs'], ['src/preload.ts', 'dist/preload.cjs']]) await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: out,
  external: ['electron'],
  sourcemap: true,
  logLevel: 'warning',
});
console.log('built dist/main.cjs, dist/preload.cjs');
