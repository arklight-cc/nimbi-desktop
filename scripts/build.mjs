// Builds the Electron main process into dist/main.cjs (electron itself stays outside).
import { build } from 'esbuild';

for (const [entry, out] of [['src/main.ts', 'dist/main.cjs'], ['src/preload.ts', 'dist/preload.cjs'], ['src/preload-gui.ts', 'dist/preload-gui.cjs'], ['src/preload-dialog.ts', 'dist/preload-dialog.cjs']]) await build({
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
console.log('built dist/main.cjs');
