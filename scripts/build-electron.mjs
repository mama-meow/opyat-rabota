import { build, context } from 'esbuild';
import { rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');

const options = {
  entryPoints: {
    main: 'electron/main.ts',
    preload: 'electron/preload.ts',
    'first-run-preload': 'electron/first-run/preload.ts',
  },
  outdir: 'dist-electron',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: true,
  external: ['electron'],
  logLevel: 'info',
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('[electron] watch запущен');
} else {
  rmSync('dist-electron', { recursive: true, force: true });
  await build(options);
}
