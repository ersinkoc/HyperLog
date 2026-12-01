# Contributing to HyperLog

We love your input! We want to make contributing to HyperLog as easy and transparent as possible.

## Development Process

1. Fork the repo and create your branch from `main`
2. If you've added code that should be tested, add tests
3. If you've changed APIs, update the documentation
4. Ensure `npm run check` passes (lint, typecheck, tests with the coverage thresholds in vitest.config.ts)
5. Make sure your code lints
6. Issue that pull request!

## Code Style

- Use TypeScript for all new code
- Follow the existing code style
- Run `npm run lint` to check your code
- Add JSDoc comments for public APIs

## Testing

- Write tests for all new features
- Keep coverage at or above the thresholds in vitest.config.ts
- Run `npm test` to run the test suite
- Run `npm run bench` to check performance

## Commit Messages

- Use clear and meaningful commit messages
- Start with a verb: "Add", "Fix", "Update", etc.
- Reference issues when applicable

## Reporting Bugs

Report bugs using GitHub Issues. Include:
- Version of HyperLog
- Node.js version
- Minimal code to reproduce
- Expected vs actual behavior

## License

By contributing, you agree that your contributions will be licensed under the MIT License.