// Builds the Electron main process into dist/main.cjs (electron itself stays outside).
import { build } from 'esbuild';

await build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: 'dist/main.cjs',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'warning',
});
console.log('built dist/main.cjs');
