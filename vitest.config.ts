import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.d.ts',
        // Thin bin wrapper (process wiring only); the CLI logic in src/cli/cli.ts is covered.
        'src/cli/index.ts',
      ],
      reporter: ['text', 'lcov', 'html'],
      // Not below the jest baseline (branches 93 / functions 99 / lines 99 / statements 98)
      thresholds: {
        branches: 93,
        functions: 99,
        lines: 99,
        statements: 98,
      },
    },
  },
});
