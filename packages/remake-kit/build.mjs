// Bundles src/cli.ts into dist/rk.js (one ESM file with a shebang), the same way skills/popost builds its CLI.
import { build } from 'esbuild';
import { chmodSync } from 'node:fs';

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/rk.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'warning',
});
chmodSync('dist/rk.js', 0o755);
console.log('built dist/rk.js');
