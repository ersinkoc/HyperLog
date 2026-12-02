#!/usr/bin/env node

import { runCli } from './cli';

const argv = process.argv.slice(2);
const controller = new AbortController();
if (argv.includes('-f') || argv.includes('--follow')) {
  // Ctrl+C stops `tail -f` gracefully; a second Ctrl+C exits immediately.
  process.once('SIGINT', () => {
    controller.abort();
    process.once('SIGINT', () => process.exit(130));
  });
}

runCli(argv, {
  out: (line) => process.stdout.write(line + '\n'),
  err: (line) => process.stderr.write(line + '\n'),
  colors: Boolean(process.stdout.isTTY) && !('NO_COLOR' in process.env),
  signal: controller.signal,
}).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(String(err) + '\n');
    process.exitCode = 1;
  }
);
