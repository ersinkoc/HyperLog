import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['esm', 'cjs'],
    dts: true,
    clean: false,
    // Keep the syntax level of the 1.x (tsc, ES2020) build.
    target: 'es2020',
    // Classes keep their names (Logger.name, error class names in logs).
    keepNames: true,
    platform: 'node',
    sourcemap: false,
    splitting: false,
    treeshake: false,
  },
  {
    // The `hyperlog` bin: ESM only, at the 1.x path dist/cli/index.js
    entry: { 'cli/index': 'src/cli/index.ts' },
    format: ['esm'],
    dts: false,
    clean: false,
    target: 'es2020',
    keepNames: true,
    platform: 'node',
    sourcemap: false,
    splitting: false,
    treeshake: false,
  },
]);
