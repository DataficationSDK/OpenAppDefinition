/**
 * Runs tests with `node --test`, starting fewer test files at once on a
 * machine with many processors. Used by the suites whose test files each
 * start a browser, a server or other processes, where node's own default
 * (one file for each processor but one) starts more of them than a machine
 * can serve at once, and their waits run out.
 *
 *   node ../../scripts/test.ts --test-timeout=60000 "test/*.test.ts"
 *
 * Every argument is passed on to `node --test`, options first, so an option
 * is written with its value as `--name=value`. How many files
 * run at once is the smaller of node's default and `CAP`, so a machine with
 * few processors runs as many as node would; `OAD_TEST_CONCURRENCY` or a
 * `--test-concurrency` of the caller's own sets another number. The output
 * is node's own, and the exit code is that of the run.
 */
import { spawn } from 'node:child_process';
import { availableParallelism, constants } from 'node:os';

/** The most test files that start at once. */
export const CAP = 6;

/** How many test files run at once: the smaller of node's default and the cap, or the number asked for. */
export function concurrency(processors: number, asked: string | undefined): number {
  if (asked !== undefined && asked !== '') {
    const n = Number(asked);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error(`OAD_TEST_CONCURRENCY must be a whole number of at least 1, not "${asked}"`);
    return n;
  }
  return Math.max(1, Math.min(CAP, processors - 1));
}

/** The arguments of `node`: `--test`, the options, then the patterns, since node reads what follows the first pattern as patterns too. */
export function nodeArguments(args: readonly string[], processors: number, asked: string | undefined): string[] {
  const options = args.filter((a) => a.startsWith('-'));
  const patterns = args.filter((a) => !a.startsWith('-'));
  const own = options.some((a) => a === '--test-concurrency' || a.startsWith('--test-concurrency='));
  return ['--test', ...(own ? [] : [`--test-concurrency=${concurrency(processors, asked)}`]), ...options, ...patterns];
}

if (import.meta.main) {
  const child = spawn(process.execPath, nodeArguments(process.argv.slice(2), availableParallelism(), process.env['OAD_TEST_CONCURRENCY']), { stdio: 'inherit' });
  // A stop asked of this process is passed on, so that the run does not outlive it.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal));
  child.on('error', (e) => {
    console.error(`could not start the tests: ${e.message}`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => process.exit(code ?? 128 + (signal === null ? 0 : constants.signals[signal])));
}
