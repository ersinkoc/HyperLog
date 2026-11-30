module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }]
  },
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    // Thin bin wrapper (process wiring only); the CLI logic in src/cli/cli.ts is covered.
    '!src/cli/index.ts'
  ],
  coverageThreshold: {
    global: {
      // Not below the 1.0.0 baseline (98.36 / 93.13 / 99.54 / 99.08)
      branches: 93,
      functions: 99,
      lines: 99,
      statements: 98
    }
  }
};
